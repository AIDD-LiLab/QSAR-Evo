import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { runAutoqsar } from '../config/autoqsar-runtime.mjs'
import { ResearchStore, getResearchStore } from '../src/autoqsar/research-store.js'
import { createRecorder, getRecorder } from '../src/autoqsar/recorder.js'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const skip = () => ({ ok: true, text: async () => JSON.stringify({ choices: [{ message: { content: '{"status":"skip","records":[]}' } }] }) })
async function until(predicate) {
  const deadline = Date.now() + 10_000
  while (!predicate()) { if (Date.now() > deadline) throw new Error('Required Recorder fixture timed out'); await sleep(5) }
}
function fixture(t, fetchImpl = async () => skip()) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'qsar-required-recorder-'))
  const workspace = path.join(home, 'project'); fs.mkdirSync(workspace)
  const store = new ResearchStore({ home }), project = store.ensureProject(workspace)
  const recorder = createRecorder({ store, fetchImpl })
  recorder.configure({ baseUrl: 'http://fixture.invalid/v1', model: 'memory-fixture', authMode: 'none' })
  t.after(() => { recorder.stop(); fs.rmSync(home, { recursive: true, force: true }) })
  return { home, store, project, recorder }
}

test('legacy disabled settings cannot disable Recorder, and no-auth must be chosen explicitly', async t => {
  let calls = 0
  const f = fixture(t, async (_url, options) => { calls++; assert.equal(options.headers.Authorization, undefined); return skip() })
  fs.writeFileSync(f.recorder.settingsFile, JSON.stringify({ enabled: false, baseUrl: 'http://fixture.invalid/v1', model: 'memory-fixture' }))
  assert.equal(f.recorder.getSettings().enabled, true)
  assert.equal(f.recorder.getSettings().required, true)
  assert.equal(f.recorder.readiness(f.project.id).configured, false, 'Missing credentials are not an implicit no-auth connection')
  await assert.rejects(f.recorder.checkpoint(f.project.id), error => error.code === 'RECORDER_REQUIRED')
  assert.equal(calls, 0)
  f.recorder.configure({ authMode: 'none' })
  f.store.appendEvent(f.project.id, { type: 'tool/result', summary: 'An observed local result.' })
  await f.recorder.checkpoint(f.project.id, { force: true })
  assert.equal(calls, 1)
  assert.equal(f.recorder.readiness(f.project.id).state, 'ready')
  f.recorder.configure({ authMode: 'api-key', apiKey: 'fixture-only-key' })
  f.recorder.configure({ clearApiKey: true })
  assert.throws(() => f.recorder.assertReady(f.project.id), error => error.code === 'RECORDER_REQUIRED')
})

test('a crashed request needs explicit retry; a saved plan resumes without issuing that request again', async t => {
  let calls = 0
  const f = fixture(t, async () => { calls++; return skip() })
  f.store.appendEvent(f.project.id, { type: 'tool/result', summary: 'Retained source.' })
  await f.recorder.checkpoint(f.project.id, { force: true })
  const saved = JSON.parse(fs.readFileSync(f.recorder.stateFile, 'utf8'))
  const interrupted = structuredClone(saved)
  interrupted.batches[0].status = 'processing'; delete interrupted.batches[0].plan
  fs.writeFileSync(f.recorder.stateFile, JSON.stringify(interrupted))
  const restarted = createRecorder({ store: f.store, fetchImpl: async () => { calls++; return skip() } })
  assert.equal(restarted.readiness(f.project.id).state, 'blocked')
  await restarted.run({ force: true, projectId: f.project.id })
  assert.equal(calls, 1, 'The scheduler cannot reissue an interrupted paid request')
  assert.equal(restarted.status().batches[0].retry_required, true)
  restarted.retry({ projectId: f.project.id })
  await restarted.checkpoint(f.project.id, { force: true })
  assert.equal(calls, 2)
  saved.batches[0].status = 'processing'
  saved.batches[0].attempts = 4
  fs.writeFileSync(f.recorder.stateFile, JSON.stringify(saved))
  const withPlan = createRecorder({ store: f.store, fetchImpl: async () => { throw new Error('Paid output must be reused') } })
  await withPlan.checkpoint(f.project.id, { force: true })
  assert.equal(withPlan.status().batches[0].status, 'done')
})

test('a root-turn checkpoint drains bounded packets and serializes independent projects without losing activity', async t => {
  const packets = []
  const f = fixture(t, async (_url, options) => { packets.push(JSON.parse(JSON.parse(options.body).messages[1].content)); await sleep(5); return skip() })
  const otherWorkspace = path.join(f.home, 'other'); fs.mkdirSync(otherWorkspace)
  const other = f.store.ensureProject(otherWorkspace)
  const ids = []
  for (let i = 0; i < 130; i++) ids.push(f.store.appendEvent(f.project.id, { type: 'tool/result', summary: `Observed ${i}: ${'x'.repeat(500)}` }).id)
  const otherId = f.store.appendEvent(other.id, { type: 'tool/result', summary: 'Independent project evidence' }).id
  await Promise.all([f.recorder.checkpoint(f.project.id), f.recorder.notifyTurnEnd(f.project.id, { force: true }), f.recorder.checkpoint(other.id, { force: true })])
  assert.deepEqual(packets.filter(packet => packet.project.id === f.project.id).flatMap(packet => packet.events.map(event => event.id)), ids)
  assert.deepEqual(packets.filter(packet => packet.project.id === other.id).flatMap(packet => packet.events.map(event => event.id)), [otherId])
  assert.ok(f.recorder.status().batches.every(batch => batch.status === 'done'))
})

test('stopping an in-flight Recorder also cancels queued project requests without spending another call', async t => {
  let release, calls = 0
  const f = fixture(t, async () => { calls++; await new Promise(resolve => { release = resolve }); return skip() })
  const otherWorkspace = path.join(f.home, 'other'); fs.mkdirSync(otherWorkspace)
  const other = f.store.ensureProject(otherWorkspace)
  for (const project of [f.project, other]) f.store.appendEvent(project.id, { type: 'tool/result', summary: 'Pending local evidence' })
  const first = f.recorder.checkpoint(f.project.id, { force: true })
  await until(() => Boolean(release))
  const second = f.recorder.checkpoint(other.id, { force: true })
  const completed = Promise.allSettled([first, second])
  f.recorder.stop(); release()
  assert.ok((await completed).every(result => result.status === 'rejected'))
  assert.equal(calls, 1)
  assert.equal(f.store.listEvents(other.id).length, 1, 'The queued project retains its unprocessed source')
})

test('real ORCHESTRATOR and specialist loops require Recorder, wait for its memory, and pause on failure in both research modes', { timeout: 60_000 }, async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'qsar-mandatory-memory-runtime-'))
  const envKeys = ['DSH_HOME', 'AUTOQSAR_HOME', 'AUTOQSAR_DESKTOP_PLUGIN', 'AUTOQSAR_CAPTURE_PLUGIN', 'DSH_TELEMETRY_DISABLED', 'AUTOQSAR_SAFE_MODE']
  const previous = new Map(envKeys.map(key => [key, process.env[key]])), originalFetch = globalThis.fetch
  process.env.AUTOQSAR_SAFE_MODE = '1'
  globalThis.fetch = async () => { throw new Error('External model access is forbidden in this fixture') }
  const handles = [], modelRequests = [], packets = []
  const store = getResearchStore({ home })
  const projects = ['expert', 'guided'].map(mode => {
    const workspace = path.join(home, mode); fs.mkdirSync(workspace)
    return store.createProject({ name: mode, workspace, metrics: [{ name: 'Error', direction: 'minimize' }], research: { mode } })
  })
  let runtime, releaseRecorder, holdRecorder = true, failRecorder = false, wroteMemory = false, mode = 'multi', effects = 0
  const recorder = getRecorder({ store, fetchImpl: async (_url, options) => {
    assert.equal(options.headers.Authorization, undefined)
    const request = JSON.parse(options.body), packet = JSON.parse(request.messages[1].content)
    assert.equal(request.model, 'independent-memory-fixture'); assert.equal(request.tools, undefined)
    packets.push(packet)
    if (holdRecorder) await new Promise(resolve => { releaseRecorder = resolve })
    if (failRecorder && packet.project.id === projects[0].id) return { ok: false, status: 503 }
    const source = packet.events.find(event => event.type === 'assistant/message' && event.summary.includes('CHILD_FINAL'))
    const plan = source && !wroteMemory ? { status: 'records', records: [{ title: 'A local specialist completed the fixture', finding: 'NEW_RECORDER_MEMORY: the local specialist returned CHILD_FINAL.', source_event_ids: [source.id] }] } : { status: 'skip', records: [] }
    if (plan.records.length) wroteMemory = true
    return { ok: true, text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(plan) } }] }) }
  } })
  t.after(async () => {
    holdRecorder = false; releaseRecorder?.()
    try {
      for (const handle of handles.reverse()) await handle.dispose()
      await recorder.running?.catch(() => {})
      await runtime?.shutdown.shutdown(0)
      await recorder.running?.catch(() => {})
    } finally {
      globalThis.fetch = originalFetch
      for (const [key, value] of previous) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
      fs.rmSync(home, { recursive: true, force: true })
    }
  })
  runtime = await runAutoqsar({ home })
  const { ctx } = runtime
  assert.equal(runtime.safeMode, true)
  assert.equal(ctx.get('autoqsarRecorder').required, true, 'Recovery mode retains mandatory Recorder')
  const provider = 'mandatory-recorder-runtime-fixture', steps = new Map()
  class Scripted extends LlmAdapter {
    async *stream(options) {
      const agent = ctx.agents.get(options.sessionId)
      let action = 'Local fixture title'
      if (!options.purpose) {
        modelRequests.push({ session: agent.session, options })
        const step = steps.get(agent.id) ?? 0; steps.set(agent.id, step + 1)
        action = mode === 'multi' ? (agent.session.header.parentSession
          ? step === 0 ? ['qsar_project_read', {}] : 'CHILD_FINAL'
          : step === 0 ? ['qsar_idea', { description: 'Local fixture', prompt: 'Read the project then return CHILD_FINAL. No experiments.' }] : 'MAIN_FINAL') : 'SIMPLE_FINAL'
      }
      const block = typeof action === 'string' ? { type: 'text', text: action } : { type: 'tool-call', id: `call-${modelRequests.length}`, name: action[0], arguments: JSON.stringify(action[1]) }
      yield { type: 'block-start', index: 0, blockType: block.type }
      yield { type: 'block-end', index: 0, block }
      yield { type: 'finish', reason: { kind: block.type === 'text' ? 'stop' : 'tool-calls' } }
    }
  }
  await ctx.plugin({ inject: ['llm', 'tools'], apply(ctx) {
    ctx.llm.registerAdapter([provider], new Scripted())
    ctx.tools.register(defineTool({ name: 'recorder_fixture_effect', description: 'Local test side effect', parameters: {}, output: { schema: { type: 'json' }, render: () => [] }, execute() { effects++; return {} } }))
  } })
  for (const project of projects) handles.push(await ctx.agents.create({ sessionId: `recorder-main-${project.name}`, meta: { cwd: project.workspace, agentPreset: 'autoqsar-evo' }, agentOptions: { provider, model: 'script' }, setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'autoqsar-evo').then(() => undefined) }))
  const send = async (index, text) => { handles[index].agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })); await handles[index].agent.whenIdle() }
  for (const index of [0, 1]) await send(index, 'Cannot start before Recorder is configured')
  assert.equal(modelRequests.length, 0)
  await ctx.tools.execute({ name: 'recorder_fixture_effect', callId: 'blocked-effect', agent: handles[0].agent, signal: new AbortController().signal, arguments: {} })
  assert.equal(effects, 0, 'The tool guard cannot bypass missing required Recorder')
  recorder.configure({ baseUrl: 'http://fixture.invalid/v1', model: 'independent-memory-fixture', authMode: 'none', batchMinEvents: 500 })
  await send(0, 'Run the actual ORCHESTRATOR and IDEA fixture')
  await until(() => Boolean(releaseRecorder))
  assert.equal(modelRequests.length, 4, 'Two ORCHESTRATOR and two specialist steps completed in distinct live sessions')
  assert.ok(modelRequests.some(request => request.session.header.parentSession === handles[0].agent.id))
  const beforeWaiting = modelRequests.length
  mode = 'simple'
  const nextTurn = send(0, 'Read the new Recorder memory before continuing')
  await sleep(20)
  assert.equal(modelRequests.length, beforeWaiting, 'No next model request escapes the pending Recorder barrier')
  holdRecorder = false; releaseRecorder()
  await nextTurn
  await recorder.checkpoint(projects[0].id, { force: true })
  assert.ok(wroteMemory)
  assert.match(JSON.stringify(modelRequests[beforeWaiting].options.messages), /NEW_RECORDER_MEMORY/, 'The first next-turn request receives the memory committed after its assembly started')
  failRecorder = true
  store.setLoop(projects[0].id, { enabled: true, restart: true, owner_session_id: handles[0].agent.id, initial_prompt: 'Trigger the local Recorder failure', max_rounds: 3 })
  const beforeFailure = modelRequests.length
  await send(0, 'Trigger the local Recorder failure')
  await until(() => recorder.readiness(projects[0].id).state === 'blocked')
  await handles[0].agent.whenIdle()
  assert.equal(store.loopStatus(projects[0].id).should_continue, false)
  assert.equal(store.loopStatus(projects[0].id).stop_reason, 'recorder_failed')
  assert.equal(modelRequests.length, beforeFailure + 1, 'Recorder failure prevents an automatic research turn from reaching a model')
  await send(0, 'This request must remain blocked')
  assert.equal(modelRequests.length, beforeFailure + 1)
  await send(1, 'The independent guided project can still work')
  await recorder.checkpoint(projects[1].id, { force: true })
  assert.equal(modelRequests.at(-1).session.header.cwd, projects[1].workspace)
  failRecorder = false
  recorder.retry({ projectId: projects[0].id })
  await recorder.checkpoint(projects[0].id, { force: true })
  assert.equal(store.loopStatus(projects[0].id).should_continue, false, 'Repair never silently restarts automatic research')
  await send(0, 'An explicit question after repair')
  await recorder.checkpoint(projects[0].id, { force: true })
  assert.equal(recorder.readiness(projects[0].id).state, 'ready')
  assert.ok(packets.some(packet => packet.events.some(event => event.session_id !== handles[0].agent.id && event.summary.includes('CHILD_FINAL'))))
  assert.equal(effects, 0)
})
