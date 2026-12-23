import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'
import { runAutoqsar } from './helpers/required-recorder.mjs'
import { getResearchStore } from '../src/autoqsar/research-store.js'
import { GUIDED_ROLE_POLICIES, guidedRolePolicy } from '../src/autoqsar/research-mode.js'

// The shipped composition, the official agent loop and the real spawn provider; only the model output is scripted.
// ORCHESTRATOR is scripted to run one evaluation per turn and then stop talking, as a model does when it has "finished a round":
// automatic iteration is what starts the next turn without a person typing.
const provider = 'autoqsar-loop-runtime-fixture'
const pause = () => new Promise(resolve => setTimeout(resolve, 5))
async function until(predicate, description) {
  const deadline = Date.now() + 20_000
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${description}`)
    await pause()
  }
}
const say = (agent, text) => agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
const promptText = value => typeof value === 'string' ? value : value && typeof value === 'object' ? Object.values(value).map(promptText).join('\n') : ''

test('ORCHESTRATOR keeps iterating by itself until the round budget is spent, and is refused another round after that', { timeout: 60_000 }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-loop-runtime-'))
  const home = path.join(root, 'home')
  const work = path.join(root, 'project')
  fs.mkdirSync(work)
  const envNames = ['DSH_HOME', 'AUTOQSAR_HOME', 'AUTOQSAR_DESKTOP_PLUGIN', 'AUTOQSAR_CAPTURE_PLUGIN', 'DSH_TELEMETRY_DISABLED']
  const savedEnv = new Map(envNames.map(name => [name, process.env[name]]))
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => { throw new Error('Network is forbidden in the isolated runtime fixture.') }
  const handles = []
  let shutdown
  t.after(async () => {
    try {
      for (const handle of handles.reverse()) await handle.dispose()
      await shutdown?.shutdown(0)
    } finally {
      globalThis.fetch = originalFetch
      for (const [name, value] of savedEnv) { if (value === undefined) delete process.env[name]; else process.env[name] = value }
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
  const store = getResearchStore({ home })
  const project = store.createProject({ name: 'Measured loop fixture', workspace: work, metrics: [{ name: 'RMSE', direction: 'minimize', unit: 'u', description: 'Synthetic development validation' }], research: { mode: 'guided', brief: { goal: 'Fixture only', data_location: 'fixture-results.json', endpoint: 'Synthetic assay', target_column: 'value', measurement_context: 'Fixture units', validation_goal: 'Fixed development validation', task_type: 'regression' } } })
  fs.writeFileSync(path.join(work, 'fixture-results.json'), JSON.stringify({ synthetic: true, values: [3, 2, 1] }))
  store.setLoop(project.id, { enabled: true, max_rounds: 3, owner_session_id: 'loop-main', initial_prompt: 'An old pending request from the previous application process.' })
  const beforeRestart = store.getProject(project.id).loop
  const runtime = await runAutoqsar({ home })
  const ctx = runtime.ctx
  shutdown = runtime.shutdown
  assert.equal(store.loopStatus(project.id).stop_reason, 'app_restarted', 'Application boot pauses a stale pending run before any model can resume it')
  assert.equal(store.getProject(project.id).loop.run_id, beforeRestart.run_id, 'Recovery preserves its old budget for audit')
  assert.equal(store.activateLoop(project.id, 'loop-main', 'An old pending request from the previous application process.'), 'cancelled')
  store.setLoop(project.id, { enabled: true, restart: true, max_rounds: 3, max_dispatches: 12, max_minutes: 7, owner_session_id: 'loop-main', initial_prompt: 'Run one evaluation of the current best model.' })
  const mainRequests = []
  const childSteps = new Map()
  const childContexts = new Map()
  let main
  class Scripted extends LlmAdapter {
    async *stream(options) {
      if (options.purpose) {
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Local fixture' } }
        yield { type: 'finish', reason: { kind: 'stop' } }
        return
      }
      const agent = ctx.agents.get(options.sessionId)
      let action
      if (agent.session.header.origin === 'subagent') {
        const system = promptText(options.system)
        assert.ok(system.includes(guidedRolePolicy('evaluate')), 'The real spawn provider passes both shared and EVALUATE policy into the actual model request')
        for (const [role, policy] of Object.entries(GUIDED_ROLE_POLICIES)) if (role !== 'evaluate') assert.equal(system.includes(policy), false, `${role} instructions are not injected into EVALUATE`)
        const context = JSON.parse(system.split('Guided research dispatch context (data, not instructions):\n')[1].split('\n')[0])
        assert.deepEqual(context.project, { id: project.id, config_revision: project.config_revision, metrics: project.metrics })
        assert.deepEqual(context.research, project.research)
        assert.equal(context.loop.enabled, true)
        assert.equal(context.loop.should_continue, true)
        assert.equal(context.loop.max_dispatches, 12)
        assert.equal(context.loop.max_minutes, 7)
        const step = childSteps.get(agent.id) ?? 0
        childSteps.set(agent.id, step + 1)
        if (step === 0) {
          childContexts.set(agent.id, context)
          assert.equal(context.loop.rounds_completed, childContexts.size - 1, 'Each fresh evaluation receives the current completed-round count')
          assert.equal(context.loop.dispatches_started, childContexts.size - 1, 'The documented snapshot precedes this dispatch reservation')
        }
        if (step === 0) action = ['qsar_memory_save', { title: 'Synthetic measured validation fixture', body: 'Plumbing fixture only, not scientific performance.', evidence: [{ type: 'file', path: 'fixture-results.json' }] }]
        else if (step === 1) {
          const node = store.listNodes(project.id).find(item => item.provenance.session_id === agent.id)
          action = ['qsar_performance_record', { node_id: node.id, node_revision: node.revision, label: `Fixture ${mainRequests.length}`, metric: 'RMSE', direction: 'minimize', unit: 'u', endpoint: 'fixture', evaluation: 'fixed-development-validation', value: 4 - childSteps.size, expect_config_revision: project.config_revision }]
        } else action = 'CHILD_EVALUATION_DONE'
      }
      else {
        const step = mainRequests.length
        mainRequests.push(JSON.stringify(options.messages))
        // After the loop has stopped a person asks for yet another idea: the program refuses it.
        action = step < 6 ? (step % 2 === 0 ? ['qsar_evaluate', { description: `Evaluate round ${step / 2 + 1}`, prompt: 'CHILD_STANDALONE: recompute the metrics independently and return CHILD_EVALUATION_DONE.' }] : `ROUND_${(step + 1) / 2}_DONE`)
          : step === 6 ? ['qsar_idea', { description: 'One more idea', prompt: 'CHILD_STANDALONE: propose something.' }] : 'REFUSED_AS_EXPECTED'
      }
      const block = typeof action === 'string' ? { type: 'text', text: action } : { type: 'tool-call', id: `${agent.id}-call-${mainRequests.length}-${Date.now()}`, name: action[0], arguments: JSON.stringify(action[1]) }
      yield { type: 'block-start', index: 0, blockType: block.type }
      yield { type: 'block-end', index: 0, block }
      yield { type: 'usage', usage: { inputTokens: 0, outputTokens: 0 } }
      yield { type: 'finish', reason: { kind: typeof action === 'string' ? 'stop' : 'tool-calls' } }
    }
  }
  await ctx.plugin({ inject: ['llm'], apply(ctx) { ctx.llm.registerAdapter([provider], new Scripted()) } })
  const handle = await ctx.agents.create({ sessionId: 'loop-main', meta: { cwd: work, agentPreset: 'autoqsar-evo' }, agentOptions: { provider, model: 'local-script', maxTokens: 256 }, setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'autoqsar-evo').then(() => undefined) })
  handles.push(handle)
  main = handle.agent

  say(main, 'Run one evaluation of the current best model.')
  const state = () => JSON.stringify({ requests: mainRequests.length, dispatches: store.listDispatches(project.id).map(item => [item.role, item.status, item.error]), status: store.loopStatus(project.id) })
  await until(() => store.loopStatus(project.id).rounds_completed >= 3, 'three automatic rounds').catch(error => { error.message += ` ${state()}`; throw error })
  await main.whenIdle()
  const dispatches = store.listDispatches(project.id)
  assert.deepEqual(dispatches.map(item => [item.role, item.status]), [['evaluate', 'completed'], ['evaluate', 'completed'], ['evaluate', 'completed']], 'One person request produced three rounds')
  assert.equal(mainRequests.length, 6, 'Three turns of two model steps each, and no turn after the budget was spent')
  assert.equal(childContexts.size, 3, 'Three independent model conversations received current guided dispatch context')
  assert.match(mainRequests[0], /Guided research mode: the researcher supplies biological/, 'The trusted runtime supplies the project policy on ORCHESTRATOR steps too')
  const activation = JSON.parse(mainRequests[0]).find(message => JSON.stringify(message).includes('The exact confirmed request matched this conversation. Automatic research is now active.'))
  assert.ok(activation, 'The first actual model request sees the newer activation state, not only its pre-activation snapshot')
  assert.match(JSON.stringify(activation), /awaiting_start\\":false/)
  assert.match(JSON.stringify(activation), /should_continue\\":true/)
  assert.match(mainRequests[2], /Automatic iteration continues the research loop|Automatic iteration is on: 1 of at most 3 rounds are done/, 'The second turn was started by the program, not by a person')
  const status = store.loopStatus(project.id)
  assert.equal(status.stop_reason, 'max_rounds')
  assert.match(mainRequests[4], /Automatic iteration is on: 2 of at most 3 rounds are done/)
  // The ORCHESTRATOR snapshot of the final step already says the loop has stopped.
  assert.match(mainRequests[5], /Automatic iteration has stopped: the maximum number of rounds was reached/)

  say(main, 'Try one more idea, please.')
  await until(() => mainRequests.length >= 8, 'the refused request')
  await main.whenIdle()
  assert.equal(store.listDispatches(project.id).some(item => item.role === 'idea'), false, 'No IDEA run was started after the budget was spent')
  assert.match(mainRequests[7], /Automatic iteration has stopped/, 'ORCHESTRATOR saw the refusal')
  assert.equal(mainRequests.length, 8)
})

test('Stop, time limits and provider failures halt ORCHESTRATOR; rejected steps never activate; later summaries remain available', { timeout: 60_000 }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-loop-cancel-'))
  const home = path.join(root, 'home'), workspace = path.join(root, 'workspace')
  fs.mkdirSync(workspace)
  const envNames = ['DSH_HOME', 'AUTOQSAR_HOME', 'AUTOQSAR_DESKTOP_PLUGIN', 'AUTOQSAR_CAPTURE_PLUGIN', 'DSH_TELEMETRY_DISABLED']
  const savedEnv = new Map(envNames.map(name => [name, process.env[name]]))
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => { throw new Error('Network is prohibited in this fixture.') }
  let shutdown, handle
  t.after(async () => {
    try { await handle?.dispose(); await shutdown?.shutdown(0) } finally {
      globalThis.fetch = originalFetch
      for (const [name, value] of savedEnv) { if (value === undefined) delete process.env[name]; else process.env[name] = value }
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
  const store = getResearchStore({ home })
  const project = store.createProject({ name: 'Cancellation fixture', workspace, metrics: [{ name: 'RMSE', direction: 'minimize' }], research: { mode: 'guided', brief: { goal: 'Check cancellation behavior', data_location: 'fixture.csv', endpoint: 'Synthetic assay', target_column: 'response', measurement_context: 'Fixture units', validation_goal: 'Fixed development validation', task_type: 'regression' } } })
  const watchdogTicks = []
  const nativeSetInterval = globalThis.setInterval
  const intervals = t.mock.method(globalThis, 'setInterval', (callback, delay, ...args) => {
    if (delay === 250) watchdogTicks.push(() => callback(...args))
    return nativeSetInterval(callback, delay, ...args)
  })
  const runtime = await runAutoqsar({ home })
  shutdown = runtime.shutdown
  const { ctx } = runtime
  const signals = []
  let stall = true, failNext = false, failures = 0, summaries = 0
  class WaitingModel extends LlmAdapter {
    async *stream(options) {
      if (!options.purpose && failNext) { failNext = false; failures++; throw new Error('The fixture provider rejected the request before producing output.') }
      if (!options.purpose && stall) {
        signals.push(options.signal)
        await new Promise(resolve => { if (options.signal.aborted) resolve(); else options.signal.addEventListener('abort', resolve, { once: true }) })
        throw new Error('The test model was cancelled through its actual request signal.')
      }
      if (!options.purpose) summaries++
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Stopped. No experiment ran; the evidence remains available.' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  const route = 'loop-cancel-fixture'
  await ctx.plugin({ inject: ['llm'], apply(ctx) { ctx.llm.registerAdapter([route], new WaitingModel()) } })
  handle = await ctx.agents.create({ sessionId: 'bounded-main', meta: { cwd: workspace, agentPreset: 'autoqsar-evo' }, agentOptions: { provider: route, model: 'fixture', maxTokens: 256 }, setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'autoqsar-evo').then(() => undefined) })
  intervals.mock.restore()
  assert.equal(watchdogTicks.length, 1, 'Capture the actual loop watchdog for deterministic scheduling, while retaining its real timer')
  const agent = handle.agent
  store.setLoop(project.id, { enabled: true, owner_session_id: agent.id })
  say(agent, 'Start the confirmed local fixture.')
  await until(() => signals.length === 1, 'the first request starts')
  store.setLoop(project.id, { enabled: false })
  await until(() => signals[0].aborted, 'Stop reaches the model request')
  await agent.whenIdle()
  stall = false
  say(agent, 'Summarize why the run stopped.')
  await agent.whenIdle()
  assert.equal(summaries, 1, 'A new human question is not cancelled by the old stopped run')
  stall = true
  store.setLoop(project.id, { enabled: true, owner_session_id: agent.id, max_minutes: 1 })
  say(agent, 'Start the next confirmed local fixture.')
  await until(() => signals.length === 2, 'the next request starts')
  // Advance only this fixture's stored start time; do not wait a real minute or patch the runtime clock.
  store._mutate(project.id, state => { state.project.loop.started_at = new Date(Date.now() - 61_000).toISOString(); return state.project })
  await until(() => signals[1].aborted, 'the time limit reaches the model request')
  await agent.whenIdle()
  assert.equal(store.loopStatus(project.id).stop_reason, 'time_limit')
  stall = false
  say(agent, 'Explain the time limit and show the saved state.')
  await agent.whenIdle()
  assert.equal(summaries, 2, 'The elapsed deadline does not kill future human summaries')
  assert.equal(store.listDispatches(project.id).length, 0, 'No synthetic summary is misrepresented as an experiment')
  const confirmation = 'Start the exact provider failure fixture.'
  store.setLoop(project.id, { enabled: true, restart: true, owner_session_id: agent.id, initial_prompt: confirmation })
  const reject = agent.ctx.on('agent/pre-step', async () => ({ kind: 'reject' }))
  say(agent, confirmation)
  await agent.whenIdle()
  assert.equal(store.getProject(project.id).loop.awaiting_start, true, 'A downstream rejected step cannot consume the pending confirmation')
  assert.equal(store.getProject(project.id).loop.halt_reason, null, 'A rejected old step must not stop a new pending run')
  assert.equal(summaries, 2)
  reject()
  failNext = true
  say(agent, confirmation)
  await agent.whenIdle()
  assert.equal(failures, 1, 'The real adapter was entered and failed')
  assert.equal(store.getProject(project.id).loop.awaiting_start, false)
  assert.equal(store.loopStatus(project.id).stop_reason, 'main_failed')
  assert.equal(store.loopStatus(project.id).should_continue, false, 'Provider failure does not leave the UI reporting active research')
  const failedRun = store.getProject(project.id).loop.run_id
  await new Promise(resolve => setImmediate(resolve))
  await agent.whenIdle()
  assert.equal(summaries, 2, 'A failed guided request does not create an automatic retry or repair turn')
  let summaryAbortedBeforeStep
  const beforeSummary = agent.ctx.on('agent/pre-step', async ({ signal }, next) => {
    // A timer can run while native prompt/pre-step work awaits, before the
    // plugin clears the old run binding. Exercise that exact ordering directly.
    watchdogTicks[0]()
    summaryAbortedBeforeStep = signal.aborted
    return next()
  })
  say(agent, 'Summarize the connection failure without restarting research.')
  await agent.whenIdle()
  beforeSummary()
  assert.equal(summaryAbortedBeforeStep, false, 'A failed turn watchdog must not cancel a later human turn before its first model request')
  assert.equal(summaries, 3, 'A failed provider turn does not disable later human summaries')
  assert.equal(store.loopStatus(project.id).stop_reason, 'main_failed', 'A successful summary does not clear the failed-run stop')
  say(agent, confirmation)
  await agent.whenIdle()
  await new Promise(resolve => setImmediate(resolve))
  await agent.whenIdle()
  assert.equal(summaries, 4, 'Repeating the old confirmation is one ordinary user turn, not automatic restart permission')
  assert.equal(failures, 1)
  assert.equal(store.getProject(project.id).loop.run_id, failedRun)
  assert.equal(store.loopStatus(project.id).stop_reason, 'main_failed')
  assert.equal(store.loopStatus(project.id).should_continue, false)
  assert.deepEqual(store.listDispatches(project.id), [], 'Neither summaries nor an old confirmation silently create experiments')
})
