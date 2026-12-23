import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'
import { runAutoqsar } from './helpers/required-recorder.mjs'
import { getResearchStore } from '../src/autoqsar/research-store.js'
import { deliveryCapability, trustedResearchRole } from '../src/autoqsar/role-runtime.js'
import { buildAgentActivity } from '../src/autoqsar/agent-activity.js'

test('one confirmed request automatically completes selection, fixed delivery and independent artifact audit through real spawned roles', { timeout: 60_000 }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guided-delivery-runtime-'))
  const home = path.join(root, 'home'), workspace = path.join(root, 'workspace'); fs.mkdirSync(workspace)
  const envNames = ['DSH_HOME', 'AUTOQSAR_HOME', 'AUTOQSAR_DESKTOP_PLUGIN', 'AUTOQSAR_CAPTURE_PLUGIN', 'DSH_TELEMETRY_DISABLED']
  const savedEnv = new Map(envNames.map(name => [name, process.env[name]]))
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => { throw new Error('No network in the synthetic delivery fixture.') }
  let handle, shutdown
  t.after(async () => {
    try { await handle?.dispose(); await shutdown?.shutdown(0) } finally {
      globalThis.fetch = originalFetch
      for (const [key, value] of savedEnv) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
  const store = getResearchStore({ home })
  const project = store.createProject({ name: 'Synthetic delivery only', workspace, metrics: [{ name: 'error', direction: 'minimize' }], research: { mode: 'guided', brief: { goal: 'Synthetic final delivery', data_location: 'result.json', endpoint: 'Fixture', target_column: 'value', measurement_context: 'Synthetic units', validation_goal: 'Fixed validation', task_type: 'regression' } } })
  fs.writeFileSync(path.join(workspace, 'result.json'), '{"synthetic":true}')
  const runtime = await runAutoqsar({ home }); const ctx = runtime.ctx; shutdown = runtime.shutdown
  const trace = ctx.get('autoqsarTrace'), traceErrors = [], onTraceFailure = trace.onFailure
  trace.onFailure = (state, error) => { traceErrors.push({ session: state.session.id, error: error?.message }); onTraceFailure(state, error) }
  const request = 'Develop the supplied synthetic fixture and save its final model and predictions.'
  store.setLoop(project.id, { enabled: true, owner_session_id: 'delivery-main', max_rounds: 1, max_dispatches: 3, max_minutes: 5, delivery_requested: true, initial_prompt: request })
  let mainStep = 0, mainUserMessages = 0
  const childSteps = new Map(), phases = [], deliveryContexts = []
  class Scripted extends LlmAdapter {
    async *stream(options) {
      let action = 'Synthetic title'
      if (!options.purpose) {
        const agent = ctx.agents.get(options.sessionId)
        if (agent.session.header.origin !== 'subagent') {
          const step = mainStep++
          if (step === 0) mainUserMessages = options.messages.filter(message => message.source?.kind === 'user').length
          const actions = [
            ['qsar_evaluate', { description: 'Validate supplied fixture', prompt: 'Independently validate supplied synthetic data.', evaluated_run_ids: [] }], 'Selection turn ended.',
            ['qsar_execute', { description: 'Save the selected fixture', prompt: 'Deliver the exact runtime-selected fixture, following its manifest schema.' }], 'Delivery execution turn ended.',
            ['qsar_evaluate', { description: 'Audit saved delivery', prompt: 'Independently audit the final files and save the runtime delivery certificate.' }], 'Final delivery finished.',
          ]
          action = actions[step] ?? 'Unexpected continuation'
          if (step >= 2) assert.match(JSON.stringify(options), /Model selection has ended/)
          assert.ok(step < 6, 'No automatic work after final delivery')
        } else {
          const step = childSteps.get(agent.id) ?? 0; childSteps.set(agent.id, step + 1)
          const delivery = deliveryCapability(agent), role = trustedResearchRole(agent)
          if (step === 0) phases.push([role, Boolean(delivery)])
          if (step === 0 && delivery) {
            const context = JSON.parse(options.system.split('Frozen delivery context:\n')[1].split('\n')[0])
            const reserved = store.getProject(project.id).loop.delivery
            assert.equal(context.token, delivery.token, 'Actual model prompt uses the current runtime capability, never the previous dispatch token')
            assert.equal(context.token, reserved.token)
            assert.equal(context.phase, role === 'execute' ? 'executing' : 'evaluating', 'Actual prompt reflects the reserved phase, not its ready snapshot')
            assert.deepEqual(context.selection, reserved.selection)
            if (role === 'evaluate') assert.equal(context.execute_run_id, reserved.execute_run_id)
            deliveryContexts.push(context)
          }
          if (!delivery) {
            if (step === 0) action = ['qsar_memory_save', { title: 'Synthetic validated fixture', body: 'Synthetic plumbing evidence; no scientific result.', artifacts: [{ path: 'result.json', role: 'input' }] }]
            else if (step === 1) {
              const node = store.listNodes(project.id).find(node => node.provenance.session_id === agent.id)
              action = ['qsar_performance_record', { node_id: node.id, node_revision: node.revision, metric: 'error', value: 1, direction: 'minimize', label: 'Frozen fixture', endpoint: 'Synthetic', evaluation: 'Fixed split', expect_config_revision: project.config_revision }]
            } else action = 'Synthetic selection independently validated.'
          } else if (role === 'execute') {
            // The scripted specialist creates fake files solely to test the
            // real orchestration/storage path; no scientific training occurs.
            const selection = store.getProject(project.id).loop.delivery.selection
            for (const filename of ['model.bin', 'predictions.csv', 'predict.py']) fs.writeFileSync(path.join(workspace, filename), 'synthetic fixture')
            fs.writeFileSync(path.join(workspace, 'final_manifest.json'), JSON.stringify({ schema_version: 'qsar-evo-delivery-v1', selected_point_id: selection.point_id, selection_node_id: selection.node_id, selection_node_revision: selection.node_revision, model_path: 'model.bin', predictions_path: 'predictions.csv', prediction_entrypoint: 'predict.py' }))
            action = 'Fixture delivery files written.'
          } else {
            const artifacts = ['model.bin', 'predictions.csv', 'predict.py', 'final_manifest.json'].map(path => ({ path, role: 'input' }))
            if (step === 0) action = ['qsar_memory_save', { title: 'Synthetic delivery audit', body: 'Synthetic fixture only; file identity checked for orchestration regression.', artifacts }]
            else if (step === 1) {
              const node = store.listNodes(project.id).find(node => node.provenance.session_id === agent.id)
              action = ['qsar_delivery_record', { node_id: node.id, node_revision: node.revision, selected_point_id: store.getProject(project.id).loop.delivery.selection.point_id, verified: true, artifacts }]
            } else action = 'Synthetic independent delivery audit saved.'
          }
        }
      }
      const block = typeof action === 'string' ? { type: 'text', text: action } : { type: 'tool-call', id: `fixture-${options.sessionId}-${Date.now()}`, name: action[0], arguments: JSON.stringify(action[1]) }
      yield { type: 'block-start', index: 0, blockType: block.type }
      yield { type: 'block-end', index: 0, block }
      yield { type: 'finish', reason: { kind: typeof action === 'string' ? 'stop' : 'tool-calls' } }
    }
  }
  const provider = 'guided-delivery-fixture'
  await ctx.plugin({ inject: ['llm'], apply(ctx) { ctx.llm.registerAdapter([provider], new Scripted()) } })
  handle = await ctx.agents.create({ sessionId: 'delivery-main', meta: { cwd: workspace, agentPreset: 'autoqsar-evo' }, agentOptions: { provider, model: 'local-fixture', maxTokens: 256 }, setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'autoqsar-evo').then(() => undefined) })
  handle.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: request }] }))
  const deadline = Date.now() + 20_000
  while (store.loopStatus(project.id).stop_reason !== 'delivery_completed') {
    if (Date.now() > deadline) throw new Error(JSON.stringify({ status: store.loopStatus(project.id), dispatches: store.listDispatches(project.id), mainStep, traceErrors }))
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  await handle.agent.whenIdle()
  assert.equal(mainStep, 6)
  assert.equal(mainUserMessages, 1)
  assert.deepEqual(phases, [['evaluate', false], ['execute', true], ['evaluate', true]])
  assert.equal(deliveryContexts.length, 2)
  assert.notEqual(deliveryContexts[0].token, deliveryContexts[1].token, 'Execution and independent audit have distinct live reservations')
  assert.equal(store.loopStatus(project.id).rounds_completed, 1)
  assert.equal(store.listPerformance(project.id).length, 1)
  assert.equal(store.loopStatus(project.id).delivery.audit.artifacts.length, 4)
  const activity = buildAgentActivity({ dispatches: store.listDispatches(project.id), points: store.listPerformance(project.id), loop: store.getProject(project.id).loop, metrics: project.metrics })
  assert.equal(activity.rounds.length, 1, 'Final delivery must not become another research round in the UI')
})
