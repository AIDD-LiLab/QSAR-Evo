import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createServer } from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { ResearchStore } from '../src/autoqsar/research-store.js'
import { createDesktopHandler } from '../src/autoqsar/desktop-plugin.js'
import { createMemoryTools } from '../src/autoqsar/memory-plugin.js'
import { createRecorder } from '../src/autoqsar/recorder.js'
import { researchAgent } from './helpers/research-agent.mjs'

const metrics = [{ name: 'Custom assay error', direction: 'minimize', unit: 'assay units', description: 'Error on the agreed held-out evaluation.' }, { name: 'Useful compounds', direction: 'maximize', unit: '', description: 'A user-defined count.' }]
const human = { source: 'desktop-user', session_id: 'desktop', role: 'HUMAN' }
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-project-settings-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const home = path.join(root, 'home'), workspace = path.join(root, 'workspace'), other = path.join(root, 'other')
  fs.mkdirSync(workspace); fs.mkdirSync(other)
  fs.writeFileSync(path.join(workspace, 'user-data.txt'), 'User data must stay untouched')
  const store = new ResearchStore({ home })
  return { root, home, workspace, other, store }
}
const stateFile = (store, id) => path.join(store.projectsDirectory, id, 'project.json')
function pointInput(store, project, overrides = {}) {
  const node = store.saveNode(project.id, { title: 'Measured fixture', body: 'Synthetic measured result, not a scientific finding.' }, human)
  return { node_id: node.id, node_revision: node.revision, label: 'Fixture model', metric: metrics[0].name, direction: 'minimize', unit: metrics[0].unit, endpoint: 'Fixture endpoint', evaluation: 'Fixed fixture split', value: 0, ...overrides }
}
async function api(t, f) {
  const recorder = createRecorder({ store: f.store, fetchImpl: async () => { throw new Error('No external model call is authorized in this test') } })
  const handler = createDesktopHandler({ store: f.store, recorder, catalog: { items: [] } })
  const server = createServer((req, res) => { void handler(req, res) })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => { recorder.stop(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) })
  const origin = `http://127.0.0.1:${server.address().port}`
  return { origin, request: async (route, value, headers = {}) => {
    const response = await fetch(`${origin}/autoqsar/api/${route}`, value === undefined ? {} : { method: 'POST', headers: { Origin: origin, 'X-AutoQSAR-Request': '1', 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(value) })
    return { status: response.status, data: await response.json() }
  } }
}

test('new projects create independent managed workspaces and preserve user-defined metric names across restart', t => {
  const f = fixture(t)
  const first = f.store.createProject({ name: '../Same display name', metrics })
  const second = f.store.createProject({ name: '../Same display name', metrics: [{ name: 'Novel endpoint utility', direction: 'maximize' }] })
  assert.notEqual(first.id, second.id)
  assert.notEqual(first.workspace, second.workspace)
  for (const project of [first, second]) {
    const relative = path.relative(fs.realpathSync.native(f.home), project.workspace)
    assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative))
    assert.ok(fs.statSync(project.workspace).isDirectory())
    assert.deepEqual(fs.readdirSync(project.workspace), [])
    assert.equal(project.name, '../Same display name')
    assert.equal(project.config_revision, 1)
  }
  const reopened = new ResearchStore({ home: f.home })
  assert.deepEqual(reopened.snapshot(first.id).project, first)
  assert.deepEqual(reopened.getProject(first.id).metrics, metrics)
  assert.deepEqual(reopened.getProject(second.id).metrics, [{ name: 'Novel endpoint utility', direction: 'maximize', unit: '', description: '' }])
  assert.deepEqual(reopened.projectConfigurationHistory(first.id).map(row => row.config_revision), [0, 1])
})

test('creation rejects invalid metrics or directories before binding and does not overwrite configured workspaces', t => {
  const f = fixture(t)
  const bad = [undefined, [], {}, [{ name: '', direction: 'minimize' }], [{ name: 'Score', direction: 'higher' }], [{ name: 'Score', direction: 'maximize' }, { name: ' score ', direction: 'minimize' }], [{ name: 'Score', direction: 'minimize', unit: 1 }]]
  for (const invalid of bad) assert.throws(() => f.store.createProject({ name: 'Project', metrics: invalid }))
  for (const workspace of ['', '.', null, path.join(f.root, 'missing'), path.join(f.workspace, 'user-data.txt')]) assert.throws(() => f.store.createProject({ name: 'Project', metrics, workspace }))
  assert.equal(fs.existsSync(f.home), false)
  const legacy = f.store.ensureProject(f.workspace)
  const created = f.store.createProject({ name: 'Named by user', metrics, workspace: f.workspace })
  assert.equal(created.id, legacy.id)
  const alias = path.join(f.root, 'alias')
  fs.symlinkSync(f.workspace, alias, process.platform === 'win32' ? 'junction' : 'dir')
  const before = fs.readFileSync(stateFile(f.store, created.id), 'utf8')
  assert.throws(() => f.store.createProject({ name: 'Overwrite attempt', metrics: [metrics[1]], workspace: alias }), error => error.status === 409)
  assert.equal(fs.readFileSync(stateFile(f.store, created.id), 'utf8'), before)
  assert.equal(fs.readFileSync(path.join(f.workspace, 'user-data.txt'), 'utf8'), 'User data must stay untouched')
  assert.deepEqual(fs.readdirSync(f.workspace), ['user-data.txt'])
})

test('managed workspaces cannot be redirected outside the application home through a directory link', t => {
  const f = fixture(t)
  fs.mkdirSync(path.join(f.home, 'autoqsar'), { recursive: true })
  fs.symlinkSync(f.other, path.join(f.home, 'autoqsar', 'workspaces'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.throws(() => f.store.createProject({ name: 'Safe project', metrics }), /inside the application home/)
  assert.deepEqual(fs.readdirSync(f.other), [])
  assert.deepEqual(f.store.listProjects(), [])
})

test('project settings use independent optimistic revisions and preserve content and other projects', t => {
  const f = fixture(t)
  const a = f.store.createProject({ name: 'A', workspace: f.workspace, metrics })
  const b = f.store.createProject({ name: 'B', workspace: f.other, metrics: [metrics[1]] })
  const node = f.store.saveNode(a.id, { title: 'Keep this record', body: 'Unrelated to configuration.' })
  const otherStore = new ResearchStore({ home: f.home })
  const updated = otherStore.updateProject(a.id, { name: 'A renamed', metrics: [metrics[0]], expect_revision: 1 })
  assert.equal(updated.config_revision, 2)
  assert.throws(() => f.store.updateProject(a.id, { name: 'Lost update', metrics, expect_revision: 1 }), error => error.status === 409)
  assert.throws(() => f.store.updateProject(a.id, { metrics: [], expect_revision: 2 }))
  assert.throws(() => f.store.updateProject(a.id, { metrics, expect_revision: '2' }))
  assert.deepEqual(f.store.readNode(a.id, node.id), node)
  assert.deepEqual(f.store.getProject(b.id), b)
  const history = f.store.projectConfigurationHistory(a.id)
  assert.deepEqual(history.map(row => row.config_revision), [0, 1, 2])
  assert.deepEqual(history[1].metrics, metrics)
  const lock = path.join(f.store.projectsDirectory, a.id, '.write-lock')
  const before = fs.readFileSync(stateFile(f.store, a.id), 'utf8')
  fs.writeFileSync(lock, String(process.pid))
  assert.throws(() => f.store.updateProject(a.id, { metrics, expect_revision: 2 }), /busy/)
  assert.equal(fs.readFileSync(stateFile(f.store, a.id), 'utf8'), before)
  fs.rmSync(lock)
})

test('legacy metadata remains readable with an empty contract and legacy performance stays unrestricted', t => {
  const f = fixture(t)
  const project = f.store.ensureProject(f.workspace)
  const file = stateFile(f.store, project.id)
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  delete raw.project.metrics; delete raw.project.config_revision; delete raw.project.updated_at
  const original = JSON.stringify(raw); fs.writeFileSync(file, original)
  const reopened = new ResearchStore({ home: f.home })
  assert.deepEqual(reopened.getProject(project.id).metrics, [])
  assert.equal(reopened.snapshot(project.id).project.config_revision, 0)
  assert.equal(fs.readFileSync(file, 'utf8'), original, 'Reading a legacy project must not silently rewrite it')
  const point = reopened.appendPerformance(project.id, pointInput(reopened, project, { metric: 'Legacy free metric', direction: 'maximize', unit: '', value: -3 }), human)
  assert.equal(point.value, -3)
  assert.equal(point.project_config_revision, 0)
  const configured = reopened.updateProject(project.id, { metrics, expect_revision: 0 })
  assert.equal(configured.config_revision, 1)
  assert.deepEqual(reopened.listPerformance(project.id), [point])
})

test('new performance points follow the current contract while historical values, definitions and groups stay fixed', t => {
  const f = fixture(t)
  const project = f.store.createProject({ name: 'Contract project', workspace: f.workspace, metrics })
  const input = pointInput(f.store, project)
  assert.throws(() => f.store.appendPerformance(project.id, input, human), error => error.status === 409)
  for (const change of [{ metric: 'Invented default' }, { direction: 'maximize' }, { unit: '%' }]) assert.throws(() => f.store.appendPerformance(project.id, { ...input, ...change, expect_config_revision: 1 }, human), /metric name, direction and unit/)
  assert.deepEqual(f.store.listPerformance(project.id), [])
  const first = f.store.appendPerformance(project.id, { ...input, expect_config_revision: 1 }, human)
  assert.deepEqual(first.metric_definition, metrics[0])
  assert.equal(first.project_config_revision, 1)
  const changedMetrics = [{ ...metrics[0], direction: 'maximize', unit: '%', description: 'A different current contract' }]
  f.store.updateProject(project.id, { metrics: changedMetrics, expect_revision: 1 })
  assert.deepEqual(f.store.listPerformance(project.id), [first])
  const nextInput = { ...input, direction: 'maximize', unit: '%', value: -0.1 }
  assert.throws(() => f.store.appendPerformance(project.id, { ...nextInput, expect_config_revision: 1 }, human), error => error.status === 409)
  assert.throws(() => f.store.appendPerformance(project.id, { ...input, expect_config_revision: 2 }, human), /metric name, direction and unit/)
  const second = f.store.appendPerformance(project.id, { ...nextInput, expect_config_revision: 2 }, human)
  assert.equal(second.project_config_revision, 2)
  assert.deepEqual(second.metric_definition, changedMetrics[0])
  assert.notEqual(second.group_id, first.group_id)
  assert.deepEqual(new ResearchStore({ home: f.home }).listPerformance(project.id), [first, second])
})

test('changed metric definitions separate comparisons without rewriting old points or resetting legacy groups', t => {
  const f = fixture(t)
  const project = f.store.ensureProject(f.workspace)
  const input = pointInput(f.store, project)
  const first = f.store.appendPerformance(project.id, input, human)
  const second = f.store.appendPerformance(project.id, { ...input, label: 'Next legacy result' }, human)
  assert.equal(second.group_id, first.group_id)
  assert.equal(second.iteration, 2)
  const definition = { name: input.metric, direction: input.direction, unit: input.unit, description: '' }
  f.store.updateProject(project.id, { metrics: [definition], expect_revision: 0 })
  const third = f.store.appendPerformance(project.id, { ...input, label: 'Same empty definition', expect_config_revision: 1 }, human)
  assert.equal(third.group_id, first.group_id)
  assert.equal(third.iteration, 3)
  f.store.updateProject(project.id, { metrics: [{ ...definition, description: 'Use molecule-weighted aggregation' }], expect_revision: 1 })
  const fourth = f.store.appendPerformance(project.id, { ...input, expect_config_revision: 2 }, human)
  assert.notEqual(fourth.group_id, first.group_id)
  assert.equal(fourth.iteration, 1)
  f.store.updateProject(project.id, { metrics: [{ ...definition, description: 'Use scaffold-weighted aggregation' }], expect_revision: 2 })
  const fifth = f.store.appendPerformance(project.id, { ...input, expect_config_revision: 3 }, human)
  assert.notEqual(fifth.group_id, fourth.group_id)
  assert.equal(fifth.iteration, 1)
  assert.deepEqual(new ResearchStore({ home: f.home }).listPerformance(project.id), [first, second, third, fourth, fifth])
  assert.deepEqual(f.store.performanceGroups(project.id).map(group => group.description), ['', 'Use molecule-weighted aggregation', 'Use scaffold-weighted aggregation'])
})

test('concurrent HTTP creations and settings updates have one winner and expose the durable contract in snapshots', async t => {
  const f = fixture(t), { request, origin } = await api(t, f)
  const attempts = await Promise.all(Array.from({ length: 12 }, (_, i) => request('project/create', { name: `Project ${i}`, workspace: f.workspace, metrics })))
  assert.equal(attempts.filter(result => result.status === 200).length, 1)
  assert.equal(attempts.filter(result => result.status === 409).length, 11)
  const project = attempts.find(result => result.status === 200).data.result
  const updates = await Promise.all(Array.from({ length: 12 }, (_, i) => request('project/settings', { projectId: project.id, name: `Updated ${i}`, metrics: [metrics[1]], expect_revision: 1 })))
  assert.equal(updates.filter(result => result.status === 200).length, 1)
  assert.equal(updates.filter(result => result.status === 409).length, 11)
  const snapshot = (await request(`state?projectId=${project.id}`)).data
  assert.equal(snapshot.project.config_revision, 2)
  assert.deepEqual(snapshot.project.metrics, [metrics[1]])
  assert.deepEqual(snapshot.projects[0], snapshot.project)
  assert.equal((await request('project/settings', { projectId: project.id, metrics: [], expect_revision: 2 })).status, 400)
  assert.equal((await request('project/create', { name: 'Blocked', metrics }, { Origin: `${origin}.evil` })).status, 403)
  assert.equal(f.store.listProjects().length, 1)
})

test('the real project-read tool follows agent workspace, exposes updates immediately and rejects spoofed scope', async t => {
  const f = fixture(t)
  const a = f.store.createProject({ name: 'First project', workspace: f.workspace, metrics })
  const b = f.store.createProject({ name: 'Second project', workspace: f.other, metrics: [metrics[1]] })
  const ctx = new Context()
  await ctx.plugin(SystemPrompt); await ctx.plugin(ToolRuntime)
  await ctx.plugin({ inject: ['tools'], apply(ctx) { for (const tool of createMemoryTools({ userQuestions: {} }, { store: f.store })) ctx.tools.register(tool) } })
  t.after(() => ctx.fiber.dispose())
  const { agent } = await researchAgent(t, ctx, { workspace: f.workspace, id: 'project-contract-session' })
  const invoke = (args = {}) => ctx.tools.execute({ name: 'qsar_project_read', arguments: args, callId: 'project-read', agent, signal: new AbortController().signal })
  const first = await invoke()
  assert.equal(first.isError, false)
  const assertInactiveSnapshot = (result, storedProject) => {
    const { active_comparison, cycle, execution_runs, ...snapshotProject } = JSON.parse(result.content[0].text)
    assert.equal(active_comparison, null, 'A project without an active selected loop comparison cannot inherit a historical curve')
    assert.deepEqual(snapshotProject, storedProject, 'The tool preserves every stored project field alongside its computed comparison snapshot')
    assert.deepEqual(cycle, f.store.cycle(storedProject.id))
    assert.deepEqual(execution_runs, { items: [], total: 0, offset: 0, next_offset: null })
  }
  assertInactiveSnapshot(first, a)
  assert.equal((await invoke({ projectId: b.id })).isError, true)
  const changed = f.store.updateProject(a.id, { metrics: [metrics[0]], expect_revision: 1 })
  assertInactiveSnapshot(await invoke(), changed)
  const event = f.store.appendEvent(a.id, { type: 'tool-result', summary: 'Synthetic fixture measured value is zero.', session_id: agent.id })
  const node = f.store.saveNode(a.id, { title: 'Measured fixture', body: 'Synthetic measured value: 0.', source_event_ids: [event.id] }, human)
  const args = { node_id: node.id, node_revision: node.revision, label: 'Contract fixture', endpoint: 'Fixture', evaluation: 'Fixed fixture', metric: metrics[0].name, direction: metrics[0].direction, unit: metrics[0].unit, value: 0 }
  const record = args => ctx.tools.execute({ name: 'qsar_performance_record', arguments: args, callId: 'contract-score', agent, signal: new AbortController().signal })
  assert.equal((await record(args)).isError, true, 'Configured projects must not accept a model result without its read contract version')
  assert.equal((await record({ ...args, expect_config_revision: 1 })).isError, true)
  const recorded = await record({ ...args, expect_config_revision: 2 })
  assert.equal(recorded.isError, false)
  assert.equal(JSON.parse(recorded.content[0].text).project_config_revision, 2)
  assert.equal(f.store.listPerformance(a.id).length, 1)
  agent.session.header.cwd = f.other
  assertInactiveSnapshot(await invoke(), b)
  delete agent.session.header.cwd
  assert.equal((await invoke()).isError, true)
  for (const name of ['qsar_project_create', 'qsar_project_settings']) assert.equal(ctx.tools.get(name), undefined)
})
