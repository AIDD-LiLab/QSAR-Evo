import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { COMPONENT_IMPLEMENTATIONS, componentCatalog } from '../src/autoqsar/component-catalog.js'
import { createComponentLibraryTools } from '../src/autoqsar/component-library-tools.js'

async function fixture(t) {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin({ inject: ['tools'], apply(context) { for (const tool of createComponentLibraryTools()) context.tools.register(tool) } })
  t.after(() => ctx.fiber.dispose())
  let calls = 0
  const invoke = (name, args, signal = new AbortController().signal) => ctx.tools.execute({ name, arguments: args, callId: `component-library-${++calls}`, signal })
  const execute = async (name, args) => {
    const result = await invoke(name, args)
    assert.equal(result.isError, false, JSON.stringify(result.content))
    return JSON.parse(result.content[0].text)
  }
  return { ctx, invoke, execute, search: args => execute('qsar_component_library_search', args), read: id => execute('qsar_component_library_read', { id }) }
}

test('registered read-only catalog tools paginate every actual component in stable order', async t => {
  const f = await fixture(t)
  assert.deepEqual(f.ctx.tools.schemas().map(tool => tool.name), ['qsar_component_library_search', 'qsar_component_library_read'])
  const catalog = componentCatalog()
  const ids = []
  let offset = 0
  do {
    const page = await f.search({ query: '', limit: 7, offset })
    assert.equal(page.catalogVersion, catalog.version)
    assert.equal(page.total, catalog.entries.length)
    assert.equal(page.matches, catalog.entries.length)
    assert.equal(page.offset, offset)
    assert.equal(page.limit, 7)
    ids.push(...page.entries.map(entry => entry.id))
    offset = page.nextOffset
  } while (offset !== null)
  assert.deepEqual(ids, catalog.entries.map(entry => entry.id))
  const beyond = await f.search({ offset: 100 })
  assert.deepEqual(beyond.entries, [])
  assert.equal(beyond.nextOffset, null)
  assert.equal(beyond.matches, catalog.entries.length, 'An empty page is not an empty catalog')
  assert.equal((await f.search({ limit: 32 })).entries.length, 32, 'A page is capped at 32 entries; the catalog is larger')
})

test('catalog search accepts literal AND keywords and kind filters', async t => {
  const f = await fixture(t)
  const english = await f.search({ query: 'FROZEN MoLFormer', kind: 'feature' })
  assert.deepEqual(english.entries.map(entry => entry.id), ['frozen-sequence'])
  assert.equal((await f.search({ query: 'frozen sequence', kind: 'model' })).matches, 0)
  assert.equal((await f.search({ query: 'frozen not-a-real-component' })).matches, 0)
  assert.equal((await f.search({ query: '.*' })).matches, 0, 'Queries are literals, not regular expressions')
  const ensembles = await f.search({ kind: 'ensemble' })
  assert.deepEqual(ensembles.entries.map(entry => entry.id), ['simple-ensemble', 'learned-stacking', 'gated-blending'])
  assert.equal(ensembles.total, componentCatalog().entries.length)
  assert.equal(ensembles.matches, 3)
  // Practical guidance is searchable too, so a few literal keywords reach a component by what it does.
  assert.deepEqual((await f.search({ query: 'sigmoid gate' })).entries.map(entry => entry.id), ['gated-blending'])
  assert.ok((await f.search({ query: 'tanimoto precomputed' })).entries.some(entry => entry.id === 'multikernel-head'))
  assert.ok((await f.search({ query: 'download weights' })).matches > 0)
})

test('reads preserve real prerequisites and distinguish bundled adapters from guided implementability', async t => {
  const f = await fixture(t)
  const extension = await f.read('frozen-sequence')
  assert.equal(extension.catalogVersion, componentCatalog().version)
  assert.equal(extension.entry.implementation, 'download')
  assert.deepEqual(extension.entry.inputs, ['SMILES'])
  assert.equal(extension.entry.output, 'numeric_matrix')
  assert.equal(extension.entry.readiness, 'requires_adapter')
  assert.equal(extension.entry.adapter, null)
  assert.match(extension.entry.requirements.join(' '), /MoLFormer.*ChemBERTa.*da4mt.*ChemFM/)
  assert.match(extension.readinessNote, /historical metadata of a retired bundled runner/)
  assert.match(extension.readinessNote, /does not prohibit guided research/)
  assert.match(extension.readinessNote, /Ready does not verify this project's inputs/)
  assert.match(extension.readinessNote, /bundled.*local.*download.*external/s)
  const ready = await f.read('ridge-head')
  assert.equal(ready.entry.readiness, 'ready')
  assert.equal(ready.entry.adapter, 'ridge')
  assert.equal(ready.readinessNote, extension.readinessNote)
})

test('tool responses are English reference data without private source metadata or executable plans', async t => {
  const f = await fixture(t)
  const entries = []
  for (let offset = 0, page; offset !== null; offset = page.nextOffset) { page = await f.search({ limit: 10, offset }); entries.push(...page.entries) }
  assert.equal(entries.length, componentCatalog().entries.length)
  for (const entry of entries) {
    assert.deepEqual(Object.keys(entry).sort(), ['id', 'kind', 'title', 'inputs', 'output', 'requirements', 'readiness', 'adapter', 'implementation', 'use_when', 'how', 'watch_for'].sort())
    const result = await f.read(entry.id)
    assert.deepEqual(result.entry, entry)
    assert.doesNotMatch(JSON.stringify(result), /[\u3400-\u9fff]|https?:\/\/|[A-Z]:\\|"(?:source|origin|path|plan|command|recipe)"/)
  }
  for (const tool of createComponentLibraryTools()) {
    assert.equal(tool.isConcurrencySafe(tool.name.endsWith('_read') ? { id: 'ridge-head' } : {}), true)
    assert.doesNotMatch(tool.description + JSON.stringify(tool.parameters), /[\u3400-\u9fff]/)
  }
})

test('every definition says how it can be built and carries bounded practical guidance', () => {
  const catalog = componentCatalog(), byId = new Map(catalog.entries.map(entry => [entry.id, entry]))
  assert.equal(catalog.version, 2)
  for (const entry of catalog.entries) {
    assert.ok(COMPONENT_IMPLEMENTATIONS.includes(entry.implementation), entry.id)
    assert.equal(entry.readiness === 'ready', entry.implementation === 'bundled', `${entry.id}: only runner-ready entries are bundled`)
    for (const [field, limit] of [['use_when', 220], ['how', 420], ['watch_for', 300]]) {
      assert.ok(typeof entry[field] === 'string' && entry[field].trim().length > 20 && entry[field].length <= limit, `${entry.id}.${field} is present and bounded`)
    }
  }
  // Families reachable with the installed scientific stack must be explicitly in scope, not hidden behind requires_adapter.
  for (const id of ['molecular-fingerprints', 'descriptor-charge', 'svr-head', 'multikernel-head', 'boosting-heads', 'similarity-expert', 'mlp-head', 'nystrom-transform', 'learned-stacking', 'variance-matching', 'active-specialist', 'gated-blending']) {
    assert.equal(byId.get(id).implementation, 'local', id)
    assert.equal(byId.get(id).readiness, 'requires_adapter', id)
  }
  for (const id of ['frozen-sequence', 'conformer-3d', 'complex-structure', 'auxiliary-pretraining']) assert.equal(byId.get(id).implementation, 'download', id)
  assert.equal(byId.get('supplied-structure-confidence').implementation, 'external')
  assert.deepEqual(['variance-matching', 'active-specialist', 'gated-blending'].map(id => byId.get(id).kind), ['training', 'training', 'ensemble'])
  // Generalized hints only: no dataset names, fixed weights from a prior task or retrieval of held-out material.
  assert.doesNotMatch(JSON.stringify(catalog.entries), /\bPXR\b|NR1I2|leaderboard|OpenADMET|test set 2/i)
  assert.match(byId.get('multikernel-head').watch_for, /intersection counts/)
  assert.match(byId.get('auxiliary-pretraining').watch_for, /blinded test/)
})

test('invalid filters, ranges, IDs and invented project or execution arguments fail through the runtime', async t => {
  const f = await fixture(t)
  for (const args of [
    { limit: 0 }, { limit: 33 }, { limit: 1.5 }, { offset: -1 }, { offset: 0.5 }, { offset: Number.MAX_SAFE_INTEGER + 1 },
    { query: 'x'.repeat(201) }, { query: 4 }, { kind: 'workflow' }, { project_id: 'foreign-project' }, { execute: true },
  ]) {
    const result = await f.invoke('qsar_component_library_search', args)
    assert.equal(result.isError, true, JSON.stringify(args))
  }
  for (const args of [{}, { id: '' }, { id: '../private' }, { id: 'unknown-model' }, { id: 'ridge-head', workspace: 'foreign-workspace' }]) {
    const result = await f.invoke('qsar_component_library_read', args)
    assert.equal(result.isError, true, JSON.stringify(args))
  }
})

test('catalog reads need no project, data path, agent context or active run and cannot mutate the source', async () => {
  const before = componentCatalog()
  const tools = createComponentLibraryTools()
  const context = new Proxy({ signal: new AbortController().signal }, {
    get(target, property) {
      if (property !== 'signal') throw new Error(`No project or execution context may be read: ${String(property)}`)
      return target.signal
    },
  })
  const [page, read] = await Promise.all([
    tools[0].execute({ limit: 32 }, context),
    tools[1].execute({ id: 'ridge-head' }, context),
  ])
  page.entries[0].inputs.push('must-not-persist')
  read.entry.requirements.length = 0
  assert.deepEqual(componentCatalog(), before)
  assert.deepEqual((await tools[1].execute({ id: 'ridge-head' }, context)).entry.requirements, before.entries.find(entry => entry.id === 'ridge-head').requirements)
})

test('both read-only tools honor cancellation before resolving any request', async () => {
  const controller = new AbortController()
  controller.abort(new Error('Cancelled catalog lookup'))
  for (const tool of createComponentLibraryTools()) {
    await assert.rejects(tool.execute(tool.name.endsWith('_read') ? { id: 'ridge-head' } : {}, { signal: controller.signal }), /Cancelled catalog lookup/)
  }
})
