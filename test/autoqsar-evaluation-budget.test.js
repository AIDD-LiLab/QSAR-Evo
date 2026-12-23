import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { ResearchStore } from '../src/autoqsar/research-store.js'
import { guidedDispatchTiming, ideaTimeCapMs } from '../src/autoqsar/role-plugin.js'

test('guided experiments preserve an independent evaluation slot and rejected reservations do not spend it', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aq-evaluation-reserve-'))
  t.after(() => fs.rmSync(home, { force: true, recursive: true }))
  const store = new ResearchStore({ home })
  const project = store.createProject({ name: 'Reserved evaluation', metrics: [{ name: 'RMSE', direction: 'minimize' }], research: { mode: 'guided', brief: { goal: 'Predict assay measurements', data_location: 'data.csv', target_column: 'y', endpoint: 'Assay response', measurement_context: 'Measured assay units', validation_goal: 'New compound groups', task_type: 'regression' } } })
  store.setLoop(project.id, { enabled: true, owner_session_id: 'main', max_dispatches: 2 })
  assert.throws(() => store.reserveLoopDispatch(project.id, 'main', 'idea'), /independent evaluation/)
  assert.equal(store.getProject(project.id).loop.dispatches_started, 0)
  assert.equal(store.reserveLoopDispatch(project.id, 'main', 'execute').dispatches_started, 1)
  assert.throws(() => store.reserveLoopDispatch(project.id, 'main', 'execute'), /reserved evaluation slot/)
  assert.equal(store.getProject(project.id).loop.dispatches_started, 1)
  assert.throws(() => store.reserveLoopDispatch(project.id, 'other', 'evaluate'), /another research conversation/)
  assert.equal(store.reserveLoopDispatch(project.id, 'main', 'evaluate').dispatches_started, 2)
  assert.equal(store.loopStatus(project.id).stop_reason, 'dispatch_limit')
  assert.throws(() => store.reserveLoopDispatch(project.id, 'main', 'evaluate'), /stopped/)
})

test('expert mode retains its existing dispatch allowance', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aq-expert-budget-'))
  t.after(() => fs.rmSync(home, { force: true, recursive: true }))
  const store = new ResearchStore({ home })
  const project = store.createProject({ name: 'Expert scope', metrics: [{ name: 'RMSE', direction: 'minimize' }] })
  store.setLoop(project.id, { enabled: true, owner_session_id: 'main', max_dispatches: 1 })
  assert.throws(() => store.reserveLoopDispatch(project.id, 'main', 'invented'), /Unknown research role/)
  assert.equal(store.reserveLoopDispatch(project.id, 'main', 'execute').dispatches_started, 1)
})

test('guided time slices leave time for evaluation and handoff without enlarging the confirmed deadline', () => {
  const now = Date.parse('2026-10-14T18:00:00Z')
  const status = { enabled: true, started_at: new Date(now).toISOString(), max_minutes: 10 }
  const idea = guidedDispatchTiming('idea', status, () => now)
  const execute = guidedDispatchTiming('execute', status, () => now)
  const evaluate = guidedDispatchTiming('evaluate', status, () => now)
  assert.equal(idea.hardMs, 108_000, 'a ten-minute run gives IDEA 18% of the time left, below its three-minute cap')
  assert.equal(idea.workUntil, now + 72_000, 'IDEA reserves a 36 s handoff, a third of its window when that is less than 45 s')
  assert.ok(execute.hardMs < 600_000 && execute.hardMs > idea.hardMs)
  assert.equal(execute.workUntil, now + execute.hardMs - 30_000, 'other specialists keep the 30 s handoff reserve')
  for (const window of [idea, execute, evaluate]) {
    assert.ok(window.workUntil > now)
    assert.ok(window.workUntil < now + window.hardMs)
    assert.ok(now + window.hardMs <= now + 600_000)
  }
  const nearlyDone = { ...status, started_at: new Date(now - 580_000).toISOString() }
  assert.throws(() => guidedDispatchTiming('execute', nearlyDone, () => now), /Too little time/)
  assert.throws(() => guidedDispatchTiming('idea', nearlyDone, () => now), /Too little time/)
  // A long run is where the cap shows: three minutes of work and handoff, with 45 s kept for the ranked handoff.
  const long = guidedDispatchTiming('idea', { ...status, max_minutes: 240 }, () => now)
  assert.equal(long.hardMs, 180_000)
  assert.equal(long.workUntil, now + 135_000)
  assert.equal(guidedDispatchTiming('execute', { ...status, max_minutes: 240 }, () => now).hardMs, 0.65 * 240 * 60_000, 'the EXECUTE time slice is unchanged')
  // An operator override gives IDEA more time on a long run, within bounds, and never touches the other roles.
  const longStatus = { ...status, max_minutes: 600 }
  assert.equal(guidedDispatchTiming('idea', longStatus, () => now, { AUTOQSAR_IDEA_TIME_CAP_MS: '600000' }).hardMs, 600_000)
  assert.equal(guidedDispatchTiming('idea', longStatus, () => now, { AUTOQSAR_IDEA_TIME_CAP_MS: '600000' }).workUntil, now + 555_000)
  for (const bad of [undefined, '', 'abc', '59999', '3600001', '-5', '1e6', '180000.5', '99999999999']) assert.equal(ideaTimeCapMs({ AUTOQSAR_IDEA_TIME_CAP_MS: bad }), 180_000, String(bad))
  assert.equal(ideaTimeCapMs({ AUTOQSAR_IDEA_TIME_CAP_MS: ' 120000 ' }), 120_000)
  assert.equal(ideaTimeCapMs({}), 180_000)
  assert.equal(guidedDispatchTiming('idea', { ...status, max_minutes: 100 }, () => now, { AUTOQSAR_IDEA_TIME_CAP_MS: '3600000' }).hardMs, Math.floor(100 * 60_000 * 0.18), 'the run share still limits it')
  assert.equal(guidedDispatchTiming('idea', longStatus, () => now, { AUTOQSAR_IDEA_TIME_CAP_MS: '3600000' }).hardMs, 3_600_000, 'a long run can use the whole override')
  assert.equal(guidedDispatchTiming('execute', longStatus, () => now, { AUTOQSAR_IDEA_TIME_CAP_MS: '600000' }).hardMs, 0.65 * 600 * 60_000)
  assert.equal(guidedDispatchTiming('evaluate', nearlyDone, () => now).hardMs, 20_000)
  assert.equal(guidedDispatchTiming('execute', { enabled: false }, () => now), null)
  assert.throws(() => guidedDispatchTiming('execute', { ...status, started_at: 'invalid' }, () => now), /deadline is unavailable/)
})

test('a run preserves its first stop cause across later deadlines and cancellation, while confirmed restart opens a new cause', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aq-first-stop-'))
  t.after(() => fs.rmSync(home, { force: true, recursive: true }))
  const store = new ResearchStore({ home })
  const project = store.createProject({ name: 'Stop cause audit', metrics: [{ name: 'RMSE', direction: 'minimize' }] })
  const first = store.setLoop(project.id, { enabled: true, owner_session_id: 'main' }).loop.run_id
  store.haltLoop(project.id, 'specialist_limit', first)
  store.haltLoop(project.id, 'time_limit', first)
  store.haltLoop(project.id, 'dispatch_failed', first)
  assert.equal(store.loopStatus(project.id).stop_reason, 'specialist_limit')
  assert.equal(store.getProject(project.id).loop.halt_reason, 'specialist_limit')
  store.setLoop(project.id, { enabled: false, expected_run_id: first })
  store.haltLoop(project.id, 'user_stopped', first)
  assert.equal(store.loopStatus(project.id).enabled, false, 'Explicit Stop still disables the loop')
  assert.equal(store.loopStatus(project.id).stop_reason, 'specialist_limit', 'Stopping an already halted run does not erase its original failure')

  const second = store.setLoop(project.id, { enabled: true, restart: true, owner_session_id: 'main' }).loop.run_id
  assert.notEqual(second, first)
  assert.equal(store.getProject(project.id).loop.halt_reason, null)
  store.haltLoop(project.id, 'time_limit', first)
  assert.equal(store.getProject(project.id).loop.halt_reason, null, 'An old run callback cannot stop its replacement')
  store.haltLoop(project.id, 'user_stopped', second)
  store.haltLoop(project.id, 'time_limit', second)
  assert.equal(store.loopStatus(project.id).stop_reason, 'user_stopped', 'A genuine user cancellation remains the first cause in its new run')

  const third = store.setLoop(project.id, { enabled: true, restart: true, owner_session_id: 'main' }).loop.run_id
  store.haltLoop(project.id, 'time_limit', third)
  assert.equal(store.loopStatus(project.id).stop_reason, 'time_limit', 'A new run can independently reach a new limit')
})
