import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { ResearchStore } from '../src/autoqsar/research-store.js'
import { createRecorder } from '../src/autoqsar/recorder.js'
import { apply as applyCapture } from '../src/autoqsar/capture-plugin.js'
import { getRecorder } from '../src/autoqsar/recorder.js'

// Paper, "Research-trace Memory Workflow": at each turn's end the system checks accumulated material and
// waiting time and batches when criteria are met, seals the remainder when the session ends, and a separate
// model session per batch combines new activity with retrieved memory and pending human corrections.
function fixture(t, respond = () => ({ status: 'skip', records: [] })) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-recorder-flow-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const workspace = path.join(root, 'workspace'); fs.mkdirSync(workspace)
  const store = new ResearchStore({ home: path.join(root, 'dsh') })
  const project = store.ensureProject(workspace)
  const requests = []
  const fetchImpl = async (_url, options) => {
    const body = JSON.parse(options.body)
    const packet = JSON.parse(body.messages[1].content)
    requests.push({ body, packet })
    return { ok: true, text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(await respond(packet)) } }] }) }
  }
  const recorder = createRecorder({ store, fetchImpl })
  t.after(() => recorder.stop())
  recorder.configure({ enabled: true, baseUrl: 'https://recorder.example/v1', model: 'test-recorder', apiKey: 'unit-test-secret', batchMinEvents: 3 })
  let sequence = 0
  const events = count => Array.from({ length: count }, () => store.appendEvent(project.id, { type: 'tool/result', summary: `Observed evidence ${++sequence}.`, session_id: 'main', payload: { source_event_id: `dsh:main:${sequence}` } }))
  return { root, workspace, store, project, recorder, requests, events, fetchImpl }
}

test('a turn end batches only once the event count is reached; the remainder waits for the session to end', async t => {
  const f = fixture(t)
  f.events(2)
  await f.recorder.notifyTurnEnd(f.project.id)
  assert.equal(f.requests.length, 0, 'Two events are below the three-event threshold and younger than the waiting time')
  f.events(1)
  await f.recorder.notifyTurnEnd(f.project.id)
  assert.equal(f.requests.length, 1, 'The third event meets the threshold at the next turn end')
  assert.equal(f.requests[0].packet.events.length, 3)
  f.events(1)
  await f.recorder.notifyTurnEnd(f.project.id)
  assert.equal(f.requests.length, 1, 'One leftover event stays below the threshold')
  await f.recorder.sealSession(f.project.id)
  assert.equal(f.requests.length, 2, 'Ending the session seals the remainder')
  assert.equal(f.requests[1].packet.events.length, 1)
})

test('the waiting time alone also triggers a batch at a turn end', async t => {
  const f = fixture(t)
  f.recorder.configure({ intervalMinutes: 1 })
  const [event] = f.events(1)
  const file = path.join(f.store.projectsDirectory, f.project.id, 'events.jsonl')
  fs.writeFileSync(file, `${JSON.stringify({ ...event, created_at: new Date(Date.now() - 2 * 60_000).toISOString() })}\n`)
  await f.recorder.notifyTurnEnd(f.project.id)
  assert.equal(f.requests.length, 1)
})

test('a seal survives a restart so a session that ended while the app was closing is still sealed', async t => {
  const f = fixture(t)
  f.events(1)
  f.recorder.sealSession(f.project.id, { run: false })
  assert.equal(f.requests.length, 0)
  const restarted = createRecorder({ store: new ResearchStore({ home: f.store.home }), fetchImpl: f.fetchImpl })
  t.after(() => restarted.stop())
  await restarted.run()
  assert.equal(f.requests.length, 1)
  assert.equal(restarted.status().batches[0].status, 'done')
  // Once sealed and batched the flag is gone: further events are back under the thresholds.
  f.events(1)
  await restarted.run()
  assert.equal(f.requests.length, 1)
})

test('Recorder cannot be disabled and sealing still organizes below-threshold activity', async t => {
  const f = fixture(t)
  assert.throws(() => f.recorder.configure({ enabled: false }), /Recorder is required/)
  f.events(1)
  await f.recorder.sealSession(f.project.id)
  assert.equal(f.requests.length, 1)
})

test('each batch is its own tool-less model session whose transcript is stored and linked from its nodes', async t => {
  const f = fixture(t, packet => ({ status: 'records', records: [{ title: 'Session finding', body: 'Observed in this batch.', source_event_ids: [packet.events[0].id] }] }))
  f.events(3)
  await f.recorder.run()
  const [batch] = f.recorder.status().batches
  assert.match(batch.session_id, /^rec_[a-f0-9]{32}$/)
  assert.equal(f.requests[0].body.tools, undefined, 'The Recorder session offers no tools')
  assert.deepEqual(f.requests[0].body.messages.map(message => message.role), ['system', 'user'], 'A fresh context: the system prompt and this batch only')
  assert.match(f.requests[0].body.messages[0].content, /Preserve the body's evidence status in the title: label plans, requests, attempts and failures as such/, 'The actual Recorder request must carry the title evidence-state rule')
  assert.match(f.requests[0].body.messages[0].content, /never turn an unobserved outcome into a completion claim in the title/)
  const session = f.recorder.readSession(batch.session_id)
  assert.equal(session.status, 'done')
  assert.equal(session.context.inherits_chat_context, false)
  assert.deepEqual(session.context.tools, [])
  assert.equal(session.request.event_ids.length, 3)
  assert.match(session.request.system_prompt, /independent research-memory Recorder/)
  assert.equal(session.plan.records.length, 1)
  assert.equal(session.records_written, 1)
  const node = f.store.listNodes(f.project.id)[0]
  assert.equal(node.provenance.session_id, batch.session_id)
  assert.equal(node.provenance.role, 'RECORDER')
  assert.throws(() => f.recorder.readSession('../../state'), /invalid/)
  assert.throws(() => f.recorder.readSession(`rec_${'0'.repeat(32)}`), /not found/)
  assert.doesNotMatch(JSON.stringify(session), /unit-test-secret/)
})

test('a failed request is still recorded in the batch session transcript without leaking secrets', async t => {
  const f = fixture(t, () => ({ status: 'records', records: [{ title: 'Bad', body: 'x', source_event_ids: ['invented'] }] }))
  f.events(3)
  await f.recorder.run()
  const [batch] = f.recorder.status().batches
  const session = f.recorder.readSession(batch.session_id)
  assert.equal(session.status, 'failed')
  assert.match(session.error, /source/)
  assert.ok(session.completion.includes('invented'))
})

test('existing memory is retrieved by relevance to the batch instead of by recency alone', async t => {
  const f = fixture(t)
  const relevant = f.store.saveNode(f.project.id, { title: 'Scaffold split leakage check', body: 'The scaffold split must be audited for leakage before comparing ensembles.' })
  for (let index = 0; index < 40; index++) f.store.saveNode(f.project.id, { title: `Unrelated note ${index}`, body: 'Weather and lunch menu.' })
  f.store.appendEvent(f.project.id, { type: 'assistant/message', summary: 'We audited the scaffold split for leakage again.', session_id: 'main', payload: { source_event_id: 'dsh:main:900000' } })
  f.events(2)
  await f.recorder.run()
  const ids = f.requests[0].packet.memory.map(node => node.id)
  assert.ok(ids.includes(relevant.id), 'The oldest node is retrieved because the batch is about its topic')
  assert.equal(ids.length, 6)
})

test('human corrections made since the last completed batch are listed once, then stop being pending', async t => {
  const f = fixture(t)
  const node = f.store.saveNode(f.project.id, { title: 'Claim', body: 'Initial claim.' })
  f.events(3)
  await f.recorder.run()
  assert.deepEqual(f.requests[0].packet.pending_human_corrections, [], 'Nothing has been corrected yet')
  f.store.reviewNode(f.project.id, node.id, { action: 'correct', body: 'Corrected claim.', note: 'Scope was too broad.', expect_revision: 1 })
  f.events(3)
  await f.recorder.run()
  assert.deepEqual(f.requests[1].packet.pending_human_corrections.map(item => [item.id, item.human_note]), [[node.id, 'Scope was too broad.']])
  f.events(3)
  await f.recorder.run()
  assert.deepEqual(f.requests[2].packet.pending_human_corrections, [], 'The Recorder has now seen the correction')
  assert.match(f.requests[1].body.messages[0].content, /pending_human_corrections/)
})

test('the capture plugin seals a project when its root session is disposed, but not when a child ends', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-capture-seal-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = path.join(root, 'dsh')
  t.after(() => { if (previous === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previous; fs.rmSync(root, { recursive: true, force: true }) })
  const workspace = path.join(root, 'workspace'); fs.mkdirSync(workspace)
  const recorder = getRecorder()
  recorder.stop = () => {}
  const sealed = [], turnEnds = []
  recorder.sealSession = (projectId, options) => { sealed.push([projectId, options]); return Promise.resolve() }
  recorder.notifyTurnEnd = projectId => { turnEnds.push(projectId); return Promise.resolve() }
  const handlers = new Map()
  const ctx = {
    on(name, handler) { handlers.set(name, handler); return () => handlers.delete(name) },
    provide(name, service) { this[name] = service },
    root: { on() { return () => {} } },
    tools: { guard() { return () => {} } },
    agents: { get() {} },
    logger: { warn() {}, error() {} },
  }
  applyCapture(ctx)
  assert.equal(ctx.autoqsarTrace.required, true)
  const rootSession = { id: 'root-session', header: { cwd: workspace } }
  const childSession = { id: 'child-session', header: { cwd: workspace, parentSession: 'root-session' } }
  handlers.get('session/event')(rootSession, { seq: 1, type: 'turn/end', data: {} })
  handlers.get('session/event')(childSession, { seq: 1, type: 'turn/end', data: {} })
  assert.equal(turnEnds.length, 2, 'Every turn end re-checks the thresholds')
  handlers.get('session/disposed')(childSession)
  assert.equal(sealed.length, 0, 'A specialist ending is not the end of the research session')
  handlers.get('session/disposed')(rootSession)
  assert.equal(sealed.length, 1)
  assert.equal(sealed[0][0], turnEnds[0])
  handlers.get('session/disposed')(rootSession)
  assert.equal(sealed.length, 1, 'A session is sealed once')
  // Application exit remembers the sessions that were still open, without starting a request.
  handlers.get('session/event')({ id: 'open-session', header: { cwd: workspace } }, { seq: 1, type: 'user/message', data: {} })
  handlers.get('dispose')()
  assert.deepEqual(sealed.at(-1)[1], { run: false })
})

test('a correction made while a batch is still in flight is delivered with the next batch', async t => {
  let release, entered
  const gate = new Promise(resolve => { release = resolve })
  const reached = new Promise(resolve => { entered = resolve })
  const f = fixture(t, async () => { if (f.requests.length === 1) { entered(); await gate } return { status: 'skip', records: [] } })
  const node = f.store.saveNode(f.project.id, { title: 'Claim', body: 'Initial claim.' })
  f.events(3)
  const first = f.recorder.run()
  await reached
  f.store.reviewNode(f.project.id, node.id, { action: 'correct', body: 'Corrected during the request.', expect_revision: 1 })
  release()
  await first
  f.events(3)
  await f.recorder.run()
  assert.deepEqual(f.requests[1].packet.pending_human_corrections.map(item => item.id), [node.id], 'The first packet was frozen before the correction, so the second must carry it')
})

test('a missing transcript blocks the required Recorder before spending a model request and can be retried', async t => {
  const f = fixture(t, packet => ({ status: 'records', records: [{ title: 'Kept anyway', body: 'Observed.', source_event_ids: [packet.events[0].id] }] }))
  fs.mkdirSync(path.dirname(f.recorder.sessionsDirectory), { recursive: true })
  fs.writeFileSync(f.recorder.sessionsDirectory, 'a file where the transcript directory should be')
  f.events(3)
  await f.recorder.run()
  assert.equal(f.recorder.status().batches[0].status, 'failed')
  assert.equal(f.requests.length, 0)
  assert.equal(f.recorder.readiness(f.project.id).state, 'blocked')
  fs.rmSync(f.recorder.sessionsDirectory)
  f.recorder.retry()
  await f.recorder.run()
  assert.equal(f.recorder.status().batches[0].status, 'done')
  assert.equal(f.store.listNodes(f.project.id).length, 1)
  assert.equal(f.requests.length, 1)
})

test('accepted paid output survives a later transcript failure and retry never calls the model twice', async t => {
  const f = fixture(t, packet => ({ status: 'records', records: [{ title: 'Stored once', body: 'Observed.', source_event_ids: [packet.events[0].id] }] }))
  f.events(3)
  const write = f.recorder._writeSessionFile.bind(f.recorder)
  f.recorder._writeSessionFile = (file, batch, extra) => { if (extra.status === 'planned') throw new Error('Transcript disk failure after paid output'); return write(file, batch, extra) }
  await f.recorder.run()
  assert.equal(f.requests.length, 1)
  assert.equal(f.recorder.readiness(f.project.id).state, 'blocked')
  assert.equal(f.recorder.status().batches[0].status, 'failed')
  f.recorder._writeSessionFile = write
  f.recorder.retry()
  await f.recorder.run()
  assert.equal(f.requests.length, 1)
  assert.equal(f.store.listNodes(f.project.id).length, 1)
  const batch = f.recorder.status().batches[0]
  assert.equal(f.recorder.readSession(batch.session_id).status, 'done')
})

test('a turn end that finds nothing to batch does not rewrite the Recorder state', async t => {
  const f = fixture(t)
  f.events(1)
  await f.recorder.run({ force: true })
  const content = fs.readFileSync(f.recorder.stateFile, 'utf8')
  const before = fs.statSync(f.recorder.stateFile).mtimeMs
  await new Promise(resolve => setTimeout(resolve, 25))
  for (let turn = 0; turn < 3; turn++) await f.recorder.notifyTurnEnd(f.project.id)
  assert.equal(fs.readFileSync(f.recorder.stateFile, 'utf8'), content)
  assert.equal(fs.statSync(f.recorder.stateFile).mtimeMs, before)
  assert.equal(f.requests.length, 1)
})
