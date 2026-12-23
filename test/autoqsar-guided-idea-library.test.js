import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'
import { runAutoqsar } from './helpers/required-recorder.mjs'
import { getResearchStore } from '../src/autoqsar/research-store.js'
import { trustedResearchRole } from '../src/autoqsar/role-runtime.js'
import { GUIDED_ROLE_POLICIES } from '../src/autoqsar/research-mode.js'
import { componentCatalog } from '../src/autoqsar/component-catalog.js'
import { buildAgentActivity } from '../src/autoqsar/agent-activity.js'

// Real application, agent sessions, dispatches and read tools. Only model
// choices are scripted: this proves wiring, not an LLM's research judgment.
const provider = 'guided-library-runtime-fixture'
const blocks = options => options.messages.flatMap(message => message.content)
function resultText(options, name) {
  const content = blocks(options)
  const call = content.findLast(block => block.type === 'tool-call' && block.name === name)
  assert.ok(call, `The live history contains the ${name} request`)
  const result = content.find(block => block.type === 'tool-result' && block.toolCallId === call.id)
  assert.ok(result && !result.isError, `The live history contains a successful ${name} result`)
  return result.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
}
const resultJson = (options, name) => JSON.parse(resultText(options, name))

test('guided ORCHESTRATOR dispatches a fresh IDEA that searches the full component library before auxiliary priors without training', { timeout: 45_000 }, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'guided-idea-library-'))
  const home = path.join(directory, 'home')
  const workspace = path.join(directory, 'workspace')
  fs.mkdirSync(workspace)
  fs.writeFileSync(path.join(workspace, 'assay-description.txt'), 'Synthetic software fixture: SMILES and a confirmed continuous assay response; proposal only.\n')
  const savedEnv = new Map(['DSH_HOME', 'AUTOQSAR_HOME', 'AUTOQSAR_DESKTOP_PLUGIN', 'AUTOQSAR_CAPTURE_PLUGIN', 'DSH_TELEMETRY_DISABLED'].map(name => [name, process.env[name]]))
  const originalFetch = globalThis.fetch
  let networkCalls = 0
  globalThis.fetch = async () => { networkCalls++; throw new Error('Network is forbidden in the isolated IDEA fixture.') }
  let runtime, handle
  t.after(async () => {
    try { await handle?.dispose(); await runtime?.shutdown.shutdown(0) }
    finally {
      globalThis.fetch = originalFetch
      for (const [name, value] of savedEnv) { if (value === undefined) delete process.env[name]; else process.env[name] = value }
      fs.rmSync(directory, { recursive: true, force: true })
    }
  })
  const store = getResearchStore({ home })
  const brief = { goal: 'Inspect a possible molecular representation', data_location: 'assay-description.txt', endpoint: 'Fixture activity', target_column: 'response', measurement_context: 'Confirmed fixture units', validation_goal: 'New chemical groups', task_type: 'regression' }
  const project = store.createProject({ name: 'Guided library research fixture', workspace, research: { mode: 'guided', brief }, metrics: [{ name: 'Fixture absolute error', direction: 'minimize', unit: 'fixture-u', description: 'Development comparison only' }] })
  const foreign = store.createProject({ name: 'UNRELATED_PROJECT_ONLY', metrics: [{ name: 'Foreign metric', direction: 'maximize' }], research: { mode: 'expert', brief: { goal: 'FOREIGN_SCIENTIFIC_GOAL_ONLY' } } })
  const originalCatalog = componentCatalog()
  runtime = await runAutoqsar({ home })
  const { ctx } = runtime
  const calls = [], steps = new Map(), children = new Map()
  let handoff
  class Scripted extends LlmAdapter {
    async *stream(options) {
      let action = 'Local fixture summary'
      if (!options.purpose) {
        const agent = ctx.agents.get(options.sessionId)
        assert.ok(agent, 'A real live agent loop invokes the adapter')
        const role = trustedResearchRole(agent)
        const step = steps.get(agent.id) ?? 0
        steps.set(agent.id, step + 1)
        assert.ok(calls.length < 12, 'The fixture cannot retry or iterate indefinitely')
        if (role) {
          assert.equal(role, 'idea', 'Proposal retrieval must not create an execution or evaluation agent')
          children.set(agent.id, agent.session)
          assert.equal(agent.session.header.parentSession, handle.agent.id)
          assert.equal(agent.session.header.cwd, workspace)
          assert.equal(ctx.agents.isOwnedBy(agent.id, handle.agent), true)
          assert.ok(options.system.includes(GUIDED_ROLE_POLICIES.idea), 'The role-specific guided policy reaches the actual child system prompt')
          const guidedPolicy = options.system.slice(options.system.indexOf(GUIDED_ROLE_POLICIES.idea))
          const componentSearch = guidedPolicy.indexOf('qsar_component_library_search')
          const componentRead = guidedPolicy.indexOf('qsar_component_library_read')
          const priorSearch = guidedPolicy.indexOf('qsar_knowledge_search')
          assert.ok(componentSearch >= 0 && componentRead > componentSearch && priorSearch > componentRead, 'The injected role policy orders component search and full reads before auxiliary priors')
          assert.match(guidedPolicy, /catalog first/)
          assert.match(guidedPolicy, /before recommending/)
          assert.match(guidedPolicy, /auxiliary guidance/)
          for (const value of [project.id, ...Object.values(brief), project.metrics[0].name]) assert.ok(options.system.includes(value), `The fresh child receives current project fact: ${value}`)
          assert.doesNotMatch(JSON.stringify(options), /PARENT_PRIVATE_CONTEXT|UNRELATED_PROJECT_ONLY|FOREIGN_SCIENTIFIC_GOAL_ONLY/)
          const visible = new Set(options.tools.map(tool => tool.name))
          for (const name of ['qsar_component_library_search', 'qsar_component_library_read', 'qsar_knowledge_search', 'qsar_knowledge_read', 'qsar_project_read']) assert.ok(visible.has(name), `${name} is in the child's actual model request`)
          for (const name of ['qsar_idea', 'qsar_execute', 'qsar_request_decision', 'ask_user_question', 'pwsh', 'bash', 'qsar_run_python']) assert.equal(visible.has(name), false, `${name} cannot be used by guided IDEA`)
          if (step === 0) action = ['qsar_project_read', {}]
          else if (step === 1) {
            assert.match(resultText(options, 'qsar_project_read'), new RegExp(project.id))
            action = ['qsar_component_library_search', { query: 'frozen sequence', kind: 'feature', limit: 3 }]
          } else if (step === 2) {
            const found = resultJson(options, 'qsar_component_library_search')
            assert.equal(found.catalogVersion, originalCatalog.version)
            assert.equal(found.total, originalCatalog.entries.length)
            const candidate = found.entries.find(item => item.id === 'frozen-sequence')
            assert.ok(candidate, 'Guided IDEA can discover definitions beyond the immediately runnable adapters')
            assert.equal(candidate.readiness, 'requires_adapter')
            action = ['qsar_component_library_read', { id: candidate.id }]
          } else if (step === 3) {
            const selected = resultJson(options, 'qsar_component_library_read')
            assert.equal(selected.entry.id, 'frozen-sequence')
            assert.equal(selected.entry.readiness, 'requires_adapter')
            assert.deepEqual(selected.entry.inputs, ['SMILES'])
            assert.ok(selected.entry.requirements.length, 'A definition includes its unverified implementation requirements')
            action = ['qsar_knowledge_search', { collection: 'model-candidates', query: 'representations', limit: 10 }]
          } else if (step === 4) {
            const priors = resultJson(options, 'qsar_knowledge_search')
            const prior = priors.find(item => item.id === 'candidate-feature-representations')
            assert.ok(prior, 'The relevant prior assists after component retrieval')
            action = ['qsar_knowledge_read', { id: prior.id }]
          } else if (step === 5) {
            const selected = resultJson(options, 'qsar_component_library_read')
            const prior = resultJson(options, 'qsar_knowledge_read')
            assert.equal(prior.id, 'candidate-feature-representations')
            assert.ok(prior.body.length > 100, 'The child reads the actual prior article, not only its search summary')
            handoff = `IDEA_LIBRARY_HANDOFF: component ${selected.entry.id}, catalog ${selected.catalogVersion}, ${selected.entry.readiness}. Auxiliary prior ${prior.id}, revision ${prior.revision}, library ${prior.libraryContentVersion}. Unverified weights, tokenizer and adapter requirements remain; no training or measured gain. Return a bounded representation hypothesis to ORCHESTRATOR under the unchanged project contract.`
            action = handoff
          } else assert.fail(`Unexpected IDEA step ${step}`)
        } else {
          assert.equal(agent.id, handle.agent.id)
          if (step === 0) action = ['qsar_project_read', {}]
          else if (step === 1) action = ['qsar_idea', { description: 'Select a bounded representation hypothesis', prompt: 'English. Proposal only for the current project. Assess whether a frozen molecular sequence representation could address the declared prediction goal. Return one compact hypothesis with its required inputs, unverified prerequisites, comparison and limitations. No training or implementation is authorized by this request.' }]
          else if (step === 2) {
            assert.ok(handoff)
            assert.ok(resultText(options, 'qsar_idea').includes(handoff), 'The actual completed child result returns through the role tool to ORCHESTRATOR')
            action = 'ORCHESTRATOR received the component-grounded proposal. Its adapter and weights are unverified; no modeling was run.'
          } else assert.fail(`Unexpected ORCHESTRATOR step ${step}`)
        }
        calls.push({ session: agent.id, role: role ?? 'ORCHESTRATOR', action: typeof action === 'string' ? 'summary' : action[0] })
      }
      const block = typeof action === 'string' ? { type: 'text', text: action } : { type: 'tool-call', id: `idea-library-call-${calls.length}`, name: action[0], arguments: JSON.stringify(action[1]) }
      yield { type: 'block-start', index: 0, blockType: block.type }
      yield { type: 'block-end', index: 0, block }
      yield { type: 'usage', usage: { inputTokens: 0, outputTokens: 0 } }
      yield { type: 'finish', reason: { kind: typeof action === 'string' ? 'stop' : 'tool-calls' } }
    }
  }
  await ctx.plugin({ inject: ['llm'], apply(context) { context.llm.registerAdapter([provider], new Scripted()) } })
  handle = await ctx.agents.create({ sessionId: 'guided-library-main', meta: { cwd: workspace, agentPreset: 'autoqsar-evo' }, agentOptions: { provider, model: 'scripted-fixture', maxTokens: 512 }, setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'autoqsar-evo').then(() => undefined) })
  handle.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'PARENT_PRIVATE_CONTEXT: inspect one possible representation through IDEA; proposal only.' }] }))
  await handle.agent.whenIdle()
  assert.equal(steps.get(handle.agent.id), 3)
  assert.equal(children.size, 1, 'The shipped spawn provider creates one independent IDEA session')
  const [child] = children.values()
  assert.ok(child.events.some(event => event.type === 'subagent/descriptor'))
  assert.equal(ctx.agents.get(child.id), undefined, 'Completed IDEA is disposed')
  const expectedTools = ['qsar_project_read', 'qsar_component_library_search', 'qsar_component_library_read', 'qsar_knowledge_search', 'qsar_knowledge_read']
  assert.deepEqual(calls.filter(call => call.role === 'idea').map(call => call.action), [...expectedTools, 'summary'])
  const dispatches = store.listDispatches(project.id)
  assert.deepEqual(dispatches.map(item => [item.role, item.status, item.run_id, item.parent_session_id]), [['idea', 'completed', child.id, handle.agent.id]])
  const activity = buildAgentActivity({ dispatches, events: store.listEvents(project.id, { limit: 0 }) })
  const step = activity.rounds[0].steps.find(item => item.role === 'idea')
  assert.deepEqual(step.tools.map(item => item.name).sort(), [...expectedTools].sort(), 'Research activity retains every real retrieval tool')
  assert.equal(step.tool_calls, expectedTools.length)
  assert.equal(step.tool_errors, 0)
  assert.ok(step.output.text.includes(handoff))
  assert.equal(store.getProject(project.id).research.mode, 'guided')
  assert.equal(store.getProject(project.id).config_revision, project.config_revision)
  assert.deepEqual(store.listPerformance(project.id), [], 'Unrun proposals never create measured performance')
  assert.deepEqual(store.listNodes(project.id), [])
  assert.deepEqual(store.listDecisions(project.id), [])
  assert.deepEqual(store.listDispatches(foreign.id), [])
  assert.deepEqual(fs.readdirSync(workspace), ['assay-description.txt'], 'A proposal cannot create training or export artifacts')
  assert.deepEqual(componentCatalog(), originalCatalog)
  assert.equal(fs.existsSync(path.join(home, 'autoqsar', 'knowledge.json')), false, 'Reading priors cannot alter the shared library')
  assert.equal(networkCalls, 0, 'This runtime verification spends no model or network budget')
})
