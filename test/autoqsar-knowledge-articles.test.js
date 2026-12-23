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

const v3 = { contentVersion: 3, items: [{
  id: 'article-method', kind: 'knowledge', title: '\u7814\u7a76\u65b9\u6cd5', title_en: 'Research method',
  summary: '\u7b80\u77ed\u6458\u8981', summary_en: 'Short summary', tags: ['method'],
  recipe: { purpose: '\u65e7\u7528\u9014', purpose_en: 'Old purpose', steps: ['\u65e7\u6b65\u9aa4'], steps_en: ['Old step'], commandTemplate: 'INERT_OLD_TEMPLATE', executesTraining: false },
  sources: [],
}] }
function articleCatalog(version = 4) {
  const item = structuredClone(v3.items[0])
  delete item.recipe
  item.body = `\u6b63\u6587\u7b2c${version}\u7248\u3002\n\n\u6b63\u6587\u72ec\u6709\u8bcd\uff1a\u6784\u8c61\u8986\u76d6\u3002`
  item.body_en = `Article edition ${version}.\n\nBody-only phrase: conformational coverage.`
  return { contentVersion: version, items: [item] }
}
function fixture(t, catalog = { contentVersion: 4, items: [] }) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-knowledge-articles-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  return { home, store: new KnowledgeStore({ home, catalog }), open: next => new KnowledgeStore({ home, catalog: next }) }
}

test('article reads preserve paragraphs and optional legacy shape without creating overlays', t => {
  const f = fixture(t, v3)
  assert.equal(f.store.read('article-method').body, undefined)
  assert.equal(f.store.read('article-method').body_en, undefined)
  const current = f.open(articleCatalog())
  const item = current.read('article-method')
  assert.equal(item.body, articleCatalog().items[0].body)
  assert.equal(item.body_en, articleCatalog().items[0].body_en)
  assert.equal(item.recipe, undefined)
  assert.deepEqual(current.history(item.id), [item])
  assert.equal(fs.existsSync(current.file), false)
})

test('manual bilingual article revisions support fallback and deliberate empty text without losing history', t => {
  const f = fixture(t)
  const initial = f.store.save({ title: '\u624b\u5de5\u6761\u76ee', summary: '\u6982\u8981', body: '\u7b2c\u4e00\u6bb5\u3002\n\n\u7b2c\u4e8c\u6bb5\u3002', body_en: 'First paragraph.\n\nSecond paragraph.' })
  const english = f.store.save({ id: initial.id, expect_revision: 1, body_en: 'An independently edited English article.' })
  assert.equal(english.body, initial.body)
  assert.equal(english.body_en, 'An independently edited English article.')
  const chinese = f.store.save({ id: initial.id, expect_revision: 2, body: '\u65b0\u7684\u4e2d\u6587\u6b63\u6587\u3002' })
  assert.equal(chinese.body_en, chinese.body, 'An omitted English replacement falls back to the new base text')
  const stored = JSON.parse(fs.readFileSync(f.store.file, 'utf8'))
  assert.equal(Object.hasOwn(stored.items[0], 'body_en'), false, 'Fallback is presentation, not a fabricated translation')
  const clearedEnglish = f.store.save({ id: initial.id, expect_revision: 3, body_en: '' })
  assert.equal(clearedEnglish.body_en, '', 'Explicit English empty text is not replaced by fallback')
  const cleared = f.store.save({ id: initial.id, expect_revision: 4, body: '' })
  assert.equal(cleared.body, '')
  assert.equal(cleared.body_en, '')
  assert.deepEqual(f.open({ contentVersion: 4, items: [] }).history(initial.id), [initial, english, chinese, clearedEnglish, cleared])
  assert.deepEqual(f.store.read(initial.id, { revision: 2 }), english)
  assert.throws(() => f.store.save({ id: initial.id, expect_revision: 4, body: 'stale' }), error => error.status === 409)
})

test('article text validates each language at 48000 characters and permits English-only content', t => {
  const f = fixture(t)
  const item = f.store.save({ title: 'Bounds', summary: 'Article validation.', body: '\u4e2d'.repeat(48_000), body_en: 'x'.repeat(48_000) })
  assert.equal(item.body.length, 48_000)
  assert.equal(item.body_en.length, 48_000)
  const before = fs.readFileSync(f.store.file, 'utf8')
  for (const field of ['body', 'body_en']) for (const value of ['x'.repeat(48_001), null, 7, {}, []]) {
    assert.throws(() => f.store.save({ id: item.id, expect_revision: 1, [field]: value }), /must be text of at most 48000/)
    assert.equal(fs.readFileSync(f.store.file, 'utf8'), before)
  }
  const englishOnly = f.store.save({ title: 'English entry', summary: 'English summary', body_en: 'An English-only article.' })
  assert.equal(englishOnly.body, undefined)
  assert.equal(englishOnly.body_en, 'An English-only article.')
})

test('v3 to v4 inherits article bodies, removes inherited recipes, and preserves local recipe changes and exact history', t => {
  const inherited = fixture(t, v3)
  const old = inherited.store.save({ id: 'article-method', expect_revision: 0, title: '\u7528\u6237\u6807\u9898' })
  const history = inherited.store.history(old.id)
  const upgraded = inherited.open(articleCatalog())
  const current = upgraded.read(old.id)
  assert.equal(current.revision, 2)
  assert.equal(current.title, '\u7528\u6237\u6807\u9898')
  assert.equal(current.body, articleCatalog().items[0].body)
  assert.equal(current.body_en, articleCatalog().items[0].body_en)
  assert.equal(current.recipe, undefined)
  assert.deepEqual(upgraded.history(old.id).slice(0, 2), history)
  const after = fs.readFileSync(upgraded.file, 'utf8')
  upgraded.read(old.id); upgraded.catalog(); upgraded.history(old.id)
  assert.equal(fs.readFileSync(upgraded.file, 'utf8'), after, 'Repeated reads do not add update revisions')

  const edited = fixture(t, v3)
  const custom = edited.store.save({ id: 'article-method', expect_revision: 0, recipe: { steps: ['\u6211\u7684\u64cd\u4f5c\u6b65\u9aa4'], commandTemplate: 'INERT_USER_TEMPLATE' } })
  const retained = edited.open(articleCatalog())
  assert.deepEqual(retained.read(custom.id).recipe.steps, ['\u6211\u7684\u64cd\u4f5c\u6b65\u9aa4'])
  assert.deepEqual(retained.read(custom.id).recipe.steps_en, ['\u6211\u7684\u64cd\u4f5c\u6b65\u9aa4'])
  assert.equal(retained.read(custom.id).recipe.commandTemplate, 'INERT_USER_TEMPLATE')
  assert.equal(retained.read(custom.id).recipe.purpose, undefined, 'Unchanged inherited recipe fields follow package removal')
  assert.deepEqual(retained.read(custom.id, { revision: 1 }), custom)
})

test('later article upgrades preserve manual English, changed Chinese fallback, and intentional clearing', t => {
  for (const [edit, check] of [
    [{ body_en: 'User English' }, item => { assert.equal(item.body, articleCatalog(5).items[0].body); assert.equal(item.body_en, 'User English') }],
    [{ body: '\u7528\u6237\u6539\u5199\u6b63\u6587' }, item => { assert.equal(item.body, '\u7528\u6237\u6539\u5199\u6b63\u6587'); assert.equal(item.body_en, '\u7528\u6237\u6539\u5199\u6b63\u6587') }],
    [{ body: '', body_en: '' }, item => { assert.equal(item.body, ''); assert.equal(item.body_en, '') }],
  ]) {
    const f = fixture(t, articleCatalog())
    const manual = f.store.save({ id: 'article-method', expect_revision: 0, ...edit })
    const next = f.open(articleCatalog(5))
    check(next.read(manual.id))
    assert.deepEqual(next.read(manual.id, { revision: 1 }), manual)
    assert.throws(() => f.store.read(manual.id), error => error.status === 409)
  }
})

test('body-only package changes require a content version increment', t => {
  const f = fixture(t, articleCatalog())
  f.store.save({ id: 'article-method', expect_revision: 0, title: 'User title' })
  const changed = articleCatalog(); changed.items[0].body += '\nUnversioned change.'
  const before = fs.readFileSync(f.store.file, 'utf8')
  assert.throws(() => f.open(changed).read('article-method'), /without a newer content version/)
  assert.equal(fs.readFileSync(f.store.file, 'utf8'), before)
  changed.contentVersion = 5
  assert.equal(f.open(changed).read('article-method').body, changed.items[0].body)
})

test('privacy migration replaces inherited legacy body and drops provenance while retaining edited English', t => {
  const f = fixture(t, v3)
  f.store.save({ id: 'article-method', expect_revision: 0, body_en: 'User English article' })
  const state = JSON.parse(fs.readFileSync(f.store.file, 'utf8'))
  delete state.privacyVersion; delete state.builtinBases; delete state.builtinContentVersion
  for (const item of [...state.items, ...state.revisions]) {
    item.body = 'PRIVATE_INHERITED_ARTICLE'
    item.sources = [{ notePath: 'PRIVATE_SOURCE_MARKER' }]
    item.verification = { secret: 'PRIVATE_SOURCE_MARKER' }
  }
  fs.writeFileSync(f.store.file, JSON.stringify(state))
  const current = f.open(articleCatalog())
  const item = current.read('article-method')
  assert.equal(item.body, articleCatalog().items[0].body)
  assert.equal(item.body_en, 'User English article')
  assert.deepEqual(item.sources, [])
  assert.ok(current.history(item.id).every(row => row.sources.length === 0 && row.verification === undefined))
  assert.doesNotMatch(fs.readFileSync(current.file, 'utf8'), /PRIVATE_/)
})

test('real registered tools search either article language but return full bodies only on explicit read', async t => {
  const f = fixture(t, articleCatalog())
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin({ inject: ['tools'], apply(ctx) { for (const tool of createKnowledgeTools({ store: f.store })) ctx.tools.register(tool) } })
  t.after(async () => ctx.fiber.dispose())
  const execute = async (name, args) => {
    const result = await ctx.tools.execute({ name, arguments: args, callId: 'article-read-test', signal: new AbortController().signal })
    assert.equal(result.isError, false, JSON.stringify(result.content))
    return JSON.parse(result.content[0].text)
  }
  for (const query of ['\u6784\u8c61\u8986\u76d6', 'conformational coverage']) {
    const matches = await execute('qsar_knowledge_search', { query })
    assert.equal(matches.length, 1)
    assert.equal(matches[0].id, 'article-method')
    assert.equal(matches[0].body, undefined)
    assert.equal(matches[0].body_en, undefined)
    assert.equal(matches[0].summary, 'Short summary', 'The model is given the English text under the plain key')
    assert.equal(matches[0].summary_en, undefined)
    assert.equal(matches[0].title_en, undefined)
  }
  const item = await execute('qsar_knowledge_read', { id: 'article-method' })
  assert.equal(item.body, articleCatalog().items[0].body_en, 'The read tool returns the English article only')
  assert.equal(Object.keys(item).some(key => key.endsWith('_en')), false, 'No second-language copy is sent to the model')
  assert.doesNotMatch(JSON.stringify(item), /[\u3400-\u9fff]/)
  assert.deepEqual(item.sources, [])
  f.store.archive({ id: item.id, expect_revision: 0, archived: true })
  assert.deepEqual(await execute('qsar_knowledge_search', { query: '\u6784\u8c61\u8986\u76d6' }), [])
  assert.equal((await execute('qsar_knowledge_read', { id: item.id })).body, item.body)
})
