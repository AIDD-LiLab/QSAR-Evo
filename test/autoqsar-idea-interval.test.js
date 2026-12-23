import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { ResearchStore } from '../src/autoqsar/research-store.js'
import { loopForContext } from '../src/autoqsar/role-plugin.js'
import { AUTOMATIC_ITERATION_POLICY, GUIDED_MAIN_POLICY } from '../src/autoqsar/research-mode.js'
import { agentsText, loopFieldsMarkup } from '../src/autoqsar/ui/agents.js'

const pause = () => new Promise(resolve => setTimeout(resolve, 4))

// A guided project whose rounds are real measured evaluations (synthetic plumbing, no scientific claim).
function fixture(t, settings = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'idea-interval-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const workspace = path.join(root, 'workspace'); fs.mkdirSync(workspace)
  const store = new ResearchStore({ home: path.join(root, 'home') })
  const project = store.createProject({ name: 'IDEA interval fixture', workspace, metrics: [{ name: 'error', direction: 'minimize' }], research: { mode: 'guided', brief: { goal: 'Synthetic', data_location: 'input.csv', endpoint: 'Synthetic assay', target_column: 'value', measurement_context: 'Synthetic units', validation_goal: 'Fixed validation', task_type: 'regression' } } })
  store.setLoop(project.id, { enabled: true, owner_session_id: 'main', max_rounds: 6, max_dispatches: 20, ...settings })
  const record = (role, id, budget, extra = {}) => store.recordDispatch(project.id, { role, run_id: id, status: 'completed', started_at: store.getProject(project.id).loop.started_at, loop_run_id: budget.run_id, ...(budget.delivery ? { delivery_token: budget.delivery.token } : {}), ...extra }, { session_id: 'main' })
  const node = session_id => {
    const event = store.appendEvent(project.id, { type: 'fixture', summary: 'Synthetic plumbing evidence' })
    return store.saveNode(project.id, { title: 'Synthetic evidence', body: 'No scientific claim.', source_event_ids: [event.id] }, { session_id, role: 'evaluate' })
  }
  const idea = async id => { await pause(); const budget = store.reserveLoopDispatch(project.id, 'main', 'idea'); record('idea', `i${id}`, budget); await pause() }
  const develop = async (id, value) => {
    await pause()
    const execution = store.reserveLoopDispatch(project.id, 'main', 'execute'); record('execute', `x${id}`, execution)
    const evaluation = store.reserveLoopDispatch(project.id, 'main', 'evaluate')
    const started_at = new Date().toISOString(), source = node(`e${id}`)
    store.appendPerformance(project.id, { node_id: source.id, node_revision: source.revision, label: `config-${id}`, metric: 'error', value, direction: 'minimize', endpoint: 'fixture', evaluation: 'fixed-validation', expect_config_revision: project.config_revision, evaluated_run_ids: [`x${id}`] }, { session_id: `e${id}`, role: 'evaluate' })
    record('evaluate', `e${id}`, evaluation, { started_at, evaluated_run_ids: [`x${id}`] })
    await pause()
  }
  return { store, project, idea, develop }
}

test('the setting is validated, written per confirmation, and cannot change while a run is active', t => {
  const { store, project } = fixture(t, { idea_interval: 2 })
  assert.equal(store.getProject(project.id).loop.idea_interval, 2)
  for (const bad of [-1, 11, 1.5, 'x']) assert.throws(() => store.setLoop(project.id, { idea_interval: bad }), /IDEA proposal interval/)
  assert.throws(() => store.setLoop(project.id, { idea_interval: 3, owner_session_id: 'main' }), /Confirm a new run to change how often an IDEA proposal is required/)
  assert.equal(store.setLoop(project.id, { idea_interval: 2, owner_session_id: 'main' }).loop.idea_interval, 2, 'repeating the same value is not a change')
  store.setLoop(project.id, { enabled: true, restart: true, owner_session_id: 'main', idea_interval: 3 })
  assert.equal(store.getProject(project.id).loop.idea_interval, 3)
  store.setLoop(project.id, { enabled: true, restart: true, owner_session_id: 'main' })
  assert.equal(store.getProject(project.id).loop.idea_interval, 0, 'a new confirmation without the field starts with no requirement')
})

test('without an interval nothing changes: no status fields and EXECUTE needs no IDEA', async t => {
  const { store, project, develop } = fixture(t)
  const status = store.loopStatus(project.id)
  assert.equal('idea_due' in status, false); assert.equal('idea_interval' in status, false)
  await develop('1', 0.9)
  assert.equal(store.loopStatus(project.id).rounds_completed, 1)
})

test('a fresh IDEA proposal is required at the start and after every interval of measured rounds, and EXECUTE is refused until then', async t => {
  const { store, project, idea, develop } = fixture(t, { idea_interval: 2 })
  let status = store.loopStatus(project.id)
  assert.deepEqual({ interval: status.idea_interval, due: status.idea_due, since: status.rounds_since_idea }, { interval: 2, due: true, since: 0 })
  assert.throws(() => store.reserveLoopDispatch(project.id, 'main', 'execute'), /IDEA proposal is due before the next experiment[^]*Dispatch qsar_idea/)
  assert.equal(store.getProject(project.id).loop.dispatches_started, 0, 'a refused call consumes no dispatch slot')
  assert.match(loopForContext(status).instruction, /^An IDEA proposal is due now/)
  await idea('1')
  status = store.loopStatus(project.id)
  assert.equal(status.idea_due, false)
  assert.doesNotMatch(loopForContext(status).instruction, /IDEA proposal is due now/)
  await develop('1', 0.9)
  status = store.loopStatus(project.id)
  assert.deepEqual({ rounds: status.rounds_completed, due: status.idea_due, since: status.rounds_since_idea }, { rounds: 1, due: false, since: 1 })
  await develop('2', 0.8)
  status = store.loopStatus(project.id)
  assert.deepEqual({ rounds: status.rounds_completed, due: status.idea_due, since: status.rounds_since_idea }, { rounds: 2, due: true, since: 2 })
  assert.throws(() => store.reserveLoopDispatch(project.id, 'main', 'execute'), /IDEA proposal is due/)
  assert.equal(store.reserveLoopDispatch(project.id, 'main', 'idea').dispatches_started > 0, true, 'IDEA itself is never gated')
  await pause()
  store.recordDispatch(project.id, { role: 'idea', run_id: 'i2', status: 'completed', started_at: store.getProject(project.id).loop.started_at, loop_run_id: store.getProject(project.id).loop.run_id }, { session_id: 'main' })
  await pause()
  assert.equal(store.loopStatus(project.id).idea_due, false)
  await develop('3', 0.7)
})

test('a failed or unfinished IDEA does not satisfy the requirement, and the last experiment may run when IDEA no longer fits the budget', async t => {
  const failed = fixture(t, { idea_interval: 1 })
  const budget = failed.store.reserveLoopDispatch(failed.project.id, 'main', 'idea')
  failed.store.recordDispatch(failed.project.id, { role: 'idea', run_id: 'i-failed', status: 'failed', started_at: failed.store.getProject(failed.project.id).loop.started_at, loop_run_id: budget.run_id }, { session_id: 'main' })
  assert.equal(failed.store.loopStatus(failed.project.id).stop_reason, 'dispatch_failed')
  const tight = fixture(t, { idea_interval: 1, max_dispatches: 5 })
  await tight.idea('1')
  await tight.develop('1', 0.9)
  const status = tight.store.loopStatus(tight.project.id)
  assert.equal(status.idea_due, true)
  assert.equal(status.max_dispatches - status.dispatches_started, 2)
  assert.equal(tight.store.reserveLoopDispatch(tight.project.id, 'main', 'execute').dispatches_started, 4, 'two calls left cannot hold IDEA, an experiment and its evaluation: run the last experiment')
})

test('final delivery is never gated by the requirement', async t => {
  const { store, project, idea, develop } = fixture(t, { idea_interval: 1, max_rounds: 1, delivery_requested: true })
  await idea('1')
  await develop('1', 0.9)
  const status = store.loopStatus(project.id)
  assert.equal(status.selection_stop_reason, 'max_rounds')
  assert.equal(status.delivery.phase, 'execute_ready')
  assert.equal(status.idea_due, false)
  assert.equal(store.reserveLoopDispatch(project.id, 'main', 'execute').delivery.phase, 'executing')
})

test('ORCHESTRATOR is told about the requirement in its policies and the loop form offers it for guided runs only', () => {
  assert.match(AUTOMATIC_ITERATION_POLICY, /idea_due true, the runtime requires a fresh IDEA proposal before the next EXECUTE/)
  assert.match(GUIDED_MAIN_POLICY, /status\.idea_interval[^]*status\.idea_due[^]*does not keep choosing candidates alone/)
  assert.match(GUIDED_MAIN_POLICY, /ORCHESTRATOR never edits or writes files in guided mode/)
  for (const language of ['en', 'zh']) {
    const t = key => agentsText(language, key)
    const guided = loopFieldsMarkup({ idea_interval: 2 }, [], t, 'guided')
    assert.match(guided, /name="idea_interval"[^>]*min="0" max="10"[^>]*value="2"/)
    assert.match(loopFieldsMarkup({}, [], t, 'guided'), /name="idea_interval"[^>]*value="0"/, 'an unset value shows the no-requirement default')
    assert.doesNotMatch(loopFieldsMarkup({ idea_interval: 2 }, [], t, 'expert'), /idea_interval/)
    assert.notEqual(t('loopIdeaInterval'), 'loopIdeaInterval')
  }
})
