import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'
import { runAutoqsar } from './helpers/required-recorder.mjs'
import { getResearchStore, ResearchStore } from '../src/autoqsar/research-store.js'
import { getRecorder } from '../src/autoqsar/recorder.js'
import { buildAgentActivity } from '../src/autoqsar/agent-activity.js'

// This exercises the shipped application composition, agent loops, real spawn
// provider, sessions, tools, question provider, capture and durable Recorder.
// Only model responses are scripted locally. It is not a live-LLM quality test.
const provider = 'autoqsar-local-runtime-fixture'
const pause = () => new Promise(resolve => setTimeout(resolve, 5))
async function until(predicate, description) {
  const deadline = Date.now() + 10_000
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${description}`)
    await pause()
  }
}
const followup = (agent, text) => agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
const decisionInput = urgency => ({ category: 'marginal_benefit', urgency, question: `Fixture ${urgency} choice`, options: [{ label: 'Continue fixture' }, { label: 'Stop fixture' }] })
const memoryInput = title => ({ title, body: 'The existing fixture file was inspected by the test. This is plumbing evidence, not a scientific finding.', kind: 'finding', evidence: [{ type: 'file', path: 'observed.txt' }] })
const researchContext = options => {
  const section = options.messages.flatMap(message => message.source?.plugin === '@deepseek-ai/dsh-system-prompt' ? message.source.sections ?? [] : []).filter(section => section.name === 'qsar-evo:research-state').at(-1)
  return section ? JSON.parse(section.text) : undefined
}

test('shipped runtime drives real child sessions, isolated Outbox waits and source-bound Recorder without network', { timeout: 45_000 }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-runtime-flow-'))
  const home = path.join(root, 'home')
  const workA = path.join(root, 'project-a')
  const workB = path.join(root, 'project-b')
  for (const workspace of [workA, workB]) { fs.mkdirSync(workspace); fs.writeFileSync(path.join(workspace, 'observed.txt'), 'Local runtime fixture only.\n') }
  const envNames = ['DSH_HOME', 'AUTOQSAR_HOME', 'AUTOQSAR_DESKTOP_PLUGIN', 'AUTOQSAR_CAPTURE_PLUGIN', 'DSH_TELEMETRY_DISABLED']
  const savedEnv = new Map(envNames.map(name => [name, process.env[name]]))
  const originalFetch = globalThis.fetch
  let networkCalls = 0
  globalThis.fetch = async () => { networkCalls++; throw new Error('Network is forbidden in the isolated runtime fixture.') }
  const handles = []
  let shutdown
  t.after(async () => {
    try {
      for (const handle of handles.reverse()) await handle.dispose()
      await shutdown?.shutdown(0)
    } finally {
      globalThis.fetch = originalFetch
      for (const [name, value] of savedEnv) { if (value === undefined) delete process.env[name]; else process.env[name] = value }
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
  const store = getResearchStore({ home })
  const projectA = store.createProject({ name: 'Guided Outbox fixture', workspace: workA, metrics: [], research: { mode: 'guided' } })
  const projectB = store.ensureProject(workB)
  let recorderCalls = 0
  const recorderPackets = []
  const recorder = getRecorder({ store, fetchImpl: async (_url, options) => {
    recorderCalls++
    const recorderRequest = JSON.parse(options.body)
    const recorderSystem = recorderRequest.messages[0]
    assert.equal(recorderSystem.role, 'system')
    assert.match(recorderSystem.content, /Prefer 1-3 durable cards/)
    assert.match(recorderSystem.content, /At most 20 records are permitted as a ceiling, never a target/)
    assert.match(recorderSystem.content, /question within 300 characters, finding within 1000, decision within 500 and rationale within 800/)
    const recorderPacket = JSON.parse(recorderRequest.messages[1].content)
    recorderPackets.push(recorderPacket)
    const source = recorderPacket.events.find(event => event.session_id === childSessions[0]?.id && event.type === 'assistant/message' && event.summary.includes('CHILD_FINISHED'))
    const plan = source ? { status: 'records', records: [{ title: 'Recorded local child completion', body: 'A local scripted child completed. This does not evaluate a real model.', kind: 'procedure', source_event_ids: [source.id] }] } : { status: 'skip', records: [] }
    return { ok: true, text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(plan) } }] }) }
  } })
  recorder.configure({ baseUrl: 'http://fixture.invalid', model: 'local-recorder-fixture', apiKey: 'fixture-only-not-a-credential', batchMinEvents: 12 })
  const runtime = await runAutoqsar({ home })
  const ctx = runtime.ctx
  assert.equal(ctx.get('autoqsarTrace').required, true)
  shutdown = runtime.shutdown
  const calls = []
  const steps = new Map()
  const childSessions = []
  let mainA
  let mainB
  class LocalAdapter extends LlmAdapter {
    async *stream(options) {
      assert.equal(options.provider, provider)
      if (options.purpose) {
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Local fixture' } }
        yield { type: 'finish', reason: { kind: 'stop' } }
        return
      }
      const agent = ctx.agents.get(options.sessionId)
      assert.ok(agent, 'The adapter is reached from an actual live agent loop')
      calls.push({ id: agent.id, options })
      const step = steps.get(agent.id) ?? 0
      steps.set(agent.id, step + 1)
      let action
      if (agent.session.header.origin === 'subagent') {
        if (!childSessions.some(session => session.id === agent.id)) childSessions.push(agent.session)
        assert.equal(agent.session.header.parentSession, mainA.id)
        assert.equal(agent.session.header.cwd, workA)
        assert.equal(ctx.agents.isOwnedBy(agent.id, mainA), true)
        assert.doesNotMatch(JSON.stringify(options.messages), /PARENT_PRIVATE_CONTEXT/)
        assert.match(JSON.stringify(options.messages), /CHILD_STANDALONE_ALLOWED_CONTEXT/)
        assert.equal(researchContext(options), undefined, 'The automatic ORCHESTRATOR snapshot does not leak into fresh children')
        // IDEA's persona reports tool exposure; it does not infer server configuration or successful access.
        assert.match(JSON.stringify(options.system), /Zotero tools: none exposed to this dispatch/)
        for (const forbidden of ['qsar_idea', 'qsar_request_decision', 'ask_user_question']) assert.equal(options.tools.some(tool => tool.name === forbidden), false)
        action = [
          ['qsar_project_read', {}],
          ['qsar_memory_save', memoryInput('Child fixture evidence')],
          'CHILD_FINISHED',
        ][step]
      } else if (agent.id === mainA.id) {
        assert.equal(researchContext(options)?.project.id, projectA.id, 'The real loop assembles current workspace context before every ORCHESTRATOR step')
        assert.equal(options.tools.some(tool => tool.name === 'ask_user_question'), false, 'Guided ORCHESTRATOR cannot bypass Outbox, including before its first model request')
        assert.ok(options.tools.some(tool => tool.name === 'qsar_request_decision'))
        action = [
          ['qsar_project_read', {}],
          ['qsar_idea', { description: 'Exercise the actual spawn transport', prompt: 'CHILD_STANDALONE_ALLOWED_CONTEXT: Read the project contract, persist the local observed.txt evidence, then return CHILD_FINISHED. No research or command execution.' }],
          ['qsar_request_decision', decisionInput('normal')],
          ['qsar_memory_save', memoryInput('ORCHESTRATOR continued with normal decision pending')],
          'MAIN_FINISHED_WITH_PENDING',
          ['qsar_decisions_read', { status: 'answered' }],
          'MAIN_READ_NORMAL_ANSWER',
          ['qsar_request_decision', decisionInput('urgent')],
          'MAIN_RESUMED_AFTER_URGENT_ANSWER',
        ][step]
      } else {
        assert.equal(agent.id, mainB.id)
        assert.equal(researchContext(options)?.project.id, projectB.id)
        assert.equal(researchContext(options)?.outbox.pending_total, 0)
        action = [['qsar_project_read', {}], 'OTHER_PROJECT_COMPLETED_WHILE_A_WAITED'][step]
      }
      assert.ok(action, `Unexpected scripted step ${step} for ${agent.id}`)
      const block = typeof action === 'string' ? { type: 'text', text: action } : { type: 'tool-call', id: `${agent.id}-call-${step}`, name: action[0], arguments: JSON.stringify(action[1]) }
      yield { type: 'block-start', index: 0, blockType: block.type }
      yield { type: 'block-end', index: 0, block }
      yield { type: 'usage', usage: { inputTokens: 0, outputTokens: 0 } }
      yield { type: 'finish', reason: { kind: typeof action === 'string' ? 'stop' : 'tool-calls' } }
    }
  }
  await ctx.plugin({ inject: ['llm'], apply(ctx) { ctx.llm.registerAdapter([provider], new LocalAdapter()) } })
  const createMain = async (id, workspace) => {
    const handle = await ctx.agents.create({ sessionId: id, meta: { cwd: workspace, agentPreset: 'autoqsar-evo' }, agentOptions: { provider, model: 'local-script', maxTokens: 256 }, setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'autoqsar-evo').then(() => undefined) })
    handles.push(handle)
    return handle.agent
  }
  mainA = await createMain('local-fixture-main-a', workA)
  mainB = await createMain('local-fixture-main-b', workB)
  followup(mainA, 'PARENT_PRIVATE_CONTEXT: run the bounded local plumbing fixture.')
  await mainA.whenIdle()
  await recorder.checkpoint(projectA.id, { force: true })
  assert.equal(steps.get(mainA.id), 5)
  assert.equal(childSessions.length, 1, 'Official spawn constructed a separate live child session')
  const child = childSessions[0]
  assert.equal(ctx.get('autoqsarTrace').status(projectA.id).state, 'ready')
  assert.ok(store.listEvents(projectA.id, { limit: 0 }).some(event => event.session_id === child.id && event.type === 'assistant/message'), 'Specialists participate in the required project trace')
  assert.ok(child.events.some(event => event.type === 'subagent/descriptor'))
  assert.equal(ctx.agents.get(child.id), undefined, 'The role tool disposed the completed child')
  assert.equal(child.events.some(event => event.type === 'tool/result' && event.data.message?.content?.some(block => block.isError)), false)
  assert.equal(store.listNodes(projectA.id).filter(node => node.provenance.source !== 'independent-recorder').length, 2)
  // The real dispatch is on the program's cycle record, and ORCHESTRATOR sees it at its next step and in the tool result.
  const dispatches = store.listDispatches(projectA.id)
  assert.deepEqual(dispatches.map(item => [item.role, item.status, item.run_id]), [['idea', 'completed', child.id]])
  assert.equal(dispatches[0].parent_session_id, mainA.id)
  // The multi-agent view is built from these same real records: the task the child received, what it returned and what it called.
  const activity = buildAgentActivity({ dispatches, events: store.listEvents(projectA.id, { limit: 0 }) })
  assert.equal(activity.rounds.length, 1)
  const [ideaStep] = activity.rounds[0].steps
  assert.equal(ideaStep.role, 'idea')
  assert.match(ideaStep.input.text, /CHILD_STANDALONE_ALLOWED_CONTEXT/, 'The specialist\'s own assignment, not injected context')
  assert.doesNotMatch(ideaStep.input.text, /PARENT_PRIVATE_CONTEXT/)
  assert.match(ideaStep.output.text, /CHILD_FINISHED/)
  assert.equal(ideaStep.tool_calls, 2, 'project read and memory save')
  assert.deepEqual(ideaStep.tools.map(item => item.name).sort(), ['qsar_memory_save', 'qsar_project_read'])
  assert.match(activity.rounds[0].main.requests[0].text, /PARENT_PRIVATE_CONTEXT/, 'ORCHESTRATOR\'s own request is shown as ORCHESTRATOR\'s input, not the specialist\'s')
  assert.equal(activity.roles.find(row => row.role === 'idea').completed, 1)
  assert.ok(activity.roles.find(row => row.role === 'main').tool_calls >= 2)
  assert.deepEqual(store.listDispatches(projectB.id), [])
  const afterIdea = calls.filter(call => call.id === mainA.id)[2].options
  assert.equal(researchContext(afterIdea).cycle.last_completed.idea.run_id, child.id)
  assert.deepEqual(researchContext(afterIdea).literature, { zotero: [], web_search: true, web_fetch: true })
  assert.match(JSON.stringify(afterIdea.messages), /Program-tracked research cycle: IDEA completed\. Next: select a proposal/)
  const normal = store.listDecisions(projectA.id).find(decision => decision.urgency === 'normal')
  assert.equal(normal.status, 'pending', 'ORCHESTRATOR reached its terminal response while normal Outbox remains pending')
  assert.equal(researchContext(calls.filter(call => call.id === mainA.id)[3].options).outbox.pending[0].id, normal.id, 'The next actual loop step contains the newly queued decision')
  assert.ok(recorderCalls > 0, 'The required Recorder runs automatically without a manual organize request')
  const countBeforeAnswer = calls.length
  store.resolveDecision(projectA.id, normal.id, { selected: ['Continue fixture'], custom: 'Local normal answer.' })
  const childNode = store.listNodes(projectA.id).find(node => node.provenance.session_id === child.id)
  store.reviewNode(projectA.id, childNode.id, { action: 'correct', body: 'Human fixture correction takes precedence.', expect_revision: childNode.revision })
  await pause()
  assert.equal(calls.length, countBeforeAnswer, 'Answer injection must not wake an idle model')
  followup(mainA, 'Read the answered normal decision without taking its hypothetical action.')
  await mainA.whenIdle()
  const resumed = calls.filter(call => call.id === mainA.id).at(-1)
  assert.match(JSON.stringify(resumed.options.messages), /Local normal answer/)
  const beforeReadTool = researchContext(calls.filter(call => call.id === mainA.id)[5].options)
  const notices = calls.filter(call => call.id === mainA.id)[5].options.messages.filter(message => message.source?.plugin === 'autoqsar-memory')
  assert.equal(notices.length, 1, 'The real Outbox listener delivers exactly one notice to the live ORCHESTRATOR inbox')
  assert.match(JSON.stringify(notices[0].content), /Local normal answer/)
  assert.equal(beforeReadTool.outbox.pending_total, 0)
  assert.equal(beforeReadTool.outbox.resolved[0].answer.custom, 'Local normal answer.')
  assert.equal(beforeReadTool.memory.items[0].human_protected, true)
  assert.equal(beforeReadTool.memory.items[0].body, 'Human fixture correction takes precedence.')
  followup(mainA, 'Exercise the urgent fixture; wait for a real store answer.')
  await until(() => store.listDecisions(projectA.id).some(decision => decision.urgency === 'urgent'), 'urgent question publication')
  let aFinished = false
  const awaitingA = mainA.whenIdle().then(() => { aFinished = true })
  followup(mainB, 'Read project B while A is waiting, then finish.')
  await mainB.whenIdle()
  assert.equal(steps.get(mainB.id), 2)
  assert.equal(aFinished, false, 'Only A remains blocked; the independent B agent completed')
  assert.equal(steps.get(mainA.id), 8, 'No later A model step runs before the answer')
  const urgent = store.listDecisions(projectA.id).find(decision => decision.urgency === 'urgent')
  assert.equal(urgent.status, 'pending')
  store.resolveDecision(projectA.id, urgent.id, { selected: ['Continue fixture'], custom: 'Local urgent answer.' })
  await awaitingA
  assert.equal(steps.get(mainA.id), 9)
  assert.match(JSON.stringify(calls.filter(call => call.id === mainA.id).at(-1).options.messages), /Local urgent answer/)
  assert.equal(store.listDecisions(projectB.id).length, 0)
  assert.equal(store.listNodes(projectB.id).length, 0)
  const eventsA = store.listEvents(projectA.id, { limit: 0 })
  assert.ok(eventsA.some(event => event.session_id === child.id && event.role === 'specialist'))
  assert.ok(eventsA.some(event => event.session_id === mainA.id && event.role === 'ORCHESTRATOR'))
  assert.ok(eventsA.every(event => event.session_id !== mainB.id))
  assert.ok(store.listEvents(projectB.id, { limit: 0 }).every(event => event.session_id === mainB.id))
  await recorder.checkpoint(projectA.id, { force: true })
  await recorder.checkpoint(projectB.id, { force: true })
  assert.ok(recorderCalls > 0 && recorderCalls < 20, 'The actual captured events fit a bounded number of Recorder batches')
  assert.equal(recorder.status().lastError, null)
  const recorded = store.listNodes(projectA.id).find(node => node.provenance.source === 'independent-recorder')
  assert.ok(recorded)
  assert.equal(recorded.source_event_ids.length, 1)
  assert.equal(eventsA.find(event => event.id === recorded.source_event_ids[0]).session_id, child.id)
  const packetsA = recorderPackets.filter(packet => packet.project.id === projectA.id)
  assert.ok(recorderPackets.some(packet => packet.project.id === projectB.id), 'The independent project also has its own required recording')
  const allEventsA = store.listEvents(projectA.id, { limit: 0 })
  assert.ok(packetsA.every(packet => packet.events.every(event => allEventsA.some(captured => captured.id === event.id))))
  const packetEventIds = recorderPackets.flatMap(packet => packet.events.map(event => event.id))
  assert.equal(new Set(packetEventIds).size, packetEventIds.length, 'Captured sources are processed once across bounded packets')
  const reopened = new ResearchStore({ home })
  assert.deepEqual(reopened.listNodes(projectA.id), store.listNodes(projectA.id))
  assert.deepEqual(reopened.listDecisions(projectA.id).map(item => item.status), ['answered', 'answered'])
  const completedCalls = recorderCalls
  await recorder.run({ force: true, projectId: projectA.id })
  assert.equal(recorderCalls, completedCalls, 'A committed Recorder batch is not called again')
  assert.equal(networkCalls, 0, 'No fetch or external model API was called')
  t.diagnostic(JSON.stringify({ localMainSteps: steps.get(mainA.id), realChildSteps: steps.get(child.id), independentProjectSteps: steps.get(mainB.id), recorderBatches: recorderCalls, networkCalls }))
})
