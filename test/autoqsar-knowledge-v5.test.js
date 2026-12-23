import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { KnowledgeStore } from '../src/autoqsar/knowledge-store.js'
import { createKnowledgeTools } from '../src/autoqsar/knowledge-plugin.js'

// Exact selected entries from the shipped content-v4 catalog at commit
// eac9e110f57e99aa5fdaf9017376d53a420af8a5, extracted with `git show`.
// Keep the fixture in the source archive: running tests must not require Git.
const v4 = JSON.parse(fs.readFileSync(new URL('./fixtures/knowledge-v4-selected.json', import.meta.url), 'utf8'))
const shipped = JSON.parse(fs.readFileSync(new URL('../src/autoqsar/knowledge/catalog.json', import.meta.url), 'utf8'))
const packaged = id => shipped.items.find(item => item.id === id)

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-knowledge-v5-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  return { home, previous: new KnowledgeStore({ home, catalog: v4 }), open: () => new KnowledgeStore({ home }) }
}

async function toolCaller(t, store) {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin({ inject: ['tools'], apply(ctx) { for (const tool of createKnowledgeTools({ store })) ctx.tools.register(tool) } })
  t.after(async () => ctx.fiber.dispose())
  return async (name, args) => {
    const result = await ctx.tools.execute({ name, arguments: args, callId: 'knowledge-v5-edition', signal: new AbortController().signal })
    assert.equal(result.isError, false, JSON.stringify(result.content))
    return JSON.parse(result.content[0].text)
  }
}

test('shipped v4 priors follow the current article package without creating user overlays', t => {
  const f = fixture(t)
  assert.equal(v4.contentVersion, 4)
  assert.ok(shipped.contentVersion >= 5)
  assert.equal(shipped.packId, v4.packId)
  const current = f.open()
  for (const original of v4.items) {
    const before = f.previous.read(original.id), after = current.read(original.id)
    assert.ok(packaged(original.id), `Stable prior ID is missing: ${original.id}`)
    assert.notEqual(packaged(original.id).body, original.body, 'Exercise an actual shipped article update')
    assert.equal(before.revision, 0)
    assert.equal(after.revision, 0)
    assert.equal(after.body, packaged(original.id).body)
    assert.equal(after.body_en, packaged(original.id).body)
    assert.deepEqual(current.history(original.id), [after])
  }
  assert.equal(fs.existsSync(current.file), false, 'Reading the package does not materialize all priors as local edits')
})

test('real v4 edits and archives survive v5 while inherited article text updates and history stays exact', t => {
  const f = fixture(t)
  const english = f.previous.save({ id: 'paired-uncertainty', expect_revision: 0, body_en: 'My own English analysis of the uncertainty question.' })
  const chinese = f.previous.save({ id: 'validate-proxy-transfer', expect_revision: 0, body: '\u7528\u6237\u4fdd\u7559\u7684\u9002\u7528\u57df\u89e3\u91ca\u3002' })
  const archived = f.previous.archive({ id: 'candidate-feature-representations', expect_revision: 0, archived: true })
  const user = f.previous.save({ title: 'A user-defined prior', summary: 'Independent of the built-in package.', body: 'A separately maintained article.' })
  const originals = new Map([english, chinese, archived, user].map(item => [item.id, f.previous.history(item.id)]))
  const current = f.open()

  const updatedEnglish = current.read(english.id)
  assert.equal(updatedEnglish.body_en, english.body_en)
  assert.equal(updatedEnglish.body, packaged(english.id).body)
  assert.equal(updatedEnglish.revision, english.revision + 1)
  assert.equal(updatedEnglish.source, 'builtin-update')

  const updatedChinese = current.read(chinese.id)
  assert.equal(updatedChinese.body, chinese.body)
  assert.equal(updatedChinese.body_en, chinese.body, 'A changed Chinese article keeps intentional English fallback')

  const updatedArchive = current.read(archived.id)
  assert.equal(updatedArchive.archived, true)
  assert.equal(updatedArchive.body, packaged(archived.id).body)
  assert.equal(updatedArchive.body_en, packaged(archived.id).body)
  assert.equal(updatedArchive.revision, archived.revision + 1)
  assert.equal(current.catalog().items.some(item => item.id === archived.id), false)
  assert.equal(current.search({ collection: 'model-candidates' }).some(item => item.id === archived.id), false)
  assert.ok(current.catalog({ includeArchived: true }).items.some(item => item.id === archived.id && item.archived))
  assert.deepEqual(current.read(user.id), user)

  for (const [id, history] of originals) {
    assert.deepEqual(current.history(id).slice(0, history.length), history)
    for (const historical of history) assert.deepEqual(current.read(id, { revision: historical.revision }), historical)
  }
  const state = JSON.parse(fs.readFileSync(current.file, 'utf8'))
  assert.equal(state.builtinContentVersion, shipped.contentVersion)
  assert.equal(Object.hasOwn(state.items.find(item => item.id === chinese.id), 'body_en'), false)
  for (const entry of current.catalog({ includeArchived: true }).items) {
    assert.deepEqual(entry.sources, [])
    assert.equal(entry.recipe?.commandTemplate, undefined, 'Article enrichment does not add executable templates')
    assert.equal(entry.recipe?.path, undefined, 'Article enrichment does not claim installed implementations')
  }
  const once = fs.readFileSync(current.file, 'utf8')
  const reopened = f.open()
  reopened.catalog({ includeArchived: true })
  for (const id of originals.keys()) { reopened.read(id); reopened.history(id) }
  assert.equal(fs.readFileSync(current.file, 'utf8'), once, 'Reopening does not repeat the migration or rewrite timestamps')
  assert.throws(() => f.previous.read(english.id), error => error.status === 409, 'A still-running v4 package cannot downgrade migrated content')
})

test('explicitly cleared v4 article languages remain empty after the shipped upgrade', t => {
  const f = fixture(t)
  const cleared = f.previous.save({ id: 'pin-inputs-and-splits', expect_revision: 0, body: '', body_en: '' })
  const history = f.previous.history(cleared.id)
  const current = f.open()
  assert.equal(current.read(cleared.id).body, '')
  assert.equal(current.read(cleared.id).body_en, '')
  assert.deepEqual(current.history(cleared.id).slice(0, history.length), history)
})

test('registered tools distinguish updated package text even when stable prior IDs still have revision zero', async t => {
  const f = fixture(t)
  const current = f.open()
  const before = await toolCaller(t, f.previous), after = await toolCaller(t, current)
  const oldMatches = await before('qsar_knowledge_search', { query: '', limit: 30 })
  const newMatches = await after('qsar_knowledge_search', { query: '', limit: 30 })
  for (const original of v4.items) {
    const oldMatch = oldMatches.find(item => item.id === original.id), newMatch = newMatches.find(item => item.id === original.id)
    assert.equal(oldMatch.revision, 0)
    assert.equal(newMatch.revision, 0)
    assert.equal(oldMatch.packId, newMatch.packId)
    assert.equal(oldMatch.libraryContentVersion, 4)
    assert.equal(newMatch.libraryContentVersion, shipped.contentVersion)
    assert.notEqual(oldMatch.libraryContentVersion, newMatch.libraryContentVersion)
    assert.equal(newMatch.body, undefined, 'Search remains a compact summary; full article text requires a read')

    const oldRead = await before('qsar_knowledge_read', { id: original.id })
    const newRead = await after('qsar_knowledge_read', { id: original.id })
    assert.equal(oldRead.libraryContentVersion, oldMatch.libraryContentVersion)
    assert.equal(newRead.libraryContentVersion, newMatch.libraryContentVersion)
    assert.equal(oldRead.body, original.body_en)
    assert.equal(newRead.body, packaged(original.id).body)
    assert.equal(Object.keys(newRead).some(key => key.endsWith('_en')), false)
    assert.deepEqual(newRead.sources, [])
    assert.equal(current.read(original.id).libraryContentVersion, undefined, 'The tool edition marker does not modify stored article identity')
  }
  assert.equal(fs.existsSync(current.file), false)
})
