import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { KnowledgeStore } from '../src/autoqsar/knowledge-store.js'

const retired = JSON.parse(fs.readFileSync(new URL('../src/autoqsar/knowledge/retired-candidates.json', import.meta.url), 'utf8'))
const guideIds = ['candidate-feature-representations', 'candidate-model-families', 'candidate-learning-mechanisms']
const guides = guideIds.map((id, index) => ({ id, kind: 'knowledge', title: `\u6307\u5357${index + 1}`, title_en: `Guide ${index + 1}`, summary: 'A consolidated decision guide.', tags: ['model-candidate'], sources: [] }))
const method = { id: 'method', title: 'Shared method', summary: 'Existing method.', kind: 'knowledge', sources: [] }
const previousCatalog = { contentVersion: 2, items: [method, ...retired] }
const nextCatalog = { contentVersion: 3, items: [method, ...guides] }
function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-knowledge-retired-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  return { home, previous: new KnowledgeStore({ home, catalog: previousCatalog }), open: () => new KnowledgeStore({ home, catalog: nextCatalog, retired }) }
}

test('the shipped default store loads retired lookup data without enlarging the active package', t => {
  const f = fixture(t), shipped = JSON.parse(fs.readFileSync(new URL('../src/autoqsar/knowledge/catalog.json', import.meta.url), 'utf8'))
  const current = new KnowledgeStore({ home: f.home })
  assert.deepEqual(current.catalog().items.map(item => item.id), shipped.items.map(item => item.id))
  assert.deepEqual(current.catalog({ collection: 'model-candidates' }).items.map(item => item.id), shipped.items.filter(item => item.tags?.includes('model-candidate')).map(item => item.id))
  for (const legacy of retired) assert.equal(current.read(legacy.id).id, legacy.id)
  assert.equal(fs.existsSync(current.file), false)
})

test('all eleven retired IDs remain exact readable snapshots without entering catalog or search', t => {
  const f = fixture(t), current = f.open()
  assert.equal(retired.length, 11)
  for (const legacy of retired) {
    const original = f.previous.read(legacy.id)
    assert.deepEqual(current.read(legacy.id), original)
    assert.deepEqual(current.read(legacy.id, { revision: 0 }), original)
    assert.deepEqual(current.history(legacy.id), [original])
    assert.throws(() => current.read(legacy.id, { revision: 1 }), error => error.status === 404)
  }
  assert.deepEqual(current.catalog({ collection: 'model-candidates' }).items.map(item => item.id), guideIds)
  assert.deepEqual(current.search({ collection: 'model-candidates' }).map(item => item.id), guideIds)
  assert.equal(current.search({ query: retired[0].title }).length, 0)
  const catalog = current.catalog({ includeArchived: true })
  assert.equal(catalog.items.length, 4)
  assert.deepEqual(Object.keys(catalog).sort(), ['schemaVersion', 'packId', 'contentVersion', 'title', 'description', 'items'].sort())
  for (const legacy of retired) assert.equal(JSON.stringify(catalog).includes(legacy.id), false, `No hidden retired data for ${legacy.id}`)
  assert.equal(fs.existsSync(current.file), false, 'Legacy lookups do not create or migrate actual overlays')
})

test('local edits, both languages, candidate tags, archives and exact revisions survive consolidation separately', t => {
  const f = fixture(t)
  const edited = f.previous.save({ id: retired[0].id, expect_revision: 0, title: '\u7528\u6237\u4fdd\u7559\u65b9\u5411', summary_en: 'Independently retained English.', whenToUse_en: [], tags: ['my-own-tag'], recipe: { steps: ['User-authored plan'], commandTemplate: 'USER_DEFINED_INERT_TEXT' } })
  const archived = f.previous.archive({ id: retired[1].id, expect_revision: 0, archived: true })
  const other = f.previous.save({ id: retired[2].id, expect_revision: 0, summary: 'Another independent edit.', recipe: null })
  const savedWithoutChanges = f.previous.save({ id: retired[3].id, expect_revision: 0 })
  const originals = new Map([edited, archived, other, savedWithoutChanges].map(item => [item.id, f.previous.history(item.id)]))
  const current = f.open()
  for (const item of [edited, archived, other, savedWithoutChanges]) {
    assert.deepEqual(current.read(item.id), item)
    assert.deepEqual(current.history(item.id), originals.get(item.id))
    for (const revision of originals.get(item.id)) assert.deepEqual(current.read(item.id, { revision: revision.revision }), revision)
  }
  const ids = current.catalog().items.map(item => item.id)
  assert.ok(ids.includes(edited.id) && ids.includes(other.id) && ids.includes(savedWithoutChanges.id))
  assert.equal(ids.includes(archived.id), false)
  assert.ok(current.catalog({ includeArchived: true }).items.some(item => item.id === archived.id && item.archived))
  assert.equal(current.search({ query: '\u7528\u6237\u4fdd\u7559\u65b9\u5411' })[0].id, edited.id)
  assert.equal(current.search({ collection: 'model-candidates' }).some(item => item.id === edited.id), false, 'Removing candidate membership is preserved')
  assert.deepEqual(current.read(guideIds[0]), new KnowledgeStore({ home: f.home, catalog: nextCatalog, retired: [] }).read(guideIds[0]), 'New guides do not inherit old local edits')
  const stored = fs.readFileSync(current.file, 'utf8')
  const reopened = f.open()
  assert.deepEqual(reopened.history(edited.id), originals.get(edited.id))
  reopened.catalog(); reopened.read(retired[10].id)
  assert.equal(fs.readFileSync(current.file, 'utf8'), stored, 'Repeated lookup is stable')
  assert.throws(() => f.previous.catalog(), error => error.status === 409, 'An old process cannot downgrade the merged package')
})

test('a retired snapshot can be deliberately edited, archived and restored with normal conflict checks', t => {
  const f = fixture(t), current = f.open(), id = retired[0].id
  const original = current.read(id)
  const changed = current.save({ id, expect_revision: 0, title_en: 'A deliberately retained direction.' })
  assert.equal(changed.revision, 1)
  assert.equal(changed.origin, 'builtin')
  assert.ok(current.catalog().items.some(item => item.id === id))
  assert.deepEqual(current.read(id, { revision: 0 }), { ...original, source: 'builtin-package' })
  assert.throws(() => current.save({ id, expect_revision: 0, title: 'Stale edit' }), error => error.status === 409)
  const archived = current.archive({ id, expect_revision: 1, archived: true })
  assert.equal(current.catalog().items.some(item => item.id === id), false)
  assert.ok(current.catalog({ includeArchived: true }).items.some(item => item.id === id))
  const restored = f.open().archive({ id, expect_revision: archived.revision, archived: false })
  assert.equal(restored.revision, 3)
  assert.equal(current.search({ query: 'deliberately retained' })[0].id, id)
  assert.deepEqual(current.history(id).map(item => item.revision), [0, 1, 2, 3])
})

test('legacy privacy cleanup uses lookup-only priors without returning or retaining private source metadata', t => {
  const f = fixture(t), id = retired[0].id
  f.previous.save({ id, expect_revision: 0, title_en: 'User-controlled translation' })
  const state = JSON.parse(fs.readFileSync(f.previous.file, 'utf8'))
  delete state.privacyVersion; delete state.builtinBases; delete state.builtinContentVersion
  for (const item of [...state.items, ...state.revisions]) {
    item.summary = 'PRIVATE_INHERITED_PACKAGE_WORDING'
    item.sources = [{ notePath: 'PRIVATE_SOURCE_PATH' }]
    item.privateMarker = 'PRIVATE_SOURCE_PATH'
  }
  fs.writeFileSync(f.previous.file, JSON.stringify(state))
  const current = f.open(), cleaned = current.read(id)
  assert.equal(cleaned.summary, retired[0].summary)
  assert.equal(cleaned.title_en, 'User-controlled translation')
  assert.deepEqual(cleaned.sources, [])
  assert.ok(current.history(id).every(item => item.sources.length === 0))
  const raw = fs.readFileSync(current.file, 'utf8')
  assert.equal(raw.includes('PRIVATE_'), false)
  assert.equal(current.catalog().items.filter(item => item.id === id).length, 1, 'Only the real local overlay is retained')
})

test('supplied catalogs are isolated from shipped retired entries and restored active IDs win', t => {
  const f = fixture(t)
  const isolated = new KnowledgeStore({ home: f.home, catalog: nextCatalog })
  assert.throws(() => isolated.read(retired[0].id), error => error.status === 404)
  const restored = { ...retired[0], title: 'A later active guide', summary: 'New active content.' }
  const active = new KnowledgeStore({ home: f.home, catalog: { contentVersion: 4, items: [restored] }, retired })
  assert.equal(active.read(restored.id).title, restored.title)
  assert.equal(active.catalog().items.length, 1)
  const copy = active.read(retired[1].id); copy.title = 'Changed public object'
  assert.equal(active.read(retired[1].id).title, retired[1].title)
  assert.throws(() => new KnowledgeStore({ home: f.home, catalog: nextCatalog, retired: [retired[0], retired[0]] }), /duplicate retired/)
})

test('retirement migration obeys the write lock and never mutates history when interrupted', t => {
  const f = fixture(t), id = retired[0].id
  f.previous.save({ id, expect_revision: 0, title: 'Local title' })
  const old = fs.readFileSync(f.previous.file, 'utf8'), current = f.open()
  const lock = path.join(current.directory, '.knowledge-write-lock')
  fs.writeFileSync(lock, String(process.pid))
  assert.throws(() => current.read(id), /busy/)
  assert.equal(fs.readFileSync(current.file, 'utf8'), old)
  fs.rmSync(lock)
  assert.equal(current.read(id).title, 'Local title')
  assert.deepEqual(JSON.parse(fs.readFileSync(current.file, 'utf8')).revisions, JSON.parse(old).revisions)
})
