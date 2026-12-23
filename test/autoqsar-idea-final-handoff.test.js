import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { runAutoqsar } from './helpers/required-recorder.mjs'
import { getResearchStore } from '../src/autoqsar/research-store.js'
import { COMPONENT_CONTEXT_PREFIX } from '../src/autoqsar/component-library-context.js'
import { COMPONENT_CATALOG } from '../src/autoqsar/component-catalog.js'

test('native IDEA returns an evidence-qualified proposal after failed optional saves; final requests expose no tools', { timeout: 60_000 }, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-idea-final-'))
  const home = path.join(directory, 'home'), workspace = path.join(directory, 'workspace')
  fs.mkdirSync(workspace)
  fs.writeFileSync(path.join(workspace, 'fixture.txt'), 'Synthetic proposal fixture. No model was trained.')
  const envNames = ['DSH_HOME', 'AUTOQSAR_HOME', 'AUTOQSAR_DESKTOP_PLUGIN', 'AUTOQSAR_CAPTURE_PLUGIN', 'DSH_TELEMETRY_DISABLED']
  const savedEnv = new Map(envNames.map(name => [name, process.env[name]])), savedFetch = globalThis.fetch
  globalThis.fetch = async () => { throw new Error('No API calls permitted in handoff fixture') }
  let runtime, handle, child
  t.after(async () => {
    try { await handle?.dispose(); await runtime?.shutdown.shutdown(0) } finally {
      globalThis.fetch = savedFetch
      for (const [name, value] of savedEnv) { if (value === undefined) delete process.env[name]; else process.env[name] = value }
      assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()))
      assert.ok(path.basename(directory).startsWith('autoqsar-idea-final-'))
      fs.rmSync(directory, { recursive: true, force: true })
    }
  })
  const store = getResearchStore({ home })
  const project = store.createProject({ workspace, name: 'IDEA handoff fixture', metrics: [{ name: 'MAE', direction: 'minimize' }], research: { mode: 'guided' } })
  runtime = await runAutoqsar({ home }); const { ctx } = runtime
  let mainRequests = 0, childRequests = 0, probeCalls = 0, mainSawProposal = false
  const toolCounts = [], requestNotices = []
  const handoff = 'Status: completed (proposal only). Recommend a controlled ridge-head comparison using catalogVersion 1. The cause of error is unverified. Keep the current MAE selection rule; secondary scores are diagnostic. Optional memory saves failed; this proposal is not saved. No training or independent evaluation was performed. Next: ORCHESTRATOR may select a bounded experiment.'
  await ctx.plugin({ inject: ['tools'], apply(pluginCtx) {
    pluginCtx.tools.register(defineTool({ name: 'idea_handoff_probe', description: 'Read synthetic local context', parameters: {}, output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }, isConcurrencySafe: () => true, async execute() { probeCalls++; return 'Synthetic existing context only; no experimental result.' } }))
  } })
  class Fixture extends LlmAdapter {
    async *stream(options) {
      const agent = ctx.agents.get(options.sessionId)
      let blocks
      if (options.purpose) blocks = [{ type: 'text', text: 'Fixture' }]
      else if (agent?.session.header.origin !== 'subagent') {
        if (mainRequests++ === 0) blocks = [{ type: 'tool-call', id: 'main-idea', name: 'qsar_idea', arguments: JSON.stringify({ description: 'Bounded proposal fixture', prompt: 'Return one evidence-qualified proposal. This is a synthetic control-flow fixture; no experiments or measured scores.' }) }]
        else { mainSawProposal = JSON.stringify(options.messages).includes(handoff); blocks = [{ type: 'text', text: 'Received the proposal without running an experiment.' }] }
      } else {
        child = agent; const count = ++childRequests
        toolCounts.push(options.tools?.length ?? 0)
        requestNotices.push(JSON.stringify(options.messages).includes('Runtime final text-only handoff for IDEA'))
        const contexts = options.messages.flatMap(message => message.content ?? []).filter(block => block.type === 'text' && block.text.startsWith(COMPONENT_CONTEXT_PREFIX))
        assert.ok(contexts.length > 0)
        assert.equal(JSON.parse(contexts[0].text.slice(COMPONENT_CONTEXT_PREFIX.length)).entries.length, COMPONENT_CATALOG.entries.length)
        if (count === 2 || count === 3) blocks = [{ type: 'tool-call', id: `save-${count}`, name: 'qsar_memory_save', arguments: JSON.stringify({ title: 'Unverified fixture proposal', body: 'Synthetic hypothesis only.', ...(count === 2 ? { evidence: [{ type: 'tool_result', call_id: 'foreign-session-call' }] } : { parent_id: 'node_missing_parent', artifacts: [{ path: 'fixture.txt', role: 'input' }] }) }) }]
        else if (count === 13) {
          assert.equal(options.tools?.length ?? 0, 0)
          // Even a provider ignoring its empty schema cannot execute a last-minute save.
          blocks = [{ type: 'tool-call', id: 'forbidden-closing-save', name: 'qsar_memory_save', arguments: JSON.stringify({ title: 'Should never be saved', body: 'Synthetic only.', artifacts: [{ path: 'fixture.txt', role: 'input' }] }) }]
        } else if (count === 14) {
          assert.equal(options.tools?.length ?? 0, 0)
          blocks = [{ type: 'text', text: handoff }]
        } else blocks = [{ type: 'tool-call', id: `probe-${count}`, name: 'idea_handoff_probe', arguments: '{}' }]
      }
      for (const [index, block] of blocks.entries()) { yield { type: 'block-start', index, blockType: block.type }; yield { type: 'block-end', index, block } }
      yield { type: 'finish', reason: { kind: blocks.some(block => block.type === 'tool-call') ? 'tool-calls' : 'stop' } }
    }
  }
  const provider = 'idea-final-handoff-fixture'
  await ctx.plugin({ inject: ['llm'], apply(pluginCtx) { pluginCtx.llm.registerAdapter([provider], new Fixture()) } })
  handle = await ctx.agents.create({ sessionId: 'idea-final-main', meta: { cwd: workspace, agentPreset: 'autoqsar-evo' }, agentOptions: { provider, model: 'local', maxTokens: 256 }, setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'autoqsar-evo').then(() => undefined) })
  handle.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Run this local control-flow fixture only.' }] }))
  await handle.agent.whenIdle()
  assert.equal(childRequests, 14); assert.equal(probeCalls, 10); assert.equal(mainSawProposal, true)
  assert.ok(toolCounts.slice(0, 12).every(count => count > 0)); assert.deepEqual(toolCounts.slice(12), [0, 0])
  assert.deepEqual(requestNotices, [...Array(12).fill(false), true, true])
  assert.deepEqual(store.listDispatches(project.id).map(item => [item.role, item.status]), [['idea', 'completed']])
  assert.equal(store.listNodes(project.id).length, 0); assert.equal(store.listPerformance(project.id).length, 0)
  const results = child.session.events.filter(event => event.type === 'tool/result').flatMap(event => event.data.message?.content ?? [])
  for (const callId of ['save-2', 'save-3', 'forbidden-closing-save']) assert.equal(results.find(block => block.toolCallId === callId)?.isError, true)
  assert.match(JSON.stringify(results.find(block => block.toolCallId === 'save-2')), /no completed tool result in this session/)
  assert.match(JSON.stringify(results.find(block => block.toolCallId === 'forbidden-closing-save')), /final text-only handoff/)
})
