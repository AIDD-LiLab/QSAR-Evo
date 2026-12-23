import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { ResearchStore, scopeFromAgent } from '../src/autoqsar/research-store.js'
import { createMemoryTools } from '../src/autoqsar/memory-plugin.js'
import { captureSessionEvent } from '../src/autoqsar/capture-plugin.js'
import { createDesktopHandler } from '../src/autoqsar/desktop-plugin.js'
import { createRecorder } from '../src/autoqsar/recorder.js'

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-project-mapping-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const workspace = path.join(root, 'Mixed Case Workspace')
  const other = path.join(root, 'Other', 'Mixed Case Workspace')
  fs.mkdirSync(workspace)
  fs.mkdirSync(other, { recursive: true })
  const userFile = path.join(workspace, 'input.csv')
  fs.writeFileSync(userFile, 'sample_id,value\na,1\n')
  const home = path.join(root, 'app-home')
  const store = new ResearchStore({ home })
  return { root, workspace, other, userFile, home, store }
}

function aliases(f) {
  const alias = path.join(f.root, 'workspace-link')
  fs.symlinkSync(f.workspace, alias, process.platform === 'win32' ? 'junction' : 'dir')
  return [
    f.workspace,
    `${f.workspace}${path.sep}`,
    `${f.workspace}${path.sep}.`,
    alias,
    ...(process.platform === 'win32' ? [f.workspace.toUpperCase(), f.workspace.replaceAll('\\', '/'), path.toNamespacedPath(f.workspace)] : []),
  ]
}

async function startApi(t, f) {
  const recorder = createRecorder({ store: f.store, fetchImpl: async () => { throw new Error('Project selection must not call a model') } })
  const handler = createDesktopHandler({ store: f.store, recorder, catalog: { items: [] } })
  const server = createServer((req, res) => { void handler(req, res) })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  t.after(async () => { recorder.stop(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) })
  const origin = `http://127.0.0.1:${server.address().port}`
  return async (route, value) => {
    const response = await fetch(`${origin}/autoqsar/api/${route}`, value === undefined ? {} : { method: 'POST', headers: { Origin: origin, 'X-AutoQSAR-Request': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(value) })
    return { status: response.status, data: await response.json() }
  }
}

test('project registration requires a real directory and preserves the existing schema-1 path hash', t => {
  const f = fixture(t)
  for (const input of [undefined, null, 17, {}, '', '.', 'relative/workspace', f.userFile, path.join(f.root, 'missing')]) {
    assert.throws(() => f.store.ensureProject(input))
  }
  assert.throws(() => f.store.ensureProject(f.userFile), { message: 'Workspace is not a directory.', code: 'ENOTDIR' })
  assert.equal(fs.existsSync(f.home), false, 'Invalid selection must not create placeholder project storage')
  const real = fs.realpathSync.native(f.workspace)
  const key = process.platform === 'win32' ? real.toLowerCase() : real
  const expectedId = `project_${createHash('sha256').update(key).digest('hex').slice(0, 24)}`
  const project = f.store.ensureProject(f.workspace)
  assert.equal(project.id, expectedId, 'Existing IDs must not change when automatic selection is added')
  assert.equal(project.workspace, real)
  assert.deepEqual(f.store.listEvents(project.id), [])
  assert.equal(f.store.snapshot().projects[0].id, project.id, 'A selected workspace appears before its first content event')
  const other = f.store.ensureProject(f.other)
  assert.equal(project.name, other.name)
  assert.notEqual(project.id, other.id, 'Equal basenames do not share project identity')
})

test('Windows path forms and directory links reuse the same project without rewriting metadata or user files', t => {
  const f = fixture(t)
  const variants = aliases(f)
  const project = f.store.ensureProject(f.workspace)
  const node = f.store.saveNode(project.id, { title: 'Retained observation', body: 'Existing user records remain in this project.' })
  f.store.reviewNode(project.id, node.id, { action: 'confirm', expect_revision: node.revision })
  const file = path.join(f.store.projectsDirectory, project.id, 'project.json')
  const before = fs.readFileSync(file, 'utf8')
  const modified = fs.statSync(file).mtimeMs
  const userFile = fs.readFileSync(f.userFile, 'utf8')
  for (let index = 0; index < 30; index++) {
    const variant = variants[index % variants.length]
    assert.deepEqual(f.store.ensureProject(variant), project)
    assert.equal(f.store.ensureProject(scopeFromAgent({ id: 'scope-test', session: { header: { cwd: variant } } }).workspace).id, project.id)
  }
  assert.equal(f.store.listProjects().length, 1)
  assert.equal(fs.readFileSync(file, 'utf8'), before)
  assert.equal(fs.statSync(file).mtimeMs, modified, 'Frequent chat selection must not rewrite an existing project')
  assert.deepEqual(fs.readdirSync(f.workspace), ['input.csv'])
  assert.equal(fs.readFileSync(f.userFile, 'utf8'), userFile)
  const reopened = new ResearchStore({ home: f.home })
  assert.deepEqual(reopened.ensureProject(variants.at(-1)), project)
  assert.equal(reopened.readNode(project.id, node.id).human_protected, true)
})

test('retargeting a directory link selects its actual new project while unavailable workspaces retain readable history', t => {
  const f = fixture(t)
  const alias = aliases(f)[3]
  const previous = f.store.ensureProject(alias)
  const node = f.store.saveNode(previous.id, { title: 'Previous target', body: 'This record belongs only to the original directory.' })
  fs.unlinkSync(alias)
  fs.symlinkSync(f.other, alias, process.platform === 'win32' ? 'junction' : 'dir')
  const next = f.store.ensureProject(alias)
  assert.notEqual(next.id, previous.id)
  assert.equal(next.id, f.store.ensureProject(f.other).id)
  assert.throws(() => f.store.readNode(next.id, node.id), /not found/)
  fs.renameSync(f.workspace, `${f.workspace}-moved`)
  assert.throws(() => f.store.ensureProject(f.workspace))
  assert.equal(f.store.listProjects().length, 2, 'A missing directory does not create or delete project metadata')
  assert.equal(f.store.readNode(previous.id, node.id).title, node.title)
})

test('capture and real memory ToolRuntime resolve session cwd aliases into the same desktop project', async t => {
  const f = fixture(t)
  const variants = aliases(f)
  const project = f.store.ensureProject(f.workspace)
  const agent = { id: 'mapped-session', session: { header: { cwd: variants[3] }, events: [] } }
  const captured = captureSessionEvent(f.store, { id: agent.id, header: agent.session.header }, { type: 'user/message', seq: 0, data: { content: [{ type: 'text', text: 'Inspect the actual fixture file.' }] } })
  assert.equal(captured.project.id, project.id)
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin({ inject: ['tools'], apply(ctx) { for (const tool of createMemoryTools({ userQuestions: {} }, { store: f.store })) ctx.tools.register(tool) } })
  t.after(() => ctx.fiber.dispose())
  const invoke = async (name, args) => {
    const result = await ctx.tools.execute({ name, arguments: args, callId: 'mapping-test', agent, signal: new AbortController().signal })
    assert.equal(result.isError, false, JSON.stringify(result.content))
    return JSON.parse(result.content[0].text)
  }
  const saved = await invoke('qsar_memory_save', { title: 'File observation', body: 'The fixture contains a single sample.', evidence: [{ type: 'file', path: 'input.csv' }] })
  assert.equal(saved.project_id, project.id)
  agent.session.header.cwd = variants.at(-1)
  const read = await invoke('qsar_memory_read', { id: saved.id })
  assert.equal(read.node.id, saved.id)
  assert.ok(read.sources.every(event => event.project_id === project.id))
  assert.equal(f.store.listProjects().length, 1)
  assert.deepEqual(fs.readdirSync(f.workspace), ['input.csv'])
})

test('real project HTTP registration is idempotent, visible before events, and never modifies the selected directory', async t => {
  const f = fixture(t)
  const variants = aliases(f)
  const request = await startApi(t, f)
  const first = await request('projects', { workspace: f.workspace })
  assert.equal(first.status, 200)
  const project = first.data.result
  const projectFile = path.join(f.store.projectsDirectory, project.id, 'project.json')
  const original = fs.readFileSync(projectFile, 'utf8')
  const modified = fs.statSync(projectFile).mtimeMs
  const synchronized = await Promise.all(Array.from({ length: 24 }, (_, index) => request('projects', { workspace: variants[index % variants.length], id: 'ignored-spoofed-id', name: 'ignored-spoofed-name' })))
  for (const result of synchronized) {
    assert.equal(result.status, 200)
    assert.deepEqual(result.data.result, project)
  }
  const state = await request('state')
  assert.equal(state.status, 200)
  assert.deepEqual(state.data.projects, [project])
  const selected = await request(`state?projectId=${project.id}`)
  for (const key of ['events', 'nodes', 'chapters', 'decisions']) assert.deepEqual(selected.data[key], [])
  assert.equal(fs.readFileSync(projectFile, 'utf8'), original)
  assert.equal(fs.statSync(projectFile).mtimeMs, modified)
  for (const workspace of [f.userFile, path.join(f.root, 'missing'), 'relative', '']) assert.equal((await request('projects', { workspace })).status, 400)
  assert.equal(f.store.listProjects().length, 1)
  assert.deepEqual(fs.readdirSync(f.workspace), ['input.csv'])
  assert.equal(fs.readFileSync(f.userFile, 'utf8'), 'sample_id,value\na,1\n')
})

test('HTTP reports an unavailable directory code while exact old project history remains readable; a retargeted path maps to its real project', async t => {
  const f = fixture(t)
  const request = await startApi(t, f)
  const project = (await request('projects', { workspace: f.workspace })).data.result
  const event = f.store.appendEvent(project.id, { type: 'fixture', summary: 'Historical fixture observation.' })
  const node = f.store.saveNode(project.id, { title: 'Retained historical result', body: 'This is still available when the input directory is offline.', source_event_ids: [event.id] })
  const projectFile = path.join(f.store.projectsDirectory, project.id, 'project.json')
  const original = fs.readFileSync(projectFile, 'utf8')
  fs.renameSync(f.workspace, `${f.workspace}-moved`)
  const unavailable = await request('projects', { workspace: f.workspace })
  assert.equal(unavailable.status, 400)
  assert.equal(unavailable.data.code, 'ENOENT')
  assert.equal((await request('state')).data.projects.length, 1)
  const oldState = await request(`state?projectId=${project.id}`)
  assert.equal(oldState.status, 200)
  assert.equal(oldState.data.project.id, project.id)
  assert.equal(oldState.data.nodes[0].id, node.id)
  const history = await request(`node?projectId=${project.id}&id=${node.id}&revision=1`)
  assert.equal(history.status, 200)
  assert.equal(history.data.sources[0].id, event.id)
  assert.equal(fs.readFileSync(projectFile, 'utf8'), original)

  fs.writeFileSync(f.workspace, 'A file has replaced the unavailable directory.')
  const notDirectory = await request('projects', { workspace: f.workspace })
  assert.equal(notDirectory.status, 400)
  assert.equal(notDirectory.data.code, 'ENOTDIR')
  assert.equal((await request(`state?projectId=${project.id}`)).data.nodes[0].id, node.id)
  fs.unlinkSync(f.workspace)

  // A string match must never bypass realpath when the original path now
  // refers to a different live directory.
  fs.symlinkSync(f.other, f.workspace, process.platform === 'win32' ? 'junction' : 'dir')
  const retargeted = await request('projects', { workspace: f.workspace })
  assert.equal(retargeted.status, 200)
  assert.notEqual(retargeted.data.result.id, project.id)
  assert.equal(retargeted.data.result.workspace, fs.realpathSync.native(f.other))
  assert.equal((await request(`node?projectId=${retargeted.data.result.id}&id=${node.id}`)).status, 400)
  assert.equal((await request(`state?projectId=${project.id}`)).data.nodes[0].id, node.id)
})

test('desktop JSON errors expose only the three safe filesystem codes, never arbitrary error metadata', async t => {
  const f = fixture(t)
  const request = await startApi(t, f)
  for (const code of ['ENOENT', 'ENOTDIR', 'EACCES', 'UNTRUSTED_ERROR_VALUE', undefined]) {
    f.store.ensureProject = () => { throw Object.assign(new Error('Fixture directory unavailable.'), { code, detail: 'PRIVATE_METADATA', stack: 'PRIVATE_STACK' }) }
    const failure = await request('projects', { workspace: f.workspace })
    assert.equal(failure.status, 400)
    assert.deepEqual(Object.keys(failure.data).sort(), ['ENOENT', 'ENOTDIR', 'EACCES'].includes(code) ? ['code', 'error', 'recorderReadiness'] : ['error', 'recorderReadiness'])
    assert.equal(failure.data.recorderReadiness.required, true)
    assert.equal(failure.data.code, ['ENOENT', 'ENOTDIR', 'EACCES'].includes(code) ? code : undefined)
    assert.doesNotMatch(JSON.stringify(failure.data), /UNTRUSTED_ERROR_VALUE|PRIVATE_METADATA|PRIVATE_STACK/)
  }
})
