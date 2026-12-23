import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer, request as httpRequest } from 'node:http'
import test from 'node:test'
import { ResearchStore, buildLineage, cleanArtifactPath } from '../src/autoqsar/research-store.js'
import { createMemoryTools } from '../src/autoqsar/memory-plugin.js'
import { createDesktopHandler } from '../src/autoqsar/desktop-plugin.js'
import { createRecorder } from '../src/autoqsar/recorder.js'
import { layoutResearchGraph, renderResearchGraph } from '../src/autoqsar/ui/research-graph.js'

// Paper: "when different nodes register the same artifact as output and input, the server links its
// creation and subsequent use." These tests exercise that link end to end.
const AGENT = { source: 'dsh-runtime', session_id: 'session-one' }
const pause = () => new Promise(resolve => setTimeout(resolve, 6))
const sha = text => createHash('sha256').update(text).digest('hex')

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-lineage-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const workspace = path.join(root, 'workspace')
  fs.mkdirSync(path.join(workspace, 'out'), { recursive: true })
  fs.writeFileSync(path.join(workspace, 'out', 'pred.csv'), 'id,y\n1,0.5\n')
  const store = new ResearchStore({ home: path.join(root, 'home') })
  const project = store.ensureProject(workspace)
  return { root, workspace, store, project }
}
const record = (title, artifacts) => ({ title, body: `${title}: fixture evidence only.`, artifacts })

test('agents may register only existing workspace files; paths cannot escape and duplicates collapse', t => {
  const f = fixture(t)
  const node = f.store.saveNode(f.project.id, record('Run', [{ path: 'out/pred.csv', role: 'output' }, { path: './out//pred.csv', role: 'output' }]), AGENT)
  assert.equal(node.artifacts.length, 1)
  assert.equal(node.artifacts[0].path, 'out/pred.csv')
  assert.equal(node.artifacts[0].sha256, sha('id,y\n1,0.5\n'))
  assert.equal(node.artifacts[0].verification, 'file-fingerprint')
  assert.throws(() => f.store.saveNode(f.project.id, record('Missing', [{ path: 'out/none.csv', role: 'input' }]), AGENT), /does not exist/)
  for (const path of ['../outside.csv', '/etc/passwd', 'C:/Windows/win.ini', 'out/../../outside.csv', '']) {
    assert.throws(() => f.store.saveNode(f.project.id, record('Escape', [{ path, role: 'input' }]), AGENT), /artifact|workspace/i, path)
    assert.throws(() => cleanArtifactPath(path), /artifact|workspace/i)
  }
  assert.throws(() => f.store.saveNode(f.project.id, record('Role', [{ path: 'out/pred.csv', role: 'both' }]), AGENT), /input or output/)
  assert.throws(() => f.store.saveNode(f.project.id, record('Dir', [{ path: 'out', role: 'input' }]), AGENT), /regular file/)
  // The Recorder and the desktop user may only declare a path that is not on disk (yet); it is marked as such.
  const declared = f.store.saveNode(f.project.id, record('Declared', [{ path: 'later/model.bin', role: 'output' }]), { source: 'independent-recorder' })
  assert.equal(declared.artifacts[0].verification, 'declared')
  assert.equal(declared.artifacts[0].sha256, undefined)
})

test('a file registered as an output and later as an input links creation to use', async t => {
  const f = fixture(t)
  const consumerFirst = f.store.saveNode(f.project.id, record('Read before it was produced', [{ path: 'out/pred.csv', role: 'input' }]), AGENT)
  await pause()
  const producer = f.store.saveNode(f.project.id, record('EXECUTE run', [{ path: 'out/pred.csv', role: 'output' }]), AGENT)
  await pause()
  const consumer = f.store.saveNode(f.project.id, record('EVALUATE recompute', [{ path: 'out/pred.csv', role: 'input' }]), AGENT)
  const lineage = f.store.lineage(f.project.id)
  assert.deepEqual(lineage.edges.map(edge => [edge.from, edge.to, edge.artifact, edge.content_match]), [[producer.id, consumer.id, 'out/pred.csv', true]],
    'Only the later use is linked; a record that registered the file before it was produced is not')
  assert.equal(lineage.edges.some(edge => edge.to === consumerFirst.id), false)
  const links = f.store.artifactLinks(f.project.id, producer.id)
  assert.deepEqual(links.produced_for.map(link => [link.node_id, link.title]), [[consumer.id, 'EVALUATE recompute']])
  assert.deepEqual(f.store.artifactLinks(f.project.id, consumer.id).consumed_from.map(link => link.node_id), [producer.id])
  assert.deepEqual(f.store.snapshot(f.project.id).lineage, lineage)

  // The file is rewritten and a later record reads the new content: still the same artifact, flagged as changed.
  fs.writeFileSync(path.join(f.workspace, 'out', 'pred.csv'), 'id,y\n1,0.9\n')
  await pause()
  const stale = f.store.saveNode(f.project.id, record('Later reader', [{ path: 'out/pred.csv', role: 'input' }]), AGENT)
  const edge = f.store.lineage(f.project.id).edges.find(item => item.to === stale.id)
  assert.equal(edge.from, producer.id)
  assert.equal(edge.content_match, false)
})

test('updates keep registered artifacts unless replaced, and each revision keeps its own', async t => {
  const f = fixture(t)
  const first = f.store.saveNode(f.project.id, record('Run', [{ path: 'out/pred.csv', role: 'output' }]), AGENT)
  const kept = f.store.saveNode(f.project.id, { title: first.title, body: 'Revised wording.', id: first.id, expect_revision: 1 }, AGENT)
  assert.equal(kept.artifacts.length, 1)
  const cleared = f.store.saveNode(f.project.id, { title: first.title, body: 'Cleared.', id: first.id, expect_revision: 2, artifacts: [] }, AGENT)
  assert.deepEqual(cleared.artifacts, [])
  assert.equal(f.store.nodeHistory(f.project.id, first.id)[0].artifacts.length, 1)
  // A human correction keeps the registrations of the revision it corrected.
  const again = f.store.saveNode(f.project.id, { title: first.title, body: 'Again.', id: first.id, expect_revision: 3, artifacts: [{ path: 'out/pred.csv', role: 'output' }] }, AGENT)
  assert.equal(f.store.reviewNode(f.project.id, first.id, { action: 'confirm', expect_revision: again.revision }).artifacts.length, 1)
})

test('stored legacy unreviewed nodes read as pending review while their stored revision stays untouched', t => {
  const f = fixture(t)
  const node = f.store.saveNode(f.project.id, record('Fresh', undefined), AGENT)
  assert.equal(node.review_state, 'pending_review')
  const file = path.join(f.store.projectsDirectory, f.project.id, 'project.json')
  const state = JSON.parse(fs.readFileSync(file, 'utf8'))
  for (const item of [...state.nodes, ...state.revisions]) item.review_state = 'unreviewed'
  fs.writeFileSync(file, JSON.stringify(state))
  assert.equal(f.store.listNodes(f.project.id)[0].review_state, 'pending_review')
  assert.equal(f.store.readNode(f.project.id, node.id, { revision: 1 }).review_state, 'pending_review')
  assert.equal(f.store.snapshot(f.project.id).nodes[0].review_state, 'pending_review')
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).revisions[0].review_state, 'unreviewed', 'Stored revisions (hashed by performance points) are never rewritten')
})

test('the memory tools accept artifacts and memory_read shows both directions of the link', async t => {
  const f = fixture(t)
  const agent = { id: 'session-one', session: { header: { cwd: f.workspace }, events: [] } }
  const exec = { agent, callId: 'call', signal: new AbortController().signal }
  const tools = Object.fromEntries(createMemoryTools({ userQuestions: {} }, { store: f.store }).map(tool => [tool.name, tool]))
  const producer = await tools.qsar_memory_save.execute({ ...record('Produced predictions', [{ path: 'out/pred.csv', role: 'output' }]) }, exec)
  await pause()
  const consumer = await tools.qsar_memory_save.execute({ ...record('Evaluated predictions', [{ path: 'out/pred.csv', role: 'input' }]) }, exec)
  const read = await tools.qsar_memory_read.execute({ id: consumer.id }, exec)
  assert.deepEqual(read.artifact_links.consumed_from.map(link => link.node_id), [producer.id])
  assert.deepEqual((await tools.qsar_memory_read.execute({ id: producer.id }, exec)).artifact_links.produced_for.map(link => link.node_id), [consumer.id])
  await assert.rejects(tools.qsar_memory_save.execute(record('Invented file', [{ path: 'out/never-written.csv', role: 'output' }]), exec), /does not exist/)
})

test('Recorder file references are optional metadata: unsupported ones are dropped and reported, never a reason to lose the record', async t => {
  const f = fixture(t)
  fs.mkdirSync(path.join(f.workspace, 'data'), { recursive: true })
  fs.writeFileSync(path.join(f.workspace, 'data', 'train.csv'), 'id,y\n')
  const absolute = path.join(f.workspace, 'out', 'pred.csv')
  f.store.appendEvent(f.project.id, { type: 'tool/result', summary: `Wrote ${absolute.replaceAll('/', '\\')} with 24 predictions from data/train.csv; database/dump.sql was untouched.`, session_id: 'main', payload: { source_event_id: 'dsh:main:1' } })
  let files
  const recorder = createRecorder({ store: f.store, fetchImpl: async (_url, options) => {
    const packet = JSON.parse(JSON.parse(options.body).messages[1].content)
    return { ok: true, text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify({ status: 'records', records: [{ title: 'Predictions written', body: 'The run wrote predictions.', source_event_ids: [packet.events[0].id], files }] }) } }] }) }
  } })
  t.after(() => recorder.stop())
  recorder.configure({ enabled: true, baseUrl: 'https://recorder.example/v1', model: 'test-recorder', apiKey: 'unit-test-secret' })
  files = [
    { path: 'out/never-mentioned.csv', role: 'output' }, // not in the evidence
    { path: '../escape.csv', role: 'output' }, // cannot name a workspace file
    { path: 'base/dump.sql', role: 'input' }, // only a fragment of 'database/dump.sql'
    { path: absolute, role: 'output' }, // absolute but inside the workspace: made relative
    { path: 'data/train.csv', role: 'input' },
    { path: 'out/pred.csv', role: 'output' }, // duplicate of the absolute one
    { path: 'out/pred.csv', role: 'sideways' }, // not a role
  ]
  await recorder.run({ force: true })
  assert.equal(recorder.status().batches[0].status, 'done', 'The record is written despite unusable references')
  const [node] = f.store.listNodes(f.project.id)
  assert.deepEqual(node.artifacts.map(item => [item.path, item.role, item.verification]).sort(), [['data/train.csv', 'input', 'declared'], ['out/pred.csv', 'output', 'declared']])
  assert.equal(node.artifacts.every(item => item.sha256 === undefined), true, 'The Recorder cannot attest file content')
  const dropped = recorder.readSession(recorder.status().batches[0].session_id).plan.dropped_files
  assert.deepEqual(dropped.map(item => item.reason).sort(), ['does not appear in the batch evidence', 'does not appear in the batch evidence', 'not a usable workspace-relative file path', 'not a usable workspace-relative file path'])
})

test('a Recorder file reference that names a directory never fails the record, while an agent is told', t => {
  const f = fixture(t)
  const declared = f.store.saveNode(f.project.id, record('Dir', [{ path: 'out', role: 'input' }, { path: 'out/pred.csv', role: 'input' }]), { source: 'independent-recorder' })
  assert.deepEqual(declared.artifacts.map(item => item.path), ['out/pred.csv'], 'The directory is dropped, the file kept as a declaration')
  assert.throws(() => f.store.saveNode(f.project.id, record('Dir', [{ path: 'out', role: 'input' }]), AGENT), /regular file/)
})

test('a Recorder registration is dated at the events it cites, so its producer still precedes a later consumer', async t => {
  const f = fixture(t)
  const early = f.store.appendEvent(f.project.id, { type: 'tool/result', summary: 'Wrote out/pred.csv.', session_id: 'main', payload: { source_event_id: 'dsh:main:1' } })
  await pause()
  const consumer = f.store.saveNode(f.project.id, record('Agent read it', [{ path: 'out/pred.csv', role: 'input' }]), AGENT)
  await pause()
  // The Recorder writes its record later than the consumer, but cites the earlier event.
  const producer = f.store.saveNode(f.project.id, { ...record('Recorded run', [{ path: 'out/pred.csv', role: 'output' }]), source_event_ids: [early.id] }, { source: 'independent-recorder' })
  assert.equal(producer.artifacts[0].registered_at, early.created_at)
  assert.deepEqual(f.store.lineage(f.project.id).edges.map(edge => [edge.from, edge.to]), [[producer.id, consumer.id]])
})

test('one file has one spelling: aliases, stream suffixes and Windows-stripped names are refused', () => {
  for (const alias of ['out/pred.csv/', 'out/pred.csv::$DATA', 'out/pred.csv:Zone.Identifier', 'out/pred.csv.', 'out/*.csv', 'out/pr?ed.csv', 'out/<pred>.csv']) {
    assert.throws(() => cleanArtifactPath(alias), /regular file|workspace|artifact/i, JSON.stringify(alias))
  }
  assert.equal(cleanArtifactPath('out/pred.csv'), 'out/pred.csv')
})

test('editing a producer without changing its registration keeps its place before the consumers that used it', async t => {
  const f = fixture(t)
  const producer = f.store.saveNode(f.project.id, record('Run', [{ path: 'out/pred.csv', role: 'output' }]), AGENT)
  await pause()
  const consumer = f.store.saveNode(f.project.id, record('Evaluate', [{ path: 'out/pred.csv', role: 'input' }]), AGENT)
  assert.equal(f.store.lineage(f.project.id).edges.length, 1)
  await pause()
  const edited = f.store.saveNode(f.project.id, { title: producer.title, body: 'Reworded.', id: producer.id, expect_revision: 1, artifacts: [{ path: 'out/pred.csv', role: 'output' }] }, AGENT)
  assert.equal(edited.artifacts[0].registered_at, producer.artifacts[0].registered_at)
  assert.deepEqual(f.store.lineage(f.project.id).edges.map(edge => [edge.from, edge.to]), [[producer.id, consumer.id]])
  // A genuinely different file is a new registration, dated now.
  fs.writeFileSync(path.join(f.workspace, 'out', 'pred.csv'), 'id,y\n1,0.1\n')
  await pause()
  const rewritten = f.store.saveNode(f.project.id, { title: producer.title, body: 'Rerun.', id: producer.id, expect_revision: 2, artifacts: [{ path: 'out/pred.csv', role: 'output' }] }, AGENT)
  assert.ok(rewritten.artifacts[0].registered_at > producer.artifacts[0].registered_at)
})

test('the graph draws creation-to-use links only between visible records and keeps parent links separate', () => {
  const nodes = [
    { id: 'a', title: 'Produced', body: 'x', kind: 'finding', revision: 1, parent_id: null },
    { id: 'b', title: 'Used the file', body: 'x', kind: 'finding', revision: 1, parent_id: 'a' },
    { id: 'c', title: 'Unrelated target', body: 'x', kind: 'finding', revision: 1, parent_id: null },
  ]
  const lineage = { artifacts: [], edges: [{ artifact: 'out/pred.csv', from: 'a', to: 'c', content_match: true }, { artifact: 'gone.csv', from: 'a', to: 'missing', content_match: null }] }
  const graph = layoutResearchGraph({ nodes, lineage })
  assert.deepEqual(graph.artifactLinks.map(edge => [edge.from, edge.to]), [['a', 'c']], 'An edge to a record that is not drawn is dropped, never invented')
  assert.equal(graph.links.length, 1, 'Parent links are unchanged')
  const html = renderResearchGraph({ nodes, language: 'en', lineage })
  assert.equal((html.match(/research-graph-link-artifact/g) || []).length, 1)
  assert.match(html, /<title>out\/pred\.csv<\/title>/)
  assert.match(html, /1 artifact links/)
  assert.match(html, /Dashed: a file made by one record and used by another/)
  assert.doesNotMatch(renderResearchGraph({ nodes, language: 'en' }), /research-graph-link-artifact|artifact links/)
  // Searching hides a record, so its artifact link goes with it.
  assert.equal(layoutResearchGraph({ nodes, lineage, query: 'Used' }).artifactLinks.length, 0)
})

test('the desktop API returns lineage with the project state and artifact links with a node', async t => {
  const f = fixture(t)
  const producer = f.store.saveNode(f.project.id, record('Produced', [{ path: 'out/pred.csv', role: 'output' }]), AGENT)
  await pause()
  const consumer = f.store.saveNode(f.project.id, record('Used', [{ path: 'out/pred.csv', role: 'input' }]), AGENT)
  const recorder = createRecorder({ store: f.store, fetchImpl: async () => { throw new Error('No model call is allowed in this test.') } })
  t.after(() => recorder.stop())
  const handler = createDesktopHandler({ store: f.store, recorder, settings: { get: () => ({ preference: 'en' }) }, catalog: { items: [] }, zotero: { status: async () => null }, literature: () => ({ zotero: ['mcp__zotero__zotero_search_items'] }) })
  const server = createServer((req, res) => { void handler(req, res) })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) })
  const origin = `http://127.0.0.1:${server.address().port}`
  const get = route => new Promise((resolve, reject) => {
    httpRequest(`${origin}${route}`, res => { const chunks = []; res.on('data', chunk => chunks.push(chunk)); res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) })) }).on('error', reject).end()
  })
  const state = await get(`/autoqsar/api/state?projectId=${f.project.id}`)
  assert.deepEqual(state.data.lineage.edges.map(edge => [edge.from, edge.to]), [[producer.id, consumer.id]])
  const node = await get(`/autoqsar/api/node?projectId=${f.project.id}&id=${producer.id}`)
  assert.deepEqual(node.data.artifact_links.produced_for.map(link => link.node_id), [consumer.id])
  assert.equal(node.data.node.artifacts[0].path, 'out/pred.csv')
  const extensions = await get('/autoqsar/api/extensions')
  assert.deepEqual(extensions.data.literature, { zotero: ['mcp__zotero__zotero_search_items'] })
  assert.equal(extensions.data.presets.find(preset => preset.id === 'zotero').command, 'zotero-mcp')
})

test('buildLineage is stable for nodes without artifacts and never links a node to itself', () => {
  assert.deepEqual(buildLineage([{ id: 'a', revision: 1, created_at: '1' }]), { artifacts: [], edges: [] })
  const same = buildLineage([{ id: 'a', revision: 1, created_at: '1', artifacts: [{ path: 'x.csv', role: 'output', registered_at: '1' }, { path: 'x.csv', role: 'input', registered_at: '2' }] }])
  assert.deepEqual(same.edges, [])
})
