import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import { serviceForAgent } from '@deepseek-ai/dsh-agent-presets'
import { renderPrompt } from '@deepseek-ai/dsh-system-prompt'
import { runAutoqsar } from './helpers/required-recorder.mjs'
import { getResearchStore } from '../src/autoqsar/research-store.js'

// Mount the shipped application and assemble its real prompts and tool catalog.
// No model reply, approval, research dispatch or training is needed for this check.
test('shipped Plan policy preserves guided Outbox routing and gives ORCHESTRATOR an honest exit fallback', { timeout: 45_000 }, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-plan-policy-'))
  const home = path.join(directory, 'home')
  const envKeys = ['DSH_HOME', 'AUTOQSAR_HOME', 'AUTOQSAR_DESKTOP_PLUGIN', 'AUTOQSAR_CAPTURE_PLUGIN', 'DSH_TELEMETRY_DISABLED']
  const savedEnv = new Map(envKeys.map(key => [key, process.env[key]]))
  const originalFetch = globalThis.fetch
  let networkCalls = 0, modelCalls = 0, runtime
  const handles = []
  globalThis.fetch = async () => { networkCalls++; throw new Error('Network forbidden in the isolated Plan-policy fixture.') }
  t.after(async () => {
    try {
      for (const handle of handles.reverse()) await handle.dispose()
      await runtime?.shutdown.shutdown(0)
    } finally {
      globalThis.fetch = originalFetch
      for (const [key, value] of savedEnv) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      fs.rmSync(directory, { recursive: true, force: true })
    }
  })
  const store = getResearchStore({ home })
  const projects = new Map(['guided', 'expert'].map(mode => {
    const workspace = path.join(directory, mode)
    fs.mkdirSync(workspace)
    // Guided projects may start without metrics; expert projects need a metric contract.
    return [mode, store.createProject({ name: `${mode} Plan fixture`, workspace, metrics: mode === 'expert' ? [{ name: 'error', direction: 'minimize' }] : [], research: { mode } })]
  }))
  runtime = await runAutoqsar({ home })
  const { ctx } = runtime
  const provider = 'plan-policy-no-inference'
  class NoInference extends LlmAdapter {
    async *stream() { modelCalls++; throw new Error('No model request is authorized by the Plan-policy fixture.') }
  }
  await ctx.plugin({ inject: ['llm'], apply(context) { context.llm.registerAdapter([provider], new NoInference()) } })

  const agents = new Map()
  for (const [mode, project] of projects) {
    const handle = await ctx.agents.create({
      sessionId: `plan-policy-${mode}`,
      meta: { cwd: project.workspace, agentPreset: 'autoqsar-evo' },
      agentOptions: { provider, model: 'no-inference', maxTokens: 128 },
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'autoqsar-evo').then(() => undefined),
    })
    handles.push(handle)
    agents.set(mode, handle.agent)
  }
  const assemble = agent => ctx.systemPrompt.assemble({ scope: agent, agent })
  const planSection = assembly => assembly.sections.find(section => section.name === 'plan:policy')
  const guided = agents.get('guided'), expert = agents.get('expert')
  const guidedPlan = serviceForAgent(ctx, guided, 'planMode')
  const expertPlan = serviceForAgent(ctx, expert, 'planMode')
  assert.ok(guidedPlan && expertPlan, 'The shipped isolated planning service is mounted for both actual agents')
  assert.equal(guidedPlan.get(guided).active, false)
  assert.equal(expertPlan.get(expert).active, false)
  assert.equal(planSection(await assemble(guided))?.text ?? '', '')

  assert.equal(guidedPlan.set(guided, true), 'committed')
  assert.equal(guidedPlan.get(guided).active, true)
  assert.equal(expertPlan.get(expert).active, false, 'Sharing the preset cannot turn Plan mode on in a different conversation')
  const guidedAssembly = await assemble(guided)
  const policy = planSection(guidedAssembly)?.text
  assert.ok(policy, 'The plan:policy section is injected only after the real service enters Plan mode')
  assert.ok(renderPrompt(guidedAssembly).includes(policy), 'The injected section survives the actual system-prompt renderer')
  assert.match(policy, /Preserve the actual scientific answers and existing authorizations within their scope/)
  assert.match(policy, /Research questions sent through the authorized Outbox path are the only planning metadata-write exception/)
  assert.match(policy, /ORCHESTRATOR uses qsar_request_decision/)
  assert.match(policy, /Specialists return such questions to ORCHESTRATOR; they cannot ask the user directly/)
  assert.match(policy, /Do not edit or write files, change configuration, run training or code generation/)
  const guidedTools = new Set(guidedAssembly.tools.map(tool => tool.name))
  assert.ok(guidedTools.has('qsar_request_decision'), 'Guided ORCHESTRATOR can use the Outbox route required by the active Plan policy')
  assert.equal(guidedTools.has('ask_user_question'), false, 'Plan mode does not bypass the guided question boundary')
  assert.ok(guidedTools.has('exit_plan_mode'), 'Guided ORCHESTRATOR retains the actual plan-review tool')

  assert.equal(expertPlan.set(expert, true), 'committed')
  const expertAssembly = await assemble(expert)
  assert.equal(planSection(expertAssembly)?.text, policy, 'The same shipped policy is active for expert ORCHESTRATOR')
  const expertTools = new Set(expertAssembly.tools.map(tool => tool.name))
  assert.ok(expertTools.has('qsar_request_decision'))
  for (const name of ['bash', 'pwsh', 'qsar_run_python']) assert.equal(expertTools.has(name), false, `Plan mode cannot grant expert ORCHESTRATOR ${name}`)
  assert.match(policy, /When ready and exit_plan_mode is available/)
  assert.match(policy, /If exit_plan_mode or its review channel is unavailable or aborted, remain in plan mode and tell the user how to switch the session mode manually/)
  assert.match(policy, /Do not substitute another tool to bypass plan review, role restrictions/)

  assert.equal(guidedPlan.set(guided, false), 'committed')
  const afterExit = await assemble(guided)
  assert.equal(planSection(afterExit)?.text ?? '', '', 'Leaving Plan mode removes its instructions from later assemblies')
  assert.equal(renderPrompt(afterExit).includes(policy), false)
  assert.deepEqual(afterExit.tools.map(tool => tool.name), guidedAssembly.tools.map(tool => tool.name), 'A Plan toggle preserves the guided tool catalog')
  assert.equal(expertPlan.get(expert).active, true, 'Guided exit does not change the separate expert conversation')
  for (const [mode, project] of projects) {
    assert.equal(store.getProject(project.id).research.mode, mode)
    assert.deepEqual(store.listDispatches(project.id), [])
    assert.deepEqual(store.listDecisions(project.id), [])
    assert.deepEqual(store.listPerformance(project.id), [])
    assert.deepEqual(fs.readdirSync(project.workspace), [], 'Prompt assembly cannot create experimental artifacts')
  }
  assert.equal(modelCalls, 0)
  assert.equal(networkCalls, 0, 'Runtime policy verification uses no external service or model budget')
})
