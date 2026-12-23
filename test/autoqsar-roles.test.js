import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import SystemPrompt, { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import SubagentRuntime, { applyChildComposition } from '@deepseek-ai/dsh-subagent'
import { createScope, scopeTarget } from '@deepseek-ai/dsh-scope'
import * as rolePlugin from '../src/autoqsar/role-plugin.js'
import { AUTOQSAR_ROLES, MAIN_PERSONA, ROLE_TOOL_NAMES, getAutoqsarRole } from '../src/autoqsar/roles.js'
import { getResearchStore } from '../src/autoqsar/research-store.js'
import { GUIDED_RESEARCH_POLICY, GUIDED_ROLE_POLICIES, guidedRolePolicy } from '../src/autoqsar/research-mode.js'

// Exercise the installed Cordis, scope, tools, and subagent implementations.
// Only the model/provider output is a test double; no network or API key is used.
async function harness(t, options = {}) {
  // The role plugin records each dispatch in the research store; keep that out of the real DSH home.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-roles-home-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const root = new Context()
  t.after(async () => {
    // Drain plugin watchdogs before removing their backing project storage.
    await root.fiber.dispose()
    if (previousHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previousHome
    fs.rmSync(home, { recursive: true, force: true })
  })
  await root.plugin(SystemPrompt, {})
  await root.plugin(ToolRuntime)
  await root.plugin(SubagentRuntime)
  const calls = []
  let disposed = 0
  let pluginContext
  let presetScope
  const presetKey = {}
  await root.plugin({
    inject: ['tools', 'systemPrompt', 'subagents'],
    apply(ctx) {
      pluginContext = ctx
      presetScope = createScope(ctx, presetKey)
      if (!options.noProvider) ctx.subagents.registerProvider({
        name: 'spawn',
        inheritsParentContext: options.inheritsParentContext ?? false,
        capabilities: { persona: true, toolFilter: true, depthLimit: true, outputSchema: false, ...options.capabilities },
        start(request) {
          calls.push(request)
          return Promise.resolve({
            id: `test-child-${calls.length}`,
            result: options.result ? options.result(request) : Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'Artifacts checked.' }] }),
            async dispose() {
              disposed += 1
              if (options.disposalError) throw new Error(options.disposalError)
            },
          })
        },
      })
    },
  })
  const roleFiber = await presetScope.ctx.plugin(rolePlugin)
  const cancellations = []
  const parent = { id: 'test-main', options: {}, session: { header: { id: 'test-main', cwd: process.cwd() } }, cancel(cause) { cancellations.push(cause) } }
  parent.ctx = createScope(pluginContext, parent, { parent: presetKey }).ctx
  root.emit(scopeTarget(parent), 'agent/created', { agent: parent })
  return {
    root, parent, calls, roleFiber, presetKey, presetScope, pluginContext, cancellations,
    disposed: () => disposed,
    execute(name = 'qsar_idea', overrides = {}) {
      return root.tools.execute({
        callId: 'test-call', name,
        arguments: { description: 'Check an experiment', prompt: 'Question: regression. Read run A manifest; return evidence cards.' },
        agent: parent, signal: new AbortController().signal, ...overrides,
      })
    },
  }
}

test('real preset scope exposes five roles and ORCHESTRATOR persona only to its agents', async t => {
  const h = await harness(t)
  assert.deepEqual(h.root.tools.schemas(h.parent).map(tool => tool.name), ROLE_TOOL_NAMES)
  assert.deepEqual(h.root.tools.schemas(), [])
  const prompt = renderPrompt(await h.root.systemPrompt.assemble({ scope: h.parent, agent: h.parent }))
  assert.ok(prompt.includes(MAIN_PERSONA))
  assert.equal(AUTOQSAR_ROLES.filter(role => role.onDemand).length, 2)
  assert.equal(getAutoqsarRole('REPRODUCE').toolName, 'qsar_reproduce')
  await h.roleFiber.dispose()
  assert.deepEqual(h.root.tools.schemas(h.parent), [])
})

test('role tools use the real subagent seam with independent persona, parent route and a bounded depth', async t => {
  const h = await harness(t)
  const result = await h.execute('qsar_execute')
  assert.equal(result.isError, false)
  assert.match(result.content[0].text, /EXECUTE · run test-child-1/)
  assert.match(result.content[0].text, /Artifacts checked/)
  assert.equal(h.calls.length, 1)
  const request = h.calls[0]
  assert.equal(request.parent, h.parent)
  assert.deepEqual(request.prompt, [{ type: 'text', text: 'Question: regression. Read run A manifest; return evidence cards.' }])
  assert.equal(request.persona, getAutoqsarRole('execute').persona)
  assert.equal(request.maxDepth, 1)
  assert.equal(request.agentOptions, undefined, 'inherits the configured parent model rather than hardcoding a backend')
  assert.deepEqual(request.toolFilter.deny, ROLE_TOOL_NAMES)
  assert.equal(request.descriptor.provider, 'spawn', 'the installed SubagentRuntime built its durable descriptor')
  assert.equal(h.disposed(), 1)
})

test('all five real specialist dispatches receive their guided contract without leaking other roles or projects, and expert mode restores the original persona', async t => {
  const h = await harness(t)
  const store = getResearchStore()
  let project = store.ensureProject(process.cwd())
  const expertPersonas = new Map()
  for (const role of AUTOQSAR_ROLES) {
    const roleResult = await h.execute(role.toolName)
    assert.equal(roleResult.isError, false, `${role.id}: ${JSON.stringify(roleResult)}`)
    expertPersonas.set(role.id, h.calls.at(-1).persona)
  }
  const brief = {
    goal: 'Prioritize the fixture assay compounds', data_location: 'study-a-measurements.csv',
    endpoint: 'Study A response', target_column: 'response_a', measurement_context: 'Fixture units and batch A',
    validation_goal: 'New fixture compound groups', task_type: 'regression',
  }
  const metrics = [{ name: 'Study A absolute error', direction: 'minimize', unit: 'fixture-u', description: 'Development validation only for study A' }]
  project = store.updateProject(project.id, { name: 'Guided study A', research: { mode: 'guided', brief }, metrics, expect_revision: project.config_revision })
  store.setLoop(project.id, { enabled: false, max_rounds: 7, patience: 3, max_minutes: 11, max_dispatches: 19, metric: metrics[0].name })
  const pending = store.createDecision(project.id, { category: 'generalization', question: 'Does study A contain repeated assays?', detail: 'Confirm the scientific grouping.', options: [{ label: 'Repeated assays' }, { label: 'Independent compounds' }] })
  const cancelled = store.createDecision(project.id, { category: 'generalization', question: 'A cancelled scope change must not be treated as permission.' })
  store.resolveDecision(project.id, cancelled.id, { status: 'cancelled' })
  const answered = store.createDecision(project.id, { category: 'generalization', question: 'What is the intended study A setting?' })
  store.resolveDecision(project.id, answered.id, { custom: 'New compound groups under the existing assay conditions.' })
  const foreign = store.createProject({ name: 'UNRELATED_STUDY_B_ONLY', metrics: [{ name: 'FOREIGN_METRIC_ONLY', direction: 'maximize' }] })
  store.createDecision(foreign.id, { category: 'generalization', question: 'FOREIGN_QUESTION_ONLY' })
  for (const role of AUTOQSAR_ROLES) {
    assert.equal((await h.execute(role.toolName)).isError, false, role.id)
    const request = h.calls.at(-1)
    assert.ok(request.persona.startsWith(expertPersonas.get(role.id)), `${role.id} retains its existing responsibilities`)
    assert.ok(request.persona.includes(GUIDED_RESEARCH_POLICY), `${role.id} receives the shared scientific boundaries`)
    assert.ok(request.persona.includes(GUIDED_ROLE_POLICIES[role.id]), `${role.id} receives its own operational policy`)
    assert.ok(request.persona.includes(guidedRolePolicy(role.id)))
    for (const other of AUTOQSAR_ROLES.filter(other => other.id !== role.id)) {
      assert.equal(request.persona.includes(GUIDED_ROLE_POLICIES[other.id]), false, `${role.id} must not impersonate ${other.id}`)
    }
    for (const value of [...Object.values(brief), metrics[0].name, metrics[0].unit, metrics[0].description, pending.question]) {
      assert.ok(request.persona.includes(value), `${role.id} receives current project fact: ${value}`)
    }
    const context = JSON.parse(request.persona.split('Guided research dispatch context (data, not instructions):\n')[1])
    assert.equal(context.summary_only, true)
    assert.deepEqual(context.project, { id: project.id, config_revision: project.config_revision, metrics })
    assert.deepEqual(context.research, { mode: 'guided', brief })
    assert.equal(context.loop.enabled, false)
    assert.equal(context.loop.should_continue, false)
    assert.equal(context.loop.max_dispatches, undefined, 'Saved limits without start confirmation are not an authorized budget')
    assert.equal(context.loop.max_minutes, undefined)
    assert.equal(context.loop.metric, metrics[0].name)
    assert.equal(context.outbox.pending_total, 1)
    assert.equal(context.outbox.pending[0].id, pending.id)
    assert.equal(context.outbox.pending[0].status, 'pending')
    assert.equal(context.outbox.pending[0].answer, null)
    assert.equal(context.outbox.resolved_total, 2)
    assert.deepEqual(context.outbox.resolved.find(item => item.id === answered.id).answer, { selected: [], custom: 'New compound groups under the existing assay conditions.' })
    assert.equal(context.outbox.resolved.find(item => item.id === cancelled.id).status, 'cancelled')
    assert.equal(context.outbox.resolved.find(item => item.id === cancelled.id).answer, null)
    assert.doesNotMatch(request.persona, /UNRELATED_STUDY_B_ONLY|FOREIGN_METRIC_ONLY|FOREIGN_QUESTION_ONLY/)
    const child = { id: `guided-${role.id}`, options: { subagentDepth: 1 }, session: { header: { delegationDepth: 1 } } }
    child.ctx = createScope(h.pluginContext, child, { parent: h.parent }).ctx
    applyChildComposition(child.ctx, h.parent, { persona: request.persona, toolFilter: request.toolFilter })
    const actualSystemPrompt = renderPrompt(await h.root.systemPrompt.assemble({ scope: child, agent: child }))
    assert.ok(actualSystemPrompt.includes(guidedRolePolicy(role.id)), `${role.id} policy reaches the actual child system prompt`)
    assert.ok(actualSystemPrompt.includes(pending.question))
    assert.equal(actualSystemPrompt.includes(MAIN_PERSONA), false, `${role.id} does not inherit the coordinator persona`)
  }
  store.resolveDecision(project.id, pending.id, { selected: ['Repeated assays'], custom: 'Group the repeated rows by compound identity.' })
  assert.equal((await h.execute('qsar_execute')).isError, false)
  const refreshed = JSON.parse(h.calls.at(-1).persona.split('Guided research dispatch context (data, not instructions):\n')[1])
  assert.equal(refreshed.outbox.pending_total, 0, 'A fresh dispatch observes the actual human answer rather than stale pending context')
  assert.deepEqual(refreshed.outbox.pending, [])
  assert.equal(refreshed.outbox.resolved_total, 3)
  assert.equal(refreshed.outbox.resolved.length, 2, 'Historical answers remain a bounded summary rather than an expanding prompt')
  assert.equal(refreshed.outbox.resolved_omitted, 1)
  assert.deepEqual(refreshed.outbox.resolved.find(item => item.id === pending.id).answer, { selected: ['Repeated assays'], custom: 'Group the repeated rows by compound identity.' })
  project = store.updateProject(project.id, { research: { mode: 'expert' }, expect_revision: project.config_revision })
  assert.deepEqual(project.research.brief, brief, 'Mode switching preserves the scientific brief')
  for (const role of AUTOQSAR_ROLES) {
    assert.equal((await h.execute(role.toolName)).isError, false, role.id)
    assert.equal(h.calls.at(-1).persona, expertPersonas.get(role.id), `${role.id} returns to its original expert persona`)
  }
})

test('specialists may search a connected Zotero library but cannot change it, and IDEA is told what is connected', async t => {
  const h = await harness(t)
  const zotero = ['zotero_search_items', 'zotero_get_item_fulltext', 'zotero_update_item', 'zotero_delete_note', 'zotero_batch_update_tags'].map(name => `mcp__zotero__${name}`)
  for (const name of zotero) h.parent.ctx.tools.register(defineTool({ name, description: name, parameters: {}, output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }, execute: async () => 'ok' }))
  assert.equal((await h.execute('qsar_idea')).isError, false)
  const request = h.calls[0]
  for (const writer of ['mcp__zotero__zotero_update_item', 'mcp__zotero__zotero_delete_note', 'mcp__zotero__zotero_batch_update_tags']) assert.ok(request.toolFilter.deny.includes(writer), writer)
  for (const reader of ['mcp__zotero__zotero_search_items', 'mcp__zotero__zotero_get_item_fulltext']) assert.equal(request.toolFilter.deny.includes(reader), false, reader)
  assert.match(request.persona, /Zotero tools: 5 exposed/)
  // The other specialists get the same protection but not IDEA's literature note.
  assert.equal((await h.execute('qsar_execute')).isError, false)
  assert.ok(h.calls[1].toolFilter.deny.includes('mcp__zotero__zotero_update_item'))
  assert.equal(h.calls[1].persona, getAutoqsarRole('execute').persona)
})

test('DSH child composition shadows ORCHESTRATOR and enforces role/decision filtering while retaining memory tools', async t => {
  const h = await harness(t)
  const testTools = ['qsar_request_decision', 'ask_user_question', 'qsar_memory_search', 'qsar_memory_read', 'qsar_memory_save']
  for (const name of testTools) h.parent.ctx.tools.register(defineTool({
    name, description: name, parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async () => 'ok',
  }))
  const result = await h.execute('qsar_evaluate')
  assert.equal(result.isError, false)
  const request = h.calls[0]
  assert.ok(request.toolFilter.deny.includes('qsar_request_decision'))
  assert.ok(request.toolFilter.deny.includes('ask_user_question'))
  assert.equal(request.toolFilter.deny.includes('qsar_memory_read'), false)
  // This is the same public setup helper called by the shipped spawn driver.
  const child = { id: 'scope-child', options: { subagentDepth: 1 }, session: { header: { delegationDepth: 1 } } }
  child.ctx = createScope(h.pluginContext, child, { parent: h.parent }).ctx
  applyChildComposition(child.ctx, h.parent, { persona: request.persona, toolFilter: request.toolFilter })
  assert.equal(h.root.tools.get('qsar_idea', child), undefined)
  assert.equal(h.root.tools.get('qsar_request_decision', child), undefined)
  assert.equal(h.root.tools.get('ask_user_question', child), undefined)
  assert.ok(h.root.tools.get('qsar_memory_read', child))
  const childPrompt = renderPrompt(await h.root.systemPrompt.assemble({ scope: child, agent: child }))
  assert.ok(childPrompt.includes('You are EVALUATE.'))
  assert.equal(childPrompt.includes(MAIN_PERSONA), false)
  assert.ok(h.root.tools.get('qsar_idea', h.parent), 'child policy cannot remove ORCHESTRATOR tools')
  assert.ok(h.root.tools.get('ask_user_question', h.parent), 'ORCHESTRATOR retains the actual human question surface')
  const forbiddenAsk = await h.execute('ask_user_question', { agent: child, arguments: {} })
  assert.equal(forbiddenAsk.isError, true)
  const forbidden = await h.execute('qsar_idea', { agent: child })
  assert.equal(forbidden.isError, true)
  assert.equal(h.calls.length, 1)
})

test('evaluation validates exact run scope before spending a dispatch and reports missing evidence without scientific success', async t => {
  const h = await harness(t)
  const store = getResearchStore(), project = store.ensureProject(process.cwd())
  const active = store.setLoop(project.id, { enabled: true, owner_session_id: h.parent.id, max_dispatches: 10 })
  const end = new Date().toISOString()
  store.recordDispatch(project.id, { role: 'execute', status: 'completed', run_id: 'run-A', started_at: end, ended_at: end, loop_run_id: active.loop.run_id }, { session_id: h.parent.id })
  store.recordDispatch(project.id, { role: 'execute', status: 'completed', run_id: 'foreign-owner', started_at: end, ended_at: end, loop_run_id: active.loop.run_id }, { session_id: 'other-main' })
  for (const ids of [['missing'], ['foreign-owner'], ['run-A', 'run-A']]) {
    const result = await h.execute('qsar_evaluate', { arguments: { description: 'Evaluate only A', prompt: 'Read supplied predictions', evaluated_run_ids: ids } })
    assert.equal(result.isError, true)
    assert.equal(h.calls.length, 0)
    assert.equal(store.getProject(project.id).loop.dispatches_started, 0)
    assert.equal(store.listDispatches(project.id).length, 2)
  }
  const result = await h.execute('qsar_evaluate', { arguments: { description: 'Evaluate only A', prompt: 'Read supplied predictions', evaluated_run_ids: ['run-A'] } })
  assert.equal(result.isError, false, 'The transport completed, but the result explicitly distinguishes absent scientific evidence')
  assert.equal(h.calls.length, 1)
  assert.match(h.calls[0].prompt[1].text, /Runtime evaluation scope/)
  assert.match(h.calls[0].prompt[1].text, /run-A/)
  assert.match(result.content[0].text, /evidence outcome: missing_result/)
  const entry = store.listDispatches(project.id).at(-1)
  assert.deepEqual(entry.evaluated_run_ids, ['run-A'])
  assert.equal(entry.evaluation.outcome, 'missing_result')
  assert.equal(store.cycle(project.id).awaiting_count, 2)
  assert.equal(store.loopStatus(project.id).rounds_completed, 0)
})

test('all shared-workspace role calls are exclusive even when the role remit says read-only', async t => {
  const h = await harness(t)
  for (const name of ROLE_TOOL_NAMES) {
    assert.equal(h.root.tools.executionMode({
      name, callId: 'mode-check', agent: h.parent,
      arguments: { description: 'Independent proposal', prompt: 'Inspect the contract and propose bounded alternatives.' },
      signal: new AbortController().signal,
    }).kind, 'exclusive')
  }
})

test('ORCHESTRATOR supplementary dispatch validates measured scope before reservation and exposes audit tools without metric writes', async t => {
  const h = await harness(t)
  const store = getResearchStore()
  let project = store.ensureProject(process.cwd())
  project = store.updateProject(project.id, { metrics: [{ name: 'RMSE', direction: 'minimize' }], expect_revision: project.config_revision })
  const active = store.setLoop(project.id, { enabled: true, owner_session_id: h.parent.id, max_rounds: 5 })
  const started = new Date().toISOString()
  for (const run_id of ['A', 'B']) store.recordDispatch(project.id, { role: 'execute', status: 'completed', run_id, started_at: started, ended_at: started, loop_run_id: active.loop.run_id }, { session_id: h.parent.id })
  const scope = store.prepareEvaluation(project.id, ['A'], { session_id: h.parent.id, started_at: started })
  const event = store.appendEvent(project.id, { type: 'fixture', summary: 'Synthetic measured fixture' })
  const node = store.saveNode(project.id, { title: 'Synthetic measurement', body: 'Offline test only', source_event_ids: [event.id] })
  store.appendPerformance(project.id, { node_id: node.id, node_revision: node.revision, label: 'A', metric: 'RMSE', value: 1, direction: 'minimize', endpoint: 'fixture', evaluation: 'fixed-validation', expect_config_revision: project.config_revision, evaluated_run_ids: ['A'] }, { role: 'evaluate', session_id: 'prior-evaluator' })
  store.recordDispatch(project.id, { ...scope, role: 'evaluate', status: 'completed', run_id: 'prior-evaluator', started_at: started, ended_at: new Date().toISOString(), loop_run_id: active.loop.run_id }, { session_id: h.parent.id })
  for (const name of ['qsar_performance_record', 'qsar_regression_metrics']) h.parent.ctx.tools.register(defineTool({ name, description: 'Offline schema fixture', parameters: {}, output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }, execute: async () => 'fixture' }))
  const before = store.loopStatus(project.id)
  for (const ids of [[], ['B'], ['A', 'B']]) {
    const rejected = await h.execute('qsar_evaluate', { arguments: { description: 'Audit existing A only', prompt: 'Inspect the already measured artifact without duplicate scores.', evaluation_mode: 'supplementary', evaluated_run_ids: ids } })
    assert.equal(rejected.isError, true)
    assert.equal(h.calls.length, 0)
    assert.equal(store.loopStatus(project.id).dispatches_started, before.dispatches_started)
  }
  const result = await h.execute('qsar_evaluate', { arguments: { description: 'Audit existing A only', prompt: 'Inspect the already measured artifact without duplicate scores.', evaluation_mode: 'supplementary', evaluated_run_ids: ['A'] } })
  assert.equal(result.isError, false, JSON.stringify(result))
  assert.equal(result.value.evaluation.outcome, 'supplementary')
  assert.match(h.calls[0].prompt[1].text, /"evaluation_mode":"supplementary"/)
  assert.ok(h.calls[0].toolFilter.deny.includes('qsar_performance_record'))
  assert.ok(!h.calls[0].toolFilter.deny.includes('qsar_regression_metrics'))
  const after = store.loopStatus(project.id)
  assert.equal(after.rounds_completed, before.rounds_completed)
  assert.equal(after.rounds_without_improvement, before.rounds_without_improvement)
  assert.equal(after.dispatches_started, before.dispatches_started + 1)
  assert.equal(after.should_continue, true)
  assert.deepEqual(store.cycle(project.id).executions_awaiting_evaluation.map(item => item.run_id), ['B'])
})

test('ORCHESTRATOR OS commands are rejected before execution while reads and specialist commands remain available', async t => {
  const h = await harness(t)
  const executions = []
  for (const name of ['pwsh', 'bash', 'read', 'qsar_request_decision']) h.presetScope.ctx.tools.register(defineTool({
    name, description: name, parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async (_args, exec) => { executions.push([exec.agent.id, name]); return 'ran' },
  }))
  for (const name of ['pwsh', 'bash']) {
    const denied = await h.execute(name, { arguments: {} })
    assert.equal(denied.isError, true)
    assert.match(denied.content[0].text, /ORCHESTRATOR cannot execute.*qsar_execute/s)
  }
  assert.deepEqual(executions, [], 'The actual command executor never runs')
  assert.equal((await h.execute('read', { arguments: {} })).isError, false)
  assert.equal((await h.execute('qsar_request_decision', { arguments: {} })).isError, false)
  const child = { id: 'command-specialist', options: { subagentDepth: 1 }, session: { header: { delegationDepth: 1, origin: 'subagent' } } }
  child.ctx = createScope(h.pluginContext, child, { parent: h.presetKey }).ctx
  for (const name of ['pwsh', 'bash']) assert.equal((await h.execute(name, { agent: child, arguments: {} })).isError, false)
  assert.deepEqual(executions, [['test-main', 'read'], ['test-main', 'qsar_request_decision'], ['command-specialist', 'pwsh'], ['command-specialist', 'bash']])
})

test('guided ORCHESTRATOR rejects a direct question before execution and expert mode retains it', async t => {
  const h = await harness(t)
  const executions = []
  for (const name of ['ask_user_question', 'qsar_request_decision']) h.presetScope.ctx.tools.register(defineTool({
    name, description: name, parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async () => { executions.push(name); return 'ran' },
  }))
  const store = getResearchStore()
  let project = store.ensureProject(process.cwd())
  assert.equal((await h.execute('ask_user_question', { arguments: {} })).isError, false)
  project = store.updateProject(project.id, { research: { mode: 'guided' }, expect_revision: project.config_revision })
  const denied = await h.execute('ask_user_question', { arguments: {} })
  assert.equal(denied.isError, true)
  assert.match(denied.content[0].text, /qsar_request_decision.*Outbox/)
  assert.equal((await h.execute('qsar_request_decision', { arguments: {} })).isError, false)
  store.updateProject(project.id, { research: { mode: 'expert' }, metrics: [{ name: 'Fixture error', direction: 'minimize' }], expect_revision: project.config_revision })
  assert.equal((await h.execute('ask_user_question', { arguments: {} })).isError, false)
  assert.deepEqual(executions, ['ask_user_question', 'qsar_request_decision', 'ask_user_question'], 'The guided direct question never reaches its executor')
})

test('guided IDEA command filtering prevents execution while other roles and expert IDEA retain commands', async t => {
  const h = await harness(t)
  const executions = []
  for (const name of ['pwsh', 'bash', 'read']) h.presetScope.ctx.tools.register(defineTool({
    name, description: name, parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async (_args, exec) => { executions.push([exec.agent.id, name]); return 'ran' },
  }))
  const store = getResearchStore()
  let project = store.ensureProject(process.cwd())
  project = store.updateProject(project.id, { research: { mode: 'guided' }, expect_revision: project.config_revision })
  for (const role of ['idea', 'execute', 'evaluate']) {
    assert.equal((await h.execute(`qsar_${role}`)).isError, false)
    const request = h.calls.at(-1)
    const child = { id: `guided-${role}`, options: { subagentDepth: 1 }, session: { header: { delegationDepth: 1, origin: 'subagent' } } }
    child.ctx = createScope(h.pluginContext, child, { parent: h.parent }).ctx
    applyChildComposition(child.ctx, h.parent, { persona: request.persona, toolFilter: request.toolFilter })
    for (const name of ['pwsh', 'bash']) {
      assert.equal(h.root.tools.schemas(child).some(tool => tool.name === name), role !== 'idea')
      assert.equal((await h.execute(name, { agent: child, arguments: {} })).isError, role === 'idea', 'Even a fabricated call cannot reach an IDEA command executor')
    }
    assert.equal((await h.execute('read', { agent: child, arguments: {} })).isError, false)
  }
  store.updateProject(project.id, { research: { mode: 'expert' }, metrics: [{ name: 'Fixture error', direction: 'minimize' }], expect_revision: project.config_revision })
  assert.equal((await h.execute('qsar_idea')).isError, false)
  assert.equal(h.calls.at(-1).toolFilter.deny.some(name => ['pwsh', 'bash'].includes(name)), false)
  assert.equal(executions.some(([id, name]) => id === 'guided-idea' && ['pwsh', 'bash'].includes(name)), false)
})

test('persisted child depth cannot dispatch roles after resume', async t => {
  const h = await harness(t)
  h.parent.session.header.delegationDepth = 1
  const result = await h.execute()
  assert.equal(result.isError, true)
  assert.match(result.content[0].text, /Only ORCHESTRATOR/)
  assert.equal(h.calls.length, 0)
})

test('missing, forked, and incapable providers fail clearly before starting', async t => {
  for (const options of [{ noProvider: true }, { inheritsParentContext: true }, { capabilities: { persona: false } }]) {
    await t.test(JSON.stringify(options), async t => {
      const h = await harness(t, options)
      const result = await h.execute()
      assert.equal(result.isError, true)
      assert.equal(h.calls.length, 0)
      assert.match(result.content[0].text, /unavailable|fresh-context|lacks persona/)
    })
  }
})

test('provider failure retains diagnostics and partial output and always disposes the child', async t => {
  const h = await harness(t, { result: () => Promise.resolve({
    stopReason: 'max-tokens', diagnostic: 'output budget exhausted', output: [{ type: 'text', text: 'Unfinished assessment' }],
  }) })
  const result = await h.execute('qsar_evaluate')
  assert.equal(result.isError, true)
  assert.match(result.content[0].text, /max-tokens/)
  assert.match(result.content[0].text, /output budget exhausted/)
  assert.match(result.content[0].text, /Partial output \(not a completed result\)/)
  assert.match(result.content[0].text, /Unfinished assessment/)
  assert.equal(h.disposed(), 1)
})

test('runtime rejection and cleanup failure are both surfaced', async t => {
  const h = await harness(t, {
    result: () => Promise.reject(new Error('model transport failed')),
    disposalError: 'shutdown failed',
  })
  const result = await h.execute()
  assert.equal(result.isError, true)
  assert.match(result.content[0].text, /model transport failed/)
  assert.match(result.content[0].text, /shutdown failed/)
  assert.equal(h.disposed(), 1)
})

test('caller cancellation reaches the child and drains it before returning', async t => {
  const h = await harness(t, { result: request => new Promise(resolve => {
    request.signal.addEventListener('abort', () => resolve({ stopReason: 'aborted', output: [] }), { once: true })
  }) })
  const controller = new AbortController()
  const pending = h.execute('qsar_execute', { signal: controller.signal })
  await new Promise(resolve => setImmediate(resolve))
  controller.abort('human stopped the run')
  const result = await pending
  assert.equal(result.isError, true)
  assert.equal(h.calls[0].signal.aborted, true)
  assert.equal(h.disposed(), 1)
})

test('invalid assignments and already cancelled calls cannot start a child', async t => {
  const h = await harness(t)
  const empty = await h.execute('qsar_idea', { arguments: { description: ' ', prompt: '' } })
  assert.equal(empty.isError, true)
  const badSchema = await h.execute('qsar_idea', { arguments: { description: 'valid' } })
  assert.equal(badSchema.isError, true)
  const cancelled = await h.execute('qsar_idea', { signal: AbortSignal.abort() })
  assert.equal(cancelled.isError, true)
  assert.equal(h.calls.length, 0)
})

test('automatic dispatch budgets stop every role and stopping does not grant the old turn unlimited work', async t => {
  const h = await harness(t)
  const store = getResearchStore()
  const project = store.ensureProject(process.cwd())
  assert.equal((await h.execute('qsar_idea')).isError, false)
  const owner = h.calls[0].parent.id
  store.setLoop(project.id, { enabled: true, max_dispatches: 1, owner_session_id: owner })
  assert.equal((await h.execute('qsar_execute')).isError, false)
  const started = h.calls.length
  for (const name of ['qsar_idea', 'qsar_execute', 'qsar_evaluate', 'qsar_reproduce']) {
    const refused = await h.execute(name)
    assert.equal(refused.isError, true, name)
    assert.match(JSON.stringify(refused), /Automatic iteration has stopped/)
  }
  assert.equal(h.calls.length, started)
  store.setLoop(project.id, { enabled: false })
  assert.equal((await h.execute('qsar_idea')).isError, true, 'The old automatic turn cannot bypass Stop as ordinary unbounded work')
})
