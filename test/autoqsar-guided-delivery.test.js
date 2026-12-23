import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { ResearchStore } from '../src/autoqsar/research-store.js'
import { createMemoryTools } from '../src/autoqsar/memory-plugin.js'
import { researchAgent } from './helpers/research-agent.mjs'
import { loopFieldsMarkup, agentsText } from '../src/autoqsar/ui/agents.js'

function fixture(t, settings = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guided-delivery-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const workspace = path.join(root, 'workspace'); fs.mkdirSync(workspace)
  const store = new ResearchStore({ home: path.join(root, 'home') })
  const project = store.createProject({ name: 'Delivery fixture', workspace, metrics: [{ name: 'error', direction: 'minimize' }], research: { mode: 'guided', brief: { goal: 'Synthetic delivery', data_location: 'input.csv', endpoint: 'Synthetic assay', target_column: 'value', measurement_context: 'Synthetic units', validation_goal: 'Fixed validation', task_type: 'regression' } } })
  store.setLoop(project.id, { enabled: true, owner_session_id: 'main', max_rounds: 1, max_dispatches: 4, delivery_requested: true, ...settings })
  const record = (role, id, budget, extra = {}) => store.recordDispatch(project.id, { role, run_id: id, status: 'completed', started_at: store.getProject(project.id).loop.started_at, loop_run_id: budget.run_id, ...(budget.delivery ? { delivery_token: budget.delivery.token } : {}), ...extra }, { session_id: 'main' })
  const node = (session_id, artifacts = []) => {
    const event = store.appendEvent(project.id, { type: 'fixture', summary: 'Synthetic plumbing evidence' })
    return store.saveNode(project.id, { title: 'Synthetic evidence', body: 'No scientific claim.', source_event_ids: [event.id], artifacts }, { session_id, role: 'evaluate' })
  }
  const develop = (id = '1', value = 1) => {
    const execution = store.reserveLoopDispatch(project.id, 'main', 'execute'); record('execute', `x${id}`, execution)
    const evaluation = store.reserveLoopDispatch(project.id, 'main', 'evaluate')
    const started_at = new Date().toISOString()
    const source = node(`e${id}`)
    store.appendPerformance(project.id, { node_id: source.id, node_revision: source.revision, label: `config-${id}`, metric: 'error', value, direction: 'minimize', endpoint: 'fixture', evaluation: 'fixed-validation', expect_config_revision: project.config_revision, evaluated_run_ids: [`x${id}`] }, { session_id: `e${id}`, role: 'evaluate' })
    record('evaluate', `e${id}`, evaluation, { started_at, evaluated_run_ids: [`x${id}`] })
  }
  return { store, project, workspace, develop, record, node }
}

test('confirmed soft stop permits exactly one execution and one audit; no new round or metric, replay is idempotent', t => {
  const f = fixture(t); const { store, project } = f
  f.develop()
  let status = store.loopStatus(project.id)
  assert.equal(status.selection_stop_reason, 'max_rounds')
  assert.equal(status.delivery.phase, 'execute_ready')
  assert.equal(status.rounds_completed, 1)
  assert.throws(() => store.reserveLoopDispatch(project.id, 'other', 'execute'), /another/)
  assert.throws(() => store.reserveLoopDispatch(project.id, 'main', 'evaluate'), /Delivery stage/)
  const execution = store.reserveLoopDispatch(project.id, 'main', 'execute')
  assert.throws(() => store.reserveLoopDispatch(project.id, 'main', 'execute'), /Delivery stage/)
  const completed = f.record('execute', 'delivery-x', execution)
  assert.equal(f.record('execute', 'delivery-x', execution).id, completed.id)
  assert.throws(() => f.record('execute', 'different-x', execution), /consumed/)
  const evaluation = store.reserveLoopDispatch(project.id, 'main', 'evaluate')
  assert.equal(evaluation.dispatches_started, 4)
  assert.throws(() => store.reserveLoopDispatch(project.id, 'main', 'evaluate'), /stopped/)
  assert.throws(() => store.appendPerformance(project.id, {}), /Delivery cannot/)
  const artifacts = ['model.bin', 'predictions.csv', 'predict.py', 'final_manifest.json'].map(name => { fs.writeFileSync(path.join(f.workspace, name), 'fixture'); return { path: name, role: 'input' } })
  fs.writeFileSync(path.join(f.workspace, 'final_manifest.json'), JSON.stringify({ schema_version: 'qsar-evo-delivery-v1', selected_point_id: evaluation.delivery.selection.point_id, selection_node_id: evaluation.delivery.selection.node_id, selection_node_revision: evaluation.delivery.selection.node_revision, model_path: 'model.bin', predictions_path: 'predictions.csv', prediction_entrypoint: 'predict.py' }))
  const source = f.node('delivery-e', artifacts)
  const args = { node_id: source.id, node_revision: source.revision, selected_point_id: evaluation.delivery.selection.point_id, verified: true, artifacts }
  const cap = { token: evaluation.delivery.token, run_id: evaluation.run_id }
  assert.throws(() => store.recordDelivery(project.id, args, { session_id: 'foreign' }, cap), /this evaluator/)
  assert.throws(() => store.recordDelivery(project.id, { ...args, artifacts: artifacts.filter(item => item.path !== 'final_manifest.json') }, { session_id: 'delivery-e' }, cap), /final_manifest/)
  fs.writeFileSync(path.join(f.workspace, 'model.bin'), 'changed after audit')
  assert.throws(() => store.recordDelivery(project.id, args, { session_id: 'delivery-e' }, cap), /fingerprint/)
  fs.writeFileSync(path.join(f.workspace, 'model.bin'), 'fixture')
  store.recordDelivery(project.id, args, { session_id: 'delivery-e' }, cap)
  assert.throws(() => store.recordDelivery(project.id, args, { session_id: 'delivery-e' }, cap), /already/)
  f.record('evaluate', 'delivery-e', evaluation, { evaluated_run_ids: ['delivery-x'] })
  status = store.loopStatus(project.id)
  assert.equal(status.stop_reason, 'delivery_completed')
  assert.equal(status.should_continue, false)
  assert.equal(status.rounds_completed, 1)
  assert.equal(store.listPerformance(project.id).length, 1)
  assert.equal(store.cycle(project.id).completed_evaluations, 1)
  assert.equal(store.cycle(project.id).awaiting_count, 0)
  assert.equal(new ResearchStore({ home: store.home }).loopStatus(project.id).delivery.phase, 'completed')
})

test('large model files are fully fingerprinted; completed delivery becomes invalid after file or selection changes', t => {
  const f = fixture(t); f.develop()
  f.record('execute', 'final-x', f.store.reserveLoopDispatch(f.project.id, 'main', 'execute'))
  const evaluation = f.store.reserveLoopDispatch(f.project.id, 'main', 'evaluate')
  const largeModel = Buffer.alloc(9 * 1024 * 1024, 71)
  fs.writeFileSync(path.join(f.workspace, 'model.bin'), largeModel)
  fs.writeFileSync(path.join(f.workspace, 'predictions.csv'), 'id,prediction\nfixture,1\n')
  fs.writeFileSync(path.join(f.workspace, 'predict.py'), '# synthetic fixture')
  // A manifest written under the earlier schema name stays valid.
  fs.writeFileSync(path.join(f.workspace, 'final_manifest.json'), JSON.stringify({ schema_version: 'autoqsar-delivery-v1', selected_point_id: evaluation.delivery.selection.point_id, selection_node_id: evaluation.delivery.selection.node_id, selection_node_revision: evaluation.delivery.selection.node_revision, model_path: 'model.bin', predictions_path: 'predictions.csv', prediction_entrypoint: 'predict.py' }))
  const artifacts = ['model.bin', 'predictions.csv', 'predict.py', 'final_manifest.json'].map(path => ({ path, role: 'input' }))
  const node = f.node('final-e', artifacts)
  assert.match(node.artifacts.find(item => item.path === 'model.bin').sha256, /^[a-f0-9]{64}$/)
  f.store.recordDelivery(f.project.id, { node_id: node.id, node_revision: node.revision, selected_point_id: evaluation.delivery.selection.point_id, verified: true, artifacts }, { session_id: 'final-e' }, { token: evaluation.delivery.token, run_id: evaluation.run_id })
  f.record('evaluate', 'final-e', evaluation, { evaluated_run_ids: ['final-x'] })
  assert.equal(f.store.loopStatus(f.project.id).stop_reason, 'delivery_completed')
  largeModel[largeModel.length - 1] = 72
  fs.writeFileSync(path.join(f.workspace, 'model.bin'), largeModel)
  assert.equal(f.store.loopStatus(f.project.id).stop_reason, 'delivery_invalidated')
  assert.equal(f.store.loopStatus(f.project.id).should_continue, false)
  largeModel[largeModel.length - 1] = 71
  fs.writeFileSync(path.join(f.workspace, 'model.bin'), largeModel)
  assert.equal(f.store.loopStatus(f.project.id).stop_reason, 'delivery_completed')
  f.store.retractPerformance(f.project.id, evaluation.delivery.selection.point_id, { reason: 'Synthetic invalidation after delivery' }, { source: 'desktop-user', role: 'HUMAN' })
  assert.equal(f.store.loopStatus(f.project.id).stop_reason, 'delivery_invalidated')
})

test('target and patience stops retain bounded delivery; authorization and total dispatch budget are never inferred', t => {
  for (const [settings, expected] of [
    [{ max_rounds: 10, target: 2 }, 'target_reached'],
    [{ max_rounds: 10, patience: 1, max_dispatches: 6 }, 'no_improvement'],
  ]) {
    const f = fixture(t, settings); f.develop()
    if (expected === 'no_improvement') f.develop('2', 1)
    assert.equal(f.store.loopStatus(f.project.id).selection_stop_reason, expected)
    assert.equal(f.store.loopStatus(f.project.id).delivery.phase, 'execute_ready')
  }
  const noConsent = fixture(t, { delivery_requested: false }); noConsent.develop()
  assert.equal(noConsent.store.loopStatus(noConsent.project.id).stop_reason, 'max_rounds')
  assert.throws(() => noConsent.store.reserveLoopDispatch(noConsent.project.id, 'main', 'execute'), /stopped/)
  const scarce = fixture(t, { max_dispatches: 3 }); scarce.develop()
  assert.equal(scarce.store.loopStatus(scarce.project.id).stop_reason, 'delivery_budget')
  assert.throws(() => scarce.store.reserveLoopDispatch(scarce.project.id, 'main', 'execute'), /stopped/)
})

test('hard stops, stale recovery, retracted selection and missing audit never reopen model selection or delivery', t => {
  for (const reason of ['user_stopped', 'time_limit', 'dispatch_failed', 'main_failed', 'main_blocked', 'specialist_limit', 'app_restarted']) {
    const f = fixture(t); f.develop(); f.store.haltLoop(f.project.id, reason)
    assert.equal(f.store.loopStatus(f.project.id).stop_reason, reason)
    assert.throws(() => f.store.reserveLoopDispatch(f.project.id, 'main', 'execute'), /stopped/)
  }
  const f = fixture(t); f.develop()
  const execution = f.store.reserveLoopDispatch(f.project.id, 'main', 'execute')
  assert.deepEqual(f.store.pauseInterruptedLoops(), [f.project.id])
  assert.equal(f.store.loopStatus(f.project.id).stop_reason, 'app_restarted')
  f.store.setLoop(f.project.id, { enabled: true, restart: true, owner_session_id: 'main' })
  assert.equal(f.store.getProject(f.project.id).loop.delivery_requested, false, 'Fresh consent required; an old authorization is not silently reused')
  assert.throws(() => f.record('execute', 'stale', execution), /Stale/)
  const missing = fixture(t); missing.develop()
  missing.record('execute', 'dx', missing.store.reserveLoopDispatch(missing.project.id, 'main', 'execute'))
  missing.record('evaluate', 'de', missing.store.reserveLoopDispatch(missing.project.id, 'main', 'evaluate'))
  assert.equal(missing.store.loopStatus(missing.project.id).stop_reason, 'delivery_failed')
  const changed = fixture(t); changed.develop()
  changed.store.retractPerformance(changed.project.id, changed.store.listPerformance(changed.project.id)[0].id, { reason: 'Synthetic invalidation' }, { source: 'desktop-user', role: 'HUMAN' })
  assert.equal(changed.store.loopStatus(changed.project.id).should_continue, false)
  assert.equal(changed.store.loopStatus(changed.project.id).stop_reason, 'evaluation_missing_result', 'a withdrawn measurement still stops the loop at once')
  const stopped = fixture(t); stopped.develop()
  stopped.store.setLoop(stopped.project.id, { enabled: false, delivery_requested: false })
  assert.equal(stopped.store.loopStatus(stopped.project.id).enabled, false, 'Stop cannot be rejected because the checkbox changed')
})

test('first live evaluator can persist five metrics before dispatch completion, without protocol drift or cross-evaluator inference', async t => {
  const f = fixture(t, { max_rounds: 3 })
  f.store.setLoop(f.project.id, { enabled: false })
  const metrics = ['error', 'aux1', 'aux2', 'aux3', 'aux4'].map(name => ({ name, direction: 'minimize' }))
  const project = f.store.updateProject(f.project.id, { metrics, expect_revision: f.project.config_revision })
  f.store.setLoop(project.id, { enabled: true, owner_session_id: 'main' })
  const loop = f.store.getProject(project.id).loop
  const ctx = new Context(); await ctx.plugin(SystemPrompt); await ctx.plugin(ToolRuntime)
  await ctx.plugin({ inject: ['tools'], apply(ctx) { for (const tool of createMemoryTools({ userQuestions: {} }, { store: f.store })) ctx.tools.register(tool) } })
  t.after(() => ctx.fiber.dispose())
  const { agent } = await researchAgent(t, ctx, { workspace: f.workspace, evaluationScope: [], evaluationContext: { run_id: loop.run_id } })
  const source = f.node(agent.id)
  const invoke = (name, args, caller = agent) => ctx.tools.execute({ name, arguments: args, callId: `fixture-${name}`, agent: caller, signal: new AbortController().signal })
  const input = { node_id: source.id, node_revision: source.revision, label: 'Synthetic selected candidate', metric: 'error', value: 1, direction: 'minimize', expect_config_revision: project.config_revision }
  assert.equal((await invoke('qsar_performance_record', input)).isError, true)
  assert.equal((await invoke('qsar_performance_record', { ...input, endpoint: 'fixture', evaluation: 'fixed split' })).isError, false)
  assert.equal((await invoke('qsar_project_read', {})).value.active_comparison.endpoint, 'fixture')
  const other = await researchAgent(t, ctx, { workspace: f.workspace, id: 'different-evaluator', evaluationScope: [], evaluationContext: { run_id: loop.run_id } })
  assert.equal((await invoke('qsar_project_read', {}, other.agent)).value.active_comparison, null)
  assert.equal((await invoke('qsar_performance_record', { ...input, metric: 'aux1' }, other.agent)).isError, true)
  for (const metric of metrics.slice(1)) {
    const result = await invoke('qsar_performance_record', { ...input, metric: metric.name })
    assert.equal(result.isError, false, JSON.stringify(result.content))
    assert.equal(result.value.evaluation, 'fixed split')
  }
  assert.equal((await invoke('qsar_performance_record', { ...input, evaluation: 'different split' })).isError, true)
  assert.equal(f.store.listPerformance(project.id).length, 5)
  f.store.setLoop(project.id, { enabled: true, restart: true, owner_session_id: 'main' })
  assert.equal((await invoke('qsar_project_read', {})).value.active_comparison, null)
})

test('desktop confirmation exposes explicit bilingual delivery authorization, unchecked for historical settings', () => {
  for (const language of ['zh', 'en']) {
    const render = settings => loopFieldsMarkup(settings, [], key => agentsText(language, key), 'guided')
    assert.match(render({}), /name="delivery_requested">/)
    assert.match(render({ delivery_requested: true }), /name="delivery_requested" checked/)
    assert.match(render({}), language === 'zh' ? /保存最终模型/ : /Save the final model/)
  }
})
