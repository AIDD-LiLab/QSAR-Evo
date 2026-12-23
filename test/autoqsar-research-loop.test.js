import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'node:http'
import test from 'node:test'
import { createDesktopHandler } from '../src/autoqsar/desktop-plugin.js'
import { createRecorder } from '../src/autoqsar/recorder.js'
import { buildAgentActivity } from '../src/autoqsar/agent-activity.js'
import { loopButtonState, loopDialogMarkup, renderAgents } from '../src/autoqsar/ui/agents.js'
import { LOOP_DEFAULTS, ResearchStore, computeLoopStatus as computeStatus, normalizeLoop } from '../src/autoqsar/research-store.js'
import { loopForContext, registerLoopController, researchContextForAgent } from '../src/autoqsar/role-plugin.js'

// Automatic iteration: ORCHESTRATOR keeps running rounds until a budget, a target or a stagnation limit says stop.
// A round is one completed independent EVALUATE; everything here is synthetic plumbing, not a scientific result.
const minimize = [{ name: 'RMSE', direction: 'minimize', unit: 'u', description: 'Error' }]
const maximize = [{ name: 'R2', direction: 'maximize', unit: '', description: 'Fit' }]
const at = minute => `2026-01-01T00:${String(minute).padStart(2, '0')}:00.000Z`
const evaluation = minute => ({ role: 'evaluate', run_id: `e${minute}`, status: 'completed', started_at: at(minute - 1), ended_at: at(minute) })
const point = (metric, value, minute, extra = {}) => ({ metric, value, created_at: at(minute), label: `m${minute}`, iteration: minute, retracted: false, group_id: 'fixed-validation', ...(metric === 'R2' ? maximize[0] : minimize[0]), metric_definition: metric === 'R2' ? maximize[0] : minimize[0], source: { valid: true }, provenance: { session_id: `e${minute + 1}`, role: 'EVALUATE' }, ...extra })
const computeLoopStatus = (...args) => computeStatus(...args, () => Date.parse(at(29)))
const on = (overrides = {}) => ({ ...LOOP_DEFAULTS, enabled: true, started_at: at(0), max_minutes: 60, ...overrides })

test('settings are validated, bounded and start a new budget when the loop is switched on', () => {
  assert.deepEqual(normalizeLoop({}), LOOP_DEFAULTS)
  const clock = () => 'NOW'
  const enabled = normalizeLoop({ owner_session_id: 'main-A', enabled: true, max_rounds: 4, patience: 3, target: '0.55', metric: 'RMSE' }, LOOP_DEFAULTS, minimize, clock)
  assert.deepEqual(enabled, { ...LOOP_DEFAULTS, enabled: true, max_rounds: 4, patience: 3, target: 0.55, metric: 'RMSE', started_at: 'NOW' })
  // Saving other settings keeps the running budget; a restart (or switching off and on again) opens a new one.
  assert.equal(normalizeLoop({ patience: 2 }, enabled, minimize, () => 'LATER').started_at, 'NOW')
  assert.equal(normalizeLoop({ restart: true }, enabled, minimize, () => 'LATER').started_at, 'LATER')
  assert.equal(normalizeLoop({ enabled: false }, enabled, minimize).enabled, false)
  for (const bad of [{ max_rounds: 0 }, { max_rounds: 21 }, { max_rounds: 2.5 }, { patience: 0 }, { patience: 11 }, { target: 'high' }, { enabled: 'yes' }, { metric: 'Missing' }, []]) {
    assert.throws(() => normalizeLoop(bad, LOOP_DEFAULTS, minimize), error => error.status === 400, JSON.stringify(bad))
  }
})

test('only measured evaluations consume completed rounds; a missing result is tolerated once and a second one stops automatic work', () => {
  const loop = on({ max_rounds: 2 })
  const status = computeLoopStatus(loop, minimize, [evaluation(5)], [point('RMSE', 1, 4)])
  assert.equal(status.rounds_completed, 1)
  assert.equal(status.should_continue, true)
  const done = computeLoopStatus(loop, minimize, [evaluation(5), evaluation(9)], [point('RMSE', 1, 4), point('RMSE', 0.8, 8)])
  assert.equal(done.rounds_completed, 2)
  assert.equal(done.stop_reason, 'max_rounds')
  assert.equal(done.rounds_remaining, 0)
  const empty = computeLoopStatus(loop, minimize, [evaluation(5)], [])
  assert.equal(empty.rounds_completed, 0)
  assert.equal(empty.stop_reason, null, 'one evaluation without a valid result leaves ORCHESTRATOR room to dispatch a fresh one')
  assert.equal(empty.should_continue, true)
  assert.deepEqual(empty.unresolved_evaluations, [{ run_ids: [], attempts: 1, remaining: 1 }])
  const twice = computeLoopStatus(loop, minimize, [evaluation(5), evaluation(9)], [])
  assert.equal(twice.rounds_completed, 0)
  assert.equal(twice.stop_reason, 'evaluation_missing_result')
  assert.equal(twice.should_continue, false)
  assert.deepEqual(twice.unresolved_evaluations, [{ run_ids: [], attempts: 2, remaining: 0 }])
  assert.equal(computeLoopStatus(loop, minimize, [evaluation(5)], [point('RMSE', 1, 4)]).unresolved_evaluations, undefined, 'a measured round leaves nothing unresolved')
})

test('rounds without improvement stop the loop, respecting the metric direction and retractions', () => {
  const loop = on({ max_rounds: 10, patience: 2 })
  const rounds = [evaluation(10), evaluation(20), evaluation(30)]
  const better = computeLoopStatus(loop, minimize, rounds, [point('RMSE', 1.0, 9), point('RMSE', 0.8, 19), point('RMSE', 0.9, 29)])
  assert.equal(better.rounds_without_improvement, 1)
  assert.equal(better.should_continue, true)
  assert.deepEqual(better.best, { value: 0.8, label: 'm19', iteration: 19 })
  const stuck = computeLoopStatus(loop, minimize, rounds, [point('RMSE', 1.0, 9), point('RMSE', 1.0, 19), point('RMSE', 1.2, 29)])
  assert.equal(stuck.stop_reason, 'no_improvement')
  // A retracted point is not an improvement.
  const retracted = computeLoopStatus(loop, minimize, rounds, [point('RMSE', 1.0, 9), point('RMSE', 0.2, 19, { retracted: true }), point('RMSE', 1.1, 29)])
  assert.equal(retracted.stop_reason, 'evaluation_missing_result', 'registered evidence that is not valid is not a tolerated miss: it stops the loop at once')
  assert.equal(retracted.best.value, 1.0)
  // The store lists points without the retracted ones and passes them separately: the withdrawn point still makes its evaluation a hard miss.
  const visible = [point('RMSE', 1.0, 9), point('RMSE', 1.1, 29)], withdrawn = [point('RMSE', 0.2, 19, { retracted: true })]
  assert.equal(computeStatus(loop, minimize, rounds, visible, () => Date.parse(at(29))).stop_reason, null, 'unseen, the evaluation looks like a tolerated miss')
  assert.equal(computeStatus(loop, minimize, rounds, visible, () => Date.parse(at(29)), withdrawn).stop_reason, 'evaluation_missing_result')
  // For a metric where higher is better the same numbers mean the opposite.
  const higher = computeLoopStatus(on({ max_rounds: 10, patience: 2, metric: 'R2' }), maximize, rounds, [point('R2', 0.5, 9), point('R2', 0.6, 19), point('R2', 0.7, 29)])
  assert.equal(higher.rounds_without_improvement, 0)
  assert.equal(higher.best.value, 0.7)
  // Another metric's results never count.
  const other = computeLoopStatus(loop, minimize, rounds, [point('MAE', 1, 9), point('MAE', 2, 19)])
  assert.equal(other.measurable, false)
  assert.equal(other.should_continue, false)
})

test('reaching the target stops the loop in either direction', () => {
  const low = computeLoopStatus(on({ target: 0.6 }), minimize, [evaluation(10)], [point('RMSE', 0.59, 9)])
  assert.equal(low.stop_reason, 'target_reached')
  assert.equal(computeLoopStatus(on({ target: 0.6 }), minimize, [evaluation(10)], [point('RMSE', 0.7, 9)]).should_continue, true)
  const high = computeLoopStatus(on({ target: 0.8, metric: 'R2' }), maximize, [evaluation(10)], [point('R2', 0.81, 9)])
  assert.equal(high.stop_reason, 'target_reached')
})

test('failed, unfinished and untracked evaluation points cannot change best, target or patience', () => {
  const loop = on({ max_rounds: 10, patience: 2, target: 0.2 })
  const verified = [point('RMSE', 1, 4), point('RMSE', 1, 14), point('RMSE', 1.1, 24)]
  const completed = [evaluation(5), evaluation(15), evaluation(25)]
  for (const status of ['failed', 'cancelled', 'running', 'untracked']) {
    // The partial result predates all valid results and would otherwise remain
    // the apparent best and falsely reset the first round's improvement count.
    const pending = { ...point('RMSE', 0.1, 2), id: 'partial' }
    const dispatches = status === 'untracked' ? completed : [{ ...evaluation(3), status }, ...completed]
    const points = [pending, ...verified]
    const before = structuredClone({ dispatches, points })
    const result = computeLoopStatus(loop, minimize, dispatches, points)
    assert.equal(result.best.value, 1, status)
    assert.equal(result.rounds_completed, 3, status)
    assert.equal(result.rounds_without_improvement, 2, status)
    assert.equal(result.stop_reason, ['failed', 'cancelled'].includes(status) ? 'dispatch_failed' : 'no_improvement', status)
    assert.deepEqual({ dispatches, points }, before, 'Eligibility is a view; partial evidence and failure history are preserved')
  }
  const pending = point('RMSE', 0.1, 8)
  const result = computeLoopStatus(on({ target: 0.2 }), minimize, [evaluation(5), { ...evaluation(9), status: 'running' }], [verified[0], pending])
  assert.equal(result.should_continue, true, 'A partial point cannot satisfy the target')
  assert.equal(result.best.value, 1)
  assert.equal(computeLoopStatus(on(), minimize, [], [pending]).measurable, false)
})

test('completed historical evidence remains the baseline and failed historical evidence is excluded', () => {
  const loop = on({ started_at: at(10), group_id: 'fixed-validation', max_rounds: 10 })
  const result = computeLoopStatus(loop, minimize, [evaluation(5), { ...evaluation(7), status: 'failed' }, evaluation(15)], [point('RMSE', 0.8, 4), point('RMSE', 0.1, 6), point('RMSE', 0.9, 14)])
  assert.equal(result.best.value, 0.8)
  assert.equal(result.rounds_completed, 1)
  assert.equal(result.rounds_without_improvement, 1)
})

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-loop-'))
  t.after(() => fs.rmSync(directory, { force: true, recursive: true }))
  const workspace = path.join(directory, 'A')
  fs.mkdirSync(workspace)
  const store = new ResearchStore({ home: path.join(directory, 'home') })
  const project = store.createProject({ name: 'Loop fixture', workspace, metrics: minimize })
  const agent = { id: 'main-A', options: {}, session: { header: { cwd: workspace } } }
  return { store, project, workspace, agent }
}

function measured(store, project, id, value) {
  const current = store.getProject(project.id)
  const started_at = new Date().toISOString()
  const event = store.appendEvent(project.id, { type: 'fixture', summary: 'Synthetic measured fixture', session_id: id })
  const node = store.saveNode(project.id, { title: id, body: 'Synthetic evidence', source_event_ids: [event.id] })
  store.appendPerformance(project.id, { node_id: node.id, node_revision: node.revision, label: id, metric: 'RMSE', direction: 'minimize', unit: 'u', endpoint: 'fixture', evaluation: 'fixed-validation', value, expect_config_revision: current.config_revision }, { session_id: id, role: 'EVALUATE' })
  store.recordDispatch(project.id, { role: 'evaluate', status: 'completed', run_id: id, started_at, ended_at: new Date(Date.now() + 1).toISOString(), loop_run_id: current.loop.run_id })
}

test('the store keeps the loop apart from the metric contract and reports its status', t => {
  const { store, project } = fixture(t)
  assert.deepEqual(store.getProject(project.id).loop, LOOP_DEFAULTS)
  assert.deepEqual(store.loopStatus(project.id), { enabled: false })
  const revision = store.getProject(project.id).config_revision
  const saved = store.setLoop(project.id, { owner_session_id: 'main-A', enabled: true, max_rounds: 2 })
  assert.equal(saved.loop.enabled, true)
  assert.equal(saved.loop.max_rounds, 2)
  assert.equal(saved.config_revision, revision, 'Loop settings are not a metric configuration revision')
  assert.equal(store.loopStatus(project.id).rounds_completed, 0)
  measured(store, project, 'r1', 1)
  measured(store, project, 'r2', 0.8)
  assert.equal(store.loopStatus(project.id).stop_reason, 'max_rounds')
  assert.throws(() => store.setLoop(project.id, { max_rounds: 99 }), error => error.status === 400)
  assert.equal(store.setLoop(project.id, { enabled: false }).loop.enabled, false)
  assert.deepEqual(store.loopStatus(project.id).enabled, false)
})

test('ORCHESTRATOR is told whether it may start another round, and by what rule', t => {
  const { store, project, agent } = fixture(t)
  const read = () => JSON.parse(researchContextForAgent(agent, { store })).loop
  assert.equal(read().enabled, false)
  assert.match(read().note, /user starts the next round/)
  store.setLoop(project.id, { owner_session_id: 'main-A', enabled: true, max_rounds: 1 })
  assert.equal(read().should_continue, true)
  assert.match(read().instruction, /Automatic iteration is ON/)
  measured(store, project, 'r1', 1)
  const stopped = read()
  assert.equal(stopped.stop_reason, 'max_rounds')
  assert.match(stopped.instruction, /has stopped: the maximum number of rounds was reached.*Do not start another round/s)
  assert.equal(loopForContext({ enabled: true, should_continue: false, stop_reason: 'target_reached' }).instruction.includes('target value was reached'), true)
})

function controller(t) {
  const f = fixture(t)
  const handlers = new Map()
  const on = (name, handler) => { handlers.set(name, handler); return () => handlers.delete(name) }
  const ctx = { root: { on }, on, logger: { warn() {} } }
  registerLoopController(ctx, f.store)
  const followups = []
  const agent = { ...f.agent, followup: message => followups.push(message) }
  handlers.get('agent/created')({ agent })
  const session = { id: agent.id, header: { cwd: f.workspace } }
  // The continuation is appended after the session has finished publishing the turn end, so it arrives a tick later.
  const end = async (kind = 'completed', target = session) => { handlers.get('session/event')(target, { type: 'turn/end', data: { reason: { kind } } }); await new Promise(resolve => setImmediate(resolve)) }
  return { ...f, followups, end, session }
}

test('a finished turn starts the next one only while the loop is on and unfinished', async t => {
  const c = controller(t)
  await c.end()
  assert.equal(c.followups.length, 0, 'Off: ORCHESTRATOR waits for the person')
  c.store.setLoop(c.project.id, { owner_session_id: 'main-A', enabled: true, max_rounds: 3 })
  for (const kind of ['aborted', 'error', 'blocked']) {
    c.store.setLoop(c.project.id, { enabled: true, restart: true, owner_session_id: 'main-A' })
    await c.end(kind)
    assert.equal(c.store.loopStatus(c.project.id).should_continue, false)
  }
  c.store.setLoop(c.project.id, { enabled: true, restart: true, owner_session_id: 'main-A' })
  await c.end('completed', { id: 'child', header: { cwd: c.workspace, parentSession: 'main-A' } })
  assert.equal(c.followups.length, 0, 'A stop, an error, a pending question or a specialist ending never restarts ORCHESTRATOR')
  await c.end()
  assert.equal(c.followups.length, 1)
  const message = c.followups[0]
  assert.equal(message.source.kind, 'plugin', 'The continuation is not mistaken for a human request')
  assert.match(message.content[0].text, /0 of at most 3 rounds are done/)
})

test('the loop leaves it to the person when ORCHESTRATOR stops starting anything, and ends at the budget', async t => {
  const c = controller(t)
  c.store.setLoop(c.project.id, { owner_session_id: 'main-A', enabled: true, max_rounds: 5 })
  await c.end(); await c.end()
  assert.equal(c.followups.length, 2)
  await c.end()
  assert.equal(c.followups.length, 2, 'Two turns in a row without any new specialist run end the automatic continuation')
  c.store.recordDispatch(c.project.id, { role: 'idea', status: 'completed', run_id: 'i1' })
  await c.end()
  assert.equal(c.followups.length, 2, 'A stopped no-progress run requires explicit restart')
  assert.equal(c.store.loopStatus(c.project.id).stop_reason, 'no_progress')
  c.store.setLoop(c.project.id, { max_rounds: 1, restart: true, owner_session_id: 'main-A' })
  measured(c.store, c.project, 'e1', 1)
  await c.end()
  assert.equal(c.followups.length, 2, 'The budget is spent: no further turn')
})

test('the loop settings travel through the same-origin API next to the agents summary', async t => {
  const f = fixture(t)
  const recorder = createRecorder({ store: f.store, fetchImpl: async () => { throw new Error('No model call is allowed in this test.') } })
  const handler = createDesktopHandler({ modelReadiness: async () => ({ state: 'configured' }), validateOwner: id => id === 'main-A', store: f.store, recorder, settings: { get: () => ({ preference: 'en' }) }, catalog: { items: [] } })
  const server = createServer((req, res) => { void handler(req, res) })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const origin = `http://127.0.0.1:${server.address().port}`
  t.after(async () => { recorder.stop(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) })
  const post = (value, headers = {}) => fetch(`${origin}/autoqsar/api/project/loop`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-AutoQSAR-Request': '1', Origin: origin, ...headers }, body: JSON.stringify(value) })
  const read = async () => (await fetch(`${origin}/autoqsar/api/agents?projectId=${f.project.id}`)).json()
  const first = await read()
  assert.deepEqual(first.loop.settings, LOOP_DEFAULTS)
  assert.deepEqual(first.loop.metrics, ['RMSE'])
  assert.equal(first.loop.status.enabled, false)
  const blocked = await post({ projectId: f.project.id, owner_session_id: 'main-A', expect_revision: f.project.config_revision, initial_prompt: 'Confirmed fixture', enabled: true, max_rounds: 3 })
  assert.equal(blocked.status, 409)
  assert.equal((await blocked.json()).code, 'RECORDER_REQUIRED')
  assert.equal((await read()).loop.status.enabled, false, 'Missing Recorder never activates automatic research')
  recorder.configure({ baseUrl: 'http://fixture.invalid/v1', model: 'local-recorder-fixture', authMode: 'none' })
  assert.equal((await post({ projectId: f.project.id, owner_session_id: 'main-A', expect_revision: f.project.config_revision, initial_prompt: 'Confirmed fixture', enabled: true, max_rounds: 3, patience: 2, target: 0.5, metric: 'RMSE' })).status, 200)
  const second = await read()
  assert.equal(second.loop.settings.enabled, true)
  assert.equal(second.loop.status.max_rounds, 3)
  assert.equal(second.loop.status.target, 0.5)
  const state = async () => (await fetch(`${origin}/autoqsar/api/state?projectId=${f.project.id}`)).json()
  assert.equal((await state()).loop_status.enabled, true, 'The page state carries the loop status for the top-bar button')
  assert.equal((await state()).loop_status.max_rounds, 3)
  assert.equal((await fetch(`${origin}/autoqsar/api/state`)).status, 200)
  assert.equal((await (await fetch(`${origin}/autoqsar/api/state`)).json()).loop_status, undefined, 'Without a project there is no loop status')
  assert.equal((await post({ projectId: f.project.id, max_rounds: 99 })).status, 400, 'Out-of-range settings are refused')
  assert.equal((await post({ projectId: f.project.id, enabled: false }, { 'X-AutoQSAR-Request': '' })).status, 403, 'Only the application page may change it')
  assert.equal((await read()).loop.settings.max_rounds, 3, 'Refused requests change nothing')
})

test('the Agents page keeps collaboration statistics without duplicating automatic-iteration controls', () => {
  const empty = buildAgentActivity({ dispatches: [], events: [] })
  const loop = (settings, status) => ({ settings: { ...LOOP_DEFAULTS, ...settings }, status, metrics: ['RMSE', 'R2'] })
  const off = renderAgents({ data: { ...empty, loop: loop({ max_rounds: 4 }, { enabled: false }) }, language: 'en' })
  assert.match(off, /No specialist agent has been dispatched yet/)
  const activity = buildAgentActivity({ dispatches: [{ id: 'dispatch-evaluation', role: 'evaluate', run_id: 'evaluation-A', label: 'Independent check', status: 'completed', started_at: at(1), ended_at: at(2) }], events: [] })
  const running = renderAgents({ data: { ...activity, loop: loop({ owner_session_id: 'main-A', enabled: true, max_rounds: 4 }, { enabled: true, rounds_completed: 1, max_rounds: 4, metric: 'RMSE', best: { value: 0.56123 }, should_continue: true, stop_reason: null }) }, language: 'en' })
  const stopped = renderAgents({ data: { ...activity, loop: loop({ enabled: true }, { enabled: true, rounds_completed: 4, max_rounds: 4, should_continue: false, stop_reason: 'no_improvement' }) }, language: 'en' })
  const chinese = renderAgents({ data: { ...activity, loop: loop({}, { enabled: false }) }, language: 'zh' })
  for (const html of [running, stopped, chinese]) {
    assert.match(html, /class="agent-stats"/)
    assert.match(html, /class="agent-table"/)
    assert.match(html, /class="agent-rounds"/)
    assert.match(html, /EVALUATE/)
    assert.match(html, /Independent check/)
  }
  assert.match(running, /Research rounds/)
  assert.match(running, /Specialist runs/)
  for (const html of [off, running, stopped, chinese]) {
    assert.doesNotMatch(html, /data-loop-panel|data-action="loop-(?:open|toggle|save|restart|dialog-start|dialog-save|dialog-stop)"|name="(?:max_rounds|patience|max_minutes|max_dispatches)"/)
    assert.doesNotMatch(html, /\sstyle=/, 'The page policy forbids inline styles')
  }
})

test('the chat button shows whether automatic iteration is off, running or stopped', () => {
  assert.deepEqual(loopButtonState(undefined, 'en'), { state: 'off', label: 'Auto-iterate' })
  assert.deepEqual(loopButtonState({ enabled: false }, 'en'), { state: 'off', label: 'Auto-iterate' })
  assert.deepEqual(loopButtonState({ enabled: true, rounds_completed: 2, max_rounds: 5, stop_reason: null }, 'en'), { state: 'on', label: 'Auto-iterating · 2/5' })
  assert.deepEqual(loopButtonState({ enabled: true, rounds_completed: 5, max_rounds: 5, stop_reason: 'max_rounds' }, 'en'), { state: 'stopped', label: 'Auto-iterate stopped' })
  assert.equal(loopButtonState({ enabled: false }, 'zh').label, '自动迭代')
  assert.equal(loopButtonState({ enabled: true, rounds_completed: 1, max_rounds: 3, stop_reason: null }, 'zh').label, '自动迭代中 · 1/3')
})

test('the start dialog asks what to work on, offers the limits and the action that fits the state', () => {
  const settings = { ...LOOP_DEFAULTS, max_rounds: 4 }
  const dialog = (overrides = {}) => loopDialogMarkup({ settings, status: { enabled: false }, metrics: ['RMSE', 'R2'], goal: 'Improve <RMSE> & report', language: 'en', ...overrides })
  const off = dialog()
  assert.match(off, /data-loop-dialog/)
  assert.match(off, /<textarea[^>]*name="goal"[^>]*>Improve &lt;RMSE&gt; &amp; report<\/textarea>/, 'The request is editable and escaped')
  assert.match(off, /name="max_rounds"[^>]*value="4"/)
  assert.match(off, /name="patience"/)
  assert.match(off, /<option value="R2">R2<\/option>/)
  assert.match(off, /data-action="loop-dialog-start"/)
  assert.doesNotMatch(off, /loop-dialog-stop/)
  const running = dialog({ settings: { ...settings, enabled: true }, status: { enabled: true, rounds_completed: 1, max_rounds: 4, stop_reason: null } })
  assert.match(running, /On: 1 of at most 4 rounds done/)
  assert.match(running, /data-action="loop-dialog-stop"/)
  assert.match(running, /data-action="loop-dialog-save"/)
  assert.doesNotMatch(running, /loop-dialog-start/, 'A running loop cannot be started a second time')
  const stopped = dialog({ settings: { ...settings, enabled: true }, status: { enabled: true, rounds_completed: 4, max_rounds: 4, stop_reason: 'max_rounds' } })
  assert.match(stopped, /data-action="loop-dialog-start"/)
  assert.match(stopped, /Start again/)
  assert.doesNotMatch(stopped, /loop-dialog-stop/)
  const chinese = dialog({ language: 'zh' })
  assert.match(chinese, /让 ORCHESTRATOR 做什么/)
  for (const html of [off, running, stopped, chinese]) assert.doesNotMatch(html, /\sstyle=|\son[a-z]+=/, 'The page policy forbids inline styles and handlers')
})

test('the page places its only automatic-iteration entry inside research chat and retains the start dialog wiring', () => {
  const root = new URL('../src/autoqsar/ui/', import.meta.url)
  const html = fs.readFileSync(new URL('index.html', root), 'utf8')
  const app = fs.readFileSync(new URL('app.js', root), 'utf8')
  assert.match(html, /id="auto-iterate"[^>]*data-action="loop-open"[^>]*hidden/, 'Hidden until a project is ready')
  assert.equal((html.match(/id="auto-iterate"/g) ?? []).length, 1)
  const chat = html.slice(html.indexOf('<section id="chat-panel"'), html.indexOf('</section>', html.indexOf('<section id="chat-panel"')))
  assert.match(chat, /id="chat-automation"[\s\S]*id="auto-iterate"/)
  assert.doesNotMatch(html.slice(html.indexOf('<header id="workspace-topbar"'), html.indexOf('</header>')), /auto-iterate/)
  assert.match(chat, /aria-haspopup="dialog"/)
  assert.match(chat, /aria-describedby="chat-automation-description"/)
  for (const action of ['loop-open', 'loop-dialog-start', 'loop-dialog-save', 'loop-dialog-stop']) assert.ok(app.includes(`'${action}'`), `${action} has a handler`)
  assert.match(app, /project\/loop/)
  assert.match(app, /restart: true/, 'Starting opens a new budget')
  assert.match(app, /sendToChat\(goal, expectedProject, expectedSession, expectedSessionGeneration\)/)
})

test('an ORCHESTRATOR turn cut off at the output limit continues the loop with a note, twice at most in a row, and only while the loop is on', async t => {
  const c = controller(t)
  await c.end('max-tokens')
  assert.equal(c.followups.length, 0, 'With the loop off a cut-off turn starts nothing and halts nothing')
  c.store.setLoop(c.project.id, { owner_session_id: 'main-A', enabled: true, max_rounds: 5 })
  await c.end('max-tokens')
  assert.equal(c.followups.length, 1)
  assert.equal(c.store.loopStatus(c.project.id).should_continue, true)
  assert.match(c.followups[0].content[0].text, /^Your previous turn reached the output limit and was cut off\. Continue from the saved state in a short turn.*Automatic iteration is on/s)
  await c.end('max-tokens')
  assert.equal(c.followups.length, 2, 'a second cut-off turn in a row is still tolerated')
  await c.end('max-tokens')
  assert.equal(c.followups.length, 2, 'a third one is a failure and starts nothing')
  assert.equal(c.store.loopStatus(c.project.id).stop_reason, 'main_failed')
  assert.equal(c.store.loopStatus(c.project.id).should_continue, false)
  // A cut-off turn of a specialist session is not ORCHESTRATOR's and starts nothing; other non-completed ends still halt at once.
  c.store.setLoop(c.project.id, { enabled: true, restart: true, owner_session_id: 'main-A' })
  await c.end('max-tokens', { id: 'child', header: { cwd: c.workspace, parentSession: 'main-A' } })
  assert.equal(c.followups.length, 2)
  await c.end('error')
  assert.equal(c.store.loopStatus(c.project.id).stop_reason, 'main_failed')
  // A new confirmed run starts counting again.
  c.store.setLoop(c.project.id, { enabled: true, restart: true, owner_session_id: 'main-A' })
  await c.end('max-tokens'); await c.end('max-tokens')
  assert.equal(c.followups.length, 4)
})
