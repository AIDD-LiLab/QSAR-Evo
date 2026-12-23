import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'
import { runAutoqsar } from './helpers/required-recorder.mjs'
import { trustedResearchRole } from '../src/autoqsar/role-runtime.js'
import { getResearchStore } from '../src/autoqsar/research-store.js'

// Real official registry, loops, scopes and spawn transport; local scripted
// model responses only. No claim about autonomous scientific scheduling.
test('runtime role capability precedes the first child request and stays isolated across live ORCHESTRATOR agents', { timeout: 45_000 }, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-role-runtime-'))
  const home = path.join(directory, 'home')
  const workspace = path.join(directory, 'workspace')
  const guidedWorkspace = path.join(directory, 'guided-workspace')
  fs.mkdirSync(workspace)
  fs.mkdirSync(guidedWorkspace)
  const variables = ['DSH_HOME', 'AUTOQSAR_HOME', 'AUTOQSAR_DESKTOP_PLUGIN', 'AUTOQSAR_CAPTURE_PLUGIN', 'DSH_TELEMETRY_DISABLED']
  const originalEnv = new Map(variables.map(key => [key, process.env[key]]))
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => { throw new Error('Network forbidden in the role capability fixture.') }
  let runtime
  const handles = []
  t.after(async () => {
    try {
      for (const handle of handles.reverse()) await handle.dispose()
      await runtime?.shutdown.shutdown(0)
    } finally {
      globalThis.fetch = originalFetch
      for (const [key, value] of originalEnv) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      fs.rmSync(directory, { recursive: true, force: true })
    }
  })
  const store = getResearchStore({ home })
  store.createProject({ name: 'Guided role boundary fixture', workspace: guidedWorkspace, metrics: [], research: { mode: 'guided' } })
  runtime = await runAutoqsar({ home })
  const ctx = runtime.ctx
  const provider = 'autoqsar-role-capability-fixture'
  const roles = ['execute', 'evaluate', 'idea', 'reproduce', 'curator']
  const indices = new Map()
  const children = []
  const errors = []
  const orderFor = id => id.endsWith('-a') ? roles : [...roles].reverse()
  class Fixture extends LlmAdapter {
    async *stream(options) {
      let action = 'Fixture complete.'
      if (!options.purpose) {
        try {
          const agent = ctx.agents.get(options.sessionId)
          if (agent.session.header.origin === 'subagent') {
            const parent = ctx.agents.get(agent.session.header.parentSession)
            const expected = orderFor(parent.id)[indices.get(parent.id) - 1]
            assert.equal(trustedResearchRole(agent), expected, 'Synchronous creation binding exists before any model request')
            assert.equal(trustedResearchRole({ ...agent }), undefined, 'An object copying the same id and header is not the bound Agent')
            assert.equal(options.tools.some(tool => tool.name === 'qsar_performance_record'), expected === 'evaluate')
            assert.equal(options.tools.some(tool => tool.name === 'qsar_memory_save'), true)
            const proposalOnly = parent.id.endsWith('-a') && expected === 'idea'
            assert.equal(options.tools.some(tool => ['pwsh', 'bash'].includes(tool.name)), !proposalOnly, 'Only guided IDEA loses OS tools; expert IDEA and execution roles retain them')
            children.push({ agent, expected, parent })
            await new Promise(resolve => setTimeout(resolve, 5))
            assert.equal(trustedResearchRole(agent), expected, 'Another ORCHESTRATOR dispatch cannot replace the capability')
          } else {
            assert.equal(trustedResearchRole(agent), undefined)
            assert.equal(options.tools.some(tool => ['pwsh', 'bash'].includes(tool.name)), false, 'ORCHESTRATOR receives no OS command schema')
            assert.equal(options.tools.some(tool => tool.name === 'ask_user_question'), !agent.id.endsWith('-a'), 'Only guided ORCHESTRATOR routes all human questions through Outbox')
            for (const name of ['read', 'qsar_request_decision', 'qsar_memory_read']) assert.ok(options.tools.some(tool => tool.name === name), `ORCHESTRATOR retains ${name}`)
            const index = indices.get(agent.id) ?? 0
            indices.set(agent.id, index + 1)
            const role = orderFor(agent.id)[index]
            if (role) action = { name: `qsar_${role}`, arguments: { description: `Fixture ${role}`, prompt: 'Return a short local fixture acknowledgement. No scientific task, commands or external calls.' } }
          }
        } catch (error) { errors.push(error); throw error }
      }
      const block = typeof action === 'string' ? { type: 'text', text: action } : { type: 'tool-call', id: `${options.sessionId}-${indices.get(options.sessionId)}`, name: action.name, arguments: JSON.stringify(action.arguments) }
      yield { type: 'block-start', index: 0, blockType: block.type }
      yield { type: 'block-end', index: 0, block }
      yield { type: 'finish', reason: { kind: typeof action === 'string' ? 'stop' : 'tool-calls' } }
    }
  }
  await ctx.plugin({ inject: ['llm'], apply(pluginCtx) { pluginCtx.llm.registerAdapter([provider], new Fixture()) } })
  async function create(id, parent) {
    const handle = await (parent?.ctx ?? ctx).agents.create({
      sessionId: id,
      meta: { cwd: parent?.session.header.cwd ?? (id.endsWith('-a') ? guidedWorkspace : workspace), agentPreset: 'autoqsar-evo', ...(parent ? { parentSession: parent.id, origin: 'subagent', delegationDepth: 1 } : {}) },
      agentOptions: { provider, model: 'local-fixture', maxTokens: 128 },
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'autoqsar-evo').then(() => undefined),
    })
    handles.push(handle)
    return handle.agent
  }
  const a = await create('role-fixture-a')
  const b = await create('role-fixture-b')
  const unbound = await create('role-fixture-unbound', a)
  assert.equal(ctx.agents.isOwnedBy(unbound.id, a), true)
  assert.equal(trustedResearchRole(unbound), undefined, 'A real live child with matching lineage but no application role dispatch is untrusted')
  for (const agent of [a, b]) agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Run the local role capability fixture.' }] }))
  await Promise.all([a.whenIdle(), b.whenIdle()])
  assert.deepEqual(errors, [])
  assert.equal(children.length, 10)
  for (const { agent } of children) {
    assert.equal(ctx.agents.get(agent.id), undefined)
    assert.equal(trustedResearchRole(agent), undefined, 'Disposed children do not retain usable capabilities')
  }
  // Reusing the persisted id and lineage in a new live Agent does not restore
  // the previous process-local identity: evaluation must be freshly dispatched.
  const previous = children.find(child => child.expected === 'evaluate' && child.parent === a)
  const reopened = await create(previous.agent.id, a)
  assert.equal(trustedResearchRole(reopened), undefined)
})
