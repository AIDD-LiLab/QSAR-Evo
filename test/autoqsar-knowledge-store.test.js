import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, mkdirSync, existsSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import fs from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { createServer } from 'node:http'
import { KnowledgeStore } from '../src/autoqsar/knowledge-store.js'
import { PRIOR_PACK_ID } from '../src/autoqsar/knowledge-privacy.js'
import { ResearchStore } from '../src/autoqsar/research-store.js'
import { createRecorder } from '../src/autoqsar/recorder.js'
import { createDesktopHandler } from '../src/autoqsar/desktop-plugin.js'

const catalog = { title: 'Built-in', packId: 'fixture-pack-v1', items: [{ id: 'builtin', title: 'Method', summary: 'Scoped archived method.', recipe: { steps: ['Compare paired cases.'] }, sources: [{ notePath: 'fixture.md', sha256: 'fixture' }], verification: { status: 'not-reproduced-here', description: 'Archive note only.' } }] }
const input = { title: 'Personal method', summary: 'Only applies to this declared setting.', kind: 'knowledge', sources: [] }
function fixture(t) {
  const home = mkdtempSync(path.join(tmpdir(), 'autoqsar-knowledge-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const researchStore = new ResearchStore({ home })
  const store = new KnowledgeStore({ home, researchStore, catalog })
  return { home, researchStore, store }
}

test('library starts without copying built-ins and shares durable user entries across projects and restarts', t => {
  const f = fixture(t)
  assert.equal(f.store.catalog().items.length, 1)
  assert.equal(existsSync(f.store.file), false)
  const builtin = f.store.read('builtin')
  assert.equal(builtin.kind, 'knowledge')
  assert.equal(builtin.readOnly, false)
  assert.equal(builtin.modified, false)
  assert.equal(builtin.packId, PRIOR_PACK_ID)
  assert.equal(builtin.verification, undefined)
  assert.deepEqual(builtin.sources, [])
  assert.equal(builtin.title_en, builtin.title)
  assert.equal(builtin.recipe.steps_en[0], builtin.recipe.steps[0])
  const saved = f.store.save(input)
  assert.equal(saved.origin, 'user')
  assert.equal(saved.source, 'desktop-user')
  assert.deepEqual(saved.sources, [])
  assert.equal(saved.verification, undefined)
  for (const workspace of ['one', 'two']) {
    const cwd = path.join(f.home, workspace); mkdirSync(cwd)
    f.researchStore.ensureProject(cwd)
  }
  const reopened = new KnowledgeStore({ home: f.home, researchStore: f.researchStore, catalog })
  assert.equal(reopened.read(saved.id).title, input.title)
  assert.equal(reopened.catalog().items.length, 2)
  assert.equal(JSON.parse(readFileSync(f.store.file, 'utf8')).items.length, 1)
  assert.throws(() => reopened.save({ id: 'builtin', expect_revision: 1, title: 'Stale' }), error => error.status === 409)
})

test('revisions reject stale edits and preserve archive, restore, old text and both writers', t => {
  const f = fixture(t)
  const first = f.store.save(input)
  const secondStore = new KnowledgeStore({ home: f.home, researchStore: f.researchStore, catalog })
  secondStore.save({ ...input, title: 'Second writer' })
  const changed = secondStore.save({ id: first.id, expect_revision: 1, title: 'Corrected method' })
  assert.equal(changed.title_en, 'Corrected method')
  assert.throws(() => f.store.save({ id: first.id, expect_revision: 1, summary: 'Lost update' }), error => error.status === 409)
  const archived = f.store.archive({ id: first.id, expect_revision: 2, archived: true })
  assert.equal(f.store.search({ query: 'Corrected' }).length, 0)
  assert.equal(f.store.read(first.id).archived, true)
  assert.equal(f.store.catalog({ includeArchived: true }).items.length, 3)
  const restored = secondStore.archive({ id: first.id, expect_revision: archived.revision, archived: false })
  assert.equal(restored.revision, 4)
  assert.equal(f.store.search({ query: 'Corrected' }).length, 1)
  assert.equal(f.store.read(first.id, { revision: 1 }).title, input.title)
  assert.deepEqual(f.store.history(first.id).map(item => item.archived), [false, false, true, false])
})

test('all legacy source inputs are ignored and cannot copy or change project research evidence', t => {
  const f = fixture(t)
  const cwd = path.join(f.home, 'project'); mkdirSync(cwd)
  const project = f.researchStore.ensureProject(cwd)
  const event = f.researchStore.appendEvent(project.id, { type: 'fixture', summary: 'Private raw event.', payload: { rawMarker: 'research-only-marker' } })
  const node = f.researchStore.saveNode(project.id, { title: 'Source observation', body: 'Long research-only content.', source_event_ids: [event.id] })
  const before = JSON.stringify(f.researchStore.snapshot(project.id))
  const originalNode = JSON.stringify(f.researchStore.nodeHistory(project.id, node.id))
  const researchDirectory = path.join(f.researchStore.projectsDirectory, project.id)
  const originalFiles = Object.fromEntries(['project.json', 'events.jsonl'].map(name => [name, readFileSync(path.join(researchDirectory, name), 'utf8')]))
  const attempts = [
    [{ projectId: project.id, nodeId: node.id, revision: node.revision }],
    [{ projectId: 'missing-project', nodeId: 'missing-node', revision: 99 }],
    [{ notePath: 'private/archived-note.md', sha256: 'private-hash', note: 'private-note' }],
    [{ url: 'javascript:alert(1)' }, { url: 'https://name:secret@example.org/' }],
    'legacy malformed sources', null, {},
  ]
  for (const sources of attempts) {
    const saved = f.store.save({ ...input, sources, projectId: project.id, nodeId: node.id, provenance: { session: 'private-session' } })
    assert.deepEqual(saved.sources, [])
    assert.deepEqual(f.store.read(saved.id).sources, [])
    assert.ok(f.store.history(saved.id).every(row => row.sources.length === 0))
  }
  const raw = readFileSync(f.store.file, 'utf8')
  for (const marker of [project.id, node.id, event.id, 'private-hash', 'private-note', 'private-session', 'research-only-marker', 'javascript:', 'name:secret']) assert.equal(raw.includes(marker), false, marker)
  assert.equal(JSON.stringify(f.researchStore.snapshot(project.id)), before)
  assert.equal(JSON.stringify(f.researchStore.nodeHistory(project.id, node.id)), originalNode)
  for (const [name, contents] of Object.entries(originalFiles)) assert.equal(readFileSync(path.join(researchDirectory, name), 'utf8'), contents)
})

test('recipes remain inert text and content validation still fails before saving', t => {
  const f = fixture(t)
  const commandTemplate = 'node never-execute-this.mjs --output missing.txt'
  const saved = f.store.save({ ...input, kind: 'recipe', recipe: { inputs: ['CSV'], outputs: ['Report'], steps: ['Inspect inputs.'], commandTemplate }, sources: [{ note: 'Discard this legacy note.' }] })
  assert.equal(saved.recipe.commandTemplate, commandTemplate)
  assert.equal(existsSync(path.join(f.home, 'missing.txt')), false)
  assert.deepEqual(saved.recipe.inputs_en, ['CSV'])
  assert.deepEqual(saved.sources, [])
  assert.equal(f.store.search({ kind: 'recipe' }).length, 1)
  const before = readFileSync(f.store.file, 'utf8')
  assert.throws(() => f.store.save({ ...input, kind: 'validated' }), /kind/)
  assert.throws(() => f.store.save({ ...input, limitations: 'not-a-list' }), /list/)
  assert.throws(() => f.store.save({ ...input, title: '' }), /non-empty/)
  assert.equal(readFileSync(f.store.file, 'utf8'), before)
  assert.equal(f.store.catalog().items.length, 2)
})

test('live lock and corrupted history fail loudly without silently replacing saved knowledge', t => {
  const f = fixture(t)
  f.store.save(input)
  const original = readFileSync(f.store.file, 'utf8')
  const lock = path.join(f.store.directory, '.knowledge-write-lock')
  writeFileSync(lock, String(process.pid))
  assert.throws(() => f.store.save(input), /busy/)
  assert.equal(readFileSync(f.store.file, 'utf8'), original)
  rmSync(lock)
  writeFileSync(f.store.file, '{broken-credential-fragment')
  assert.throws(() => f.store.catalog(), error => /cannot be read/.test(error.message) && !JSON.stringify(error).includes('credential-fragment'))
  writeFileSync(f.store.file, original)
  const state = JSON.parse(original); state.revisions = []
  writeFileSync(f.store.file, JSON.stringify(state))
  assert.throws(() => f.store.save(input), /missing from history/)
})

test('search includes recipe steps and scope while caller metadata cannot invent validation or mutate packaged priors', t => {
  const f = fixture(t)
  const copy = f.store.read('builtin')
  copy.recipe.steps[0] = 'forged'
  copy.sources.push({ notePath: 'private.md' })
  assert.equal(f.store.read('builtin').recipe.steps[0], catalog.items[0].recipe.steps[0])
  assert.deepEqual(f.store.read('builtin').sources, [])
  const saved = f.store.save({ ...input, origin: 'builtin', readOnly: true, verification: { status: 'validated' }, whenToUse: ['Rare-study-setting'], kind: 'recipe', recipe: { steps: ['Specialized-step-marker'] } })
  assert.equal(saved.origin, 'user')
  assert.equal(saved.readOnly, false)
  assert.equal(saved.verification, undefined)
  assert.equal(f.store.search({ query: 'Rare-study-setting' })[0].id, saved.id)
  assert.equal(f.store.search({ query: 'Specialized-step-marker' })[0].id, saved.id)
  const before = readFileSync(f.store.file, 'utf8')
  assert.throws(() => f.store.save({ id: saved.id, expect_revision: saved.revision, title_en: 0 }), /text/)
  assert.equal(readFileSync(f.store.file, 'utf8'), before)
  assert.throws(() => f.store.search({ limit: 0 }), /limit/)
})

test('dead-lock recovery rechecks ownership under its guard and never deletes a competing live lock', t => {
  const f = fixture(t)
  f.store.save(input)
  const lock = path.join(f.store.directory, '.knowledge-write-lock')
  const guard = `${lock}.recovery`
  const before = readFileSync(f.store.file, 'utf8')
  writeFileSync(lock, '999999')
  const open = fs.openSync
  let switched = false
  fs.openSync = function(file, ...args) {
    const fd = open(file, ...args)
    if (file === guard && !switched) {
      switched = true
      writeFileSync(lock, String(process.pid))
    }
    return fd
  }
  try { assert.throws(() => f.store.save(input), error => error.status === 409 && /busy/.test(error.message)) }
  finally { fs.openSync = open }
  assert.equal(readFileSync(lock, 'utf8'), String(process.pid))
  assert.equal(readFileSync(f.store.file, 'utf8'), before)
  assert.equal(existsSync(guard), false)
  writeFileSync(guard, 'interrupted-reclaimer')
  assert.throws(() => f.store.save(input), /recovery.*interrupted/)
  assert.equal(readFileSync(guard, 'utf8'), 'interrupted-reclaimer')
  rmSync(guard)
  writeFileSync(lock, '999999')
  const kill = process.kill
  process.kill = function(pid, signal) { if (pid === 999999) throw Object.assign(new Error('Fixture dead process'), { code: 'ESRCH' }); return kill.call(process, pid, signal) }
  try { assert.equal(f.store.save({ ...input, title: 'After dead owner' }).revision, 1) }
  finally { process.kill = kill }
  assert.equal(existsSync(lock), false)
  assert.equal(existsSync(guard), false)
})

test('knowledge HTTP API round trips user CRUD, conflict and editable built-in overlays', async t => {
  const f = fixture(t)
  let modelCalls = 0
  const recorder = createRecorder({ store: f.researchStore, fetchImpl: async () => { modelCalls++; throw new Error('Forbidden model call') } })
  const handler = createDesktopHandler({ store: f.researchStore, recorder, knowledgeStore: f.store, catalog })
  const server = createServer((req, res) => { void handler(req, res) })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => { recorder.stop(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) })
  const origin = `http://127.0.0.1:${server.address().port}`
  const request = async (route, value) => {
    const response = await fetch(`${origin}/autoqsar/api/knowledge${route}`, value === undefined ? {} : { method: 'POST', headers: { Origin: origin, 'X-AutoQSAR-Request': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(value) })
    return { status: response.status, data: await response.json() }
  }
  const saved = (await request('/save', { ...input, sources: [{ notePath: 'private-http-source.md', sha256: 'private-http-hash' }] })).data.result
  assert.deepEqual(saved.sources, [])
  const listing = (await request('')).data
  assert.equal(listing.items.length, 2)
  assert.equal(listing.packId, PRIOR_PACK_ID)
  assert.equal(listing.title, 'Prior knowledge')
  assert.ok(listing.items.every(item => item.sources.length === 0))
  const detail = (await request(`/item?id=${saved.id}`)).data
  assert.equal(detail.revisions.length, 1)
  assert.deepEqual(detail.item.sources, [])
  assert.ok(detail.revisions.every(item => item.sources.length === 0))
  assert.doesNotMatch(JSON.stringify({ listing, detail }), /fixture-pack|private-http|notePath|verification/)
  assert.equal((await request('/save', { id: saved.id, expect_revision: 0, title: 'Stale' })).status, 409)
  const changed = await request('/save', { id: 'builtin', expect_revision: 0, title: 'My local builtin' })
  assert.equal(changed.status, 200)
  assert.equal(changed.data.result.origin, 'builtin')
  assert.equal(changed.data.result.modified, true)
  assert.equal(changed.data.result.revision, 1)
  assert.equal((await request('/item?id=builtin')).data.revisions.length, 2)
  assert.equal((await request('/save', { id: 'builtin', expect_revision: 0, title: 'Stale builtin' })).status, 409)
  const archived = (await request('/archive', { id: saved.id, expect_revision: 1, archived: true })).data.result
  assert.equal((await request('')).data.items.length, 1)
  assert.equal((await request('?includeArchived=true')).data.items.length, 2)
  assert.equal((await request('/archive', { id: saved.id, expect_revision: archived.revision, archived: false })).status, 200)
  assert.equal((await request('?includeArchived=1')).status, 400)
  assert.equal((await request('?collection=unknown')).status, 400)
  assert.equal((await request('?collection=model-candidates')).data.items.length, 0)
  const pooled = (await request('/save', { ...input, title: 'New component', tags: ['model-candidate'] })).data.result
  assert.deepEqual((await request('?collection=model-candidates')).data.items.map(item => item.id), [pooled.id])
  assert.equal((await request('?collection=model-candidates&query=unmatched')).data.items.length, 0)
  await request('/archive', { id: pooled.id, expect_revision: 1, archived: true })
  assert.equal((await request('?collection=model-candidates')).data.items.length, 0)
  assert.deepEqual((await request('?collection=model-candidates&includeArchived=true')).data.items.map(item => item.id), [pooled.id])
  const forbidden = await fetch(`${origin}/autoqsar/api/knowledge/save`, { method: 'POST', headers: { Origin: 'https://unrelated.invalid', 'Content-Type': 'application/json' }, body: JSON.stringify(input) })
  assert.equal(forbidden.status, 403)
  assert.equal(modelCalls, 0)
})

test('candidate membership is shared, survives restart, and follows local overrides rather than the packaged tag', t => {
  const f = fixture(t)
  const base = { packId: 'candidate-pack', items: [{ id: 'pooled-model', kind: 'knowledge', title: '\u6a21\u578b', title_en: 'Model', summary: '\u6458\u8981', summary_en: 'Summary', tags: ['model-candidate', 'encoder'], sources: [{ notePath: 'memory/model.md', sha256: 'fixture', note: '\u5386\u53f2\u8bc1\u636e', note_en: 'Historical evidence' }] }] }
  const store = new KnowledgeStore({ home: f.home, researchStore: f.researchStore, catalog: base })
  assert.equal(store.search({ collection: 'model-candidates', query: '\u6a21\u578b' }).length, 1)
  const saved = store.save({ id: 'pooled-model', expect_revision: 0, tags: ['encoder'] })
  const reopened = new KnowledgeStore({ home: f.home, researchStore: f.researchStore, catalog: base })
  assert.equal(reopened.catalog({ collection: 'model-candidates' }).items.length, 0)
  assert.deepEqual(reopened.read(saved.id).sources, [])
  assert.deepEqual(reopened.read(saved.id, { revision: 0 }).tags, ['model-candidate', 'encoder'])
  reopened.save({ id: saved.id, expect_revision: 1, tags: ['model-candidate', 'encoder'] })
  assert.equal(reopened.search({ collection: 'model-candidates', query: 'Model' })[0].revision, 2)
  assert.throws(() => reopened.search({ collection: 'invalid' }), /collection/)
})

test('first built-in edit retains content and recipe revisions; all shipped entries stay editable without provenance', t => {
  const f = fixture(t)
  const shipped = new KnowledgeStore({ home: f.home, researchStore: f.researchStore })
  const original = JSON.parse(readFileSync(new URL('../src/autoqsar/knowledge/catalog.json', import.meta.url), 'utf8'))
  for (const builtin of original.items) {
    const before = shipped.read(builtin.id)
    const changed = shipped.save({ id: builtin.id, expect_revision: 0, title: `Local: ${builtin.title}` })
    assert.equal(changed.id, builtin.id)
    assert.equal(changed.origin, 'builtin')
    assert.equal(changed.modified, true)
    assert.equal(changed.packId, PRIOR_PACK_ID)
    assert.deepEqual(changed.sources, [])
    assert.deepEqual(changed.recipe, before.recipe)
    assert.equal(changed.title_en, changed.title)
    assert.equal(changed.summary_en, builtin.summary)
    const state = JSON.parse(readFileSync(shipped.file, 'utf8'))
    const zero = state.revisions.find(item => item.id === builtin.id && item.revision === 0)
    for (const key of ['title', 'title_en', 'summary', 'summary_en', 'whenToUse', 'whenToUse_en', 'limitations', 'limitations_en', 'tags', 'recipe']) if (Object.hasOwn(builtin, key)) assert.deepEqual(zero[key], builtin[key])
    assert.deepEqual(zero.sources, [])
    assert.equal(zero.packId, PRIOR_PACK_ID)
    assert.deepEqual(shipped.history(builtin.id).map(item => item.revision), [0, 1])
  }
  assert.equal(shipped.catalog().items.length, original.items.length)
})

test('local built-in content survives pack replacement, removed IDs and archive/restore without provenance', t => {
  const f = fixture(t)
  const saved = f.store.save({ id: 'builtin', expect_revision: 0, title: 'Pinned local title' })
  const nextCatalog = structuredClone(catalog)
  nextCatalog.packId = 'fixture-pack-v2'
  nextCatalog.contentVersion = 2
  nextCatalog.items[0].title = 'New package title'
  nextCatalog.items[0].sources[0].sha256 = 'new-package-hash'
  const updated = new KnowledgeStore({ home: f.home, researchStore: f.researchStore, catalog: nextCatalog })
  assert.equal(updated.catalog().items.length, 1)
  assert.equal(updated.read('builtin').title, saved.title)
  assert.equal(updated.read('builtin').packId, PRIOR_PACK_ID)
  assert.equal(updated.read('builtin', { revision: 0 }).title, catalog.items[0].title)
  assert.deepEqual(updated.read('builtin', { revision: 0 }).sources, [])
  const changed = updated.save({ id: 'builtin', expect_revision: 1, sources: nextCatalog.items[0].sources })
  assert.equal(changed.revision, 2)
  assert.deepEqual(changed.sources, [])
  const removed = new KnowledgeStore({ home: f.home, researchStore: f.researchStore, catalog: { items: [], contentVersion: 2 } })
  const archived = removed.archive({ id: 'builtin', expect_revision: 2, archived: true })
  assert.equal(archived.modified, true)
  assert.equal(removed.search().length, 0)
  assert.equal(removed.read('builtin').archived, true)
  const restored = removed.archive({ id: 'builtin', expect_revision: 3, archived: false })
  assert.equal(restored.packId, PRIOR_PACK_ID)
  assert.equal(removed.catalog().items.length, 1)
  assert.deepEqual(restored.sources, [])
  assert.equal(removed.save({ id: 'builtin', expect_revision: 4, summary: 'Edited after package removal' }).revision, 5)
})

test('recipe edits merge content and translations while legacy citations never re-enter revisions', t => {
  const f = fixture(t)
  const rich = structuredClone(catalog)
  Object.assign(rich.items[0], { title_en: 'English title', whenToUse: ['\u672c\u5730\u6761\u4ef6'], whenToUse_en: ['Local condition'] })
  Object.assign(rich.items[0].recipe, { path: 'recipes/fixture.mjs', purpose: '\u7528\u9014', purpose_en: 'Purpose', steps_en: ['English steps'], executesTraining: false })
  const store = new KnowledgeStore({ home: f.home, researchStore: f.researchStore, catalog: rich })
  const first = store.save({ id: 'builtin', expect_revision: 0, title: rich.items[0].title, whenToUse: [...rich.items[0].whenToUse], recipe: { steps: [...rich.items[0].recipe.steps], purpose: rich.items[0].recipe.purpose, commandTemplate: 'NEVER_EXECUTE' }, sources: [...rich.items[0].sources, { note: 'A private source note.' }] })
  assert.equal(first.title_en, 'English title')
  assert.deepEqual(first.whenToUse_en, ['Local condition'])
  assert.deepEqual(first.recipe.steps_en, ['English steps'])
  assert.equal(first.recipe.purpose_en, 'Purpose')
  assert.equal(first.recipe.path, 'recipes/fixture.mjs')
  assert.equal(first.recipe.executesTraining, false)
  const changed = store.save({ id: 'builtin', expect_revision: 1, recipe: { purpose: '\u65b0\u7528\u9014', steps: ['Changed steps'] } })
  assert.equal(changed.recipe.purpose_en, '\u65b0\u7528\u9014')
  assert.deepEqual(changed.recipe.steps_en, ['Changed steps'])
  assert.equal(changed.recipe.path, first.recipe.path)
  assert.equal(changed.recipe.commandTemplate, 'NEVER_EXECUTE')
  const oldSource = { ...rich.items[0].sources[0], sha256: 'private-forged-hash', note: 'private-source-body' }
  const latest = store.save({ id: 'builtin', expect_revision: 2, sources: [oldSource] })
  assert.deepEqual(latest.sources, [])
  const manual = store.save({ ...input, sources: [oldSource] })
  assert.deepEqual(manual.sources, [])
  assert.equal(store.read('builtin').revision, 3)
  assert.ok(store.history('builtin').every(item => item.sources.length === 0))
  assert.doesNotMatch(readFileSync(store.file, 'utf8'), /private-forged-hash|private-source-body|private source note|fixture\.md/)
})

test('first catalog, read or history access atomically removes legacy provenance from every stored revision', t => {
  for (const action of ['catalog', 'read', 'history']) {
    const f = fixture(t)
    const cwd = path.join(f.home, 'research-project'); mkdirSync(cwd)
    const project = f.researchStore.ensureProject(cwd)
    const event = f.researchStore.appendEvent(project.id, { type: 'fixture', summary: 'This remains local research evidence' })
    f.researchStore.saveNode(project.id, { title: 'Local node', body: 'Local evidence', source_event_ids: [event.id] })
    const projectFile = path.join(f.researchStore.projectsDirectory, project.id, 'project.json')
    const eventFile = path.join(f.researchStore.projectsDirectory, project.id, 'events.jsonl')
    const originalProject = readFileSync(projectFile, 'utf8'), originalEvents = readFileSync(eventFile, 'utf8')
    const item = f.store.save(input)
    const edited = f.store.save({ id: item.id, expect_revision: 1, summary: 'A user edited summary' })
    const state = JSON.parse(readFileSync(f.store.file, 'utf8'))
    delete state.privacyVersion
    state.sourceArchive = 'private-top-level-archive'
    for (const row of [...state.items, ...state.revisions]) Object.assign(row, {
      sources: [{ notePath: 'private-note.md', sha256: 'private-source-hash', sessionId: 'private-session' }],
      migrationBasis: 'private-migration-marker', provenance: { directory: 'private-research-dir' },
      recipe: { steps: ['Keep my actual steps'], privateArchive: 'private-nested-archive' },
    })
    writeFileSync(f.store.file, JSON.stringify(state))
    const reopened = new KnowledgeStore({ home: f.home, catalog })
    const result = action === 'catalog' ? reopened.catalog() : action === 'read' ? reopened.read(item.id) : reopened.history(item.id)
    assert.doesNotMatch(JSON.stringify(result), /private-note|private-source|private-session|private-migration|private-research|private-nested|private-top-level/)
    const migrated = JSON.parse(readFileSync(f.store.file, 'utf8'))
    assert.equal(migrated.privacyVersion, 1)
    assert.equal(migrated.items[0].id, edited.id)
    assert.equal(migrated.items[0].revision, edited.revision)
    assert.equal(migrated.items[0].summary, edited.summary)
    for (const row of [...migrated.items, ...migrated.revisions]) {
      assert.deepEqual(row.sources, [])
      assert.deepEqual(row.recipe.steps, ['Keep my actual steps'])
      assert.equal(Object.hasOwn(row.recipe, 'privateArchive'), false)
    }
    assert.deepEqual(migrated.revisions.map(row => row.revision), [1, 2])
    assert.equal(migrated.revisions[0].summary, input.summary)
    const once = readFileSync(f.store.file, 'utf8')
    reopened.catalog(); reopened.read(item.id); reopened.history(item.id)
    assert.equal(readFileSync(f.store.file, 'utf8'), once, 'A completed migration is idempotent')
    assert.equal(readFileSync(projectFile, 'utf8'), originalProject)
    assert.equal(readFileSync(eventFile, 'utf8'), originalEvents)
  }
})

test('built-in privacy migration refreshes inherited fields and recipe subfields while retaining actual user edits', t => {
  const f = fixture(t)
  const baseline = {
    id: 'builtin', kind: 'knowledge', origin: 'builtin', revision: 0, archived: false, packId: 'private-origin-pack',
    title: 'Old inherited title', summary: 'Old inherited summary', whenToUse: ['Old scope'], limitations: ['Old limit'], tags: ['old-tag'],
    recipe: { purpose: 'Old purpose', steps: ['Old step'], path: 'private-training/run.py', commandTemplate: 'python private-training/run.py', privateMetadata: 'private-extra' },
    sources: [{ notePath: 'private-evidence.md', sha256: 'private-hash' }],
  }
  const edited = { ...structuredClone(baseline), revision: 1, title: 'My retained title', recipe: { ...baseline.recipe, steps: ['My edited step'] } }
  mkdirSync(f.store.directory, { recursive: true })
  writeFileSync(f.store.file, JSON.stringify({ schemaVersion: 1, items: [edited], revisions: [baseline, edited] }))
  const currentCatalog = { packId: 'generic-package', items: [{ id: 'builtin', title: 'Generic model prior', summary: 'Generic component summary', whenToUse: ['New scope'], limitations: ['Current endpoint assessment'], tags: ['model-candidate'], recipe: { purpose: 'Generic transfer plan', steps: ['Generic comparison step'], executesTraining: false } }] }
  const store = new KnowledgeStore({ home: f.home, catalog: currentCatalog })
  const result = store.read('builtin')
  assert.equal(result.id, baseline.id)
  assert.equal(result.revision, 1)
  assert.equal(result.title, 'My retained title')
  assert.equal(result.summary, currentCatalog.items[0].summary)
  assert.deepEqual(result.tags, ['model-candidate'])
  assert.deepEqual(result.recipe.steps, ['My edited step'])
  assert.equal(result.recipe.purpose, 'Generic transfer plan')
  assert.equal(result.recipe.path, undefined)
  assert.equal(result.recipe.commandTemplate, undefined)
  assert.equal(result.packId, PRIOR_PACK_ID)
  const zero = store.read('builtin', { revision: 0 })
  assert.equal(zero.title, currentCatalog.items[0].title)
  assert.deepEqual(zero.recipe.steps, ['Generic comparison step'])
  assert.deepEqual(store.history('builtin').map(row => row.revision), [0, 1])
  assert.doesNotMatch(readFileSync(store.file, 'utf8'), /private-origin-pack|private-training|private-extra|private-evidence|private-hash|Old inherited|Old purpose/)
  const newer = structuredClone(currentCatalog); newer.contentVersion = 2; newer.items[0].summary = 'Later generic summary'
  const upgraded = new KnowledgeStore({ home: f.home, catalog: newer })
  const latest = upgraded.read('builtin')
  assert.equal(latest.summary, 'Later generic summary', 'Later package upgrades refresh inherited content after the privacy transition')
  assert.equal(latest.title, 'My retained title')
  assert.deepEqual(latest.recipe.steps, ['My edited step'])
  assert.equal(latest.revision, 2)
  assert.equal(upgraded.read('builtin', { revision: 1 }).summary, result.summary)
  assert.equal(upgraded.read('builtin', { revision: 0 }).summary, currentCatalog.items[0].summary)
  const once = readFileSync(store.file, 'utf8')
  upgraded.catalog(); upgraded.history('builtin')
  assert.equal(readFileSync(store.file, 'utf8'), once, 'Reading the same upgraded package is idempotent')
})

test('privacy migration respects the writer lock and fails atomically instead of returning unsanitized history', t => {
  const f = fixture(t)
  const saved = f.store.save(input)
  const state = JSON.parse(readFileSync(f.store.file, 'utf8'))
  delete state.privacyVersion
  for (const row of [...state.items, ...state.revisions]) row.sources = [{ notePath: 'private-recovery-note.md' }]
  const original = JSON.stringify(state)
  writeFileSync(f.store.file, original)
  const lock = path.join(f.store.directory, '.knowledge-write-lock')
  writeFileSync(lock, String(process.pid))
  assert.throws(() => f.store.catalog(), /busy/)
  assert.equal(readFileSync(f.store.file, 'utf8'), original)
  rmSync(lock)
  const rename = fs.renameSync
  fs.renameSync = function(from, to) { if (to === f.store.file) throw new Error('Synthetic interrupted migration'); return rename.call(fs, from, to) }
  try { assert.throws(() => f.store.history(saved.id), /Synthetic interrupted migration/) }
  finally { fs.renameSync = rename }
  assert.equal(readFileSync(f.store.file, 'utf8'), original)
  assert.equal(existsSync(lock), false)
  assert.equal(fs.readdirSync(f.store.directory).some(name => name.endsWith('.tmp')), false)
  assert.deepEqual(f.store.read(saved.id).sources, [])
  assert.doesNotMatch(readFileSync(f.store.file, 'utf8'), /private-recovery-note/)
})

test('archive can be the first built-in modification and legacy v1 user entries remain readable alongside overlays', t => {
  const f = fixture(t)
  const oldUser = f.store.save(input)
  const state = JSON.parse(readFileSync(f.store.file, 'utf8'))
  assert.equal(state.schemaVersion, 1)
  assert.equal(state.items[0].origin, undefined)
  const archived = f.store.archive({ id: 'builtin', expect_revision: 0, archived: true })
  assert.equal(archived.revision, 1)
  assert.equal(archived.origin, 'builtin')
  assert.deepEqual(f.store.history('builtin').map(item => item.revision), [0, 1])
  const reopened = new KnowledgeStore({ home: f.home, catalog: { items: [] } })
  assert.equal(reopened.read(oldUser.id).origin, 'user')
  assert.equal(reopened.read('builtin', { revision: 0 }).title, catalog.items[0].title)
  assert.equal(reopened.catalog().items.length, 1)
})

test('explicitly cleared optional English fields stay empty across reads and restart without changing base text', t => {
  const f = fixture(t)
  const first = f.store.save({ ...input, whenToUse: ['\u57fa\u7840\u9002\u7528\u8303\u56f4'], limitations: ['\u57fa\u7840\u9650\u5236'], kind: 'recipe', recipe: { purpose: '\u57fa\u7840\u7528\u9014', steps: ['\u57fa\u7840\u6b65\u9aa4'], inputs: ['\u57fa\u7840\u8f93\u5165'], outputs: ['\u57fa\u7840\u8f93\u51fa'] } })
  const changed = f.store.save({ id: first.id, expect_revision: 1, whenToUse_en: [], limitations_en: [], recipe: { purpose_en: '', steps_en: [], inputs_en: [], outputs_en: [] } })
  const reopened = new KnowledgeStore({ home: f.home, catalog })
  for (const value of [changed, f.store.read(first.id), reopened.read(first.id), reopened.history(first.id).at(-1)]) {
    assert.deepEqual(value.whenToUse, ['\u57fa\u7840\u9002\u7528\u8303\u56f4'])
    assert.deepEqual(value.limitations, ['\u57fa\u7840\u9650\u5236'])
    assert.deepEqual(value.whenToUse_en, [])
    assert.deepEqual(value.limitations_en, [])
    assert.equal(value.recipe.purpose, '\u57fa\u7840\u7528\u9014')
    assert.equal(value.recipe.purpose_en, '')
    for (const key of ['steps', 'inputs', 'outputs']) assert.deepEqual(value.recipe[`${key}_en`], [])
    assert.deepEqual(value.recipe.steps, ['\u57fa\u7840\u6b65\u9aa4'])
  }
  assert.deepEqual(reopened.read(first.id, { revision: 1 }).whenToUse_en, ['\u57fa\u7840\u9002\u7528\u8303\u56f4'])
  assert.equal(reopened.read(first.id, { revision: 1 }).recipe.purpose_en, '\u57fa\u7840\u7528\u9014')
  assert.throws(() => f.store.save({ id: first.id, expect_revision: 2, title_en: '' }), /non-empty/)
  assert.throws(() => f.store.save({ id: first.id, expect_revision: 2, summary_en: '  ' }), /non-empty/)
  assert.equal(f.store.read(first.id).revision, 2)
})
