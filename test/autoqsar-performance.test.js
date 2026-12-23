import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { ResearchStore } from '../src/autoqsar/research-store.js'
import { createMemoryTools } from '../src/autoqsar/memory-plugin.js'
import { createDesktopHandler } from '../src/autoqsar/desktop-plugin.js'
import { createRecorder } from '../src/autoqsar/recorder.js'
import { researchAgent } from './helpers/research-agent.mjs'

const base = { label: 'Baseline', metric: 'RMSE', value: 0.8, direction: 'minimize', endpoint: 'Solubility', evaluation: 'Fixture v1 / frozen test / mean over molecules', unit: 'log mol/L' }
const human = { source: 'desktop-user', session_id: 'desktop', role: 'HUMAN' }
const agentSource = { source: 'dsh-runtime', session_id: 'performance-session', role: 'specialist' }
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-performance-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const workspace = path.join(root, 'workspace'), other = path.join(root, 'other')
  fs.mkdirSync(workspace); fs.mkdirSync(other)
  const store = new ResearchStore({ home: path.join(root, 'home') })
  const project = store.ensureProject(workspace)
  const event = store.appendEvent(project.id, { type: 'tool/result', summary: 'Synthetic test fixture measured RMSE 0.8; this is not a scientific result.' })
  const node = store.saveNode(project.id, { title: 'Fixture evaluation', body: 'Synthetic RMSE = 0.8 from the fixture output.', source_event_ids: [event.id] }, agentSource)
  const input = { ...base, node_id: node.id, node_revision: node.revision }
  return { root, workspace, other, store, project, event, node, input }
}

test('legacy projects start empty and performance points survive restart with exact stable historical-node links', t => {
  const f = fixture(t)
  assert.deepEqual(f.store.listPerformance(f.project.id), [])
  const point = f.store.appendPerformance(f.project.id, f.input, agentSource)
  assert.equal(point.iteration, 1)
  assert.equal(point.source.valid, true)
  assert.equal(point.source.evidenceExists, true)
  assert.deepEqual(point.source.source_event_ids, [f.event.id])
  assert.equal(point.provenance.role, 'specialist')
  f.store.reviewNode(f.project.id, f.node.id, { action: 'correct', title: 'Later human correction', body: 'The later revision has a different interpretation.' })
  const reopened = new ResearchStore({ home: f.store.home })
  const persisted = reopened.listPerformance(f.project.id)[0]
  assert.deepEqual(persisted, point)
  assert.equal(reopened.readNode(f.project.id, f.node.id, { revision: 1 }).title, 'Fixture evaluation')
  assert.equal(reopened.readNode(f.project.id, f.node.id).revision, 2)
  assert.equal(persisted.source.node_snapshot.revision, 1)
  assert.equal(persisted.source.hashMatches, true)
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.store.projectsDirectory, f.project.id, 'project.json'), 'utf8')).schema, 1)
})

test('point groups strictly separate endpoints, evaluations, metrics, directions and units', t => {
  const f = fixture(t)
  const point = f.store.appendPerformance(f.project.id, f.input, agentSource)
  const second = f.store.appendPerformance(f.project.id, { ...f.input, label: 'Candidate', value: 0.7 }, agentSource)
  assert.equal(second.group_id, point.group_id)
  assert.equal(second.iteration, 2)
  const changes = [{ endpoint: 'Another endpoint' }, { evaluation: 'Different external set' }, { metric: 'MAE' }, { direction: 'maximize' }, { unit: 'percent' }, { unit: 'fraction' }]
  for (const change of changes) {
    const split = f.store.appendPerformance(f.project.id, { ...f.input, ...change }, agentSource)
    assert.notEqual(split.group_id, point.group_id)
    assert.equal(split.iteration, 1)
  }
  assert.equal(f.store.performanceGroups(f.project.id).length, 7)
  assert.equal(f.store.performanceGroups(f.project.id).find(group => group.id === point.group_id).count, 2)
  const noUnit = f.store.appendPerformance(f.project.id, { ...f.input, unit: undefined }, agentSource)
  assert.equal(noUnit.unit, '')
  assert.notEqual(noUnit.group_id, point.group_id)
})

test('evaluation completion controls eligibility without changing stored points or source provenance', t => {
  const f = fixture(t)
  const started_at = new Date(Date.now() - 1000).toISOString()
  const provenance = { source: 'dsh-runtime', session_id: 'failed-evaluator', role: 'EVALUATE' }
  const partial = f.store.appendPerformance(f.project.id, f.input, provenance)
  assert.equal(partial.source.valid, true, 'Source integrity alone does not certify the evaluation')
  assert.equal(partial.performance_eligible, false)
  assert.equal(partial.evaluation_status, 'pending')
  f.store.recordDispatch(f.project.id, { role: 'evaluate', run_id: provenance.session_id, status: 'failed', started_at, ended_at: new Date(Date.now() + 1000).toISOString(), error: 'Synthetic request allowance exhausted' })
  const failed = f.store.listPerformance(f.project.id)[0]
  assert.equal(failed.id, partial.id)
  assert.equal(failed.value, partial.value)
  assert.equal(failed.retracted, false)
  assert.equal(failed.source.valid, true)
  assert.equal(failed.evaluation_status, 'failed')
  assert.equal(failed.performance_eligible, false)
  const state = JSON.parse(fs.readFileSync(path.join(f.store.projectsDirectory, f.project.id, 'project.json'), 'utf8'))
  assert.equal(state.performance[0].performance_eligible, undefined, 'Eligibility is derived, never rewritten into historical evidence')
  assert.equal(state.dispatches[0].status, 'failed')

  const evaluator = { ...provenance, session_id: 'completed-evaluator' }
  const primary = f.store.appendPerformance(f.project.id, { ...f.input, label: 'Validated next audit', value: 0.7 }, evaluator)
  const secondary = f.store.appendPerformance(f.project.id, { ...f.input, label: 'Validated auxiliary metric', metric: 'MAE', value: 0.6 }, evaluator)
  f.store.recordDispatch(f.project.id, { role: 'evaluate', run_id: evaluator.session_id, status: 'completed', loop_run_id: 'fixture-loop', started_at, ended_at: new Date(Date.now() + 1000).toISOString(), evaluation_contract: { metric: 'RMSE', group_id: primary.group_id } })
  const points = f.store.listPerformance(f.project.id)
  for (const id of [primary.id, secondary.id]) {
    const point = points.find(item => item.id === id)
    assert.equal(point.evaluation_status, 'completed')
    assert.equal(point.performance_eligible, true, 'A valid auxiliary metric is not mistaken for a missing primary metric')
  }
})

test('nonfinite values, implicit direction and cross-project or missing revision links never create points', t => {
  const f = fixture(t)
  for (const value of [NaN, Infinity, -Infinity, '0.8', null]) assert.throws(() => f.store.appendPerformance(f.project.id, { ...f.input, value }, agentSource), /finite number/)
  for (const direction of [undefined, 'lower', 'MINIMIZE']) assert.throws(() => f.store.appendPerformance(f.project.id, { ...f.input, direction }, agentSource), /direction/)
  for (const node_revision of [0, -1, 1.5, '1', 99]) assert.throws(() => f.store.appendPerformance(f.project.id, { ...f.input, node_revision }, agentSource), /revision/)
  const otherProject = f.store.ensureProject(f.other)
  assert.throws(() => f.store.appendPerformance(otherProject.id, f.input, agentSource), /this project/)
  assert.deepEqual(f.store.listPerformance(f.project.id), [])
  assert.deepEqual(f.store.listPerformance(otherProject.id), [])
  assert.equal(f.store.appendPerformance(f.project.id, { ...f.input, value: 0 }, agentSource).value, 0)
})

test('retries are idempotent and only audited human retraction permits correcting an existing point', t => {
  const f = fixture(t)
  const point = f.store.appendPerformance(f.project.id, f.input, agentSource)
  assert.equal(f.store.appendPerformance(f.project.id, f.input, agentSource).id, point.id)
  assert.throws(() => f.store.appendPerformance(f.project.id, { ...f.input, value: 0.9 }, agentSource), error => error.status === 409)
  assert.throws(() => f.store.retractPerformance(f.project.id, point.id, { reason: 'Wrong transcription' }, agentSource), /desktop user/)
  assert.throws(() => f.store.retractPerformance(f.project.id, point.id, { reason: '' }, human), /non-empty/)
  const retracted = f.store.retractPerformance(f.project.id, point.id, { reason: 'Wrong transcription' }, human)
  assert.equal(retracted.value, 0.8)
  assert.equal(retracted.retraction.reason, 'Wrong transcription')
  assert.equal(retracted.retraction.provenance.role, 'HUMAN')
  assert.deepEqual(f.store.listPerformance(f.project.id), [])
  assert.equal(f.store.listPerformance(f.project.id, { includeRetracted: true }).length, 1)
  assert.throws(() => f.store.retractPerformance(f.project.id, point.id, { reason: 'Replace reason' }, human), error => error.status === 409)
  const corrected = f.store.appendPerformance(f.project.id, { ...f.input, value: 0.9 }, agentSource)
  assert.equal(corrected.iteration, 2)
  assert.notEqual(corrected.id, point.id)
})

test('source status reports broken event or revision pointers without relabeling the number as verified', t => {
  const f = fixture(t)
  f.store.appendPerformance(f.project.id, f.input, agentSource)
  const eventsFile = path.join(f.store.projectsDirectory, f.project.id, 'events.jsonl')
  fs.writeFileSync(eventsFile, '')
  let point = f.store.listPerformance(f.project.id)[0]
  assert.equal(point.source.valid, false)
  assert.equal(point.source.evidenceExists, false)
  assert.deepEqual(point.source.missing_event_ids, [f.event.id])
  assert.equal(point.value, 0.8)
  const stateFile = path.join(f.store.projectsDirectory, f.project.id, 'project.json')
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8')); state.revisions = []
  fs.writeFileSync(stateFile, JSON.stringify(state))
  point = f.store.listPerformance(f.project.id)[0]
  assert.equal(point.source.revisionExists, false)
  assert.equal(point.source.hashMatches, false)
  assert.equal(point.source.node_snapshot.title, f.node.title)
})

test('project writes cannot reclaim another live writer and malformed stored numbers fail loudly', t => {
  const f = fixture(t)
  const lock = path.join(f.store.projectsDirectory, f.project.id, '.write-lock')
  fs.writeFileSync(lock, '999999')
  const original = fs.openSync
  fs.openSync = function(file, ...args) {
    const fd = original(file, ...args)
    if (file === `${lock}.recovery`) fs.writeFileSync(lock, String(process.pid))
    return fd
  }
  try { assert.throws(() => f.store.appendPerformance(f.project.id, f.input, agentSource), /busy/) }
  finally { fs.openSync = original }
  assert.equal(fs.readFileSync(lock, 'utf8'), String(process.pid))
  assert.deepEqual(f.store.listPerformance(f.project.id), [])
  fs.rmSync(lock)
  f.store.appendPerformance(f.project.id, f.input, agentSource)
  const file = path.join(f.store.projectsDirectory, f.project.id, 'project.json')
  const state = JSON.parse(fs.readFileSync(file, 'utf8')); state.performance[0].value = null
  fs.writeFileSync(file, JSON.stringify(state))
  assert.throws(() => f.store.listPerformance(f.project.id), /Invalid stored performance/)
})

test('real ToolRuntime records only for a trusted EVALUATE and rejects role, scope, human and evidence spoofing', async t => {
  const f = fixture(t)
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin({ inject: ['tools'], apply(ctx) { for (const tool of createMemoryTools({ userQuestions: {} }, { store: f.store })) ctx.tools.register(tool) } })
  t.after(() => ctx.fiber.dispose())
  const { agent, parent, detach } = await researchAgent(t, ctx, { workspace: f.workspace, id: 'performance-session' })
  const invoke = (name, args, caller = agent) => ctx.tools.execute({ name, arguments: args, callId: 'performance-call', agent: caller, signal: new AbortController().signal })
  const fake = { id: 'fake-evaluator', options: { role: 'evaluate', persona: 'You are EVALUATE.' }, session: { header: { cwd: f.workspace, origin: 'subagent', parentSession: parent.id, role: 'evaluate' }, events: [{ type: 'subagent/descriptor', data: { role: 'evaluate', persona: 'You are EVALUATE.' } }] } }
  for (const caller of [parent, fake, { ...agent }]) {
    const denied = await invoke('qsar_performance_record', f.input, caller)
    assert.equal(denied.isError, true)
    assert.match(denied.content[0].text, /Only an independently dispatched EVALUATE/)
  }
  for (const role of ['idea', 'execute', 'reproduce', 'curator']) {
    const { agent: caller } = await researchAgent(t, ctx, { workspace: f.workspace, role, id: `performance-${role}` })
    const denied = await invoke('qsar_performance_record', f.input, caller)
    assert.equal(denied.isError, true, `${role} cannot register a score`)
    assert.match(denied.content[0].text, /Only an independently dispatched EVALUATE/)
    assert.equal((await invoke('qsar_performance_list', {}, caller)).isError, false, 'Other roles retain read access')
  }
  assert.deepEqual(f.store.listPerformance(f.project.id), [], 'Denied role calls must not write any point')
  const result = await invoke('qsar_performance_record', f.input)
  assert.equal(result.isError, false, JSON.stringify(result.content))
  const point = JSON.parse(result.content[0].text)
  assert.equal(point.provenance.source, 'dsh-runtime')
  assert.equal(point.provenance.role, 'evaluate')
  assert.equal(point.provenance.session_id, agent.id)
  for (const extra of [{ projectId: f.store.ensureProject(f.other).id }, { source: 'desktop-user' }, { provenance: human }, { role: 'HUMAN' }, { iteration: 99 }]) assert.equal((await invoke('qsar_performance_record', { ...f.input, ...extra })).isError, true)
  const noEvidence = f.store.saveNode(f.project.id, { title: 'Unbacked draft', body: 'No actual result source.' })
  assert.equal((await invoke('qsar_performance_record', { ...f.input, node_id: noEvidence.id })).isError, true)
  const listed = await invoke('qsar_performance_list', {})
  assert.equal(listed.isError, false)
  assert.equal(JSON.parse(listed.content[0].text).length, 1)
  assert.equal(ctx.tools.get('qsar_performance_retract'), undefined)
  detach()
  const disposed = await invoke('qsar_performance_record', f.input)
  assert.equal(disposed.isError, true, 'A no-longer-live EVALUATE loses its recording capability')
  assert.match(disposed.content[0].text, /Only an independently dispatched EVALUATE/)
  assert.equal(f.store.listPerformance(f.project.id).length, 1)
})

test('EVALUATE artifact-only memory gets real file evidence and can record performance without guessed event IDs', async t => {
  const f = fixture(t)
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin({ inject: ['tools'], apply(ctx) { for (const tool of createMemoryTools({ userQuestions: {} }, { store: f.store })) ctx.tools.register(tool) } })
  t.after(() => ctx.fiber.dispose())
  const { agent } = await researchAgent(t, ctx, { workspace: f.workspace, id: 'artifact-evaluation-session' })
  const invoke = (name, args) => ctx.tools.execute({ name, arguments: args, callId: 'artifact-evaluation-call', agent, signal: new AbortController().signal })
  const content = 'id,y_true,y_pred\na,1,1.8\nb,2,1.2\n'
  fs.writeFileSync(path.join(f.workspace, 'predictions.csv'), content)
  const saved = await invoke('qsar_memory_save', { title: 'Synthetic predictions independently checked', finding: 'The fixture RMSE is 0.8.', artifacts: [{ path: 'predictions.csv', role: 'input' }] })
  assert.equal(saved.isError, false, JSON.stringify(saved.content))
  const node = saved.value
  assert.equal(node.source_event_ids.length, 1)
  const event = f.store.listEvents(f.project.id, { limit: 0 }).find(item => item.id === node.source_event_ids[0])
  assert.equal(event.type, 'evidence/file')
  assert.equal(event.project_id, f.project.id)
  assert.equal(event.session_id, agent.id)
  assert.equal(event.call_id, 'artifact-evaluation-call')
  assert.equal(event.role, 'evaluate')
  assert.equal(event.payload.relative_path, 'predictions.csv')
  assert.deepEqual(event.payload.artifact_roles, ['input'])
  assert.equal(event.payload.sha256, createHash('sha256').update(content).digest('hex'))
  assert.equal(event.payload.verification, 'file-fingerprint')
  assert.equal(node.artifacts[0].sha256, event.payload.sha256)
  const recorded = await invoke('qsar_performance_record', { ...base, node_id: node.id, node_revision: node.revision })
  assert.equal(recorded.isError, false, JSON.stringify(recorded.content))
  assert.deepEqual(recorded.value.source.source_event_ids, node.source_event_ids)
  assert.equal(recorded.value.source.valid, true)
  assert.equal(recorded.value.source.evidenceExists, true)
  const empty = await invoke('qsar_memory_save', { title: 'An unsupported score', finding: 'No file or completed tool result was attached.' })
  assert.equal(empty.isError, false)
  const rejected = await invoke('qsar_performance_record', { ...base, node_id: empty.value.id, node_revision: empty.value.revision })
  assert.equal(rejected.isError, true)
  assert.match(rejected.error.message, /source evidence/)
  const duplicate = await invoke('qsar_memory_save', { title: 'One actual file with both declarations', finding: 'Fixture only.', evidence: [{ type: 'file', path: 'predictions.csv' }], artifacts: [{ path: 'predictions.csv', role: 'input' }, { path: 'predictions.csv', role: 'output' }] })
  assert.equal(duplicate.isError, false)
  assert.equal(duplicate.value.source_event_ids.length, 1)
  const duplicateEvent = f.store.listEvents(f.project.id, { limit: 0 }).find(item => item.id === duplicate.value.source_event_ids[0])
  assert.deepEqual(duplicateEvent.payload.artifact_roles, ['input', 'output'])
})

test('invalid artifact batches never create file events or nodes, including nonexistent and external symlink paths', async t => {
  const f = fixture(t)
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin({ inject: ['tools'], apply(ctx) { for (const tool of createMemoryTools({ userQuestions: {} }, { store: f.store })) ctx.tools.register(tool) } })
  t.after(() => ctx.fiber.dispose())
  const { agent } = await researchAgent(t, ctx, { workspace: f.workspace, id: 'artifact-validation-session' })
  fs.writeFileSync(path.join(f.workspace, 'valid.csv'), 'measured,0.8\n')
  fs.writeFileSync(path.join(f.other, 'private.csv'), 'outside\n')
  fs.symlinkSync(f.other, path.join(f.workspace, 'outside'), process.platform === 'win32' ? 'junction' : 'dir')
  const beforeEvents = f.store.listEvents(f.project.id, { limit: 0 })
  const beforeNodes = f.store.listNodes(f.project.id)
  const candidates = [
    { path: 'missing.csv', role: 'output' },
    { path: '../other/private.csv', role: 'input' },
    { path: 'outside/private.csv', role: 'input' },
    { path: f.other, role: 'input' },
    { path: 'valid.csv', role: 'invented-role' },
  ]
  for (const invalid of candidates) {
    const result = await ctx.tools.execute({ name: 'qsar_memory_save', arguments: { title: 'Rejected file batch', finding: 'Must not be saved.', artifacts: [{ path: 'valid.csv', role: 'input' }, invalid] }, callId: 'invalid-artifact-call', agent, signal: new AbortController().signal })
    assert.equal(result.isError, true, JSON.stringify(invalid))
    assert.deepEqual(f.store.listEvents(f.project.id, { limit: 0 }), beforeEvents)
    assert.deepEqual(f.store.listNodes(f.project.id), beforeNodes)
  }
})

test('active comparison keeps every metric on its exact protocol across rounds and rejects explicit protocol changes', async t => {
  const f = fixture(t)
  const metrics = [{ name: 'RMSE', direction: 'minimize', unit: base.unit, description: 'Root mean squared error' }, { name: 'MAE', direction: 'minimize', unit: base.unit, description: 'Mean absolute error' }]
  const project = f.store.updateProject(f.project.id, { metrics, expect_revision: 0 })
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin({ inject: ['tools'], apply(ctx) { for (const tool of createMemoryTools({ userQuestions: {} }, { store: f.store })) ctx.tools.register(tool) } })
  t.after(() => ctx.fiber.dispose())
  const first = await researchAgent(t, ctx, { workspace: f.workspace, id: 'comparison-first-evaluator' })
  const invoke = (name, args, agent = first.agent) => ctx.tools.execute({ name, arguments: args, callId: 'comparison-call', agent, signal: new AbortController().signal })
  f.store.setLoop(project.id, { enabled: true, owner_session_id: first.parent.id, metric: 'RMSE', max_rounds: 4, patience: 3 })
  const loop = f.store.getProject(project.id).loop
  assert.equal((await invoke('qsar_project_read', {})).value.active_comparison, null)
  const { endpoint, evaluation, ...withoutProtocol } = { ...f.input, expect_config_revision: project.config_revision }
  const beforeBaseline = await invoke('qsar_performance_record', withoutProtocol)
  assert.equal(beforeBaseline.isError, true)
  assert.match(beforeBaseline.error.message, /no active selected comparison/)
  const firstGroups = new Map()
  for (const metric of metrics) {
    const result = await invoke('qsar_performance_record', { ...f.input, metric: metric.name, expect_config_revision: project.config_revision })
    assert.equal(result.isError, false, JSON.stringify(result.content))
    firstGroups.set(metric.name, result.value.group_id)
  }
  f.store.recordDispatch(project.id, { role: 'evaluate', run_id: first.agent.id, status: 'completed', started_at: loop.started_at, loop_run_id: loop.run_id }, { session_id: first.parent.id })
  const read = await invoke('qsar_project_read', {})
  assert.equal(read.value.active_comparison.endpoint, endpoint)
  assert.equal(read.value.active_comparison.evaluation, evaluation)
  assert.equal(read.value.active_comparison.loop_run_id, loop.run_id)
  assert.equal(read.value.active_comparison.primary_group_id, firstGroups.get('RMSE'))
  assert.deepEqual(read.value.active_comparison.groups.map(group => group.metric).sort(), ['MAE', 'RMSE'])
  const second = await researchAgent(t, ctx, { workspace: f.workspace, id: 'comparison-second-evaluator' })
  const node = f.store.saveNode(project.id, { title: 'Second independent fixture result', body: 'Synthetic test data.', source_event_ids: [f.event.id] }, agentSource)
  const next = { ...withoutProtocol, node_id: node.id, node_revision: node.revision, label: 'Refined model', value: 0.7 }
  for (const metric of metrics) {
    const result = await invoke('qsar_performance_record', { ...next, metric: metric.name }, second.agent)
    assert.equal(result.isError, false, JSON.stringify(result.content))
    assert.equal(result.value.endpoint, endpoint)
    assert.equal(result.value.evaluation, evaluation)
    assert.equal(result.value.group_id, firstGroups.get(metric.name))
    assert.equal(result.value.iteration, 2)
  }
  f.store.recordDispatch(project.id, { role: 'evaluate', run_id: second.agent.id, status: 'completed', started_at: loop.started_at, loop_run_id: loop.run_id }, { session_id: first.parent.id })
  assert.equal(f.store.loopStatus(project.id).rounds_completed, 2)
  const before = f.store.listPerformance(project.id)
  for (const changed of [{ evaluation: 'Same split, rewritten in different words' }, { endpoint: 'Different endpoint' }, { evaluation: 'Actually changed split v2' }]) {
    const rejected = await invoke('qsar_performance_record', { ...next, label: 'Changed protocol', ...changed }, second.agent)
    assert.equal(rejected.isError, true)
    assert.match(rejected.error.message, /newly confirmed comparison/)
    assert.ok(rejected.error.message.includes(JSON.stringify(evaluation)))
    assert.ok(rejected.error.message.includes(JSON.stringify(endpoint)))
  }
  assert.deepEqual(f.store.listPerformance(project.id), before, 'Mismatches cannot create points or silently merge protocols')
  // Off-loop research never inherits a retained historical group ID.
  f.store.setLoop(project.id, { enabled: false })
  assert.equal((await invoke('qsar_project_read', {})).value.active_comparison, null)
  assert.equal((await invoke('qsar_performance_record', next, second.agent)).isError, true)
  const explicitlySeparate = await invoke('qsar_performance_record', { ...next, label: 'Separate off-loop protocol', endpoint, evaluation: 'Different confirmed manual split' }, second.agent)
  assert.equal(explicitlySeparate.isError, false)
  assert.notEqual(explicitlySeparate.value.group_id, firstGroups.get('RMSE'))
  // Restarting opens a new comparison; no old best curve is selected implicitly.
  f.store.setLoop(project.id, { enabled: true, restart: true, owner_session_id: first.parent.id })
  assert.equal((await invoke('qsar_project_read', {})).value.active_comparison, null)
  assert.equal((await invoke('qsar_performance_record', next, second.agent)).isError, true)
  const changedConfig = f.store.updateProject(project.id, { metrics, expect_revision: project.config_revision })
  assert.equal((await invoke('qsar_project_read', {})).value.active_comparison, null)
  const staleRevision = await invoke('qsar_performance_record', { ...next, endpoint, evaluation }, second.agent)
  assert.equal(staleRevision.isError, true)
  assert.match(staleRevision.error.message, /configuration changed/)
  assert.equal(changedConfig.config_revision, project.config_revision + 1)
})

test('HTTP API exposes grouped points and exact historical node details; manual entry and retraction retain attribution', async t => {
  const f = fixture(t)
  const recorder = createRecorder({ store: f.store, fetchImpl: async () => { throw new Error('No model requests allowed') } })
  const handler = createDesktopHandler({ store: f.store, recorder, catalog: { items: [] } })
  const server = createServer((req, res) => { void handler(req, res) })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => { recorder.stop(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) })
  const origin = `http://127.0.0.1:${server.address().port}`
  const request = async (route, value) => {
    const response = await fetch(`${origin}/autoqsar/api/${route}`, value === undefined ? {} : { method: 'POST', headers: { Origin: origin, 'X-AutoQSAR-Request': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(value) })
    return { status: response.status, data: await response.json() }
  }
  assert.equal((await request('performance')).status, 400)
  assert.deepEqual((await request(`performance?projectId=${f.project.id}`)).data.points, [])
  const saved = await request('performance', { projectId: f.project.id, ...f.input, provenance: { role: 'MODEL' } })
  assert.equal(saved.status, 200)
  assert.equal(saved.data.result.provenance.role, 'HUMAN')
  const points = (await request(`performance?projectId=${f.project.id}`)).data
  assert.equal(points.groups.length, 1)
  assert.equal(points.groups[0].count, 1)
  f.store.reviewNode(f.project.id, f.node.id, { action: 'correct', title: 'Current v2' })
  const historical = await request(`node?projectId=${f.project.id}&id=${f.node.id}&revision=1`)
  assert.equal(historical.data.historical, true)
  assert.equal(historical.data.node.title, f.node.title)
  assert.equal(historical.data.current_revision, 2)
  for (const revision of ['0', '-1', '1.5', '1e0', '01', '9007199254740992']) assert.equal((await request(`node?projectId=${f.project.id}&id=${f.node.id}&revision=${revision}`)).status, 400)
  const retracted = await request('performance/retract', { projectId: f.project.id, id: saved.data.result.id, reason: 'Manual correction' })
  assert.equal(retracted.data.result.retracted, true)
  assert.deepEqual((await request(`performance?projectId=${f.project.id}`)).data.points, [])
  assert.equal((await request(`performance?projectId=${f.project.id}&includeRetracted=true`)).data.points.length, 1)
  const manualNode = f.store.saveNode(f.project.id, { title: 'User observation', body: 'User reports a measured score.' }, human)
  const manual = await request('performance', { projectId: f.project.id, ...f.input, node_id: manualNode.id })
  assert.equal(manual.status, 200)
  assert.equal(manual.data.result.source.valid, true)
  assert.equal(manual.data.result.source.evidenceExists, false)
  assert.equal(manual.data.result.provenance.source, 'desktop-user')
})
