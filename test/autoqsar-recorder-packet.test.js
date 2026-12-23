import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { ResearchStore } from '../src/autoqsar/research-store.js'
import { createRecorder, recorderEventEligible, recorderEventView, validateRecorderPlan } from '../src/autoqsar/recorder.js'

const metrics = { MAE: 0.64207012345678, RAE: 0.709, RMSE: 0.851, R2: 0.411, Spearman: 0.692 }
const oversized = (id = 'evidence-1') => ({ id, type: 'tool/result', summary: `Measured fixture. ${'log '.repeat(1400)}`, session_id: 'evaluator', created_at: '2026-10-16T10:00:00.000Z', payload: { source_event_id: `dsh:evaluator:${id}`, data: { message: { content: [{ type: 'tool-result', toolCallId: id, text: JSON.stringify({ status: 'completed', metrics, stdout: 'A'.repeat(20000), exit_code: 0 }) }] } } } })

function fixture(t, { failFirst = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-recorder-packet-')), workspace = path.join(root, 'workspace')
  fs.mkdirSync(workspace)
  const store = new ResearchStore({ home: path.join(root, 'home') }), project = store.ensureProject(workspace), packets = [], requests = []
  const recorder = createRecorder({ store, fetchImpl: async (_url, options) => {
    requests.push(JSON.parse(options.body))
    packets.push(JSON.parse(requests.at(-1).messages[1].content))
    // The Recorder asks a batch three times before it pauses, so a failure that outlasts those asks needs three refusals.
    if (failFirst && packets.length <= 3) return { ok: false, status: 503 }
    return { ok: true, text: async () => JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '{"status":"skip"}' } }] }) }
  } })
  recorder.configure({ enabled: true, baseUrl: 'https://offline.invalid/v1', model: 'fixture', authMode: 'none', batchMinEvents: 12 })
  t.after(() => { recorder.stop(); fs.rmSync(root, { recursive: true, force: true }) })
  return { root, store, project, recorder, packets, requests }
}

test('large event projection is bounded, explicit and immutable while retaining small numeric/status evidence', () => {
  const event = oversized(), before = JSON.stringify(event), view = recorderEventView(event)
  assert.equal(JSON.stringify(event), before)
  assert.equal(view.id, event.id); assert.equal(view.type, event.type); assert.equal(view.session_id, event.session_id)
  assert.ok(JSON.stringify(view).length <= 2000)
  assert.match(view.evidence.capture_note, /Incomplete excerpt.*not evidence of success/)
  assert.ok(view.evidence.original_payload_chars > 20000)
  for (const [name, value] of Object.entries(metrics)) assert.ok(view.evidence.numeric_fields.some(fact => fact.field.endsWith(`.metrics.${name}`) && fact.value === value), name)
  assert.ok(view.evidence.status_fields.some(fact => fact.field.endsWith('.status') && fact.value === 'completed'))
  assert.ok(view.evidence.status_fields.some(fact => fact.field.endsWith('.exit_code') && fact.value === 0))
  assert.deepEqual(recorderEventView(event), view, 'Projection is deterministic')
  const small = { ...event, summary: 'Small exact evidence.', payload: { metrics, isError: false, path: 'scores.json' } }
  assert.deepEqual(recorderEventView(small).evidence, small.payload)
})

test('only recognized generated prompt snapshots/catalogs are excluded; human and Outbox notices remain', () => {
  const user = source => ({ type: 'user/message', payload: { data: { source } } })
  assert.equal(recorderEventEligible(user({ kind: 'skill-catalog' })), false)
  assert.equal(recorderEventEligible(user({ kind: 'plugin', plugin: '@deepseek-ai/dsh-system-prompt', form: 'snapshot' })), false)
  for (const source of [{ kind: 'user' }, { kind: 'plugin', plugin: 'autoqsar-memory', form: 'notice' }, { kind: 'plugin', plugin: 'unknown', form: 'snapshot' }]) assert.equal(recorderEventEligible(user(source)), true)
  assert.equal(recorderEventEligible({ type: 'evidence/file' }), true)
  const catalog = { type: 'component-library/context', role: 'runtime', payload: { source: 'autoqsar-component-library', schema_version: 'autoqsar-component-context-v1', evidence_status: 'prepared_child_prompt' } }
  assert.equal(recorderEventEligible(catalog), false)
  assert.equal(recorderEventEligible({ ...catalog, payload: { ...catalog.payload, schema_version: 'qsar-evo-component-context-v1' } }), false)
  for (const variant of [{ ...catalog, type: 'user/message' }, { ...catalog, type: 'tool/result' }, { ...catalog, role: 'user' }, ...['source', 'schema_version', 'evidence_status'].map(key => ({ ...catalog, payload: { ...catalog.payload, [key]: 'other' } }))]) assert.equal(recorderEventEligible(variant), true)
  assert.equal(recorderEventEligible({ type: 'tool/result', payload: { catalog_exposure: { evidence_status: 'supplied_to_child_prompt', source_event_id: 'catalog-context', child_session_id: 'idea' } } }), true)
})

test('current project metric contract is complete and refreshed on retry despite contradictory old memory', async t => {
  const f = fixture(t, { failFirst: true })
  const empty = f.recorder._packet(f.project, [], f.recorder._state()).project_contract
  assert.equal(empty.primary_metric, null); assert.equal(empty.primary_metric_configured, false); assert.deepEqual(empty.metrics, [])
  const definitions = Object.keys(metrics).map((name, index) => ({ name, direction: index < 3 ? 'minimize' : 'maximize', unit: index === 0 ? 'pEC50' : '', description: `${name} definition. ${'Complete configured scope. '.repeat(45)}END_${name}` }))
  f.store.updateProject(f.project.id, { expect_revision: 0, metrics: definitions })
  f.store.saveNode(f.project.id, { title: 'Old primary claim', body: 'R2 is the primary metric according to a partial historical excerpt.' })
  f.store.appendEvent(f.project.id, { type: 'tool/result', summary: 'Historical excerpt mentions only R2 maximize.' })
  await f.recorder.run({ force: true })
  assert.equal(f.recorder.status().batches[0].status, 'failed')
  const first = f.packets[0].project_contract
  assert.equal(first.config_revision, 1); assert.equal(first.primary_metric, 'MAE'); assert.equal(first.primary_metric_source, 'metrics[0]')
  assert.equal(first.primary_metric_configured, true)
  assert.deepEqual(first.metrics, definitions.map((metric, index) => ({ ...metric, rank: index + 1, is_primary: index === 0 })))
  assert.match(f.packets[0].memory[0].body, /R2 is the primary/)
  const changed = definitions.map(metric => ({ ...metric, description: `${metric.description} UPDATED` }))
  f.store.updateProject(f.project.id, { expect_revision: 1, metrics: changed })
  f.store.setLoop(f.project.id, { metric: 'R2', enabled: false })
  f.recorder.retry()
  await f.recorder.run({ force: true })
  const second = f.packets[3].project_contract
  assert.equal(second.config_revision, 2); assert.equal(second.primary_metric, 'R2'); assert.equal(second.primary_metric_source, 'loop.metric')
  assert.deepEqual(second.metrics, changed.map((metric, index) => ({ ...metric, rank: index + 1, is_primary: metric.name === 'R2' })))
  assert.deepEqual(f.packets[3].events, f.packets[0].events, 'Retry refreshes current settings without rewriting the original evidence')
  assert.equal(f.recorder.status().batches[0].status, 'done')
  const prompt = f.requests[3].messages[0].content
  assert.match(prompt, /project_contract is the authoritative CURRENT project configuration/)
  assert.match(prompt, /Never infer the primary metric/)
  assert.match(prompt, /Prefer 1-3 durable cards/)
  assert.match(prompt, /Work-limit\/closing\/handoff notices.*not a failed scientific method/)
})

test('long tool packets preserve five requests versus only three results and pending scientific status', async t => {
  const f = fixture(t)
  const request = names => ({ type: 'assistant/message', summary: 'Submitting metrics for registration.', session_id: 'evaluate', payload: { data: { message: { content: names.map(name => ({ type: 'tool-call', id: `call-${name}`, name: 'qsar_performance_record', arguments: JSON.stringify({ metric: name, value: metrics[name], explanation: 'Context '.repeat(500) }) })) } } } })
  const result = (name, complete = false) => ({ type: 'tool/result', summary: `Metric receipt for ${name}.`, call_id: `call-${name}`, session_id: 'evaluate', payload: { data: { message: { source: { kind: 'tool', callId: `call-${name}` }, content: [{ type: 'tool-result', toolCallId: `call-${name}`, content: [{ type: 'text', text: JSON.stringify({ metric: name, value: metrics[name], source: { valid: true, verified: true }, notes: 'Large source snapshot. '.repeat(500), evaluation_status: complete ? 'measured' : 'pending', performance_eligible: complete }) }] }] } } } })
  for (const name of ['MAE', 'RAE', 'RMSE']) { f.store.appendEvent(f.project.id, request([name])); f.store.appendEvent(f.project.id, result(name)) }
  f.store.appendEvent(f.project.id, request(['R2', 'Spearman']))
  await f.recorder.run({ force: true })
  const events = f.packets[0].events
  assert.ok(events.every(event => JSON.stringify(event).length <= 2000))
  const calls = events.flatMap(event => event.tool_observations ?? [])
  assert.equal(calls.filter(call => call.kind === 'request').length, 5)
  const returned = new Set(calls.filter(call => call.kind === 'result').map(call => call.call_id))
  assert.deepEqual([...returned], ['call-MAE', 'call-RAE', 'call-RMSE'])
  assert.deepEqual(calls.filter(call => call.kind === 'request' && !returned.has(call.call_id)).map(call => call.call_id), ['call-R2', 'call-Spearman'])
  for (const event of events.filter(event => event.type === 'tool/result')) {
    assert.ok(event.evidence.status_fields.some(fact => fact.field.endsWith('.evaluation_status') && fact.value === 'pending'))
    assert.ok(event.evidence.status_fields.some(fact => fact.field.endsWith('.performance_eligible') && fact.value === false))
  }
  for (const name of ['R2', 'Spearman']) f.store.appendEvent(f.project.id, result(name, true))
  await f.recorder.run({ force: true })
  assert.deepEqual(f.packets[1].events.flatMap(event => event.tool_observations).map(call => call.call_id), ['call-R2', 'call-Spearman'])
  for (const event of f.packets[1].events) assert.ok(event.evidence.status_fields.some(fact => fact.field.endsWith('.evaluation_status') && fact.value === 'measured'))
  assert.match(f.requests[0].messages[0].content, /five requested metrics as five returned metrics when only three results are present/)
  assert.match(f.requests[0].messages[0].content, /evaluation_status=pending or performance_eligible=false/)
  // This verifies the exact input distinction, not a mocked model's scientific judgment.
})

test('a directory listing prefix cannot splice a changed cache timestamp onto a different tail file', () => {
  const firstPath = 'runs/final_delivery/cache.pyc', tailPath = 'runs/round1_baseline/train.py'
  const payload = { stdout: `13:35:15 2371 ${firstPath}\n${'middle listing row\n'.repeat(800)}02:02:50 14539 ${tailPath}` }
  const event = { id: 'listing', type: 'tool/result', summary: 'Directory listing.', payload }, before = JSON.stringify(event)
  const view = recorderEventView(event), prefix = view.evidence.payload_excerpt, original = JSON.stringify(payload)
  assert.ok(JSON.stringify(view).length <= 2000)
  assert.equal(prefix.start, 0); assert.equal(prefix.end, prefix.text.length)
  assert.equal(prefix.text, original.slice(prefix.start, prefix.end)); assert.equal(prefix.omitted_after, original.length - prefix.end)
  assert.match(prefix.text, /13:35:15 2371 runs\/final_delivery\/cache.pyc/)
  assert.equal(JSON.stringify(view).includes(tailPath), false, 'The distant file identity is omitted rather than spliced to the head')
  assert.throws(() => JSON.parse(prefix.text), 'The explicitly incomplete prefix must not be mistaken for a complete JSON record')
  const plan = { status: 'records', records: [{ title: 'Listing observation', finding: 'A cache file was listed.', source_event_ids: ['listing'], files: [{ path: firstPath, role: 'input' }, { path: tailPath, role: 'input' }] }] }
  const packet = { events: [view], memory: [], chapters: [] }
  const checked = validateRecorderPlan(plan, packet)
  assert.deepEqual(checked.records[0].files, [{ path: firstPath, role: 'input' }]); assert.equal(checked.dropped_files[0].path, tailPath)
  const legacy = validateRecorderPlan(plan, { ...packet, events: [{ ...view, evidence: { payload_excerpt: `Observed ${firstPath}` } }] })
  assert.deepEqual(legacy.records[0].files, checked.records[0].files, 'Saved legacy string excerpts remain valid inputs')
  assert.equal(JSON.stringify(event), before)
})

test('prepared catalog context alone cannot trigger a request or acknowledge a pending correction', async t => {
  const f = fixture(t), node = f.store.saveNode(f.project.id, { title: 'Human scope', body: 'Prior scope.' })
  f.store.reviewNode(f.project.id, node.id, { action: 'correct', body: 'Human correction remains fully pending.' })
  f.store.appendEvent(f.project.id, { type: 'component-library/context', role: 'runtime', summary: 'Prepared child catalog.', payload: { source: 'autoqsar-component-library', schema_version: 'autoqsar-component-context-v1', evidence_status: 'prepared_child_prompt' } })
  await f.recorder.run({ force: true })
  assert.equal(f.packets.length, 0); assert.equal(f.recorder.status().pendingHumanCorrections, 1)
  assert.equal(f.store.listEvents(f.project.id, { limit: 0 }).length, 1)
})

test('truncated payload and summary tokens cannot invent a shorter artifact filename', () => {
  const truncated = 'runs/innocent.csv', actual = `${truncated}.backup`
  const record = { title: 'File observation', finding: 'A source was listed.', source_event_ids: ['partial-path'], files: [{ path: truncated, role: 'input' }] }
  const check = event => validateRecorderPlan({ status: 'records', records: [record] }, { events: [event], memory: [], chapters: [] })
  let boundary
  for (let padding = 0; padding < 1600; padding++) {
    const view = recorderEventView({ id: 'partial-path', type: 'tool/result', summary: 'Listing.', payload: { stdout: `${' '.repeat(padding)}${actual} ${'x'.repeat(5000)}` } })
    if (view.evidence.payload_excerpt?.text.endsWith(truncated)) { boundary = view; break }
  }
  assert.ok(boundary, 'Fixture places a real projection boundary inside the original .backup filename')
  assert.deepEqual(check(boundary).records[0].files, [])
  assert.equal(check(boundary).dropped_files[0].path, truncated)
  const marker = ' [remainder omitted; full source retained]'
  const summary = `${'x'.repeat(240 - marker.length - truncated.length - 1)} ${actual} ${'y'.repeat(3000)}`
  const summaryView = recorderEventView({ id: 'partial-path', type: 'tool/result', summary, payload: { text: 'No file path here.' } })
  assert.ok(summaryView.summary.endsWith(`${truncated}${marker}`))
  assert.deepEqual(check(summaryView).records[0].files, [])
  assert.deepEqual(check({ id: 'partial-path', summary: `Complete path ${truncated}`, evidence: {} }).records[0].files, [{ path: truncated, role: 'input' }], 'A complete evidence string can still end in a real path')
})

test('actual packet threshold prevents undersized requests from a large raw backlog; age and manual flush preserve every source', async t => {
  const f = fixture(t)
  f.recorder.configure({ batchMinEvents: 30 })
  for (let index = 0; index < 50; index++) f.store.appendEvent(f.project.id, { ...oversized(String(index)), created_at: new Date().toISOString() })
  const file = path.join(f.store.projectsDirectory, f.project.id, 'events.jsonl'), before = createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  const preview = f.recorder._packet(f.project, f.store.listEvents(f.project.id, { limit: 0 }), f.recorder._state())
  assert.ok(preview.events.length < 30)
  assert.ok(preview.events.length >= 12, 'Projected events fit a useful default batch')
  await f.recorder.run()
  assert.equal(f.packets.length, 0, '50 raw events do not authorize paying for a smaller bounded packet')
  const clock = Date.now
  Date.now = () => clock() + 21 * 60000
  try { await f.recorder.run() } finally { Date.now = clock }
  assert.equal(f.packets.length, 1, 'Existing maximum-wait behavior still flushes a bounded packet')
  while (new Set(f.packets.flatMap(packet => packet.events.map(event => event.id))).size < 50) await f.recorder.run({ force: true })
  const ids = f.packets.flatMap(packet => packet.events.map(event => event.id))
  assert.equal(ids.length, 50); assert.equal(new Set(ids).size, 50)
  assert.equal(createHash('sha256').update(fs.readFileSync(file)).digest('hex'), before, 'Raw research trace was not rewritten')
})

test('bounded ordinary memory does not truncate or silently acknowledge complete human corrections', async t => {
  const f = fixture(t)
  for (let index = 0; index < 45; index++) f.store.saveNode(f.project.id, { title: `Unrelated card ${index}`, body: 'Unrelated fixture context. '.repeat(100) })
  const node = f.store.saveNode(f.project.id, { title: 'Corrected scientific scope', body: 'Old scope.' })
  const body = `${'The corrected evidence remains limited. '.repeat(160)}COMPLETE_CORRECTION_TAIL`
  const correction = f.store.reviewNode(f.project.id, node.id, { action: 'correct', body })
  const snapshot = { type: 'user/message', summary: 'Repeated instructions.', payload: { data: { source: { kind: 'plugin', plugin: '@deepseek-ai/dsh-system-prompt', form: 'snapshot' } } } }
  for (let index = 0; index < 30; index++) f.store.appendEvent(f.project.id, snapshot)
  await f.recorder.run({ force: true })
  assert.equal(f.packets.length, 0, 'Generated context alone cannot trigger a paid request or correction acknowledgement')
  assert.equal(f.recorder.status().pendingHumanCorrections, 1)
  for (let index = 0; index < 12; index++) f.store.appendEvent(f.project.id, { type: 'tool/result', summary: 'New measured fixture evidence.' })
  await f.recorder.run()
  const packet = f.packets[0]
  assert.ok(packet.memory.length <= 6); assert.ok(JSON.stringify(packet.memory).length <= 6000)
  assert.ok(packet.memory.every(view => view.content_complete === false))
  assert.deepEqual(packet.pending_human_corrections.map(item => [item.id, item.revision, item.body, item.content_complete]), [[correction.id, correction.revision, body, true]])
  assert.equal(f.recorder.status().pendingHumanCorrections, 0)
  assert.deepEqual(f.recorder.status().batches[0].acknowledged_corrections, [{ id: correction.id, revision: correction.revision }])
  assert.equal(f.store.listEvents(f.project.id, { limit: 0 }).length, 42, 'Skipped generated events remain in the raw trace')
})
