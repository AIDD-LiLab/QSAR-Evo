import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { Context } from '@deepseek-ai/cordis'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { KnowledgeStore } from '../src/autoqsar/knowledge-store.js'
import { PRIOR_PACK_ID } from '../src/autoqsar/knowledge-privacy.js'
import { createKnowledgeTools } from '../src/autoqsar/knowledge-plugin.js'

async function fixture(t, catalog = { items: [] }) {
  const home = mkdtempSync(path.join(tmpdir(), 'autoqsar-library-tools-'))
  const store = new KnowledgeStore({ home, catalog })
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin({ inject: ['tools'], apply(ctx) { for (const tool of createKnowledgeTools({ store })) ctx.tools.register(tool) } })
  t.after(async () => { await ctx.fiber.dispose(); rmSync(home, { recursive: true, force: true }) })
  const signal = new AbortController().signal
  const execute = async (name, args) => {
    const result = await ctx.tools.execute({ name, arguments: args, callId: 'knowledge-test', signal })
    assert.equal(result.isError, false, JSON.stringify(result.content))
    return JSON.parse(result.content[0].text)
  }
  return { home, store, ctx, execute }
}

test('real tool registry searches and reads user methods without executing recipe text or registering mutation tools', async t => {
  const f = await fixture(t)
  const item = f.store.save({ title: 'Synthetic ID audit', summary: 'Compare declared sample identifiers.', kind: 'recipe', recipe: { commandTemplate: 'THIS_MUST_NEVER_EXECUTE', steps: ['Inspect the declared split.'] } })
  assert.deepEqual(f.ctx.tools.schemas().map(tool => tool.name), ['qsar_knowledge_search', 'qsar_knowledge_read'])
  const before = readFileSync(path.join(f.home, 'autoqsar', 'knowledge.json'), 'utf8')
  const matches = await f.execute('qsar_knowledge_search', { query: 'Synthetic', limit: 5 })
  assert.equal(matches.length, 1)
  assert.equal(matches[0].id, item.id)
  assert.equal(matches[0].recipe, undefined, 'Search returns summaries; full recipes require an explicit read')
  const result = await f.execute('qsar_knowledge_read', { id: item.id })
  assert.equal(result.recipe.commandTemplate, 'THIS_MUST_NEVER_EXECUTE')
  assert.equal(readFileSync(path.join(f.home, 'autoqsar', 'knowledge.json'), 'utf8'), before, 'Model read tools do not mutate the library')
})

test('library tools see manual revisions immediately and exclude archived entries from new suggestions', async t => {
  const f = await fixture(t)
  const first = f.store.save({ title: 'Method alpha', summary: 'Initial applicability.', kind: 'knowledge' })
  const revised = f.store.save({ ...first, expect_revision: first.revision, summary: 'Revised scope for a new endpoint.', summary_en: 'Revised scope for a new endpoint.' })
  const result = await f.execute('qsar_knowledge_read', { id: first.id })
  assert.equal(result.revision, revised.revision)
  assert.equal(result.summary, revised.summary_en)
  f.store.archive({ id: first.id, expect_revision: revised.revision, archived: true })
  assert.deepEqual(await f.execute('qsar_knowledge_search', { query: 'alpha' }), [])
  assert.equal((await f.execute('qsar_knowledge_read', { id: first.id })).archived, true)
})

test('model tools browse current candidates and return prior content without legacy source metadata', async t => {
  const source = { notePath: 'memory/fixture.md', sha256: 'fixture-hash', lineStart: 1, lineEnd: 2, note: '\u5386\u53f2\u7ed3\u679c', note_en: 'Historical result' }
  const f = await fixture(t, { packId: 'fixture-pool', items: [
    { id: 'method', title: 'Shared method', summary: 'General workflow.' },
    { id: 'candidate', title: 'Candidate', summary: 'Shared component.', tags: ['model-candidate'], sources: [source], limitations: ['Endpoint-specific evidence.'] },
  ] })
  const list = () => f.execute('qsar_knowledge_search', { collection: 'model-candidates', query: '', limit: 30 })
  assert.deepEqual((await list()).map(item => item.id), ['candidate'])
  const result = await f.execute('qsar_knowledge_read', { id: 'candidate' })
  assert.deepEqual(result.sources, [])
  assert.deepEqual(result.limitations, ['Endpoint-specific evidence.'])
  assert.equal(result.packId, PRIOR_PACK_ID)
  assert.doesNotMatch(JSON.stringify(result), /memory\/fixture|fixture-hash|Historical result|\u5386\u53f2\u7ed3\u679c|fixture-pool/)
  const manual = f.store.save({ title: 'My model', summary: 'Locally assessed component.', tags: ['model-candidate'], kind: 'recipe', recipe: { steps: ['Validate on fixed folds.'] } })
  assert.equal((await list()).length, 2)
  const onlyRecipe = await f.execute('qsar_knowledge_search', { collection: 'model-candidates', kind: 'recipe' })
  assert.deepEqual(onlyRecipe.map(item => item.id), [manual.id])
  f.store.save({ id: 'candidate', expect_revision: 0, tags: ['ensemble'] })
  assert.deepEqual((await list()).map(item => item.id), [manual.id])
  f.store.archive({ id: manual.id, expect_revision: 1, archived: true })
  assert.deepEqual(await list(), [])
})

test('read-only model tools keep local edits and revisions without returning original source identity', async t => {
  const catalog = { packId: 'fixture-pack', items: [{ id: 'builtin-method', title: 'Pack title', summary: 'Original scope.', sources: [{ notePath: 'original.md', sha256: 'fixture-hash', lineStart: 1, lineEnd: 3 }] }] }
  const f = await fixture(t, catalog)
  const saved = f.store.save({ id: 'builtin-method', expect_revision: 0, title: 'Local edited title' })
  const matches = await f.execute('qsar_knowledge_search', { query: 'Local edited' })
  assert.equal(matches.length, 1)
  assert.equal(matches[0].revision, 1)
  assert.equal(matches[0].origin, 'builtin')
  assert.equal(matches[0].modified, true)
  const read = await f.execute('qsar_knowledge_read', { id: saved.id })
  assert.equal(read.modified, true)
  assert.equal(read.packId, PRIOR_PACK_ID)
  assert.deepEqual(read.sources, [])
  assert.doesNotMatch(JSON.stringify({ matches, read }), /original\.md|fixture-hash|fixture-pack/)
  f.store.archive({ id: saved.id, expect_revision: 1, archived: true })
  assert.deepEqual(await f.execute('qsar_knowledge_search', { query: 'edited' }), [])
  assert.equal((await f.execute('qsar_knowledge_read', { id: saved.id })).archived, true)
  assert.deepEqual(f.ctx.tools.schemas().map(tool => tool.name), ['qsar_knowledge_search', 'qsar_knowledge_read'])
})

test('the model is given the English text of every entry and never the other language', async t => {
  const f = await fixture(t)
  const entry = f.store.save({ title: '\u65b9\u6cd5\u7532', title_en: 'Method A', summary: '\u4e2d\u6587\u6458\u8981', summary_en: 'English summary', body: '\u4e2d\u6587\u6b63\u6587', body_en: 'English body', tags: ['data', '\u6570\u636e\u8d28\u91cf'], kind: 'knowledge' })
  const [match] = await f.execute('qsar_knowledge_search', { query: '\u65b9\u6cd5\u7532' })
  assert.deepEqual([match.id, match.title, match.summary], [entry.id, 'Method A', 'English summary'], 'A Chinese query still finds the entry')
  const read = await f.execute('qsar_knowledge_read', { id: entry.id })
  assert.deepEqual([read.title, read.summary, read.body], ['Method A', 'English summary', 'English body'])
  assert.deepEqual([match.tags, read.tags], [['data'], ['data']], 'Chinese labels are not sent')
  assert.doesNotMatch(JSON.stringify([match, read]), /[\u3400-\u9fff]|_en"/)
})
