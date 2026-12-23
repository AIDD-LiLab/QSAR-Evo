import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { KnowledgeStore } from '../src/autoqsar/knowledge-store.js'
import { PRIOR_PACK_ID } from '../src/autoqsar/knowledge-privacy.js'

const prior = {
  schemaVersion: 1, contentVersion: 1, packId: PRIOR_PACK_ID,
  items: [{ id: 'method', kind: 'knowledge', title: '\u65e7\u6307\u5357', title_en: 'Old guide', summary: '\u65e7\u6458\u8981', summary_en: 'Old summary',
    whenToUse: ['\u65e7\u6761\u4ef6'], whenToUse_en: ['Old condition'], limitations: ['\u65e7\u8fb9\u754c'], limitations_en: ['Old limitation'], tags: ['method', 'model-candidate'],
    recipe: { purpose: '\u65e7\u7528\u9014', purpose_en: 'Old purpose', steps: ['\u65e7\u6b65\u9aa4'], steps_en: ['Old step'], path: 'recipes/old-specific.mjs', commandTemplate: 'node old-specific.mjs', executesTraining: false }, sources: [] }],
}
function nextCatalog(version = 2) {
  const catalog = structuredClone(prior)
  catalog.contentVersion = version
  Object.assign(catalog.items[0], { title: `\u901a\u7528\u6307\u5357${version}`, title_en: `General guide ${version}`, summary: `\u65b0\u7248\u6458\u8981${version}`, summary_en: `New summary ${version}`, whenToUse: [`\u6761\u4ef6${version}`], whenToUse_en: [`Condition ${version}`], limitations: [`\u8fb9\u754c${version}`], limitations_en: [`Limit ${version}`], tags: ['method', 'model-candidate', `edition-${version}`], recipe: { purpose: `\u65b9\u6cd5\u9009\u62e9${version}`, purpose_en: `Method selection ${version}`, steps: [`\u5224\u65ad\u6b65\u9aa4${version}`], steps_en: [`Decision step ${version}`], inputs: ['Task context'], outputs: ['Research decision'], executesTraining: false } })
  return catalog
}
function fixture(t, catalog = prior) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-knowledge-upgrade-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const store = new KnowledgeStore({ home, catalog })
  return { home, store, open: catalog => new KnowledgeStore({ home, catalog }) }
}

test('unmodified package entries update directly; archived overlays gain a version without stale commands or rewritten history', t => {
  const f = fixture(t)
  assert.equal(f.open(nextCatalog()).read('method').title, '\u901a\u7528\u6307\u53572')
  assert.equal(fs.existsSync(f.store.file), false, 'A package-only read does not copy the library into user storage')
  const archived = f.store.archive({ id: 'method', expect_revision: 0, archived: true })
  const historical = f.store.history('method')
  const upgraded = f.open(nextCatalog())
  const current = upgraded.read('method')
  assert.equal(current.revision, archived.revision + 1)
  assert.equal(current.archived, true)
  assert.equal(current.title_en, 'General guide 2')
  assert.equal(current.recipe.path, undefined)
  assert.equal(current.recipe.commandTemplate, undefined)
  assert.deepEqual(current.recipe.steps, ['\u5224\u65ad\u6b65\u9aa42'])
  assert.equal(current.source, 'builtin-update')
  assert.deepEqual(upgraded.history('method').slice(0, 2), historical, 'v0 and the local archive operation remain exact historical snapshots')
  assert.equal(upgraded.catalog().items.length, 0)
  const once = fs.readFileSync(upgraded.file, 'utf8')
  upgraded.read('method'); upgraded.catalog({ includeArchived: true }); upgraded.history('method')
  assert.equal(fs.readFileSync(upgraded.file, 'utf8'), once, 'Repeated reads do not create revisions or rewrite timestamps')
  assert.equal(upgraded.catalog({ includeArchived: true }).contentVersion, 2)
})

test('multiple upgrades preserve actual edits, English empties, candidate membership and edited recipe fields', t => {
  const f = fixture(t)
  const edited = f.store.save({ id: 'method', expect_revision: 0, title: '\u7528\u6237\u6807\u9898', summary_en: 'User English summary', whenToUse_en: [], limitations_en: [], tags: ['my-tag'], recipe: { steps: ['\u7528\u6237\u6b65\u9aa4'], purpose_en: '', outputs_en: [] } })
  const v2 = f.open(nextCatalog())
  const current = v2.read('method')
  assert.equal(current.revision, 2)
  assert.equal(current.title, '\u7528\u6237\u6807\u9898')
  assert.equal(current.title_en, '\u7528\u6237\u6807\u9898', 'An intentionally missing translation follows user content rather than new package text')
  assert.equal(current.summary, '\u65b0\u7248\u6458\u89812')
  assert.equal(current.summary_en, 'User English summary')
  assert.deepEqual(current.whenToUse_en, [])
  assert.deepEqual(current.limitations_en, [])
  assert.deepEqual(current.tags, ['my-tag'])
  assert.deepEqual(v2.catalog({ collection: 'model-candidates' }).items, [])
  assert.deepEqual(current.recipe.steps, ['\u7528\u6237\u6b65\u9aa4'])
  assert.deepEqual(current.recipe.steps_en, ['\u7528\u6237\u6b65\u9aa4'])
  assert.equal(current.recipe.purpose_en, '')
  assert.equal(current.recipe.path, undefined)
  assert.equal(current.recipe.commandTemplate, undefined)
  assert.deepEqual(current.recipe.outputs_en, [])
  assert.equal(current.recipe.purpose, '\u65b9\u6cd5\u9009\u62e92')
  assert.deepEqual(v2.read('method', { revision: 1 }), edited)
  const userAgain = v2.save({ id: 'method', expect_revision: 2, limitations: ['New user limitation'] })
  const v3 = f.open(nextCatalog(3)), third = v3.read('method')
  assert.equal(third.revision, 4)
  assert.equal(third.summary, '\u65b0\u7248\u6458\u89813')
  assert.equal(third.summary_en, 'User English summary')
  assert.deepEqual(third.limitations, ['New user limitation'])
  assert.deepEqual(third.tags, ['my-tag'])
  assert.deepEqual(v3.history('method').map(row => row.revision), [0, 1, 2, 3, 4])
  assert.deepEqual(v3.read('method', { revision: 3 }), userAgain)
  assert.equal(JSON.parse(fs.readFileSync(v3.file, 'utf8')).builtinContentVersion, 3)
})

test('explicit recipe deletion and user commands survive, while new package recipes are inherited only where unmodified', t => {
  const f = fixture(t)
  f.store.save({ id: 'method', expect_revision: 0, recipe: null })
  const v2 = f.open(nextCatalog())
  assert.equal(v2.read('method').recipe, undefined)
  const ownRecipe = v2.save({ id: 'method', expect_revision: 2, recipe: { steps: ['My procedure'], commandTemplate: 'USER_DEFINED_INERT_TEXT', path: 'user-selected.txt' } })
  const v3 = f.open(nextCatalog(3)), upgraded = v3.read('method')
  assert.equal(upgraded.recipe.commandTemplate, 'USER_DEFINED_INERT_TEXT')
  assert.equal(upgraded.recipe.path, 'user-selected.txt')
  assert.deepEqual(upgraded.recipe.steps, ['My procedure'])
  assert.deepEqual(v3.read('method', { revision: ownRecipe.revision }), ownRecipe)
  const withoutRecipe = structuredClone(prior); delete withoutRecipe.items[0].recipe
  const g = fixture(t, withoutRecipe)
  g.store.save({ id: 'method', expect_revision: 0, title_en: 'User English title' })
  assert.deepEqual(g.open(nextCatalog()).read('method').recipe.steps, ['\u5224\u65ad\u6b65\u9aa42'])
})

test('legacy privacy-version-one overlays initialize package baselines and keep user-only entries unchanged', t => {
  const f = fixture(t)
  const edited = f.store.save({ id: 'method', expect_revision: 0, summary_en: 'Legacy user English' })
  const user = f.store.save({ title: 'User entry', summary: 'User content', tags: ['model-candidate'], recipe: { commandTemplate: 'USER_TEXT' } })
  const state = JSON.parse(fs.readFileSync(f.store.file, 'utf8'))
  delete state.builtinBases; delete state.builtinContentVersion
  fs.writeFileSync(f.store.file, JSON.stringify(state))
  const upgraded = f.open(nextCatalog()), result = upgraded.read('method')
  assert.equal(result.revision, 2)
  assert.equal(result.summary, '\u65b0\u7248\u6458\u89812')
  assert.equal(result.summary_en, edited.summary_en)
  assert.equal(result.recipe.commandTemplate, undefined)
  assert.deepEqual(upgraded.read(user.id), user)
  assert.deepEqual(upgraded.history(user.id), [user])
  const stored = JSON.parse(fs.readFileSync(f.store.file, 'utf8'))
  assert.equal(stored.builtinBases.length, 1)
  assert.equal(stored.builtinBases[0].title, '\u901a\u7528\u6307\u53572')
  assert.equal(stored.builtinBases[0].recipe.commandTemplate, undefined)
  assert.equal(upgraded.catalog().packId, PRIOR_PACK_ID)
})

test('upgrade invalidates stale edits and older running catalogs cannot downgrade a newer library', t => {
  const f = fixture(t)
  f.store.save({ id: 'method', expect_revision: 0, title_en: 'User title' })
  const upgraded = f.open(nextCatalog())
  assert.throws(() => upgraded.save({ id: 'method', expect_revision: 1, summary: 'Stale form' }), error => error.status === 409)
  const current = upgraded.read('method')
  assert.equal(current.revision, 2)
  assert.equal(current.summary, '\u65b0\u7248\u6458\u89812')
  const original = fs.readFileSync(upgraded.file, 'utf8')
  for (const operation of [() => f.store.catalog(), () => f.store.read('method'), () => f.store.save({ id: 'method', expect_revision: 2, title: 'Old process' }), () => f.store.archive({ id: 'method', expect_revision: 2, archived: true })]) assert.throws(operation, /newer application/)
  assert.equal(fs.readFileSync(upgraded.file, 'utf8'), original)
  assert.equal(upgraded.save({ id: 'method', expect_revision: 2, title_en: 'Current form' }).revision, 3)
})

test('content upgrade honors the writer lock and atomic replacement before exposing any merged revision', t => {
  const f = fixture(t)
  f.store.archive({ id: 'method', expect_revision: 0, archived: true })
  const original = fs.readFileSync(f.store.file, 'utf8'), updated = f.open(nextCatalog())
  const lock = path.join(f.store.directory, '.knowledge-write-lock')
  fs.writeFileSync(lock, String(process.pid))
  assert.throws(() => updated.catalog({ includeArchived: true }), /busy/)
  assert.equal(fs.readFileSync(f.store.file, 'utf8'), original)
  fs.rmSync(lock)
  const rename = fs.renameSync
  fs.renameSync = (from, to) => { if (to === f.store.file) throw new Error('Synthetic upgrade interrupted'); return rename(from, to) }
  try { assert.throws(() => updated.read('method'), /Synthetic upgrade interrupted/) }
  finally { fs.renameSync = rename }
  assert.equal(fs.readFileSync(f.store.file, 'utf8'), original)
  assert.equal(fs.existsSync(lock), false)
  assert.equal(fs.readdirSync(f.store.directory).some(name => name.endsWith('.tmp')), false)
  assert.equal(updated.read('method').revision, 2)
})

test('removed package IDs keep editable overlays and track the last applied baseline if later restored', t => {
  const f = fixture(t)
  f.store.save({ id: 'method', expect_revision: 0, title: 'User title' })
  const removed = f.open({ items: [], contentVersion: 2 })
  assert.equal(removed.read('method').revision, 1)
  const modified = removed.save({ id: 'method', expect_revision: 1, summary_en: 'While absent' })
  const restored = f.open(nextCatalog(3)).read('method')
  assert.equal(restored.revision, modified.revision + 1)
  assert.equal(restored.title, 'User title')
  assert.equal(restored.summary_en, 'While absent')
  assert.equal(restored.summary, '\u65b0\u7248\u6458\u89813')
  assert.equal(restored.recipe.commandTemplate, undefined)
})

test('replacing package content without a version increment fails instead of oscillating between running processes', t => {
  const f = fixture(t)
  f.store.save({ id: 'method', expect_revision: 0, title: 'User title' })
  const replacement = nextCatalog(1), before = fs.readFileSync(f.store.file, 'utf8')
  assert.throws(() => f.open(replacement).catalog(), error => error.status === 409 && /without a newer content version/.test(error.message))
  assert.equal(fs.readFileSync(f.store.file, 'utf8'), before)
  replacement.contentVersion = 2
  assert.equal(f.open(replacement).read('method').revision, 2)
})

test('corrupt upgrade metadata is rejected before any overlay or historical snapshot is rewritten', t => {
  const f = fixture(t)
  f.store.save({ id: 'method', expect_revision: 0, title: 'User title' })
  const state = JSON.parse(fs.readFileSync(f.store.file, 'utf8'))
  for (const change of [row => { row.builtinBases = [] }, row => { delete row.builtinBases }, row => { row.builtinBases.push(row.builtinBases[0]) }, row => { row.builtinContentVersion = -1 }]) {
    const corrupt = structuredClone(state); change(corrupt)
    const contents = JSON.stringify(corrupt); fs.writeFileSync(f.store.file, contents)
    assert.throws(() => f.open(nextCatalog()).read('method'), /baseline|content version/)
    assert.equal(fs.readFileSync(f.store.file, 'utf8'), contents)
  }
})
