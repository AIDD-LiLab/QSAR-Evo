import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'
import { runAutoqsar } from './helpers/required-recorder.mjs'
import { getResearchStore } from '../src/autoqsar/research-store.js'
import { trustedResearchRole } from '../src/autoqsar/role-runtime.js'
import { COMPONENT_CATALOG, componentCatalog } from '../src/autoqsar/component-catalog.js'
import { createComponentLibraryTools } from '../src/autoqsar/component-library-tools.js'
import { COMPONENT_CONTEXT_PREFIX, MAX_COMPONENT_CONTEXT_CHARS, guidedIdeaCatalogContext } from '../src/autoqsar/component-library-context.js'

const guided = { research: { mode: 'guided' } }
test('complete catalog context exactly matches explicit full reads, with stable version/content identity', async () => {
  const catalog = componentCatalog(), original = structuredClone(catalog)
  const context = guidedIdeaCatalogContext(guided, 'idea', {}, catalog)
  assert.equal(context.packet.entries.length, catalog.entries.length)
  assert.ok(context.text.length <= MAX_COMPONENT_CONTEXT_CHARS)
  assert.equal(JSON.parse(context.text.slice(COMPONENT_CONTEXT_PREFIX.length)).entries.length, catalog.entries.length)
  assert.ok(context.text.length > 12_000, 'The enriched catalog is larger than the old 12,000-character budget and is still supplied whole')
  for (const entry of context.packet.entries) assert.ok(entry.implementation && entry.use_when && entry.how && entry.watch_for, entry.id)
  const read = createComponentLibraryTools().find(tool => tool.name.endsWith('_read'))
  for (const entry of context.packet.entries) assert.deepEqual(entry, (await read.execute({ id: entry.id }, {})).entry)
  assert.equal(context.receipt.content_sha256, createHash('sha256').update(JSON.stringify({ catalogVersion: catalog.version, entries: context.packet.entries })).digest('hex'))
  assert.equal(context.receipt.complete, true)
  assert.equal(context.receipt.selection_verified, false)
  assert.equal(context.receipt.evidence_status, 'prepared_child_prompt')
  assert.doesNotMatch(context.text, /[\u3400-\u9fff]|https?:\/\/|[A-Z]:\\/)
  assert.deepEqual(catalog, original)
  catalog.version++
  assert.notEqual(guidedIdeaCatalogContext(guided, 'idea', {}, catalog).receipt.content_sha256, context.receipt.content_sha256)
  catalog.version--; catalog.entries[0].requirements[0] += ' A changed prerequisite.'
  assert.notEqual(guidedIdeaCatalogContext(guided, 'idea', {}, catalog).receipt.content_sha256, context.receipt.content_sha256)
})

test('the catalog block lists every entry ID by implementation class so a coverage ledger needs no re-read, and cites entries rather than calling them outside-library', () => {
  const catalog = componentCatalog()
  const { packet, text } = guidedIdeaCatalogContext(guided, 'idea', {}, catalog)
  assert.deepEqual(Object.keys(packet.idsByImplementation), ['bundled', 'local', 'download', 'external'])
  for (const [implementation, ids] of Object.entries(packet.idsByImplementation)) assert.deepEqual(ids, catalog.entries.filter(entry => entry.implementation === implementation).map(entry => entry.id))
  assert.equal(Object.values(packet.idsByImplementation).flat().length, catalog.entries.length)
  assert.ok(packet.idsByImplementation.download.length > 0, 'download-class entries are what a ledger must not skip')
  assert.match(packet.policy, /never an outside-library alternative/)
  assert.match(packet.policy, /idsByImplementation lists every entry ID/)
  assert.ok(text.length <= MAX_COMPONENT_CONTEXT_CHARS)
  // The identity covers definitions only, so grouping the IDs changes no receipt.
  assert.equal(guidedIdeaCatalogContext(guided, 'idea', {}, catalog).receipt.content_sha256, createHash('sha256').update(JSON.stringify({ catalogVersion: catalog.version, entries: packet.entries })).digest('hex'))
})

test('only guided IDEA receives the catalog; malformed and oversized definitions fail rather than truncate', () => {
  for (const mode of ['expert', 'component']) assert.equal(guidedIdeaCatalogContext({ research: { mode } }, 'idea', {}), null)
  for (const role of ['execute', 'evaluate', 'reproduce', 'curator']) assert.equal(guidedIdeaCatalogContext(guided, role, {}), null)
  assert.equal(guidedIdeaCatalogContext(guided, 'idea', { delivery: { phase: 'execute_ready' } }), null)
  for (const change of [
    catalog => { catalog.version = NaN }, catalog => { catalog.entries[0].id = 42 },
    catalog => { catalog.entries.push(catalog.entries[0]) }, catalog => { catalog.entries[0].requirements = [] },
    catalog => { catalog.entries[0].title.en = '' }, catalog => { catalog.entries[0].adapter = {} },
    catalog => { catalog.entries[0].implementation = 'cloud' }, catalog => { catalog.entries[0].how = '' },
  ]) {
    const catalog = componentCatalog(); change(catalog)
    assert.throws(() => guidedIdeaCatalogContext(guided, 'idea', {}, catalog), /invalid/)
  }
  const huge = componentCatalog(); huge.entries[0].requirements[0] = 'Complete prerequisite '.repeat(1000)
  assert.throws(() => guidedIdeaCatalogContext(guided, 'idea', {}, huge), /exceeds.*no partial/)
})

// Real ORCHESTRATOR loop, official spawn driver, child loop and capture. The adapter
// deliberately never calls either component library tool, reproducing the live gap.
test('a real guided IDEA receives all definitions without catalog calls; audit precedes model use and failures precede budget', { timeout: 60_000 }, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'guided-catalog-context-'))
  const home = path.join(directory, 'home'), workspace = path.join(directory, 'workspace')
  fs.mkdirSync(workspace)
  const envNames = ['DSH_HOME', 'AUTOQSAR_HOME', 'AUTOQSAR_DESKTOP_PLUGIN', 'AUTOQSAR_CAPTURE_PLUGIN', 'DSH_TELEMETRY_DISABLED']
  const savedEnv = new Map(envNames.map(name => [name, process.env[name]])), originalFetch = globalThis.fetch
  let networkCalls = 0, runtime, handle
  globalThis.fetch = async () => { networkCalls++; throw new Error('Network is forbidden in this fixture.') }
  t.after(async () => {
    try { await handle?.dispose(); await runtime?.shutdown.shutdown(0) }
    finally {
      globalThis.fetch = originalFetch
      for (const [name, value] of savedEnv) { if (value === undefined) delete process.env[name]; else process.env[name] = value }
      const resolved = path.resolve(directory)
      assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()))
      assert.ok(path.basename(resolved).startsWith('guided-catalog-context-'))
      fs.rmSync(resolved, { recursive: true, force: true })
    }
  })
  const store = getResearchStore({ home })
  const brief = { goal: 'A bounded synthetic proposal', data_location: 'synthetic.csv', endpoint: 'Synthetic assay', target_column: 'y', measurement_context: 'Synthetic units', validation_goal: 'Fixed development comparison', task_type: 'regression' }
  let project = store.createProject({ name: 'Catalog exposure fixture', workspace, metrics: [{ name: 'error', direction: 'minimize' }], research: { mode: 'guided', brief } })
  runtime = await runAutoqsar({ home })
  const { ctx } = runtime, provider = 'catalog-context-fixture', childSessions = []
  const calls = [], expected = guidedIdeaCatalogContext(project, 'idea', {}), steps = new Map()
  let expectCatalog = true
  class Scripted extends LlmAdapter {
    async *stream(options) {
      let action = 'Local auxiliary fixture'
      if (!options.purpose) {
        const agent = ctx.agents.get(options.sessionId), role = trustedResearchRole(agent)
        assert.ok(agent)
        const step = steps.get(agent.id) ?? 0; steps.set(agent.id, step + 1)
        assert.ok(calls.length < 12)
        if (role) {
          childSessions.push(agent.session)
          const texts = options.messages.flatMap(message => message.content).filter(block => block.type === 'text').map(block => block.text)
          const snapshots = texts.filter(text => text.startsWith(COMPONENT_CONTEXT_PREFIX))
          assert.equal(snapshots.length, expectCatalog ? 1 : 0, 'One bounded independent block per guided IDEA child')
          if (expectCatalog) {
            assert.equal(role, 'idea'); assert.equal(snapshots[0], expected.text)
            const packet = JSON.parse(snapshots[0].slice(COMPONENT_CONTEXT_PREFIX.length))
            assert.deepEqual(packet.entries, expected.packet.entries)
            const audit = store.listEvents(project.id, { limit: 0 }).filter(event => event.type === 'component-library/context').at(-1)
            assert.ok(audit, 'Audit was durably written before the first child model request')
            assert.equal(audit.payload.evidence_status, 'prepared_child_prompt')
            assert.equal(audit.payload.source, 'autoqsar-component-library')
            assert.equal(audit.session_id, handle.agent.id)
            assert.deepEqual(audit.payload.context, packet)
            assert.deepEqual(audit.payload.component_ids, packet.entries.map(entry => entry.id))
            assert.ok(audit.call_id)
          }
          // Deliberately omit component IDs and make no tool call. Exposure must
          // remain truthful and must not become a fabricated selected-component receipt.
          action = 'Proposal fixture only; implementation and effectiveness remain unverified.'
        } else if (step === 0) {
          action = ['qsar_idea', { description: 'A short molecular proposal', prompt: 'Propose one bounded comparison for the current project. This fixture supplies no component definitions itself.' }]
        } else {
          const result = options.messages.flatMap(message => message.content).find(block => block.type === 'tool-result')
          assert.ok(result && !result.isError)
          const text = result.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
          assert.match(text, /Runtime catalog exposure/)
          assert.match(text, /"selection_verified":false/)
          assert.match(text, /"evidence_status":"supplied_to_child_prompt"/)
          action = 'ORCHESTRATOR received the proposal and the runtime context receipt.'
        }
        calls.push({ role: role ?? 'ORCHESTRATOR', action: typeof action === 'string' ? 'summary' : action[0] })
      }
      const block = typeof action === 'string' ? { type: 'text', text: action } : { type: 'tool-call', id: `catalog-call-${calls.length}`, name: action[0], arguments: JSON.stringify(action[1]) }
      yield { type: 'block-start', index: 0, blockType: block.type }
      yield { type: 'block-end', index: 0, block }
      yield { type: 'usage', usage: { inputTokens: 0, outputTokens: 0 } }
      yield { type: 'finish', reason: { kind: typeof action === 'string' ? 'stop' : 'tool-calls' } }
    }
  }
  await ctx.plugin({ inject: ['llm'], apply(context) { context.llm.registerAdapter([provider], new Scripted()) } })
  handle = await ctx.agents.create({ sessionId: 'catalog-context-main', meta: { cwd: workspace, agentPreset: 'autoqsar-evo' }, agentOptions: { provider, model: 'fixture', maxTokens: 256 }, setup: child => ctx.agentPresets.mount(child, 'autoqsar-evo').then(() => undefined) })
  handle.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Inspect a synthetic proposal through IDEA.' }] }))
  await handle.agent.whenIdle()
  assert.deepEqual(calls, [{ role: 'ORCHESTRATOR', action: 'qsar_idea' }, { role: 'idea', action: 'summary' }, { role: 'ORCHESTRATOR', action: 'summary' }])
  const events = store.listEvents(project.id, { limit: 0 }), audit = events.find(event => event.type === 'component-library/context')
  assert.equal(events.filter(event => event.type === 'component-library/context').length, 1)
  assert.equal(events.some(event => event.type === 'tool/call' && /qsar_component_library_(?:search|read)/.test(JSON.stringify(event.payload))), false)
  assert.ok(events.some(event => event.session_id === childSessions[0].id && event.type === 'user/message' && JSON.stringify(event).includes(expected.packet.entries.at(-1).requirements[0])), 'Captured child prompt retains the final complete definition too')
  const result = events.find(event => event.type === 'tool/result' && JSON.stringify(event.payload).includes('supplied_to_child_prompt'))
  assert.ok(JSON.stringify(result).includes(audit.id))
  assert.ok(JSON.stringify(result).includes(childSessions[0].id))
  assert.deepEqual(store.listPerformance(project.id), []); assert.deepEqual(store.listNodes(project.id), [])
  const invoke = (name = 'qsar_idea') => ctx.tools.execute({ name, callId: `manual-${name}`, arguments: { description: 'Local fixture', prompt: 'Return a proposal-only fixture.' }, agent: handle.agent, signal: new AbortController().signal })
  expectCatalog = false
  for (const mode of ['expert']) {
    project = store.updateProject(project.id, { research: { mode }, expect_revision: project.config_revision })
    assert.equal((await invoke()).isError, false)
  }
  project = store.updateProject(project.id, { research: { mode: 'guided' }, expect_revision: project.config_revision })
  assert.equal((await invoke('qsar_execute')).isError, false)
  assert.equal(store.listEvents(project.id, { limit: 0 }).filter(event => event.type === 'component-library/context').length, 1)
  // Both preflight failures must occur before a dispatch reservation or child/model call.
  store.setLoop(project.id, { enabled: true, owner_session_id: handle.agent.id, max_rounds: 9, max_dispatches: 42 })
  const before = store.getProject(project.id).loop, callCount = calls.length
  const requirement = COMPONENT_CATALOG.entries[0].requirements[0]
  try {
    COMPONENT_CATALOG.entries[0].requirements[0] = 'Oversized prerequisite '.repeat(1000)
    const rejected = await invoke()
    assert.equal(rejected.isError, true); assert.match(JSON.stringify(rejected), /bounded IDEA context/)
  } finally { COMPONENT_CATALOG.entries[0].requirements[0] = requirement }
  const appendEvent = store.appendEvent
  try {
    store.appendEvent = function (id, input) { if (input.type === 'component-library/context') throw new Error('Synthetic audit storage failure'); return appendEvent.call(this, id, input) }
    const rejected = await invoke()
    assert.equal(rejected.isError, true); assert.match(JSON.stringify(rejected), /Synthetic audit storage failure/)
  } finally { store.appendEvent = appendEvent }
  assert.equal(calls.length, callCount)
  assert.deepEqual(store.getProject(project.id).loop, before)
  assert.equal(networkCalls, 0)
})
