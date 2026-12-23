import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import { createScope } from '@deepseek-ai/dsh-scope'
import { ResearchStore } from '../src/autoqsar/research-store.js'
import { createMemoryTools } from '../src/autoqsar/memory-plugin.js'
import { loopForContext } from '../src/autoqsar/role-plugin.js'
import { AUTOMATIC_ITERATION_POLICY } from '../src/autoqsar/research-mode.js'
import { researchAgent } from './helpers/research-agent.mjs'

// Same synthetic plumbing as the guided delivery tests: a guided project whose rounds are real measured evaluations.
function fixture(t, settings = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'conclude-selection-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const workspace = path.join(root, 'workspace'); fs.mkdirSync(workspace)
  const store = new ResearchStore({ home: path.join(root, 'home') })
  const project = store.createProject({ name: 'Conclude fixture', workspace, metrics: [{ name: 'error', direction: 'minimize' }], research: { mode: 'guided', brief: { goal: 'Synthetic', data_location: 'input.csv', endpoint: 'Synthetic assay', target_column: 'value', measurement_context: 'Synthetic units', validation_goal: 'Fixed validation', task_type: 'regression' } } })
  store.setLoop(project.id, { enabled: true, owner_session_id: 'main', max_rounds: 5, max_dispatches: 12, delivery_requested: true, ...settings })
  const record = (role, id, budget, extra = {}) => store.recordDispatch(project.id, { role, run_id: id, status: 'completed', started_at: store.getProject(project.id).loop.started_at, loop_run_id: budget.run_id, ...(budget.delivery ? { delivery_token: budget.delivery.token } : {}), ...extra }, { session_id: 'main' })
  const node = session_id => {
    const event = store.appendEvent(project.id, { type: 'fixture', summary: 'Synthetic plumbing evidence' })
    return store.saveNode(project.id, { title: 'Synthetic evidence', body: 'No scientific claim.', source_event_ids: [event.id] }, { session_id, role: 'evaluate' })
  }
  const develop = (id, value) => {
    const execution = store.reserveLoopDispatch(project.id, 'main', 'execute'); record('execute', `x${id}`, execution)
    const evaluation = store.reserveLoopDispatch(project.id, 'main', 'evaluate')
    const started_at = new Date().toISOString(), source = node(`e${id}`)
    store.appendPerformance(project.id, { node_id: source.id, node_revision: source.revision, label: `config-${id}`, metric: 'error', value, direction: 'minimize', endpoint: 'fixture', evaluation: 'fixed-validation', expect_config_revision: project.config_revision, evaluated_run_ids: [`x${id}`] }, { session_id: `e${id}`, role: 'evaluate' })
    record('evaluate', `e${id}`, evaluation, { started_at, evaluated_run_ids: [`x${id}`] })
  }
  return { store, project, workspace, develop, record }
}
const reason = 'No further experiment is worth the remaining rounds.'

test('ORCHESTRATOR can end selection early: the round limit shrinks to the rounds measured and the runtime delivery phase takes over', t => {
  const { store, project, develop } = fixture(t)
  develop('1', 0.9); develop('2', 0.7)
  let status = store.loopStatus(project.id)
  assert.equal(status.should_continue, true)
  assert.equal(status.rounds_completed, 2)
  assert.equal(status.max_rounds, 5)
  const concluded = store.concludeSelection(project.id, 'main', reason)
  assert.deepEqual({ requested: concluded.requested_max_rounds, used: concluded.rounds_completed, unevaluated: concluded.unevaluated_execution_run_ids }, { requested: 5, used: 2, unevaluated: [] })
  status = store.loopStatus(project.id)
  assert.equal(status.selection_stop_reason, 'max_rounds')
  assert.equal(status.max_rounds, 2)
  assert.equal(status.delivery.phase, 'execute_ready')
  assert.deepEqual(status.allowed_roles, ['execute'])
  assert.equal(status.delivery.selection.value, 0.7, 'delivery takes the best independently validated result')
  assert.equal(status.concluded_selection.reason, reason)
  assert.equal(status.concluded_selection.requested_max_rounds, 5)
  assert.equal(status.should_continue, true)
  // The audit EVALUATE is a delivery dispatch now, so it cannot halt the loop with evaluation_missing_result.
  const execution = store.reserveLoopDispatch(project.id, 'main', 'execute')
  assert.equal(execution.delivery.phase, 'executing')
  assert.throws(() => store.concludeSelection(project.id, 'main', reason), /not active|already|still running/)
  // The record survives a restart of the store.
  assert.equal(new ResearchStore({ home: store.home }).loopStatus(project.id).concluded_selection.rounds_completed, 2)
})

test('a new confirmed run starts from the limit that was requested, not the shortened one', t => {
  const { store, project, develop } = fixture(t)
  develop('1', 0.9)
  store.concludeSelection(project.id, 'main', reason)
  assert.equal(store.getProject(project.id).loop.max_rounds, 1)
  store.setLoop(project.id, { enabled: true, restart: true, owner_session_id: 'main', delivery_requested: true })
  const loop = store.getProject(project.id).loop
  assert.equal(loop.max_rounds, 5)
  assert.equal(loop.concluded_selection, undefined)
  assert.equal(store.loopStatus(project.id).max_rounds, 5)
  // An explicit new limit always wins.
  develop('2', 0.8)
  store.concludeSelection(project.id, 'main', reason)
  store.setLoop(project.id, { enabled: true, restart: true, owner_session_id: 'main', max_rounds: 3, delivery_requested: true })
  assert.equal(store.getProject(project.id).loop.max_rounds, 3)
})

test('ending selection is refused unless it is safe: fixed budget, no measured round, wrong owner, running specialist, no delivery slots, finished loop', t => {
  const fixed = fixture(t, { fixed_rounds: true }); fixed.develop('1', 0.9)
  assert.equal(fixed.store.loopStatus(fixed.project.id).fixed_rounds, true)
  assert.throws(() => fixed.store.concludeSelection(fixed.project.id, 'main', reason), /fixed number of rounds/)
  assert.throws(() => fixed.store.setLoop(fixed.project.id, { fixed_rounds: false, owner_session_id: 'main' }), /Confirm a new run/)
  assert.equal(fixed.store.loopStatus(fixed.project.id).max_rounds, 5, 'a refused conclusion changes nothing')

  const none = fixture(t)
  assert.throws(() => none.store.concludeSelection(none.project.id, 'main', reason), /independently measured round/)

  const owner = fixture(t); owner.develop('1', 0.9)
  assert.throws(() => owner.store.concludeSelection(owner.project.id, 'someone-else', reason), /different conversation/)
  assert.throws(() => owner.store.concludeSelection(owner.project.id, 'main', '   '), /non-empty/)

  const running = fixture(t); running.develop('1', 0.9)
  running.store.reserveLoopDispatch(running.project.id, 'main', 'execute')
  assert.throws(() => running.store.concludeSelection(running.project.id, 'main', reason), /still running/)

  const tight = fixture(t, { max_dispatches: 3 }); tight.develop('1', 0.9)
  assert.throws(() => tight.store.concludeSelection(tight.project.id, 'main', reason), /Too few specialist calls/)

  const done = fixture(t, { max_rounds: 1 }); done.develop('1', 0.9)
  assert.throws(() => done.store.concludeSelection(done.project.id, 'main', reason), /not active|already/)

  const off = fixture(t); off.develop('1', 0.9); off.store.setLoop(off.project.id, { enabled: false })
  assert.throws(() => off.store.concludeSelection(off.project.id, 'main', reason), /not running/)
})

test('completed experiments that never got an independent measurement are named in the record, not hidden', t => {
  const f = fixture(t); f.develop('1', 0.9)
  f.record('execute', 'x-orphan', f.store.reserveLoopDispatch(f.project.id, 'main', 'execute'))
  const concluded = f.store.concludeSelection(f.project.id, 'main', reason)
  assert.deepEqual(concluded.unevaluated_execution_run_ids, ['x-orphan'])
  assert.equal(f.store.loopStatus(f.project.id).delivery.phase, 'execute_ready')
})

test('the tool is ORCHESTRATOR-only, reports the rounds used, and the loop instruction and policy point to it (or forbid it for fixed budgets)', async t => {
  const f = fixture(t); f.develop('1', 0.9); f.develop('2', 0.7)
  const ctx = new Context(); await ctx.plugin(SystemPrompt); await ctx.plugin(ToolRuntime); await ctx.plugin(AgentRegistry)
  await ctx.plugin({ inject: ['tools'], apply(context) { for (const tool of createMemoryTools({ userQuestions: {} }, { store: f.store })) context.tools.register(tool) } })
  t.after(() => ctx.fiber.dispose())
  const main = { id: 'main', options: {}, session: { id: 'main', header: { cwd: f.workspace }, events: [] } }
  main.ctx = createScope(ctx, main).ctx
  const detach = ctx.agents.enter(main, undefined); ctx.agents.announce(main); t.after(detach)
  const invoke = (agent, args) => ctx.tools.execute({ name: 'qsar_conclude_selection', arguments: args, callId: `conclude-${Math.random()}`, agent, signal: new AbortController().signal })
  const specialist = await researchAgent(t, ctx, { workspace: f.workspace, role: 'execute', id: 'child-executor' })
  const refused = await invoke(specialist.agent, { reason })
  assert.equal(refused.isError, true)
  assert.match(JSON.stringify(refused), /only ORCHESTRATOR can end selection/)
  assert.equal((await invoke(main, { reason, project_id: 'foreign' })).isError, true, 'runtime-assigned scope cannot be supplied by the model')
  const live = loopForContext(f.store.loopStatus(f.project.id))
  assert.match(live.instruction, /qsar_conclude_selection/)
  const result = await invoke(main, { reason })
  assert.equal(result.isError, false, JSON.stringify(result.content))
  assert.equal(result.value.status, 'selection_concluded')
  assert.equal(result.value.rounds_used, 2)
  assert.equal(result.value.rounds_requested, 5)
  assert.match(loopForContext(f.store.loopStatus(f.project.id)).instruction, /Delivery stage: execute_ready/)
  assert.match(AUTOMATIC_ITERATION_POLICY, /qsar_conclude_selection[^.]*quiet boundary/)
  assert.match(AUTOMATIC_ITERATION_POLICY, /fixed_rounds true/)
  const fixed = fixture(t, { fixed_rounds: true }); fixed.develop('1', 0.9)
  assert.match(loopForContext(fixed.store.loopStatus(fixed.project.id)).instruction, /FIXED number of rounds/)
  assert.doesNotMatch(loopForContext(fixed.store.loopStatus(fixed.project.id)).instruction, /end selection with qsar_conclude_selection/)
})

test('the loop form offers the fixed-rounds option in guided and expert modes, bilingual, unchecked unless set', async () => {
  const { loopFieldsMarkup, agentsText } = await import('../src/autoqsar/ui/agents.js')
  for (const language of ['zh', 'en']) {
    const render = (settings, mode) => loopFieldsMarkup(settings, [], key => agentsText(language, key), mode)
    for (const mode of ['guided', 'expert']) {
      assert.match(render({}, mode), /name="fixed_rounds">/)
      assert.match(render({ fixed_rounds: true }, mode), /name="fixed_rounds" checked/)
      assert.match(render({}, mode), language === 'zh' ? /必须跑满设定的轮数/ : /Use every configured round/)
    }
  }
})
