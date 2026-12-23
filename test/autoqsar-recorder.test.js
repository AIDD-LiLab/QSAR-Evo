import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { ResearchStore } from '../src/autoqsar/research-store.js'
import { createRecorder, validateRecorderPlan } from '../src/autoqsar/recorder.js'

function fixture(t, respond) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-recorder-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const workspace = path.join(root, 'workspace'); fs.mkdirSync(workspace)
  const store = new ResearchStore({ home: path.join(root, 'dsh') })
  const project = store.ensureProject(workspace)
  let calls = 0
  const fetchImpl = async (url, options) => {
    calls++
    const request = JSON.parse(options.body)
    const packet = JSON.parse(request.messages[1].content)
    const plan = respond ? await respond(packet, options, url) : { status: 'records', records: [{ title: 'Observed fixture', body: 'A fixture was observed; no general claim follows.', kind: 'finding', source_event_ids: [packet.events[0].id] }] }
    return { ok: true, text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(plan) } }] }) }
  }
  const recorder = createRecorder({ store, fetchImpl })
  t.after(() => recorder.stop())
  const event = store.appendEvent(project.id, { type: 'tool/result', summary: 'Observed test evidence.', session_id: 'main', payload: { source_event_id: 'dsh:main:1' } })
  return { root, store, project, recorder, event, fetchImpl, calls: () => calls }
}
const enabled = recorder => recorder.configure({ enabled: true, baseUrl: 'https://recorder.example/v1', model: 'test-recorder', apiKey: 'unit-test-secret' })

test('Recorder is required, waits for explicit configuration, rejects disabling and never exposes keys publicly', async t => {
  const f = fixture(t)
  assert.equal(f.recorder.getSettings().enabled, true)
  assert.equal(f.recorder.getSettings().required, true)
  assert.equal(f.recorder.readiness().configured, false)
  await assert.rejects(f.recorder.run({ force: true }), /Recorder is required/)
  assert.throws(() => f.recorder.configure({ enabled: false }), /Recorder is required/)
  assert.equal(f.calls(), 0)
  const settings = enabled(f.recorder)
  assert.equal(settings.apiKey, '********')
  assert.equal(settings.hasApiKey, true)
  assert.equal(JSON.stringify(f.store.snapshot(f.project.id)).includes('unit-test-secret'), false)
  assert.equal(JSON.stringify(f.recorder.status()).includes('unit-test-secret'), false)
  f.recorder.configure({ apiKey: '' })
  assert.equal(f.recorder.getSettings().hasApiKey, true)
  f.recorder.configure({ clearApiKey: true })
  assert.equal(f.recorder.getSettings().hasApiKey, false)
})

test('independent API creates pending-review source-bound nodes and survives restart without repeats', async t => {
  const f = fixture(t, (packet, options, url) => {
    assert.equal(url, 'https://recorder.example/v1/chat/completions')
    assert.equal(options.headers.Authorization, 'Bearer unit-test-secret')
    return { status: 'records', records: [{ title: 'Actual observation', body: 'This statement belongs to the observed test event.', source_event_ids: [packet.events[0].id] }] }
  })
  enabled(f.recorder)
  await f.recorder.run({ force: true })
  const node = f.store.listNodes(f.project.id)[0]
  assert.equal(node.review_state, 'pending_review')
  assert.equal(node.provenance.source, 'independent-recorder')
  assert.deepEqual(node.source_event_ids, [f.event.id])
  const reopened = createRecorder({ store: new ResearchStore({ home: f.store.home }), fetchImpl: f.fetchImpl })
  await reopened.run({ force: true })
  assert.equal(f.calls(), 1)
  assert.equal(reopened.status().batches[0].status, 'done')
})

test('source hallucinations are rejected and the batch is retained for explicit retry', async t => {
  let fabricated = true
  const f = fixture(t, packet => ({ status: 'records', records: [{ title: 'Candidate memory', body: 'Content.', source_event_ids: [fabricated ? 'invented-event' : packet.events[0].id] }] }))
  enabled(f.recorder)
  await f.recorder.run({ force: true })
  assert.equal(f.store.listNodes(f.project.id).length, 0)
  assert.equal(f.recorder.status().batches[0].status, 'failed')
  assert.match(f.recorder.status().lastError, /source/)
  await f.recorder.run({ force: true })
  assert.equal(f.calls(), 3, 'the batch is asked three times before the project pauses; backoff then prevents repeated paid calls')
  fabricated = false
  f.recorder.retry()
  await f.recorder.run({ force: true })
  assert.equal(f.store.listNodes(f.project.id).length, 1)
})

test('Recorder cannot invent chapter/parent IDs or confirm/overwrite nodes', async t => {
  for (const extra of [{ parent_id: 'fake' }, { chapter_id: 'fake' }, { human_protected: true }, { id: 'overwrite' }]) {
    const f = fixture(t, packet => ({ status: 'records', records: [{ title: 'Invalid', body: 'Content.', source_event_ids: [packet.events[0].id], ...extra }] }))
    enabled(f.recorder)
    await f.recorder.run({ force: true })
    assert.equal(f.store.listNodes(f.project.id).length, 0)
    assert.equal(f.recorder.status().batches[0].status, 'failed')
  }
})

test('partial writes resume from a persisted plan without another model request or overwriting human correction', async t => {
  const f = fixture(t, packet => ({ status: 'records', records: ['First', 'Second'].map(title => ({ title, body: 'Observed evidence.', source_event_ids: [packet.events[0].id] })) }))
  enabled(f.recorder)
  const original = f.store.saveNode.bind(f.store)
  let writes = 0
  f.store.saveNode = (...args) => { if (++writes === 2) throw new Error('disk unavailable'); return original(...args) }
  await f.recorder.run({ force: true })
  const first = f.store.listNodes(f.project.id)[0]
  f.store.reviewNode(f.project.id, first.id, { action: 'correct', body: 'Human has corrected this.' })
  f.store.saveNode = original
  const resumed = createRecorder({ store: f.store, fetchImpl: f.fetchImpl })
  resumed.retry()
  await resumed.run({ force: true })
  assert.equal(f.calls(), 1)
  assert.equal(f.store.listNodes(f.project.id).length, 2)
  assert.equal(f.store.readNode(f.project.id, first.id).body, 'Human has corrected this.')
  assert.equal(f.store.readNode(f.project.id, first.id).human_protected, true)
})

test('turn ends apply the batch thresholds, a closing session seals the remainder, and concurrent runs share one request', async t => {
  const f = fixture(t)
  enabled(f.recorder)
  await f.recorder.run()
  assert.equal(f.calls(), 0)
  // One event is below the default 12-event threshold and far younger than 20 minutes: a turn end alone does not batch it.
  await f.recorder.notifyTurnEnd(f.project.id)
  assert.equal(f.calls(), 0)
  // The session ending seals whatever remains, below the thresholds too; simultaneous runs still share one request.
  await Promise.all([f.recorder.sealSession(f.project.id), f.recorder.run(), f.recorder.run()])
  assert.equal(f.calls(), 1)
})

test('partial Recorder replay remains idempotent after ORCHESTRATOR updates an unreviewed record', async t => {
  const f = fixture(t, packet => ({ status: 'records', records: ['First', 'Second'].map(title => ({ title, body: 'Observed evidence.', source_event_ids: [packet.events[0].id] })) }))
  enabled(f.recorder)
  const original = f.store.saveNode.bind(f.store)
  let writes = 0
  f.store.saveNode = (...args) => { if (++writes === 2) throw new Error('disk unavailable'); return original(...args) }
  await f.recorder.run({ force: true })
  f.store.saveNode = original
  const first = f.store.listNodes(f.project.id)[0]
  f.store.saveNode(f.project.id, { id: first.id, expect_revision: first.revision, title: first.title, body: 'ORCHESTRATOR refined the evidence.', source_event_ids: first.source_event_ids })
  const resumed = createRecorder({ store: f.store, fetchImpl: f.fetchImpl })
  resumed.retry()
  await resumed.run({ force: true })
  assert.equal(f.calls(), 1)
  assert.equal(f.store.listNodes(f.project.id).length, 2)
  assert.equal(f.store.readNode(f.project.id, first.id).body, 'ORCHESTRATOR refined the evidence.')
})

test('valid zero-record skip is distinct from failure and private reasoning is absent from packet', async t => {
  const f = fixture(t, packet => {
    assert.equal(JSON.stringify(packet).includes('PRIVATE-REASONING'), false)
    return { status: 'skip', records: [] }
  })
  f.store.appendEvent(f.project.id, { type: 'assistant/message', summary: 'Visible text.', session_id: 'main', payload: { content: [{ type: 'reasoning', text: 'PRIVATE-REASONING' }, { type: 'text', text: 'Visible answer.' }], reasoning_content: 'PRIVATE-REASONING', replayState: { opaque: 'PRIVATE-REASONING' }, nested: { type: 'redacted_thinking', data: 'PRIVATE-REASONING' } } })
  enabled(f.recorder)
  await f.recorder.run({ force: true })
  assert.equal(f.recorder.status().batches[0].status, 'done')
  assert.equal(f.recorder.status().batches[0].records_written, 0)
})

test('compact explicit skip completes once and acknowledges only corrections actually delivered', async t => {
  let correctionId
  const f = fixture(t, packet => {
    assert.ok(packet.pending_human_corrections.some(node => node.id === correctionId && node.body === 'The corrected evidence scope.'))
    return { status: 'skip' }
  })
  const node = f.store.saveNode(f.project.id, { title: 'Scope', body: 'Old evidence scope.' })
  correctionId = node.id
  const correction = f.store.reviewNode(f.project.id, node.id, { action: 'correct', body: 'The corrected evidence scope.' })
  enabled(f.recorder)
  await f.recorder.run({ force: true })
  const status = f.recorder.status(), batch = status.batches[0]
  assert.equal(batch.status, 'done')
  assert.equal(batch.attempts, 1)
  assert.equal(batch.records_written, 0)
  assert.equal(status.lastError, null)
  assert.equal(status.pendingHumanCorrections, 0)
  assert.deepEqual(batch.acknowledged_corrections.map(({ id, revision }) => ({ id, revision })), [{ id: correction.id, revision: correction.revision }])
  assert.deepEqual(f.recorder.readSession(batch.session_id).plan, { status: 'skip', records: [] })
  await f.recorder.run({ force: true })
  const reopened = createRecorder({ store: new ResearchStore({ home: f.store.home }), fetchImpl: f.fetchImpl })
  await reopened.run({ force: true })
  assert.equal(f.calls(), 1, 'A valid compact skip must not spend another model request after a run or restart')
  assert.equal(f.store.listNodes(f.project.id).length, 1)
  assert.equal(f.store.readNode(f.project.id, node.id).body, 'The corrected evidence scope.')
})

test('skip normalization never repairs malformed or contradictory records and preserves source guards', () => {
  const packet = { events: [{ id: 'real-event' }], memory: [], chapters: [], pending_human_corrections: [] }
  const compact = { status: 'skip' }
  assert.deepEqual(validateRecorderPlan(compact, packet), { status: 'skip', records: [] })
  assert.equal(Object.hasOwn(compact, 'records'), false, 'Normalization must not mutate the captured raw completion')
  for (const value of [null, {}, { records: [] }, { status: 'records' }, { status: 'skip', records: null }, { status: 'skip', records: undefined }, { status: 'skip', records: {} }, { status: 'skip', records: '' }, { status: 'skip', records: [{ title: 'Contradiction', body: 'A skip cannot create this.', source_event_ids: ['real-event'] }] }]) assert.throws(() => validateRecorderPlan(value, packet), /invalid plan|cannot contain records/)
  assert.throws(() => validateRecorderPlan({ status: 'records', records: [{ title: 'Foreign source', body: 'Untrusted.', source_event_ids: ['foreign-event'] }] }, packet), /source event IDs/)
  assert.throws(() => validateRecorderPlan({ status: 'records', records: [{ title: 'Foreign parent', body: 'Untrusted.', source_event_ids: ['real-event'], parent_id: 'foreign-node' }] }, packet), /parent node ID/)
})

test('contradictory skip remains failed and does not acknowledge pending human corrections', async t => {
  const f = fixture(t, packet => ({ status: 'skip', records: [{ title: 'Contradictory addition', body: 'This is not a skip.', source_event_ids: [packet.events[0].id] }] }))
  const node = f.store.saveNode(f.project.id, { title: 'Protected correction', body: 'Old scope.' })
  f.store.reviewNode(f.project.id, node.id, { action: 'correct', body: 'Only this corrected scope.' })
  enabled(f.recorder)
  await f.recorder.run({ force: true })
  const status = f.recorder.status(), batch = status.batches[0]
  assert.equal(batch.status, 'failed')
  assert.equal(batch.acknowledged_corrections, undefined)
  assert.equal(status.pendingHumanCorrections, 1)
  assert.equal(f.store.listNodes(f.project.id).length, 1)
  await f.recorder.run({ force: true })
  assert.equal(f.calls(), 3, 'Three asks before the pause; the existing failure backoff then remains effective')
})

test('recent human corrections on older nodes remain in Recorder context beyond the recent-node window', async t => {
  let oldId
  const f = fixture(t, packet => {
    const reviewed = packet.memory.find(node => node.id === oldId)
    assert.ok(packet.pending_human_corrections.some(node => node.id === oldId), 'the correction is also listed as not yet seen by the Recorder')
    assert.equal(reviewed.body, 'Human-corrected evidence scope.')
    assert.equal(reviewed.review_state, 'corrected')
    return { status: 'skip', records: [] }
  })
  oldId = f.store.saveNode(f.project.id, { title: 'Old claim', body: 'Old conclusion.' }).id
  for (let index = 0; index < 35; index++) f.store.saveNode(f.project.id, { title: `New ${index}`, body: 'Unreviewed.' })
  f.store.reviewNode(f.project.id, oldId, { action: 'correct', body: 'Human-corrected evidence scope.' })
  enabled(f.recorder)
  await f.recorder.run({ force: true })
  assert.equal(f.recorder.status().batches[0].status, 'done')
})

test('Recorder disables thinking only on the recognized official endpoint and retains the bounded output budget', async t => {
  for (const [baseUrl, official] of [
    ['https://api.deepseek.com', true], ['https://api.deepseek.com/v1/', true], ['https://api.deepseek.com/beta', true],
    ['https://recorder.example/v1', false], ['https://api.deepseek.com.example/v1', false],
    ['http://api.deepseek.com', false], ['https://api.deepseek.com/custom', false],
  ]) {
    const f = fixture(t, (_packet, options) => {
      const body = JSON.parse(options.body)
      assert.equal(body.max_tokens, 4_000)
      assert.deepEqual(body.thinking, official ? { type: 'disabled' } : undefined, baseUrl)
      assert.equal(body.reasoning_effort, undefined)
      return { status: 'skip', records: [] }
    })
    f.recorder.configure({ enabled: true, baseUrl, model: 'configured-model', authMode: 'none' })
    await f.recorder.run({ force: true })
    assert.equal(f.recorder.status().batches[0].status, 'done', baseUrl)
  }
})

test('length-limited Recorder answers fail clearly without consuming corrections or persisting private reasoning', async t => {
  for (const content of [null, '{"status":', JSON.stringify({ status: 'skip', records: [] })]) {
    const f = fixture(t)
    const node = f.store.saveNode(f.project.id, { title: 'Human scope', body: 'Original scope.' })
    f.store.reviewNode(f.project.id, node.id, { action: 'correct', body: 'Development-only evidence.' })
    f.recorder.fetch = async () => ({ ok: true, text: async () => JSON.stringify({ choices: [{ finish_reason: 'length', message: { content, reasoning_content: 'PRIVATE-REASONING-RESPONSE' } }] }) })
    enabled(f.recorder)
    await f.recorder.run({ force: true })
    const status = f.recorder.status(), batch = status.batches[0]
    assert.equal(batch.status, 'failed')
    assert.match(status.lastError, /output limit \(finish_reason=length\)/)
    assert.equal(status.pendingHumanCorrections, 1)
    assert.equal(batch.acknowledged_corrections, undefined)
    assert.equal(f.store.listNodes(f.project.id).length, 1)
    assert.doesNotMatch(JSON.stringify(f.recorder.readSession(batch.session_id)), /PRIVATE-REASONING-RESPONSE/)
    assert.doesNotMatch(fs.readFileSync(f.recorder.stateFile, 'utf8'), /PRIVATE-REASONING-RESPONSE/)
  }
})

test('a completed Recorder answer uses only final JSON and never persists provider reasoning', async t => {
  const f = fixture(t)
  f.recorder.fetch = async () => ({ ok: true, text: async () => JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ status: 'skip', records: [] }), reasoning_content: 'PRIVATE-REASONING-RESPONSE' } }] }) })
  enabled(f.recorder)
  await f.recorder.run({ force: true })
  const batch = f.recorder.status().batches[0]
  assert.equal(batch.status, 'done')
  assert.doesNotMatch(JSON.stringify(f.recorder.readSession(batch.session_id)), /PRIVATE-REASONING-RESPONSE/)
  assert.doesNotMatch(fs.readFileSync(f.recorder.stateFile, 'utf8'), /PRIVATE-REASONING-RESPONSE/)
})
