import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { RequiredResearchTrace } from '../src/autoqsar/research-trace.js'
import { captureSessionEvent } from '../src/autoqsar/capture-plugin.js'
import { ResearchStore, getResearchStore } from '../src/autoqsar/research-store.js'
import { getRecorder } from '../src/autoqsar/recorder.js'
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { runAutoqsar } from './helpers/required-recorder.mjs'

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'qsar-required-trace-'))
  const cwd = path.join(home, 'project'); fs.mkdirSync(cwd)
  const store = new ResearchStore({ home }), project = store.ensureProject(cwd)
  const failures = []
  const trace = new RequiredResearchTrace({ store, capture: captureSessionEvent, onFailure: state => failures.push(state.session.id) })
  const session = (id, workspace = cwd, parentSession) => ({ id, header: { cwd: workspace, ...(parentSession ? { parentSession } : {}) }, events: [] })
  const add = (session, type, text) => {
    const event = { seq: session.events.length, type, data: { content: [{ type: 'text', text }] } }
    session.events.push(event)
    return event
  }
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  return { home, cwd, store, project, trace, failures, session, add }
}

test('source capture replays native history once while required Recorder awaits configuration', t => {
  const f = fixture(t), main = f.session('main'), child = f.session('child', f.cwd, 'main')
  f.add(main, 'user/message', 'User research goal')
  f.add(main, 'turn/start', 'Started')
  f.add(child, 'assistant/message', 'A specialist returned evidence')
  f.trace.check({ session: main })
  f.trace.check({ session: child })
  f.trace.check({ session: main })
  assert.equal(getRecorder({ store: f.store }).getSettings().required, true)
  assert.equal(getRecorder({ store: f.store }).readiness().configured, false)
  const events = f.store.listEvents(f.project.id, { limit: 0 })
  assert.deepEqual(events.map(event => event.id), ['dsh:main:0', 'dsh:main:1', 'dsh:child:0'])
  assert.equal(events.at(-1).payload.parent_session, 'main')
  assert.deepEqual(f.trace.status(f.project.id), { required: true, enabled: true, state: 'ready', pendingEvents: 0 })
  assert.throws(() => f.trace.check({ session: { id: 'no-project', header: {} } }), /selected research project/)
})

test('a child capture failure blocks its whole project, preserves pending events and replays them after repair', t => {
  const f = fixture(t), main = f.session('main'), child = f.session('child', f.cwd, 'main')
  f.trace.check({ session: main })
  let broken = true
  const append = f.store.appendEvent.bind(f.store)
  f.store.appendEvent = (id, input) => {
    if (broken && input.session_id === 'child') throw new Error('Injected storage failure with private diagnostic')
    return append(id, input)
  }
  assert.throws(() => f.trace.observe(child, f.add(child, 'tool/result', 'Actual tool result')), /Research Trace is required/)
  f.trace.observe(child, f.add(child, 'turn/end', 'Cancelled after capture failure'))
  f.trace.release(child)
  assert.equal(f.trace.status(f.project.id).state, 'blocked')
  assert.throws(() => f.trace.check({ session: main }), /Research Trace is required/)
  const otherCwd = path.join(f.home, 'other'); fs.mkdirSync(otherCwd)
  assert.doesNotThrow(() => f.trace.check({ session: f.session('other', otherCwd) }))
  broken = false
  f.trace.check({ session: main })
  f.trace.check({ session: child })
  assert.deepEqual(f.store.listEvents(f.project.id, { limit: 0 }).map(event => event.id), ['dsh:child:0', 'dsh:child:1'])
  assert.equal(f.trace.status(f.project.id).state, 'ready')
  assert.equal(f.trace.status(f.project.id).pendingEvents, 0)
  assert.equal(f.store.getProject(f.project.id).loop.halt_reason, 'storage_unavailable')
  assert.ok(f.failures.includes('child'))
  f.trace.release(child)
  assert.equal(f.trace.sessions.has(child.id), false, 'disposed healthy sessions do not retain complete logs')
})

test('the preflight rejects a damaged or unwritable journal without fabricating a checkpoint observation', t => {
  const f = fixture(t), main = f.session('main')
  f.trace.check({ session: main })
  const journal = path.join(f.store.projectsDirectory, f.project.id, 'events.jsonl')
  fs.writeFileSync(journal, 'broken JSON\n')
  assert.throws(() => f.trace.check({ session: main }), /Research Trace is required/)
  assert.equal(fs.readFileSync(journal, 'utf8'), 'broken JSON\n')
  fs.writeFileSync(journal, '')
  fs.rmSync(journal); fs.mkdirSync(journal)
  assert.throws(() => f.trace.check({ session: main }), /Research Trace is required/)
  fs.rmdirSync(journal)
  assert.doesNotThrow(() => f.trace.check({ session: main }))
  assert.deepEqual(f.store.listEvents(f.project.id), [])
})

test('even a transient failure blocks the current turn; a new turn can repair the retained queue', t => {
  const f = fixture(t), main = f.session('main'), agent = { session: main, status: 'running' }
  f.trace.observe(main, f.add(main, 'turn/start', 'First turn'))
  const append = f.store.appendEvent.bind(f.store)
  f.store.appendEvent = () => { throw new Error('One failed write') }
  assert.throws(() => f.trace.observe(main, f.add(main, 'assistant/message', 'Uncaptured response')), /Research Trace is required/)
  f.store.appendEvent = append
  assert.throws(() => f.trace.check(agent), /Research Trace is required/)
  f.trace.observe(main, f.add(main, 'turn/end', 'Stopped'))
  f.trace.observe(main, f.add(main, 'turn/start', 'Explicit new request'))
  assert.doesNotThrow(() => f.trace.check(agent))
  assert.equal(f.store.listEvents(f.project.id).length, 4)
})

test('reopening a failed session preserves its backlog, and changed workspace identity cannot move evidence', t => {
  const f = fixture(t), main = f.session('main')
  const append = f.store.appendEvent.bind(f.store)
  f.store.appendEvent = () => { throw new Error('One failed write') }
  assert.throws(() => f.trace.observe(main, f.add(main, 'user/message', 'Saved native input')), /Research Trace is required/)
  f.trace.release(main)
  f.store.appendEvent = append
  const reopened = { ...main, header: { ...main.header }, events: [...main.events] }
  f.trace.check({ session: reopened })
  assert.deepEqual(f.store.listEvents(f.project.id).map(event => event.id), ['dsh:main:0'])
  const other = path.join(f.home, 'other'); fs.mkdirSync(other)
  const otherProject = f.store.ensureProject(other)
  reopened.header.cwd = other
  assert.throws(() => f.trace.check({ session: reopened }), /Research Trace is required/)
  assert.deepEqual(f.store.listEvents(otherProject.id), [])
})

test('real runtime refuses model requests and tool effects without trace storage, including recovery mode', { timeout: 45_000 }, async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'qsar-trace-runtime-')), cwd = path.join(home, 'project')
  fs.mkdirSync(cwd)
  const envKeys = ['DSH_HOME', 'AUTOQSAR_HOME', 'AUTOQSAR_DESKTOP_PLUGIN', 'AUTOQSAR_CAPTURE_PLUGIN', 'DSH_TELEMETRY_DISABLED', 'AUTOQSAR_SAFE_MODE']
  const previous = new Map(envKeys.map(key => [key, process.env[key]]))
  process.env.AUTOQSAR_SAFE_MODE = '1'
  let runtime, handle
  t.after(async () => {
    try { await handle?.dispose(); await runtime?.shutdown.shutdown(0) }
    finally {
      for (const [key, value] of previous) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
      fs.rmSync(home, { recursive: true, force: true })
    }
  })
  const store = getResearchStore({ home }), project = store.ensureProject(cwd)
  runtime = await runAutoqsar({ home })
  const { ctx } = runtime, trace = ctx.get('autoqsarTrace')
  assert.equal(runtime.safeMode, true)
  assert.equal(trace.required, true, 'extension recovery cannot disable core tracing')
  let requests = 0, effects = 0, toolMode = false
  const provider = 'required-trace-local-fixture'
  class LocalAdapter extends LlmAdapter {
    async *stream(options) {
      if (!options.purpose) requests++
      const block = !options.purpose && toolMode
        ? { type: 'tool-call', id: 'trace-effect-call', name: 'trace_fixture_effect', arguments: '{}' }
        : { type: 'text', text: 'Local fixture response' }
      yield { type: 'block-start', index: 0, blockType: block.type }
      yield { type: 'block-end', index: 0, block }
      yield { type: 'finish', reason: { kind: block.type === 'text' ? 'stop' : 'tool-calls' } }
    }
  }
  await ctx.plugin({ inject: ['llm', 'tools'], apply(ctx) {
    ctx.llm.registerAdapter([provider], new LocalAdapter())
    ctx.tools.register(defineTool({ name: 'trace_fixture_effect', description: 'Local test side effect', parameters: {},
      output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      execute() { effects++; return { done: true } },
    }))
  } })
  handle = await ctx.agents.create({ sessionId: 'trace-runtime-main', meta: { cwd, agentPreset: 'autoqsar-evo' }, agentOptions: { provider, model: 'local-fixture' }, setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'autoqsar-evo').then(() => undefined) })
  const send = async text => { handle.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })); await handle.agent.whenIdle() }
  await send('A local fixture request')
  await getRecorder({ store }).checkpoint(project.id, { force: true })
  assert.equal(requests, 1)
  assert.ok(store.listEvents(project.id).some(event => event.type === 'assistant/message'))
  assert.equal(getRecorder({ store }).getSettings().required, true)
  const writable = store.assertTraceWritable.bind(store)
  store.assertTraceWritable = () => { throw new Error('Injected disk write failure') }
  await send('A request which must not reach a model')
  assert.equal(requests, 1)
  assert.equal(trace.status(project.id).state, 'blocked')
  const origin = `http://127.0.0.1:${ctx.webServer.port}`
  const snapshot = await (await fetch(`${origin}/autoqsar/api/state?projectId=${project.id}`)).json()
  assert.equal(snapshot.trace.required, true)
  assert.equal(snapshot.trace.state, 'blocked')
  const readSnapshot = store.snapshot.bind(store)
  store.snapshot = () => { throw new Error('Injected snapshot storage failure') }
  const failedSnapshot = await fetch(`${origin}/autoqsar/api/state?projectId=${project.id}`)
  assert.equal(failedSnapshot.ok, false)
  assert.equal((await failedSnapshot.json()).trace.state, 'blocked', 'even a failed state read carries the required-trace alert')
  store.snapshot = readSnapshot
  store.assertTraceWritable = writable
  getRecorder({ store }).retry()
  await send('Storage was repaired; continue this explicit request')
  assert.equal(requests, 2)
  assert.equal(trace.status(project.id).state, 'ready')
  const append = store.appendEvent.bind(store)
  let failedOnce = false
  store.appendEvent = (id, input) => {
    if (!failedOnce && input.type === 'assistant/message' && input.payload?.data?.message?.content?.some(part => part.name === 'trace_fixture_effect')) { failedOnce = true; throw new Error('Tool intent cannot be saved') }
    return append(id, input)
  }
  toolMode = true
  await send('A tool call whose intent cannot be saved')
  assert.equal(effects, 0, 'a model-generated call cannot execute without trace capture')
  assert.equal(requests, 3, 'capture failure must not trigger further model calls')
  assert.equal(trace.status(project.id).state, 'blocked')
  store.appendEvent = append
})
