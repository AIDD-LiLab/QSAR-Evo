import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createServer } from 'node:http'
import { ResearchStore, computeLoopStatus, LOOP_DEFAULTS } from '../src/autoqsar/research-store.js'
import { normalizeResearch, PREFERENCE_DEFAULTS, GUIDED_MAIN_POLICY, GUIDED_RESEARCH_POLICY, GUIDED_ROLE_POLICIES } from '../src/autoqsar/research-mode.js'
import { createDesktopHandler } from '../src/autoqsar/desktop-plugin.js'
import { createRecorder } from '../src/autoqsar/recorder.js'
import { researchContextForAgent, registerLoopController } from '../src/autoqsar/role-plugin.js'

const metric = { name: 'RMSE', direction: 'minimize', unit: 'u', description: 'Fixed development validation' }
const brief = { goal: 'Prioritize new compounds', data_location: 'assay.csv', endpoint: 'Solubility', target_column: 'solubility', measurement_context: 'log units, one assay batch', validation_goal: 'New scaffolds', task_type: 'regression' }
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qsar-mode-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const store = new ResearchStore({ home: path.join(root, 'home') })
  return { root, store }
}
const start = (store, project, extra = {}) => store.setLoop(project.id, { enabled: true, owner_session_id: 'main-A', expect_revision: project.config_revision, ...extra })

test('onboarding is durable, partial preference writes preserve other fields and never start projects', t => {
  const { store } = fixture(t)
  assert.deepEqual(store.snapshot().preferences, PREFERENCE_DEFAULTS)
  const project = store.createProject({ name: 'Historical expert', metrics: [metric] })
  const before = fs.readFileSync(path.join(store.projectsDirectory, project.id, 'project.json'), 'utf8')
  store.setPreferences({ onboarding_completed: true, experience: 'new', default_mode: 'guided' })
  store.setPreferences({ default_mode: 'expert' })
  assert.deepEqual(new ResearchStore({ home: store.home }).getPreferences(), { onboarding_completed: true, experience: 'new', default_mode: 'expert' })
  assert.equal(fs.readFileSync(path.join(store.projectsDirectory, project.id, 'project.json'), 'utf8'), before)
  assert.equal(store.getProject(project.id).research.mode, 'expert')
  assert.equal(store.loopStatus(project.id).enabled, false)
  assert.throws(() => store.setPreferences({ experience: 'invented' }), /Invalid/)
  const lock = path.join(store.directory, '.write-lock')
  fs.writeFileSync(lock, String(process.pid))
  assert.throws(() => store.setPreferences({ default_mode: 'guided' }), /busy/)
  fs.unlinkSync(lock)
})

test('guided drafts may remain scientifically incomplete, but the backend refuses automatic training', t => {
  const { store } = fixture(t)
  const project = store.createProject({ name: 'Clarify assay', metrics: [], research: { mode: 'guided', brief: { goal: 'Predict activity' } } })
  assert.equal(new ResearchStore({ home: store.home }).getProject(project.id).research.brief.goal, 'Predict activity')
  assert.throws(() => start(store, project), /Complete the biological research brief/)
  assert.equal(store.getProject(project.id).loop.enabled, false)
  const changed = store.updateProject(project.id, { metrics: [metric], research: { brief }, expect_revision: project.config_revision })
  assert.equal(start(store, changed).loop.enabled, true)
  const paused = store.updateProject(project.id, { research: { brief: { endpoint: 'A revised assay' } }, expect_revision: changed.config_revision })
  assert.equal(paused.loop.enabled, false)
  assert.equal(paused.loop.halt_reason, 'project_changed')
  assert.equal(paused.research.brief.data_location, brief.data_location)
  assert.deepEqual(paused.metrics, [metric])
  assert.throws(() => normalizeResearch({ brief: { task_type: 'unknown' } }), /Task type/)
})

test('research mode enters the per-step project context while old projects remain expert', t => {
  const { store } = fixture(t)
  const project = store.createProject({ name: 'Guided assay', metrics: [metric], research: { mode: 'guided', brief } })
  const agent = { id: 'main-A', options: {}, session: { header: { cwd: project.workspace } } }
  const packet = JSON.parse(researchContextForAgent(agent, { store }))
  assert.equal(packet.research.mode, 'guided')
  assert.deepEqual(packet.research.brief, brief)
  assert.match(packet.research.policy, /Do not ask them to choose architectures/)
  assert.match(packet.research.policy, /development validation only/)
  assert.match(packet.research.policy, /Local computation does not make the whole research workflow free or offline: model API calls may still incur charges and use the network/)
  assert.match(packet.research.policy, /do not browse the full model-candidate library, recommend a menu of metrics, or ask now for authorization of possible future training/)
  assert.match(packet.research.policy, /Queue the necessary normal Outbox questions, report what remains unconfirmed and end/)
  assert.match(packet.research.policy, /request the original column definition or formula instead of leading "confirmed" options based on guesses; distinguish log10\(S\), -log10\(S\), and values that are merely negative/)
  assert.equal(packet.loop.enabled, false)
})

test('a loop is owned by its confirmed conversation and all attempts consume its bounded dispatch budget', t => {
  const { store } = fixture(t)
  const project = store.createProject({ name: 'Bounded run', metrics: [metric] })
  const run = start(store, project, { max_dispatches: 2 }).loop
  assert.throws(() => store.reserveLoopDispatch(project.id, 'main-B'), /another research conversation/)
  assert.equal(store.getProject(project.id).loop.dispatches_started, 0)
  store.reserveLoopDispatch(project.id, 'main-A')
  store.reserveLoopDispatch(project.id, 'main-A')
  assert.equal(store.loopStatus(project.id).stop_reason, 'dispatch_limit')
  assert.throws(() => store.reserveLoopDispatch(project.id, 'main-A'), /stopped/)
  assert.throws(() => store.setLoop(project.id, { enabled: false, expected_run_id: 'old-run' }), error => error.status === 409)
  assert.throws(() => start(store, project, { restart: true, expect_revision: 0 }), error => error.status === 409)
  assert.equal(store.getProject(project.id).loop.run_id, run.run_id)
  const next = start(store, project, { restart: true, expected_run_id: run.run_id }).loop
  assert.notEqual(next.run_id, run.run_id)
  assert.equal(next.dispatches_started, 0)
})

test('old, invalid and incomparable scores cannot stop or improve a newly confirmed loop', () => {
  const time = '2026-10-14T00:00:00.000Z'
  const loop = { ...LOOP_DEFAULTS, enabled: true, started_at: time, target: 0.5, config_revision: 2, group_id: 'active', run_id: 'loop-A' }
  const score = { metric: 'RMSE', direction: 'minimize', unit: 'u', metric_definition: metric, project_config_revision: 2, group_id: 'active', value: 1, created_at: '2026-10-14T00:00:01.000Z', source: { valid: true }, provenance: { session_id: 'eval-A', role: 'EVALUATE' } }
  const evaluation = { role: 'evaluate', status: 'completed', loop_run_id: 'loop-A', run_id: 'eval-A', started_at: time, ended_at: '2026-10-14T00:00:02.000Z' }
  const values = [score, { ...score, group_id: 'other-split', value: 0.1 }, { ...score, project_config_revision: 1, value: 0.05 }, { ...score, source: { valid: false }, value: 0.01 }]
  const result = computeLoopStatus(loop, [metric], [evaluation], values, () => Date.parse(time) + 5000)
  assert.equal(result.best.value, 1)
  assert.equal(result.should_continue, true)
  const oldOnly = computeLoopStatus({ ...loop, group_id: null }, [metric], [], values.map(point => ({ ...point, created_at: '2020-01-01T00:00:00.000Z' })), () => Date.parse(time))
  assert.equal(oldOnly.best, null)
  assert.equal(oldOnly.should_continue, true)
  assert.equal(computeLoopStatus(loop, [metric], [], [], () => Date.parse(time) + 31 * 60_000).stop_reason, 'time_limit')
})

test('a queued continuation rechecks its run identity and is discarded after Stop or restart', async t => {
  const { store } = fixture(t)
  const project = store.createProject({ name: 'Continuation race', metrics: [metric] })
  const handlers = new Map()
  const on = (name, callback) => { handlers.set(name, callback); return () => handlers.delete(name) }
  registerLoopController({ root: { on }, on, logger: { warn() {} } }, store)
  const requests = []
  const agent = { id: 'main-A', options: {}, session: { header: { cwd: project.workspace } }, followup: value => requests.push(value) }
  handlers.get('agent/created')({ agent })
  const end = () => handlers.get('session/event')({ id: 'main-A', header: agent.session.header }, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  const first = start(store, project)
  end()
  store.setLoop(project.id, { enabled: false, expected_run_id: first.loop.run_id })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(requests.length, 0)
  start(store, project)
  end()
  start(store, project, { restart: true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(requests.length, 0)
})

test('the desktop requires a verified root session and the confirmed project revision before starting', async t => {
  const { store } = fixture(t)
  const project = store.createProject({ name: 'API scope', metrics: [metric] })
  const recorder = createRecorder({ store, fetchImpl: async () => { throw new Error('Network prohibited') } })
  recorder.configure({ baseUrl: 'http://fixture.invalid/v1', model: 'local-memory-fixture', authMode: 'none' })
  let connection = { state: 'missing-credential', reason: 'missing-credential' }, ownerValid = true, duringCheck = () => {}
  const handler = createDesktopHandler({ store, recorder, catalog: { items: [] }, validateOwner: id => id === 'main-A' && ownerValid, modelReadiness: async () => { duringCheck(); return connection } })
  const server = createServer((req, res) => { void handler(req, res) })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => { recorder.stop(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) })
  const origin = `http://127.0.0.1:${server.address().port}`
  const post = (route, body) => fetch(`${origin}/autoqsar/api/${route}`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', 'X-AutoQSAR-Request': '1' }, body: JSON.stringify(body) })
  assert.equal((await post('preferences', { onboarding_completed: true, experience: 'new', default_mode: 'guided' })).status, 200)
  const input = { projectId: project.id, enabled: true, owner_session_id: 'main-A', expect_revision: project.config_revision, expected_run_id: null, initial_prompt: 'Run the confirmed local fixture.' }
  assert.equal((await post('project/loop', { ...input, owner_session_id: 'other-project' })).status, 409)
  const missing = await post('project/loop', input)
  assert.equal(missing.status, 409)
  assert.equal((await missing.json()).code, 'MODEL_CONNECTION_REQUIRED')
  assert.equal(store.getProject(project.id).loop.enabled, false, 'Missing credentials cannot arm or start a run')
  connection = { state: 'configured', verification: 'not-tested' }
  duringCheck = () => { ownerValid = false }
  assert.equal((await post('project/loop', input)).status, 409)
  assert.equal(store.getProject(project.id).loop.enabled, false, 'A conversation that becomes busy during the check cannot own a new run')
  ownerValid = true; duringCheck = () => {}
  assert.equal((await post('project/loop', { ...input, expect_revision: 0 })).status, 409)
  assert.equal((await post('project/loop', input)).status, 200)
  assert.equal(store.getProject(project.id).loop.owner_session_id, 'main-A')
  assert.equal(store.loopStatus(project.id).awaiting_start, true)
  assert.equal(store.loopStatus(project.id).should_continue, false)
})

test('API confirmation cannot run old context and stores only a digest of its exact starting request', t => {
  const { store } = fixture(t)
  const project = store.createProject({ name: 'Activation fixture', metrics: [metric] })
  const prompt = 'Use the confirmed assay data.\nRun a bounded baseline.'
  const run = start(store, project, { initial_prompt: prompt }).loop
  assert.equal(run.awaiting_start, true)
  assert.equal(run.activation_hash.length, 64)
  assert.equal(JSON.stringify(run).includes(prompt), false)
  assert.throws(() => store.reserveLoopDispatch(project.id, 'main-A'), /stopped/)
  assert.equal(store.activateLoop(project.id, 'main-B', prompt), false)
  assert.equal(store.activateLoop(project.id, 'main-A', 'An old conversation request'), false)
  assert.equal(store.loopStatus(project.id).should_continue, false)
  assert.equal(store.activateLoop(project.id, 'main-A', prompt), true)
  assert.equal(store.loopStatus(project.id).should_continue, true)
  assert.equal(store.reserveLoopDispatch(project.id, 'main-A').dispatches_started, 1)
  start(store, project, { restart: true, initial_prompt: prompt })
  store.setLoop(project.id, { enabled: false })
  assert.equal(store.activateLoop(project.id, 'main-A', prompt), 'cancelled', 'A delayed UI send cannot reactivate a cancelled confirmation')
  assert.equal(store.getProject(project.id).loop.enabled, false)
})

test('application restart pauses unfinished runs once without changing budgets or reviving earlier failures', t => {
  const { store } = fixture(t)
  const active = store.createProject({ name: 'Interrupted active run', metrics: [metric] })
  const pending = store.createProject({ name: 'Interrupted pending request', metrics: [metric] })
  const failed = store.createProject({ name: 'Previously failed run', metrics: [metric] })
  start(store, active)
  store.reserveLoopDispatch(active.id, 'main-A')
  start(store, pending, { initial_prompt: 'Pending local research' })
  start(store, failed)
  store.haltLoop(failed.id, 'main_failed', store.getProject(failed.id).loop.run_id)
  const old = store.getProject(active.id).loop
  const reopened = new ResearchStore({ home: store.home })
  assert.deepEqual(new Set(reopened.pauseInterruptedLoops()), new Set([active.id, pending.id]))
  assert.equal(reopened.loopStatus(active.id).stop_reason, 'app_restarted')
  assert.equal(reopened.loopStatus(pending.id).should_continue, false)
  assert.equal(reopened.loopStatus(failed.id).stop_reason, 'main_failed')
  assert.equal(reopened.getProject(active.id).loop.run_id, old.run_id)
  assert.equal(reopened.getProject(active.id).loop.started_at, old.started_at)
  assert.equal(reopened.getProject(active.id).loop.dispatches_started, 1)
  assert.deepEqual(reopened.pauseInterruptedLoops(), [], 'Repeated recovery does not rewrite paused state')
  assert.throws(() => reopened.reserveLoopDispatch(active.id, 'main-A'), /stopped/)
  start(reopened, active, { restart: true })
  assert.equal(reopened.snapshot(active.id).project.loop.halt_reason, null, 'A normal read or UI refresh does not invoke startup recovery')
})

test('guided policies are bold about unexplored families and public retrieval, and protect held-out test material', () => {
  const { idea, execute } = GUIDED_ROLE_POLICIES
  // IDEA: portfolio, not a single cautious step; local and download components are in scope.
  assert.match(idea, /small ranked portfolio/)
  assert.match(idea, /three ranked proposals/)
  assert.match(idea, /no measured result in project memory/)
  assert.match(idea, /bolder complete pipeline/)
  assert.match(idea, /are fully in scope for guided EXECUTE\./)
  assert.match(idea, /The catalog flag requires_adapter never forbids a guided EXECUTE agent from implementing the method, and the ready flag does not establish that/)
  assert.doesNotMatch(idea, /historical metadata of a retired bundled runner/)
  assert.match(idea, /implementation class: bundled .*local .*download .*external/s)
  // IDEA: a bounded literature check is a standing step, not a rare escalation, and public web retrieval is allowed.
  assert.match(idea, /at the first proposal of a study, and again when/)
  assert.match(idea, /web_search and web_fetch/)
  assert.match(idea, /Public web retrieval is allowed/)
  // IDEA: a coverage ledger and a download-class decision replace "an unmeasured family" that a trivial variant could satisfy.
  assert.match(idea, /Coverage ledger first/)
  assert.match(idea, /which catalog entry IDs already have a measured result in this project and which do not/)
  assert.match(idea, /idsByImplementation/)
  assert.match(idea, /variants of measured IDs, not new IDs/)
  assert.match(idea, /built on a catalog entry ID that your ledger lists as unmeasured/)
  assert.match(idea, /a variant of a measured ID does not count/)
  assert.match(idea, /Download-class decision/)
  // Owner-approved tightening: the only valid reasons are a missing input, weights or code checked on their public page, or a figure from project records.
  assert.ok(idea.includes('When no download-class entry (implementation class download) has a measured result in this project, your three proposals must include one: the best-fitting unmeasured download entry, unless a required input is missing for every one of them'))
  assert.match(idea, /either ruled out on one ledger line or listed as open for later rounds/)
  assert.ok(idea.includes("A reason may only be (a) a required input that is missing (name the input); (b) weights or code that are unavailable or whose license forbids the use, established by opening the entry's public model card or package page with web_fetch in this dispatch"))
  assert.match(idea, /a page you did not open, or could not open, establishes nothing: mark it unverified and keep the entry in play/)
  assert.ok(idea.includes('(c) a figure taken from project records, cited by record ID, such as a measured runtime, a measured result or a recorded blocker that still applies'))
  assert.ok(idea.includes('A time, compute or cost claim without such a figure (for example "GPU-class compute" or "does not fit the remaining time") is not a reason'))
  assert.match(idea, /"cheaper variants first", "not needed", "no download required" or a recorded technical failure/)
  assert.doesNotMatch(idea, /a stated cost above the remaining budget|a named better-fitting download entry that is proposed instead/, 'the old escapes are gone')
  assert.match(idea, /when no download-class entry has a measured result, the best-fitting unmeasured one must be among the three proposals/)
  assert.match(idea, /feasibility line: the package or model identifier and revision to fetch; the weights size and license/)
  assert.match(idea, /expected CPU or GPU time/)
  assert.match(idea, /what EXECUTE must do/)
  assert.match(idea, /cited by that entry's ID and is never an outside-library alternative/)
  // The cost criterion has a counterweight: a reusable one-time cost is amortized and cost alone cannot rank an unmeasured family last.
  assert.doesNotMatch(idea, /Rank by objective value, uncertainty reduction and total cost/)
  assert.match(idea, /uncertainty reduction relative to cost/)
  assert.match(idea, /Cost alone never places an unmeasured-family candidate below a variant of the current leader/)
  assert.match(idea, /amortized over those rounds/)
  // The handoff stays short enough for IDEA's handoff reserve.
  assert.match(idea, /within about 2,500 words/)
  // ORCHESTRATOR passes the measured entry IDs and prefers a feasible download-class proposal while none is measured.
  assert.match(GUIDED_MAIN_POLICY, /the catalog entry IDs and families already tried/)
  assert.match(GUIDED_MAIN_POLICY, /no measured download-class entry, give its best download-class proposal priority over a further local variant/)
  // EXECUTE: builds local and download components inside a project-local environment and records provenance.
  assert.match(execute, /local or download are yours to implement; requires_adapter is not a blocker/)
  assert.match(execute, /project-local directory or virtual environment, never the host interpreter/)
  assert.match(execute, /SHA-256 in the manifest/)
  // ORCHESTRATOR keeps exploring after the baseline instead of walking one family.
  assert.match(GUIDED_MAIN_POLICY, /fewer than three structurally different families, representations or mechanisms measured/)
  assert.doesNotMatch(GUIDED_MAIN_POLICY, /Do not impose model quotas/)
  // Every guided role is told that held-out final-test material is off limits and a stricter contract wins.
  for (const text of [idea, execute, GUIDED_RESEARCH_POLICY]) {
    assert.match(text, /held-out final-test labels, scores, leaderboards/)
    assert.match(text, /stricter project contract/)
  }
  assert.match(GUIDED_RESEARCH_POLICY, /removed by canonical structure/)
  assert.doesNotMatch(GUIDED_RESEARCH_POLICY, /not new paid resources, data expansion/)
  // The policies stay generic: no dataset-specific names or fixed weights from a previous task.
  for (const text of [idea, execute, GUIDED_RESEARCH_POLICY, GUIDED_MAIN_POLICY]) assert.doesNotMatch(text, /\bPXR\b|NR1I2|OpenADMET/i)
})
