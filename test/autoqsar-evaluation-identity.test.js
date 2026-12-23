import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { ResearchStore, classifyEvaluation, summarizeCycle, computeLoopStatus, LOOP_DEFAULTS } from '../src/autoqsar/research-store.js'
import { createMemoryTools } from '../src/autoqsar/memory-plugin.js'
import { researchAgent } from './helpers/research-agent.mjs'
import { evaluationRunIds } from '../src/autoqsar/role-runtime.js'
import { cycleNote } from '../src/autoqsar/role-plugin.js'

const at = minute => `2026-10-15T10:${String(minute).padStart(2, '0')}:00.000Z`
const metric = { name: 'RMSE', direction: 'minimize', unit: '', description: '' }
const execute = (id, ended = 2, extra = {}) => ({ project_id: 'p', role: 'execute', status: 'completed', run_id: id, parent_session_id: 'main', started_at: at(ended - 1), ended_at: at(ended), ...extra })
const evaluate = (ids, extra = {}) => ({ project_id: 'p', role: 'evaluate', status: 'completed', run_id: 'evaluation-A', parent_session_id: 'main', started_at: at(5), ended_at: at(7), ...(ids === undefined ? {} : { evaluated_run_ids: ids }), ...extra })
const point = (extra = {}) => ({ id: 'performance-A', project_id: 'p', metric: 'RMSE', direction: 'minimize', unit: '', value: 1, project_config_revision: 1, metric_definition: metric, group_id: 'validation', created_at: at(6), provenance: { role: 'EVALUATE', session_id: 'evaluation-A' }, source: { valid: true }, ...extra })

test('evaluation of A leaves B pending even when B finished before evaluation; unknown/imported scope closes neither', () => {
  const runs = [execute('A'), execute('B', 4)]
  const cycle = summarizeCycle([...runs, evaluate(['A'])], [point()])
  assert.deepEqual(cycle.executions_awaiting_evaluation.map(item => item.run_id), ['B'])
  assert.equal(cycle.completed_evaluations, 1)
  for (const ids of [undefined, []]) {
    const state = summarizeCycle([...runs, evaluate(ids)], [point()])
    assert.equal(state.awaiting_count, 2)
    assert.equal(state.completed_evaluations, 1, 'Evaluation of supplied evidence may be measured without owning any execution')
    assert.equal(state.recent.at(-1).evaluation.coverage, ids ? 'explicit' : 'unknown')
  }
  const partial = summarizeCycle([...runs, evaluate(['A', 'B'])], [point({ evaluated_run_ids: ['A'] })])
  assert.deepEqual(partial.executions_awaiting_evaluation.map(item => item.run_id), ['B'], 'ORCHESTRATOR assigning both runs does not replace independent coverage confirmation')
  const absent = summarizeCycle([...runs, evaluate(['A', 'B'])], [point()])
  assert.equal(absent.awaiting_count, 2, 'An unscoped old point cannot claim a multi-run assignment')
  const imported = summarizeCycle([...runs, evaluate(['A'])], [point({ evaluated_run_ids: [] })])
  assert.equal(imported.awaiting_count, 2, 'Explicit supplied-artifact scope never falls back to the assigned single run')
})

test('transport completion, old timestamps, wrong role/project, invalid sources and contract drift never constitute a measured round', () => {
  const dispatch = evaluate(['A'], { evaluation_contract: { config_revision: 1, metric: 'RMSE', metric_definition: metric, group_id: 'validation' } })
  assert.equal(classifyEvaluation(dispatch, []).outcome, 'missing_result')
  assert.equal(classifyEvaluation({ ...dispatch, status: 'failed' }, [point()]).outcome, 'failed')
  for (const bad of [
    { retracted: true }, { value: NaN }, { created_at: at(4) }, { created_at: at(8) }, { project_id: 'other' },
    { source: { valid: false } }, { source: {} }, { project_config_revision: 2 }, { metric: 'MAE' },
    { group_id: 'different-split' }, { direction: 'maximize' }, { unit: 'wrong' },
    { provenance: { session_id: 'evaluation-A', role: 'HUMAN' } }, { provenance: { session_id: 'evaluation-A' } },
  ]) {
    assert.equal(classifyEvaluation(dispatch, [point(bad)]).outcome, 'provisional', JSON.stringify(bad))
    const cycle = summarizeCycle([execute('A'), dispatch], [point(bad)])
    assert.equal(cycle.completed_evaluations, 0)
    assert.equal(cycle.awaiting_count, 1)
  }
  const proof = classifyEvaluation(dispatch, [point()])
  assert.deepEqual(proof, { requested_evaluated_run_ids: ['A'], evaluated_run_ids: ['A'], coverage: 'explicit', outcome: 'measured', measured: true, point_ids: ['performance-A'] })
  const loop = computeLoopStatus({ ...LOOP_DEFAULTS, enabled: true, started_at: at(0), max_minutes: 60, config_revision: 1 }, [metric], [dispatch], [], () => Date.parse(at(8)))
  assert.equal(loop.rounds_completed, 0)
  assert.equal(loop.stop_reason, null, 'a first evaluation without a result is tolerated so a fresh one can be dispatched')
  assert.deepEqual(loop.unresolved_evaluations, [{ run_ids: ['A'], attempts: 1, remaining: 1 }])
  const second = evaluate(['A'], { run_id: 'evaluation-A-again', started_at: at(7), ended_at: at(8), evaluation_contract: dispatch.evaluation_contract })
  const exhausted = computeLoopStatus({ ...LOOP_DEFAULTS, enabled: true, started_at: at(0), max_minutes: 60, config_revision: 1 }, [metric], [dispatch, second], [], () => Date.parse(at(9)))
  assert.equal(exhausted.stop_reason, 'evaluation_missing_result', 'the second evaluation of the same execution without a result stops the loop')
})

test('ledger coverage rejects future, cross-project and foreign current-loop executions but supports explicit project history', () => {
  const one = evaluate(['A'], { loop_run_id: 'current', evaluation_contract: { loop_started_at: at(1) } })
  for (const extra of [{ project_id: 'other' }, { ended_at: at(6) }, { parent_session_id: 'other' }, { loop_run_id: 'other' }, { status: 'failed' }]) {
    const state = summarizeCycle([execute('A', 2, { loop_run_id: 'current', ...extra }), one], [point()])
    assert.equal(state.awaiting_count, extra.status === 'failed' ? 0 : 1)
  }
  const historical = execute('A', 2, { parent_session_id: 'old-chat', loop_run_id: 'old' })
  const current = evaluate(['A'], { loop_run_id: 'current', evaluation_contract: { loop_started_at: at(3) } })
  assert.equal(summarizeCycle([historical, current], [point()]).awaiting_count, 0)
})

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qsar-eval-contract-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const workspace = path.join(root, 'workspace'); fs.mkdirSync(workspace)
  const store = new ResearchStore({ home: path.join(root, 'home') })
  const project = store.createProject({ name: 'Evaluation identity fixture', workspace, metrics: [metric] })
  return { store, project, workspace }
}

async function toolFixture(t, evaluationScope, evaluationContext) {
  const f = fixture(t), ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin({ inject: ['tools'], apply(ctx) { for (const tool of createMemoryTools({ userQuestions: {} }, { store: f.store })) ctx.tools.register(tool) } })
  t.after(() => ctx.fiber.dispose())
  const { agent, detach } = await researchAgent(t, ctx, { workspace: f.workspace, evaluationScope, evaluationContext })
  const invoke = (name, args) => ctx.tools.execute({ name, arguments: args, callId: 'coverage-fixture-call', agent, signal: new AbortController().signal })
  return { ...f, ctx, agent, detach, invoke }
}

test('live evaluator alone confirms per-point subsets; missing multi-run and widened coverage fail before writes', async t => {
  const f = await toolFixture(t, ['A', 'B'])
  const event = f.store.appendEvent(f.project.id, { type: 'fixture', summary: 'Measured local synthetic result' })
  const node = f.store.saveNode(f.project.id, { title: 'Measured fixture', body: 'Synthetic point, no scientific claim', source_event_ids: [event.id] })
  const input = { node_id: node.id, node_revision: node.revision, label: 'A score', metric: 'RMSE', value: 1, direction: 'minimize', endpoint: 'fixture', evaluation: 'fixed-validation', expect_config_revision: f.project.config_revision }
  for (const scope of [undefined, ['foreign'], ['A', 'A']]) {
    assert.equal((await f.invoke('qsar_performance_record', { ...input, ...(scope === undefined ? {} : { evaluated_run_ids: scope }) })).isError, true)
    assert.equal(f.store.listPerformance(f.project.id).length, 0)
  }
  const result = await f.invoke('qsar_performance_record', { ...input, evaluated_run_ids: ['A'] })
  assert.equal(result.isError, false, JSON.stringify(result.content))
  assert.deepEqual(result.value.evaluated_run_ids, ['A'])
  assert.equal(result.value.provenance.role, 'evaluate')
  assert.equal((await f.invoke('qsar_performance_record', { ...input, evaluated_run_ids: ['B'] })).isError, true, 'Retry cannot silently change persisted point coverage')
  assert.deepEqual(evaluationRunIds(f.agent, ['B']), ['B'])
  assert.throws(() => evaluationRunIds({ ...f.agent }, ['A']), /independently dispatched/)
  f.detach()
  assert.throws(() => evaluationRunIds(f.agent, ['A']), /independently dispatched/, 'Disposed evaluator loses coverage authority')
})

test('single-run dispatch defaults only its assigned execution and project-read pages expose all completed project histories', async t => {
  const f = await toolFixture(t, ['A'])
  assert.deepEqual(evaluationRunIds(f.agent), ['A'])
  assert.deepEqual(evaluationRunIds(f.agent, []), [])
  for (const [run_id, owner, status] of [['A', 'chat-1', 'completed'], ['B', 'chat-2', 'completed'], ['failed', 'chat-1', 'failed']]) f.store.recordDispatch(f.project.id, { role: 'execute', run_id, status, started_at: at(1), ended_at: at(2) }, { session_id: owner })
  f.store.recordDispatch(f.project.id, { role: 'idea', run_id: 'idea', status: 'completed', started_at: at(1), ended_at: at(2) })
  const foreign = f.store.createProject({ name: 'Other', metrics: [metric] })
  f.store.recordDispatch(foreign.id, { role: 'execute', run_id: 'foreign', status: 'completed', started_at: at(1), ended_at: at(2) })
  const first = await f.invoke('qsar_project_read', { execution_limit: 1 })
  assert.equal(first.isError, false, JSON.stringify(first.content))
  assert.equal(first.value.execution_runs.total, 2)
  assert.equal(first.value.execution_runs.next_offset, 1)
  assert.deepEqual(first.value.execution_runs.items.map(item => [item.run_id, item.parent_session_id]), [['B', 'chat-2']])
  const second = await f.invoke('qsar_project_read', { execution_limit: 1, execution_offset: 1 })
  assert.deepEqual(second.value.execution_runs.items.map(item => [item.run_id, item.parent_session_id]), [['A', 'chat-1']])
  assert.equal(second.value.execution_runs.next_offset, null)
  const before = JSON.stringify(f.store.snapshot(f.project.id))
  for (const args of [{ execution_offset: -1 }, { execution_limit: 0 }, { execution_limit: 101 }, { execution_offset: 1.5 }]) assert.equal((await f.invoke('qsar_project_read', args)).isError, true)
  assert.equal(JSON.stringify(f.store.snapshot(f.project.id)), before)
})

test('evaluation scope is validated before mutation; runtime contract is stable and historical records stay readable', t => {
  const { store, project } = fixture(t)
  const save = (id, extra = {}, owner = 'main') => store.recordDispatch(project.id, { role: 'execute', status: 'completed', run_id: id, started_at: at(1), ended_at: at(2), ...extra }, { session_id: owner })
  save('A'); save('failed', { status: 'failed' }); save('future', { ended_at: at(9) })
  const before = JSON.stringify(store.snapshot(project.id))
  for (const ids of [['missing'], ['failed'], ['future'], ['A', 'A'], 'A', [null]]) {
    assert.throws(() => store.prepareEvaluation(project.id, ids, { session_id: 'main', started_at: at(5) }))
    assert.equal(JSON.stringify(store.snapshot(project.id)), before, 'Validation cannot consume budget, append a dispatch, or mutate memory')
  }
  const contract = store.prepareEvaluation(project.id, ['A'], { session_id: 'new-project-chat', started_at: at(5), assignment: 'Re-evaluate A' })
  assert.deepEqual(contract.evaluated_run_ids, ['A'])
  assert.equal(contract.evaluation_contract.config_revision, project.config_revision)
  assert.match(contract.evaluation_contract.assignment_sha256, /^[a-f0-9]{64}$/)
  assert.equal(store.prepareEvaluation(project.id, undefined).evaluated_run_ids, undefined)
  assert.deepEqual(store.prepareEvaluation(project.id, []).evaluated_run_ids, [])
  const foreign = store.createProject({ name: 'Other', metrics: [metric] })
  store.recordDispatch(foreign.id, { role: 'execute', status: 'completed', run_id: 'foreign', started_at: at(1), ended_at: at(2) }, { session_id: 'main' })
  assert.throws(() => store.prepareEvaluation(project.id, ['foreign'], { session_id: 'main', started_at: at(5) }), /this project/)
  store.recordDispatch(project.id, { role: 'evaluate', status: 'completed', run_id: 'legacy', started_at: at(5), ended_at: at(7) })
  assert.equal(new ResearchStore({ home: store.home }).listDispatches(project.id).at(-1).evaluation.coverage, 'unknown')
})

test('current-loop foreign owners are rejected while explicit pre-loop project work remains reusable', t => {
  const { store, project } = fixture(t)
  store.recordDispatch(project.id, { role: 'execute', status: 'completed', run_id: 'history', started_at: at(1), ended_at: at(2), loop_run_id: 'old' }, { session_id: 'other-chat' })
  const active = store.setLoop(project.id, { enabled: true, owner_session_id: 'main' })
  const later = new Date(Date.parse(active.loop.started_at) + 1).toISOString()
  const prepareAt = new Date(Date.parse(active.loop.started_at) + 2).toISOString()
  for (const [id, loop, owner] of [['owner-mismatch', active.loop.run_id, 'other'], ['loop-mismatch', 'other', 'main'], ['valid', active.loop.run_id, 'main']]) {
    store.recordDispatch(project.id, { role: 'execute', status: 'completed', run_id: id, started_at: active.loop.started_at, ended_at: later, loop_run_id: loop }, { session_id: owner })
  }
  for (const id of ['owner-mismatch', 'loop-mismatch']) assert.throws(() => store.prepareEvaluation(project.id, [id], { session_id: 'main', started_at: prepareAt }), /different or unknown current/)
  assert.deepEqual(store.prepareEvaluation(project.id, ['history', 'valid'], { session_id: 'main', started_at: prepareAt }).evaluated_run_ids, ['history', 'valid'])
})

test('an explicit supplementary dispatch preserves round, patience and best while ordinary empty evaluations still stop', () => {
  const execution = execute('A', 2, { loop_run_id: 'L' })
  const prior = evaluate(['A'], { loop_run_id: 'L', evaluation_contract: { loop_started_at: at(0) } })
  const supplement = evaluate(['A'], { run_id: 'followup', loop_run_id: 'L', started_at: at(8), ended_at: at(9), evaluation_mode: 'supplementary', evaluation_contract: { metric: 'RMSE', metric_definition: metric, config_revision: 1, group_id: 'validation', loop_started_at: at(0), supplementary_evidence: [{ execution_run_id: 'A', evaluation_run_id: prior.run_id, point_id: 'performance-A' }] } })
  const points = [point()]
  const dispatches = [execution, prior, supplement]
  assert.equal(classifyEvaluation(supplement, points, { dispatches }).outcome, 'supplementary')
  const loop = { ...LOOP_DEFAULTS, enabled: true, started_at: at(0), run_id: 'L', max_rounds: 5, max_minutes: 60, config_revision: 1 }
  const before = computeLoopStatus(loop, [metric], [execution, prior], points, () => Date.parse(at(10)))
  const after = computeLoopStatus(loop, [metric], dispatches, points, () => Date.parse(at(10)))
  for (const key of ['rounds_completed', 'rounds_without_improvement', 'best', 'stop_reason', 'should_continue']) assert.deepEqual(after[key], before[key], key)
  assert.equal(after.rounds_completed, 1)
  assert.equal(after.should_continue, true)
  const cycle = summarizeCycle(dispatches, points)
  assert.equal(cycle.completed_evaluations, 1)
  assert.equal(cycle.completed_evaluation_dispatches, 2)
  assert.equal(cycle.awaiting_count, 0)
  assert.deepEqual(cycle.evaluations_without_result, [])
  const ordinary = { ...supplement, evaluation_mode: 'measurement' }
  const orderedOnce = computeLoopStatus(loop, [metric], [execution, prior, ordinary], points, () => Date.parse(at(10)))
  assert.equal(orderedOnce.stop_reason, null, 'an ordinary evaluation of A that registered nothing is one miss')
  assert.deepEqual(orderedOnce.unresolved_evaluations, [{ run_ids: ['A'], attempts: 1, remaining: 1 }])
  const orderedTwice = computeLoopStatus(loop, [metric], [execution, prior, ordinary, { ...ordinary, run_id: 'followup-2', started_at: at(9), ended_at: at(10) }], points, () => Date.parse(at(11)))
  assert.equal(orderedTwice.stop_reason, 'evaluation_missing_result')
  for (const [runs, evidence] of [
    [[execution, supplement], points],
    [[execution, prior, supplement], []],
    [dispatches, [point({ retracted: true })]],
    [dispatches, [point({ source: { valid: false } })]],
    [dispatches, [point({ project_config_revision: 2 })]],
    [dispatches, [point({ group_id: 'other' })]],
    [[execution, { ...prior, parent_session_id: 'foreign-main' }, supplement], points],
    [[execution, { ...prior, loop_run_id: 'other' }, supplement], points],
    [[execution, { ...prior, ended_at: at(10) }, supplement], points],
  ]) assert.equal(classifyEvaluation(supplement, evidence, { dispatches: runs }).outcome, 'missing_result')
  const mixed = { ...supplement, evaluated_run_ids: ['A', 'B'], evaluation_contract: { ...supplement.evaluation_contract, supplementary_evidence: [...supplement.evaluation_contract.supplementary_evidence, { execution_run_id: 'B', evaluation_run_id: prior.run_id, point_id: 'performance-A' }] } }
  const mixedRuns = [execution, execute('B', 4, { loop_run_id: 'L' }), prior, mixed]
  assert.equal(classifyEvaluation(mixed, points, { dispatches: mixedRuns }).outcome, 'missing_result', 'A measured result for A cannot close unmeasured B through supplementary mode')
  const mixedOnce = computeLoopStatus(loop, [metric], mixedRuns, points, () => Date.parse(at(10)))
  assert.equal(mixedOnce.stop_reason, null)
  assert.deepEqual(mixedOnce.unresolved_evaluations, [{ run_ids: ['A', 'B'], attempts: 1, remaining: 1 }])
  assert.equal(computeLoopStatus(loop, [metric], [...mixedRuns, { ...mixed, run_id: 'followup-mixed-2', started_at: at(9), ended_at: at(10) }], points, () => Date.parse(at(11))).stop_reason, 'evaluation_missing_result')
  const historicalPrior = { ...prior, parent_session_id: 'later-chat', loop_run_id: 'later', evaluation_contract: { loop_started_at: at(3) } }
  assert.equal(classifyEvaluation(supplement, points, { dispatches: [execution, historicalPrior, supplement] }).outcome, 'supplementary', 'Explicit history may be evaluated from a later run while prior coverage is still checked')
})

test('supplementary preflight freezes valid prior evidence and refuses unmeasured/mixed scopes without changing the ledger', t => {
  const { store, project } = fixture(t)
  const stamp = Date.now(), time = offset => new Date(stamp + offset).toISOString()
  for (const run_id of ['A', 'B']) store.recordDispatch(project.id, { role: 'execute', status: 'completed', run_id, started_at: time(-3000), ended_at: time(-2000) }, { session_id: 'main' })
  const event = store.appendEvent(project.id, { type: 'fixture', summary: 'Synthetic measured result' })
  const node = store.saveNode(project.id, { title: 'Measured result', body: 'Offline fixture', source_event_ids: [event.id] })
  const score = store.appendPerformance(project.id, { node_id: node.id, node_revision: node.revision, label: 'A', metric: 'RMSE', value: 1, direction: 'minimize', endpoint: 'fixture', evaluation: 'fixed-validation', expect_config_revision: project.config_revision, evaluated_run_ids: ['A'] }, { role: 'evaluate', session_id: 'prior' })
  const priorScope = store.prepareEvaluation(project.id, ['A'], { started_at: time(-1000), session_id: 'main' })
  store.recordDispatch(project.id, { ...priorScope, role: 'evaluate', status: 'completed', run_id: 'prior', started_at: time(-1000), ended_at: time(1000) }, { session_id: 'main' })
  store._mutate(project.id, state => { state.project.loop.delivery = { phase: 'completed', token: 'historical-delivery' }; return true })
  const options = { session_id: 'main', started_at: time(2000), evaluation_mode: 'supplementary' }
  const before = JSON.stringify(store.snapshot(project.id))
  for (const scope of [undefined, [], ['B'], ['A', 'B'], ['missing']]) {
    assert.throws(() => store.prepareEvaluation(project.id, scope, options))
    assert.equal(JSON.stringify(store.snapshot(project.id)), before)
  }
  assert.throws(() => store.prepareEvaluation(project.id, ['A'], { ...options, evaluation_mode: 'forged' }), /evaluation_mode/)
  const supplement = store.prepareEvaluation(project.id, ['A'], options)
  assert.equal(supplement.evaluation_mode, 'supplementary', 'Disabled-loop delivery history does not block an ordinary supplementary follow-up')
  assert.deepEqual(supplement.evaluation_contract.supplementary_evidence, [{ execution_run_id: 'A', evaluation_run_id: 'prior', point_id: score.id }])
  store.recordDispatch(project.id, { ...supplement, role: 'evaluate', status: 'completed', run_id: 'supplement', started_at: time(2000), ended_at: time(3000) }, { session_id: 'main' })
  assert.equal(new ResearchStore({ home: store.home }).listDispatches(project.id).at(-1).evaluation.outcome, 'supplementary')
  assert.deepEqual(store.cycle(project.id).executions_awaiting_evaluation.map(item => item.run_id), ['B'])
  store._mutate(project.id, state => { state.performance.find(item => item.id === score.id).retracted = true; return true })
  assert.equal(store.listDispatches(project.id).at(-1).evaluation.outcome, 'missing_result', 'Persisted prior references are revalidated instead of becoming permanent exemption flags')
})

test('supplementary live capability cannot write duplicate metrics even through a direct tool invocation', async t => {
  const f = await toolFixture(t, ['A'], { evaluation_mode: 'supplementary' })
  const result = await f.invoke('qsar_performance_record', { node_id: 'fixture-node', node_revision: 1, label: 'Duplicate', metric: 'RMSE', value: 1, direction: 'minimize' })
  assert.equal(result.isError, true)
  assert.match(JSON.stringify(result), /Supplementary audits cannot register/)
  assert.equal(f.store.listPerformance(f.project.id).length, 0)
  assert.deepEqual(evaluationRunIds(f.agent), ['A'], 'Scope remains available to read-only recomputation tools')
})

test('an evaluation that ended without a valid result is tolerated once per execution set, settled by a later measured one, and a second miss stops the loop', () => {
  const loop = { ...LOOP_DEFAULTS, enabled: true, started_at: at(0), run_id: 'L', max_rounds: 5, max_minutes: 60, config_revision: 1 }
  const contract = { metric: 'RMSE', metric_definition: metric, config_revision: 1, group_id: 'validation', loop_started_at: at(0) }
  const run = id => execute(id, 2, { loop_run_id: 'L' })
  const miss = (ids, name, from, to) => evaluate(ids, { run_id: name, loop_run_id: 'L', started_at: at(from), ended_at: at(to), evaluation_contract: contract })
  const retry = evaluate(['A'], { loop_run_id: 'L', started_at: at(8), ended_at: at(10), evaluation_contract: contract })
  const retryPoint = point({ created_at: at(9) })
  const status = (dispatches, points = []) => computeLoopStatus(loop, [metric], dispatches, points, () => Date.parse(at(20)))
  // One miss: the loop goes on, the execution still awaits evaluation, and the status names what is unresolved.
  const once = status([run('A'), miss(['A'], 'miss-1', 3, 4)])
  assert.equal(once.stop_reason, null)
  assert.equal(once.should_continue, true)
  assert.deepEqual(once.unresolved_evaluations, [{ run_ids: ['A'], attempts: 1, remaining: 1 }])
  assert.equal(summarizeCycle([run('A'), miss(['A'], 'miss-1', 3, 4)], []).awaiting_count, 1)
  // A fresh evaluation of the same execution that is measured settles the earlier miss and counts as a round.
  const settled = status([run('A'), miss(['A'], 'miss-1', 3, 4), retry], [retryPoint])
  assert.equal(settled.rounds_completed, 1)
  assert.equal(settled.unresolved_evaluations, undefined)
  assert.equal(settled.stop_reason, null)
  // A second miss for the same execution stops the loop.
  const twice = status([run('A'), miss(['A'], 'miss-1', 3, 4), miss(['A'], 'miss-2', 5, 6)])
  assert.equal(twice.stop_reason, 'evaluation_missing_result')
  assert.deepEqual(twice.unresolved_evaluations, [{ run_ids: ['A'], attempts: 2, remaining: 0 }])
  // Misses on different executions are not pooled; a measured evaluation of B does not settle A's miss.
  const apart = status([run('A'), run('B'), miss(['A'], 'miss-A', 3, 4), miss(['B'], 'miss-B', 5, 6)])
  assert.equal(apart.stop_reason, null)
  assert.deepEqual(apart.unresolved_evaluations.map(group => group.run_ids).sort(), [['A'], ['B']])
  const other = evaluate(['B'], { run_id: 'evaluation-B', loop_run_id: 'L', started_at: at(8), ended_at: at(10), evaluation_contract: contract })
  const unsettled = status([run('A'), run('B'), miss(['A'], 'miss-A', 3, 4), other], [point({ id: 'performance-B', provenance: { role: 'EVALUATE', session_id: 'evaluation-B' }, created_at: at(9), evaluated_run_ids: ['B'] })])
  assert.deepEqual(unsettled.unresolved_evaluations, [{ run_ids: ['A'], attempts: 1, remaining: 1 }])
  // Evaluations that declare no execution are never settled by a later one and share one group.
  assert.equal(status([run('A'), miss(undefined, 'blind-1', 3, 4)]).stop_reason, null)
  assert.equal(status([run('A'), miss(undefined, 'blind-1', 3, 4), miss(undefined, 'blind-2', 5, 6)]).stop_reason, 'evaluation_missing_result')
  // Evidence that was registered but is not valid (here a point whose source did not verify) is not a tolerated miss: it still stops the loop at once.
  assert.equal(status([run('A'), evaluate(['A'], { loop_run_id: 'L', started_at: at(5), ended_at: at(7), evaluation_contract: contract })], [point({ source: { valid: false } })]).stop_reason, 'evaluation_missing_result')
  // A failed or cancelled dispatch is still a dispatch failure, not a tolerated miss.
  assert.equal(status([run('A'), { ...miss(['A'], 'broken', 3, 4), status: 'failed' }]).stop_reason, 'dispatch_failed')
})

test('ORCHESTRATOR is told to re-dispatch one fresh EVALUATE for the same run after an evaluation without a valid result, and to keep the runs it did not evaluate', () => {
  const dispatches = [execute('A'), evaluate(['A'], { run_id: 'miss-1', evaluation_contract: { config_revision: 1, metric: 'RMSE', metric_definition: metric, group_id: 'validation' } })]
  const cycle = summarizeCycle(dispatches, [])
  const note = cycleNote({ id: 'evaluate', label: 'EVALUATE' }, 'miss-1', cycle)
  assert.match(note, /finished without registering a measured result \(evidence outcome: missing_result\)/)
  assert.match(note, /dispatch ONE fresh EVALUATE for the same run ID in evaluated_run_ids/)
  assert.match(note, /numerical tolerance instead of exact equality/)
  assert.match(note, /second evaluation of the same execution without a valid result stops automatic work as evaluation_missing_result/)
  assert.doesNotMatch(cycleNote({ id: 'evaluate', label: 'EVALUATE' }, 'ok', summarizeCycle([execute('A'), evaluate(['A'], { run_id: 'ok', evaluation_contract: { config_revision: 1, metric: 'RMSE', metric_definition: metric, group_id: 'validation' } })], [point({ provenance: { role: 'EVALUATE', session_id: 'ok' } })])), /dispatch ONE fresh EVALUATE/)
})
