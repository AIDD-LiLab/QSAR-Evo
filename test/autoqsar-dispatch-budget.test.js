import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { runAutoqsar } from './helpers/required-recorder.mjs'
import { getResearchStore } from '../src/autoqsar/research-store.js'
import { dispatchResearchRole } from '../src/autoqsar/role-runtime.js'
import { GUIDED_DELIVERY_EVALUATE_LIMIT, GUIDED_DISPATCH_LIMITS, executeLimitOverrides, registerGuidedDispatchBudget } from '../src/autoqsar/dispatch-budget.js'

// A small event facade exercises budgets against the real process-local role
// binding. The final test below also uses the official loop and tool scheduler.
async function fixture({ role = 'execute', guided = true, delivery, limits, deadlineFor, closingToolsFor, closingRequestsFor, now } = {}) {
  const listeners = new Map(), guards = new Set(), registry = new Map()
  const on = (name, handler) => { const set = listeners.get(name) ?? new Set(); set.add(handler); listeners.set(name, set); return () => set.delete(handler) }
  const root = { on, tools: { guard: handler => { guards.add(handler); return () => guards.delete(handler) } } }
  root.root = root
  registry.isOwnedBy = (id, parent) => registry.get(id)?.session.header.parentSession === parent.id
  const parent = { id: 'parent', options: {}, session: { header: {} }, ctx: { root, get: name => name === 'agents' ? registry : undefined } }
  registry.set(parent.id, parent)
  const agent = { id: 'child', options: {}, session: { header: { origin: 'subagent', parentSession: parent.id, delegationDepth: 1 } } }
  registry.set(agent.id, agent)
  const controller = registerGuidedDispatchBudget(root, { isGuided: () => guided, limits, deadlineFor, closingToolsFor, closingRequestsFor, now })
  await dispatchResearchRole(parent, role, async () => { for (const listener of listeners.get('agent/created') ?? []) listener({ agent }) }, { delivery })
  const waterfall = async (name, subject = agent, base = {}) => {
    const stack = [...listeners.get(name) ?? []]
    const call = index => index >= stack.length ? Promise.resolve(base) : stack[index]({ agent: subject }, () => call(index + 1))
    return call(0)
  }
  return {
    agent, parent, registry, controller,
    step: (subject = agent, kind = 'enter') => waterfall('agent/pre-step', subject, { kind, messages: [] }),
    request: (subject = agent) => waterfall('agent/request', subject, { provider: 'fixture', model: 'local' }),
    assembly: async (subject = agent) => {
      const stack = [...listeners.get('system-prompt/assemble') ?? []], base = { sections: [], tools: [{ name: 'fixture_tool' }] }
      const run = index => index >= stack.length ? Promise.resolve(base) : stack[index](base, { agent: subject, scope: subject }, () => run(index + 1))
      return run(0)
    },
    guard: exec => { for (const guard of guards) { const reason = guard(exec); if (reason) return reason } },
    result: (exec, result) => { for (const listener of listeners.get('tools/result') ?? []) listener(exec, result) },
  }
}
const call = (agent, command = 'python train.py', overrides = {}) => ({ agent, token: Symbol('call'), name: 'pwsh', arguments: { command, workdir: 'project' }, ...overrides })

test('every assisted role reserves its final request for text and blocks even evidence writes without increasing the ceiling', async () => {
  for (const role of ['idea', 'execute', 'evaluate', 'reproduce', 'curator']) {
    const f = await fixture({ role })
    const maximum = GUIDED_DISPATCH_LIMITS[role].requests
    assert.equal((await f.assembly()).tools.length, 1)
    for (let index = 0; index < maximum - 1; index++) await f.request()
    assert.deepEqual((await f.assembly()).tools, [])
    assert.match(JSON.stringify((await f.step()).messages), /final text-only handoff/)
    await f.request()
    for (const name of ['qsar_memory_save', 'qsar_performance_record', 'qsar_delivery_record', 'read', 'pwsh']) assert.match(f.guard(call(f.agent, '', { name })), /No further inspection.*tool calls/)
    assert.equal(f.controller.snapshot(f.agent).text_only, true)
    assert.equal(f.controller.snapshot(f.agent).requests, maximum)
    await assert.rejects(f.request(), /exhausted/)
    f.controller.dispose()
  }
  const expert = await fixture({ guided: false })
  for (let index = 0; index < 30; index++) await expert.request()
  assert.equal((await expert.assembly()).tools.length, 1)
  assert.equal(expert.guard(call(expert.agent)), undefined)
  expert.controller.dispose()
})

test('proposal closing has no persistence calls and retains both final requests inside the fourteen-request ceiling', async () => {
  const f = await fixture({ role: 'idea', closingToolsFor: () => 0 })
  for (let index = 0; index < 12; index++) await f.request()
  assert.deepEqual((await f.assembly()).tools, [])
  assert.match(JSON.stringify((await f.step()).messages), /proposal may be returned without a saved memory node/)
  assert.match(f.guard(call(f.agent, '', { name: 'qsar_memory_save' })), /final text-only handoff/)
  await f.request(); await f.request()
  assert.equal(f.controller.snapshot(f.agent).requests, 14)
  assert.equal(f.controller.snapshot(f.agent).closing_tools, 0)
  await assert.rejects(f.request(), /exhausted its 14/)
  f.controller.dispose()
})

test('IDEA has room for reads, one public model-card batch and a literature batch before its handoff, and among the other roles only EXECUTE changed', async () => {
  // Evidence: a live IDEA used its former six work requests on project reads and file greps, then reported no call budget left.
  assert.deepEqual({ ...GUIDED_DISPATCH_LIMITS.idea }, { requests: 14, tools: 30, handoffRequests: 2, repeatedCommandFailures: 2 })
  assert.deepEqual(Object.fromEntries(Object.entries(GUIDED_DISPATCH_LIMITS).filter(([role]) => role !== 'idea').map(([role, limit]) => [role, [limit.requests, limit.tools]])), { execute: [32, 64], evaluate: [24, 48], reproduce: [12, 24], curator: [8, 18] })
  const f = await fixture({ role: 'idea', closingToolsFor: () => 0 })
  for (let index = 0; index < 11; index++) { assert.equal((await f.step()).messages.length, 0); await f.request() }
  assert.equal((await f.assembly()).tools.length, 1, 'eleven requests still leave tool schemas')
  await f.request()
  assert.equal((await f.step()).messages.length, 1, 'the twelfth work request is the last before the handoff notice')
  assert.deepEqual((await f.assembly()).tools, [])
  f.controller.dispose()

  const burst = await fixture({ role: 'idea' })
  const results = Array.from({ length: 35 }, (_, index) => burst.guard(call(burst.agent, `read-${index}`)))
  assert.equal(results.filter(value => value === undefined).length, 30)
  assert.equal(burst.controller.snapshot(burst.agent).tools, 30)
  burst.controller.dispose()
})

test('EXECUTE has thirty work requests and sixty-four tool calls before its fixed two-request handoff, shared by the delivery EXECUTE', async () => {
  // Evidence: 14 of 19 live EXECUTE dispatches used 23 or 24 of the former 24 requests, two of them before any arm was fitted.
  assert.deepEqual({ ...GUIDED_DISPATCH_LIMITS.execute }, { requests: 32, tools: 64, handoffRequests: 2, repeatedCommandFailures: 2 })
  assert.deepEqual({ ...GUIDED_DELIVERY_EVALUATE_LIMIT }, { requests: 24, tools: 48, handoffRequests: 4, repeatedCommandFailures: 2 }, 'the delivery evaluator is unchanged')
  const f = await fixture({ role: 'execute' })
  for (let index = 0; index < 29; index++) { assert.equal((await f.step()).messages.length, 0); await f.request() }
  assert.equal((await f.assembly()).tools.length, 1)
  await f.request()
  assert.match(JSON.stringify((await f.step()).messages), /Runtime work limit for EXECUTE: the model-request allowance is nearly used/, 'the thirtieth work request is the last before the handoff notice')
  await f.request()
  assert.deepEqual((await f.assembly()).tools, [], 'the second-to-last request already carries no tool schemas')
  await f.request()
  await assert.rejects(f.request(), /exhausted its 32 model-request allowance/)
  f.controller.dispose()

  const burst = await fixture({ role: 'execute' })
  const results = Array.from({ length: 70 }, (_, index) => burst.guard(call(burst.agent, `step-${index}`)))
  assert.equal(results.filter(value => value === undefined).length, 64)
  assert.equal(burst.controller.snapshot(burst.agent).tools, 64)
  burst.controller.dispose()

  const delivery = { token: 'fixture-current-delivery', run_id: 'fixture-loop' }
  const final = await fixture({ role: 'execute', delivery })
  await final.request()
  assert.deepEqual(final.controller.snapshot(final.agent).limit, GUIDED_DISPATCH_LIMITS.execute)
  final.controller.dispose()
})

test('the live final-delivery evaluator keeps its fixed four-request handoff and delivery-only closing tools', async () => {
  const delivery = { token: 'fixture-current-delivery', run_id: 'fixture-loop' }
  const f = await fixture({ role: 'evaluate', delivery })
  for (let index = 0; index < 20; index++) {
    assert.equal((await f.step()).messages.length, 0)
    await f.request()
  }
  assert.deepEqual(f.controller.snapshot(f.agent).limit, GUIDED_DELIVERY_EVALUATE_LIMIT)
  assert.match(JSON.stringify((await f.step()).messages), /Delivery work limit/)
  assert.match(f.guard(call(f.agent)), /Stop inspection, commands and edits/)
  const metadata = name => call(f.agent, '', { name, arguments: {} })
  assert.equal(f.guard(metadata('qsar_memory_save')), undefined)
  assert.equal(f.guard(metadata('qsar_delivery_record')), undefined)
  assert.match(f.guard(metadata('qsar_performance_record')), /Never register development metrics/)
  for (let index = 0; index < 4; index++) await f.request()
  await assert.rejects(f.request(), /exhausted its 24 model-request allowance/)
  f.controller.dispose()

  const burst = await fixture({ role: 'evaluate', delivery })
  const results = Array.from({ length: 55 }, (_, index) => burst.guard(call(burst.agent, `audit-${index}`)))
  assert.equal(results.filter(value => value === undefined).length, 48)
  assert.equal(burst.controller.snapshot(burst.agent).tools, 48)
  burst.controller.dispose()

  for (const options of [{ role: 'evaluate' }, { role: 'execute', delivery }]) {
    const ordinary = await fixture(options)
    ordinary.agent.session.header.delivery = delivery // Persisted/copied metadata cannot widen a capability.
    await ordinary.request()
    assert.deepEqual(ordinary.controller.snapshot(ordinary.agent).limit, GUIDED_DISPATCH_LIMITS[options.role])
    ordinary.controller.dispose()
  }
  const timed = await fixture({ role: 'evaluate', delivery, deadlineFor: () => 0 })
  assert.match(timed.guard(call(timed.agent)), /reserved work time is over/)
  assert.equal(timed.controller.snapshot(timed.agent).tools, 0, 'A larger audit allowance never extends the run deadline')
  timed.controller.dispose()
})

test('five configured evaluation metrics can close sequentially after the work allowance, with a final response reserved', async () => {
  const f = await fixture({ role: 'evaluate', closingToolsFor: () => 2 + 2 * 5, closingRequestsFor: () => 5 + 3 })
  for (let index = 0; index < 16; index++) {
    assert.equal((await f.step()).messages.length, 0)
    await f.request()
    assert.equal(f.guard(call(f.agent, `audit-${index}`)), undefined)
  }
  assert.deepEqual(f.controller.snapshot(f.agent).limit, { ...GUIDED_DISPATCH_LIMITS.evaluate, handoffRequests: 8 })
  assert.match(JSON.stringify((await f.step()).messages), /8 model requests left/)
  for (const name of ['read', 'write', 'qsar_run_python', 'pwsh']) {
    assert.match(f.guard(call(f.agent, '', { name, arguments: {} })), /Only evidence-closing tools remain/)
  }
  for (const name of ['qsar_memory_save', 'qsar_memory_save', ...Array(5).fill('qsar_performance_record')]) {
    await f.step()
    await f.request()
    assert.equal(f.guard(call(f.agent, '', { name, arguments: {} })), undefined, 'Each dependent save/metric write has its own model request')
  }
  await f.step()
  await f.request() // Final answer after the five persisted metrics.
  assert.equal(f.controller.snapshot(f.agent).requests, 24)
  assert.equal(f.controller.snapshot(f.agent).closing_tools, 7)
  assert.match(f.guard(call(f.agent, 'resume inspection')), /No further inspection/)
  await assert.rejects(f.request(), /exhausted its 24 model-request allowance/)
  f.controller.dispose()
})

test('large metric counts never enlarge the fixed request ceiling and copied evaluator metadata cannot widen other roles', async () => {
  const large = await fixture({ role: 'evaluate', closingToolsFor: () => 62, closingRequestsFor: () => 63 })
  for (let index = 0; index < 8; index++) {
    assert.equal((await large.step()).messages.length, 0)
    await large.request()
  }
  assert.match(JSON.stringify((await large.step()).messages), /16 model requests left/)
  assert.equal(large.controller.snapshot(large.agent).limit.requests, 24)
  assert.equal(large.controller.snapshot(large.agent).limit.handoffRequests, 16)
  for (let index = 8; index < 24; index++) await large.request()
  await assert.rejects(large.request(), /exhausted its 24 model-request allowance/)
  large.controller.dispose()
  await assert.rejects(fixture({ role: 'evaluate', closingRequestsFor: () => 64 }).then(value => value.step()), /between 1 and 63/)
  for (const role of ['execute', 'idea', 'curator', 'reproduce']) {
    const other = await fixture({ role, deadlineFor: () => 0, closingToolsFor: () => 12, closingRequestsFor: () => 63 })
    other.agent.session.header.researchRole = 'evaluate'
    other.agent.session.header.delivery = { token: 'forged' }
    await other.step()
    assert.deepEqual(other.controller.snapshot(other.agent).limit, GUIDED_DISPATCH_LIMITS[role])
    for (const name of ['qsar_performance_record', 'qsar_delivery_record', 'qsar_run_python']) {
      assert.match(other.guard(call(other.agent, '', { name, arguments: {} })), /Only evidence-closing tools remain/)
    }
    const copied = { ...other.agent }
    await other.request(copied)
    assert.equal(other.controller.snapshot(copied), null, 'A copied agent never obtains the live EVALUATE budget capability')
    other.controller.dispose()
  }
})

test('guided dispatch ceilings reserve final requests, count retries and never trust copied or disposed identities', async () => {
  const f = await fixture({ limits: { execute: { requests: 5, tools: 20 } } })
  for (let index = 0; index < 3; index++) {
    assert.equal((await f.step()).messages.length, 0)
    await f.request()
    const exec = call(f.agent, `command-${index}`)
    assert.equal(f.guard(exec), undefined, 'The final work request may still use its tool')
    f.result(exec, { isError: false, value: { exitCode: 0 } })
  }
  const handoff = await f.step()
  assert.match(JSON.stringify(handoff.messages), /Return a concise handoff now/)
  assert.match(f.guard(call(f.agent)), /No further inspection, execution/)
  await f.request()
  await f.request() // A retry need not pass pre-step again.
  await assert.rejects(f.request(), /exhausted its 5 model-request allowance/)
  assert.equal(f.controller.snapshot(f.agent).requests, 5)
  const copied = { ...f.agent }
  for (let index = 0; index < 7; index++) await f.request(copied)
  assert.equal(f.controller.snapshot(copied), null)
  f.registry.delete(f.agent.id)
  assert.equal(f.guard(call(f.agent)), undefined, 'A disposed role has no usable runtime identity; unrelated agents are untouched')
  f.controller.dispose()
})

test('tool reservations are synchronous, reject a burst and stop repeated failed commands without reading error text', async () => {
  const f = await fixture({ limits: { execute: { tools: 3 } } })
  const first = call(f.agent), duplicate = call(f.agent)
  assert.equal(f.guard(first), undefined)
  assert.match(f.guard(duplicate), /already running/)
  f.result(first, { isError: false, value: { exitCode: 1 } })
  const second = call(f.agent, 'python train.py', { arguments: { command: 'python train.py', workdir: 'project', timeoutMs: 9000 } })
  assert.equal(f.guard(second), undefined, 'One retry of a failed command is allowed')
  f.result(second, { isError: false, value: { exitCode: 1 } })
  assert.match(f.guard(call(f.agent)), /same command has already failed repeatedly/)
  assert.equal(f.controller.snapshot(f.agent).tools, 2)
  f.controller.dispose()
  const burst = await fixture({ limits: { execute: { tools: 3 } } })
  const results = Array.from({ length: 20 }, (_, index) => burst.guard(call(burst.agent, `command-${index}`)))
  assert.equal(results.filter(value => value === undefined).length, 3)
  assert.equal(burst.controller.snapshot(burst.agent).tools, 3)
  burst.controller.dispose()
})

test('successful reruns reset failure count, soft deadlines block tools, rejected steps and expert mode are untouched', async () => {
  let clock = 0
  const f = await fixture({ deadlineFor: () => 100, now: () => clock })
  assert.equal((await f.step(f.agent, 'reject')).kind, 'reject')
  assert.equal(f.controller.snapshot(f.agent), null, 'A rejected step does not initialize or consume the budget')
  for (const exitCode of [1, 0, 1]) {
    const exec = call(f.agent)
    assert.equal(f.guard(exec), undefined)
    f.result(exec, { isError: false, value: { exitCode } })
  }
  clock = 100
  assert.match(f.guard(call(f.agent, 'another command')), /reserved work time is over/)
  assert.match(JSON.stringify((await f.step()).messages), /existing artifact paths/)
  f.controller.dispose()
  const expert = await fixture({ guided: false, deadlineFor: () => 0 })
  for (let index = 0; index < 30; index++) { await expert.request(); assert.equal(expert.guard(call(expert.agent, `x-${index}`)), undefined) }
  assert.equal(expert.controller.snapshot(expert.agent), null)
  expert.controller.dispose()
})

test('closing permits bounded evidence persistence only, while computation, new reads and unqualified scores stay blocked', async () => {
  const f = await fixture({ role: 'evaluate', deadlineFor: () => 0, closingToolsFor: () => 6 })
  await f.step()
  for (const name of ['pwsh', 'bash', 'qsar_run_python', 'run_code', 'read', 'write', 'qsar_memory_search', 'qsar_project_read']) {
    assert.match(f.guard(call(f.agent, '', { name, arguments: {} })), /Only evidence-closing tools remain/)
  }
  const metadata = name => call(f.agent, '', { name, arguments: {} })
  assert.equal(f.guard(metadata('qsar_memory_save')), undefined)
  assert.equal(f.guard(metadata('qsar_memory_save')), undefined)
  assert.match(f.guard(metadata('qsar_memory_save')), /at most two closing saves/)
  const batch = Array.from({ length: 12 }, () => f.guard(metadata('qsar_performance_record')))
  assert.equal(batch.filter(result => result === undefined).length, 4)
  assert.equal(f.controller.snapshot(f.agent).closing_tools, 6)
  assert.equal(f.controller.snapshot(f.agent).tools, 0)
  assert.equal(f.controller.snapshot(f.agent).total_tools, 6)
  f.controller.dispose()
  const execute = await fixture({ deadlineFor: () => 0 })
  assert.match(execute.guard(call(execute.agent, '', { name: 'qsar_performance_record', arguments: {} })), /Only evidence-closing tools remain: qsar_memory_save \(/)
  assert.equal(execute.guard(call(execute.agent, '', { name: 'qsar_memory_save', arguments: {} })), undefined)
  execute.controller.dispose()
  await assert.rejects(fixture({ closingToolsFor: () => 63 }).then(value => value.step()), /between 0 and 62/)
})

test('component closing returns existing evidence without advertising or granting unavailable persistence tools', async () => {
  const f = await fixture({ role: 'evaluate', deadlineFor: () => 0, closingToolsFor: () => 0 })
  const notice = JSON.stringify((await f.step()).messages)
  assert.match(notice, /No tool calls remain/)
  assert.match(notice, /using only existing evidence/)
  assert.doesNotMatch(notice, /qsar_memory_save|qsar_performance_record|Only evidence-closing tools remain/)
  for (const name of ['qsar_memory_save', 'qsar_performance_record', 'qsar_component_evaluate', 'qsar_component_status', 'pwsh']) {
    assert.match(f.guard(call(f.agent, '', { name, arguments: {} })), /No tool calls remain/)
  }
  assert.equal(f.controller.snapshot(f.agent).closing_tools, 0)
  assert.equal(f.controller.snapshot(f.agent).total_tools, 0)
  await f.request()
  assert.equal(f.controller.snapshot(f.agent).requests, 1, 'The final answer retains its existing request allowance')
  f.controller.dispose()
})

test('official spawned children can hand off, stubborn children fail at the ceiling, and one-step tool bursts cannot bypass it', { timeout: 60_000 }, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-dispatch-budget-'))
  const home = path.join(directory, 'home'), workspace = path.join(directory, 'workspace')
  fs.mkdirSync(workspace)
  const envNames = ['DSH_HOME', 'AUTOQSAR_HOME', 'AUTOQSAR_DESKTOP_PLUGIN', 'AUTOQSAR_CAPTURE_PLUGIN', 'DSH_TELEMETRY_DISABLED']
  const savedEnv = new Map(envNames.map(key => [key, process.env[key]]))
  const savedFetch = globalThis.fetch
  globalThis.fetch = async () => { throw new Error('Network forbidden in the local dispatch budget fixture.') }
  let runtime, handle, budget
  t.after(async () => {
    try { budget?.dispose(); await handle?.dispose(); await runtime?.shutdown.shutdown(0) } finally {
      globalThis.fetch = savedFetch
      for (const [key, value] of savedEnv) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
      fs.rmSync(directory, { recursive: true, force: true })
    }
  })
  const store = getResearchStore({ home })
  const project = store.createProject({ workspace, name: 'Local request budget fixture', metrics: [{ name: 'RMSE', direction: 'minimize' }, { name: 'MAE', direction: 'minimize' }], research: { mode: 'guided' } })
  fs.writeFileSync(path.join(workspace, 'fixture-metrics.json'), JSON.stringify({ synthetic: true, purpose: 'Persistence control-flow fixture only', RMSE: 2.5, MAE: 2 }))
  runtime = await runAutoqsar({ home })
  const { ctx } = runtime
  const limits = Object.fromEntries(Object.keys(GUIDED_DISPATCH_LIMITS).map(role => [role, { requests: 5, tools: 3 }]))
  budget = registerGuidedDispatchBudget(ctx, { isGuided: () => true, limits, closingToolsFor: () => 6 })
  const requests = new Map(), children = [], toolBodies = new Map()
  await ctx.plugin({ inject: ['tools'], apply(pluginCtx) {
    pluginCtx.tools.register(defineTool({ name: 'dispatch_budget_probe', description: 'Local counting fixture', parameters: {}, output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }, isConcurrencySafe: () => true, async execute(_args, exec) { toolBodies.set(exec.agent.id, (toolBodies.get(exec.agent.id) ?? 0) + 1); await new Promise(resolve => setTimeout(resolve, 1)); return 'Observed fixture output.' } }))
  } })
  let mainStep = 0
  const persistenceChildren = new Set()
  class Fixture extends LlmAdapter {
    async *stream(options) {
      const agent = ctx.agents.get(options.sessionId)
      const child = agent?.session.header.origin === 'subagent'
      let blocks
      if (options.purpose) blocks = [{ type: 'text', text: 'Fixture' }]
      else if (!child) {
        const role = ['idea', 'execute', 'evaluate', 'evaluate'][mainStep++]
        blocks = role ? [{ type: 'tool-call', id: `main-${mainStep}`, name: `qsar_${role}`, arguments: JSON.stringify({ description: role, prompt: `Local control-flow fixture; no scientific experiment.${mainStep === 4 ? ' PERSIST_FIXTURE' : ''}` }) }] : [{ type: 'text', text: 'Finished checking the control flow.' }]
      } else {
        const count = (requests.get(agent.id) ?? 0) + 1
        requests.set(agent.id, count)
        if (count === 1) children.push(agent)
        if (JSON.stringify(options.messages).includes('PERSIST_FIXTURE')) persistenceChildren.add(agent.id)
        const role = budget.snapshot(agent).role
        const handoff = JSON.stringify(options.messages).includes('Return a concise handoff now')
        if (persistenceChildren.has(agent.id) && (count === 2 || count === 3)) blocks = [{ type: 'tool-call', id: `${agent.id}-save-${count}`, name: 'qsar_memory_save', arguments: JSON.stringify({ title: 'Synthetic persistence fixture', body: 'Local pipeline fixture only, not scientific evidence.', ...(count === 2 ? { parent_id: 'node_missing_parent_fixture' } : {}), evidence: [{ type: 'file', path: 'fixture-metrics.json' }] }) }]
        else if (persistenceChildren.has(agent.id) && count === 4) {
          const node = store.listNodes(project.id).find(item => item.provenance.session_id === agent.id)
          blocks = project.metrics.map((metric, index) => ({ type: 'tool-call', id: `${agent.id}-metric-${index}`, name: 'qsar_performance_record', arguments: JSON.stringify({ node_id: node.id, node_revision: node.revision, expect_config_revision: project.config_revision, label: 'Synthetic plumbing fixture', metric: metric.name, direction: metric.direction, endpoint: 'synthetic fixture', evaluation: 'local fixture only', value: index === 0 ? 2.5 : 2 }) }))
        }
        else if (handoff && role !== 'execute') blocks = [{ type: 'text', text: 'Fixture handoff only. No scientific validation claim.' }]
        else blocks = Array.from({ length: role === 'evaluate' && count === 1 && !persistenceChildren.has(agent.id) ? 12 : 1 }, (_, index) => ({ type: 'tool-call', id: `${agent.id}-${count}-${index}`, name: 'dispatch_budget_probe', arguments: '{}' }))
      }
      for (const [index, block] of blocks.entries()) { yield { type: 'block-start', index, blockType: block.type }; yield { type: 'block-end', index, block } }
      yield { type: 'finish', reason: { kind: blocks.some(block => block.type === 'tool-call') ? 'tool-calls' : 'stop' } }
    }
  }
  const provider = 'dispatch-budget-fixture'
  await ctx.plugin({ inject: ['llm'], apply(pluginCtx) { pluginCtx.llm.registerAdapter([provider], new Fixture()) } })
  handle = await ctx.agents.create({ sessionId: 'budget-main', meta: { cwd: workspace, agentPreset: 'autoqsar-evo' }, agentOptions: { provider, model: 'local', maxTokens: 256 }, setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'autoqsar-evo').then(() => undefined) })
  handle.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Run the local dispatch budget fixture.' }] }))
  await handle.agent.whenIdle()
  const dispatches = store.listDispatches(project.id)
  assert.deepEqual(dispatches.map(item => [item.role, item.status]), [['idea', 'completed'], ['execute', 'failed'], ['evaluate', 'completed'], ['evaluate', 'completed']])
  assert.match(dispatches[1].error, /did not complete \(error\)/)
  assert.equal(budget.snapshot(children[1]).exhausted, true)
  assert.match(JSON.stringify(children[1].session.events.findLast(event => event.type === 'turn/end')), /exhausted its 5 model-request allowance/)
  assert.deepEqual(children.map(agent => requests.get(agent.id)), [4, 5, 2, 5], 'The final EVALUATE uses its exact last four requests for a rejected save, corrected save, metric batch and final response')
  assert.deepEqual(children.map(agent => toolBodies.get(agent.id)), [3, 3, 3, 1])
  assert.equal(budget.snapshot(children[3]).closing_tools, 4, 'A failed save, corrected save and two metric writes remain within the closing allowance')
  assert.equal(store.listNodes(project.id).filter(node => node.provenance.session_id === children[3].id).length, 1, 'The invalid parent save is rejected rather than materialized as a false node')
  const savedResults = children[3].session.events.filter(event => event.type === 'tool/result').flatMap(event => event.data.message?.content ?? [])
  assert.equal(savedResults.find(block => block.toolCallId === `${children[3].id}-save-2`)?.isError, true, 'The original parent-link error really occurs through the native tool boundary')
  assert.equal(savedResults.find(block => block.toolCallId === `${children[3].id}-save-3`)?.isError, false, 'The one bounded correction succeeds')
  const points = store.listPerformance(project.id)
  assert.equal(points.length, 2)
  assert.ok(points.every(point => point.provenance.session_id === children[3].id), 'No score is manufactured for a handoff without evidence')
  assert.deepEqual(points.map(point => [point.metric, point.value]), [['RMSE', 2.5], ['MAE', 2]])
})

test('native guided evaluation saves a node and five sequential metrics after sixteen work requests, then returns on request twenty-four', { timeout: 60_000 }, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-sequential-evaluation-'))
  const home = path.join(directory, 'home'), workspace = path.join(directory, 'workspace')
  fs.mkdirSync(workspace)
  const envNames = ['DSH_HOME', 'AUTOQSAR_HOME', 'AUTOQSAR_DESKTOP_PLUGIN', 'AUTOQSAR_CAPTURE_PLUGIN', 'DSH_TELEMETRY_DISABLED']
  const savedEnv = new Map(envNames.map(key => [key, process.env[key]]))
  const savedFetch = globalThis.fetch
  globalThis.fetch = async () => { throw new Error('Network forbidden in the sequential closing fixture.') }
  let runtime, handle
  t.after(async () => {
    try { await handle?.dispose(); await runtime?.shutdown.shutdown(0) } finally {
      globalThis.fetch = savedFetch
      for (const [key, value] of savedEnv) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
      fs.rmSync(directory, { recursive: true, force: true })
    }
  })
  const store = getResearchStore({ home })
  const metrics = ['MAE', 'RAE', 'RMSE', 'R2', 'Spearman'].map(name => ({ name, direction: ['R2', 'Spearman'].includes(name) ? 'maximize' : 'minimize' }))
  const values = [0.7, 0.8, 0.9, 0.3, 0.6]
  const project = store.createProject({ workspace, name: 'Sequential closing fixture', metrics, research: { mode: 'guided' } })
  fs.writeFileSync(path.join(workspace, 'fixture-metrics.json'), JSON.stringify({ synthetic: true, purpose: 'Control-flow fixture only', values }))
  runtime = await runAutoqsar({ home })
  const { ctx } = runtime
  let child, childRequests = 0, mainRequests = 0, probeCalls = 0
  const notices = []
  await ctx.plugin({ inject: ['tools'], apply(pluginCtx) {
    pluginCtx.tools.register(defineTool({ name: 'sequential_budget_probe', description: 'Offline request-count fixture', parameters: {}, output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }, isConcurrencySafe: () => true, async execute() { probeCalls++; return 'Synthetic evaluation fixture; no scientific conclusion.' } }))
  } })
  class Fixture extends LlmAdapter {
    async *stream(options) {
      const agent = ctx.agents.get(options.sessionId)
      let blocks
      if (options.purpose) blocks = [{ type: 'text', text: 'Fixture' }]
      else if (agent?.session.header.origin !== 'subagent') {
        blocks = mainRequests++ === 0 ? [{ type: 'tool-call', id: 'main-evaluate', name: 'qsar_evaluate', arguments: JSON.stringify({ description: 'Sequential metric closing fixture', prompt: 'Offline control-flow fixture. All five metric values are synthetic; do not claim scientific validation.' }) }] : [{ type: 'text', text: 'Finished the offline fixture.' }]
      } else {
        child = agent
        const count = ++childRequests
        notices.push(JSON.stringify(options.messages).includes('Return a concise handoff now'))
        if (count <= 16) blocks = [{ type: 'tool-call', id: `probe-${count}`, name: 'sequential_budget_probe', arguments: '{}' }]
        else if (count <= 18) blocks = [{ type: 'tool-call', id: `save-${count}`, name: 'qsar_memory_save', arguments: JSON.stringify({ title: 'Synthetic sequential closure', body: 'Offline persistence fixture only, not a measured experiment.', ...(count === 17 ? { parent_id: 'missing-parent-fixture' } : {}), evidence: [{ type: 'file', path: 'fixture-metrics.json' }] }) }]
        else if (count <= 23) {
          const index = count - 19
          const node = store.listNodes(project.id).find(item => item.provenance.session_id === agent.id)
          assert.ok(node, 'The persisted node must exist before any dependent metric request')
          blocks = [{ type: 'tool-call', id: `metric-${index}`, name: 'qsar_performance_record', arguments: JSON.stringify({ node_id: node.id, node_revision: node.revision, expect_config_revision: project.config_revision, label: 'Synthetic sequential fixture', metric: project.metrics[index].name, direction: project.metrics[index].direction, endpoint: 'synthetic fixture', evaluation: 'offline control flow only', value: values[index] }) }]
        } else blocks = [{ type: 'text', text: 'Fixture complete: the research node and five synthetic metric records were persisted sequentially.' }]
      }
      for (const [index, block] of blocks.entries()) { yield { type: 'block-start', index, blockType: block.type }; yield { type: 'block-end', index, block } }
      yield { type: 'finish', reason: { kind: blocks.some(block => block.type === 'tool-call') ? 'tool-calls' : 'stop' } }
    }
  }
  const provider = 'sequential-closing-fixture'
  await ctx.plugin({ inject: ['llm'], apply(pluginCtx) { pluginCtx.llm.registerAdapter([provider], new Fixture()) } })
  handle = await ctx.agents.create({ sessionId: 'sequential-closing-main', meta: { cwd: workspace, agentPreset: 'autoqsar-evo' }, agentOptions: { provider, model: 'local', maxTokens: 256 }, setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'autoqsar-evo').then(() => undefined) })
  handle.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Run the local sequential metric fixture.' }] }))
  await handle.agent.whenIdle()
  assert.equal(childRequests, 24)
  assert.equal(probeCalls, 16)
  assert.deepEqual(notices, [...Array(16).fill(false), ...Array(8).fill(true)])
  assert.deepEqual(store.listDispatches(project.id).map(item => [item.role, item.status]), [['evaluate', 'completed']])
  const results = child.session.events.filter(event => event.type === 'tool/result').flatMap(event => event.data.message?.content ?? [])
  assert.equal(results.find(block => block.toolCallId === 'save-17')?.isError, true)
  assert.equal(results.find(block => block.toolCallId === 'save-18')?.isError, false)
  assert.equal(store.listNodes(project.id).filter(node => node.provenance.session_id === child.id).length, 1)
  assert.deepEqual(store.listPerformance(project.id).map(point => [point.metric, point.value]), metrics.map((metric, index) => [metric.name, values[index]]))
})

test('an operator can enlarge only EXECUTE\'s allowance, within bounds, and the shipped defaults stay as they are', async () => {
  assert.deepEqual(executeLimitOverrides({}), {})
  assert.deepEqual(executeLimitOverrides({ AUTOQSAR_EXECUTE_REQUESTS: '96', AUTOQSAR_EXECUTE_TOOLS: '192' }), { requests: 96, tools: 192 })
  assert.deepEqual(executeLimitOverrides({ AUTOQSAR_EXECUTE_REQUESTS: ' 64 ' }), { requests: 64 })
  assert.deepEqual(executeLimitOverrides({ AUTOQSAR_EXECUTE_TOOLS: '1024' }), { tools: 1024 })
  for (const bad of [undefined, '', '7', '513', 'abc', '-1', '1e2', '96.5', '12345']) assert.deepEqual(executeLimitOverrides({ AUTOQSAR_EXECUTE_REQUESTS: bad }), {}, `requests ${bad}`)
  for (const bad of [undefined, '7', '1025', 'x']) assert.deepEqual(executeLimitOverrides({ AUTOQSAR_EXECUTE_TOOLS: bad }), {}, `tools ${bad}`)
  assert.deepEqual([GUIDED_DISPATCH_LIMITS.execute.requests, GUIDED_DISPATCH_LIMITS.execute.tools], [32, 64], 'the exported defaults never change')
  const saved = [process.env.AUTOQSAR_EXECUTE_REQUESTS, process.env.AUTOQSAR_EXECUTE_TOOLS]
  process.env.AUTOQSAR_EXECUTE_REQUESTS = '60'; process.env.AUTOQSAR_EXECUTE_TOOLS = '120'
  try {
    const execute = await fixture({ role: 'execute' })
    for (let index = 0; index < 59; index++) await execute.request()
    assert.deepEqual((await execute.assembly()).tools, [], 'the final text-only handoff still comes at the end of the enlarged allowance')
    await execute.request()
    await assert.rejects(execute.request(), /exhausted its 60 model-request allowance/)
    execute.controller.dispose()
    // Other roles keep their own limits, and limits passed in explicitly are used exactly as given.
    const evaluate = await fixture({ role: 'evaluate' })
    for (let index = 0; index < GUIDED_DISPATCH_LIMITS.evaluate.requests; index++) await evaluate.request()
    await assert.rejects(evaluate.request(), /exhausted its 24 model-request allowance/)
    evaluate.controller.dispose()
    const given = await fixture({ role: 'execute', limits: { execute: { requests: 10, tools: 20 } } })
    for (let index = 0; index < 10; index++) await given.request()
    await assert.rejects(given.request(), /exhausted its 10 model-request allowance/)
    given.controller.dispose()
  } finally {
    for (const [name, value] of [['AUTOQSAR_EXECUTE_REQUESTS', saved[0]], ['AUTOQSAR_EXECUTE_TOOLS', saved[1]]]) { if (value === undefined) delete process.env[name]; else process.env[name] = value }
  }
  const restored = await fixture({ role: 'execute' })
  for (let index = 0; index < 32; index++) await restored.request()
  await assert.rejects(restored.request(), /exhausted its 32 model-request allowance/)
  restored.controller.dispose()
})
