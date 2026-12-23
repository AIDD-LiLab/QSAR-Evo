import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { AUTOQSAR_AGENT_ID } from '../src/autoqsar/bootstrap.js'
import { runAutoqsar } from '../config/autoqsar-runtime.mjs'
import { getResearchStore } from '../src/autoqsar/research-store.js'
import { getRecorder } from '../src/autoqsar/recorder.js'

// A full installed composition. Offline smoke explicitly configures a local
// scripted Recorder. Live flags also require an independent Recorder connection.
const root = fileURLToPath(new URL('../', import.meta.url))
const legacyRegression = process.argv.includes('--legacy-config-regression')
const recoveryRegression = process.argv.includes('--extension-recovery-regression')
assert.ok(!(legacyRegression || recoveryRegression) || !process.env.AUTOQSAR_SMOKE_HOME, 'Configuration regressions require their own temporary home')
const work = path.resolve(root, '../../work')
mkdirSync(work, { recursive: true })
const home = (legacyRegression || recoveryRegression) ? mkdtempSync(path.join(work, 'runtime-regression-')) :
  path.resolve(process.env.AUTOQSAR_SMOKE_HOME || path.join(work, 'integration-home'))
const live = ['--live', '--live-role', '--live-recorder'].some(flag => process.argv.includes(flag))
const recorder = getRecorder({ store: getResearchStore({ home }), ...(live ? {} : { fetchImpl: async () => ({ ok: true, text: async () => JSON.stringify({ choices: [{ message: { content: '{"status":"skip","records":[]}' } }] }) }) }) })
if (!live) recorder.configure({ baseUrl: 'http://offline-smoke.invalid/v1', model: 'local-memory-fixture', authMode: 'none' })
else if (process.env.AUTOQSAR_RECORDER_BASE_URL || process.env.AUTOQSAR_RECORDER_MODEL) {
  assert.ok(process.env.AUTOQSAR_RECORDER_BASE_URL && process.env.AUTOQSAR_RECORDER_MODEL, 'Provide both AUTOQSAR_RECORDER_BASE_URL and AUTOQSAR_RECORDER_MODEL')
  recorder.configure({ baseUrl: process.env.AUTOQSAR_RECORDER_BASE_URL, model: process.env.AUTOQSAR_RECORDER_MODEL, authMode: process.env.AUTOQSAR_RECORDER_AUTH_MODE || 'api-key', ...(process.env.AUTOQSAR_RECORDER_API_KEY ? { apiKey: process.env.AUTOQSAR_RECORDER_API_KEY } : {}) })
}
if (live) {
  assert.notEqual(recorder.getSettings().baseUrl, 'http://offline-smoke.invalid/v1', 'Live checks need a real independent Recorder connection, not an earlier offline fixture')
  recorder.assertReady()
}
const legacyFiles = new Map()
if (legacyRegression) {
  const fixtures = {
    'cordis.patch.yml': '- insert:\n    - id: historical-settings-plugin\n      name: "@deepseek-ai/dsh-client-ui-settings-plugins"\n',
    'profiles/web/cordis.patch.yml': 'not even valid YAML: [',
    'profiles/web/package.json': '{"dsh":{"profile":{"bundles":["missing-historical-market-bundle"]}}}',
    '.agent-presets/standard/agent.cordis.yml': '[]\n',
    'settings.yaml': 'agent-presets:\n  default: standard\n',
  }
  for (const [relative, content] of Object.entries(fixtures)) {
    const file = path.join(home, relative)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, content)
    legacyFiles.set(file, content)
  }
}
if (recoveryRegression) {
  const modulePath = path.join(home, 'intentional-failure.mjs')
  writeFileSync(modulePath, 'export function apply() { throw new Error("Intentional recovery fixture failure") }\n')
  const file = path.join(home, 'autoqsar', 'extensions.json')
  mkdirSync(path.dirname(file), { recursive: true })
  const content = JSON.stringify({ version: 1, mcpServers: [], plugins: [{
    id: randomUUID(), name: 'recovery-fixture', modulePath, enabled: true, config: {},
  }] })
  writeFileSync(file, content)
  legacyFiles.set(file, content)
  delete process.env.AUTOQSAR_SAFE_MODE
  await assert.rejects(runAutoqsar({ home }), /Intentional recovery fixture failure/, 'Normal boot must fail loudly on an incompatible plugin')
  // An expected failure is evidence for this test, not its final process status.
  process.exitCode = 0
  process.env.AUTOQSAR_SAFE_MODE = '1'
}
const workspace = path.join(home, 'tiny-workspace')
mkdirSync(workspace, { recursive: true })
const { ctx, shutdown, safeMode } = await runAutoqsar({ home })
let handle
try {
  if (recoveryRegression) assert.equal(safeMode, true, 'Safe mode recovers without loading the failed user plugin')
  assert.equal(ctx.agentPresets.defaultId, AUTOQSAR_AGENT_ID)
  assert.equal(ctx.agentPresets.authorable, false, 'Application composition cannot be replaced through preset authoring')
  assert.deepEqual((await ctx.agentPresets.list()).map(item => item.id), [AUTOQSAR_AGENT_ID])
  for (const name of ['standard', 'code', 'cordis']) await assert.rejects(ctx.agentPresets.resolve(name), /not found/)
  const clientEntries = ctx.clientModules.graph().entries.map(entry => entry.id)
  for (const name of ['@deepseek-ai/dsh-client-modules', '@deepseek-ai/dsh-client-runtime', '@deepseek-ai/dsh-client-ui-conversation']) {
    assert.ok(clientEntries.includes(name), `Required browser module ${name} is present`)
    const row = ctx.clientModules.graph().entries.find(entry => entry.id === name)
    const response = await fetch(new URL(row.url, `http://127.0.0.1:${ctx.webServer.port}`))
    assert.equal(response.status, 200, `Browser module ${name} can be fetched`)
    const body = await response.text()
    assert.ok(body.includes('__ModuleLoader__') && body.includes(name), `Browser module ${name} registers its actual bundle`)
  }
  for (const name of ['dshmarket', '@deepseek-ai/dsh-client-ui-agent-preset', '@deepseek-ai/dsh-client-ui-settings-plugins']) {
    assert.ok(!clientEntries.includes(name), `Removed original UI module ${name}`)
  }
  for (const [file, content] of legacyFiles) assert.equal(readFileSync(file, 'utf8'), content, 'Historical configuration remains untouched')
  await ctx.agentPresets.standingKeyFor()
  handle = await ctx.agents.create({
    sessionId: `smoke-${randomUUID()}`, meta: { cwd: workspace, agentPreset: 'autoqsar-evo' },
    // Offline checks never call a model. The live flags need a connection of your own: AUTOQSAR_SMOKE_PROVIDER and AUTOQSAR_SMOKE_MODEL.
    agentOptions: { provider: process.env.AUTOQSAR_SMOKE_PROVIDER || 'unconfigured', model: process.env.AUTOQSAR_SMOKE_MODEL || 'select-a-model', maxTokens: 180 },
    setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'autoqsar-evo').then(() => undefined),
  })
  const schemas = ctx.tools.schemas(handle.agent).map(tool => tool.name)
  for (const name of ['qsar_idea', 'qsar_execute', 'qsar_evaluate', 'qsar_reproduce', 'qsar_curator', 'qsar_memory_save', 'qsar_memory_search', 'qsar_request_decision', 'qsar_knowledge_search', 'qsar_knowledge_read']) assert.ok(schemas.includes(name), `Mounted ${name}`)
  for (const name of ['subagent', 'subagent_fork', 'workflow', 'ralph']) assert.ok(!schemas.includes(name), `No bypass ${name}`)
  const candidateResult = await ctx.tools.execute({ agent: handle.agent, callId: randomUUID(), name: 'qsar_knowledge_search', signal: new AbortController().signal, arguments: { collection: 'model-candidates', limit: 30 } })
  assert.equal(candidateResult.isError, false, 'Research agents can retrieve the model candidate pool')
  const candidates = JSON.parse(candidateResult.content[0].text)
  assert.ok(candidates.length > 0 && candidates.every(item => item.tags.includes('model-candidate')))
  const candidateRead = await ctx.tools.execute({ agent: handle.agent, callId: randomUUID(), name: 'qsar_knowledge_read', signal: new AbortController().signal, arguments: { id: candidates[0].id } })
  assert.equal(candidateRead.isError, false)
  const candidate = JSON.parse(candidateRead.content[0].text)
  assert.deepEqual(candidate.sources, [], 'Shared priors never expose private provenance')
  assert.ok(candidate.recipe?.steps?.length > 0, 'Candidate transfer steps are readable in the real application')
  console.log(JSON.stringify({ smoke: 'application-composition', passed: true, modes: [ctx.agentPresets.defaultId], authorable: ctx.agentPresets.authorable, clientModules: clientEntries.length, removedOriginalUi: true, legacyConfigIgnored: legacyRegression, extensionRecovery: recoveryRegression, safeMode, tools: schemas.length, modelCandidates: candidates.length, port: ctx.webServer.port }))
  if (process.argv.includes('--live')) {
    assert.ok(process.env.AUTOQSAR_SMOKE_PROVIDER && process.env.AUTOQSAR_SMOKE_MODEL, '--live requires AUTOQSAR_SMOKE_PROVIDER and AUTOQSAR_SMOKE_MODEL, naming a model connection configured in this home')
    const timer = setTimeout(() => handle.agent.cancel('user'), 45_000)
    try {
      handle.agent.followup({ id: randomUUID(), role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'This is a connectivity check. Do not use any tools. Reply with exactly AUTOQSAR_OK.' }] })
      await handle.agent.whenIdle()
      const messages = handle.agent.session.events.filter(event => event.type === 'assistant/message')
      assert.ok(messages.some(event => JSON.stringify(event.data).includes('AUTOQSAR_OK')), 'Real provider completed the tiny connectivity prompt')
      console.log(JSON.stringify({ smoke: 'real-provider', passed: true, messages: messages.length }))
    } finally { clearTimeout(timer) }
  }
  if (process.argv.includes('--live-role')) {
    assert.ok(process.env.AUTOQSAR_SMOKE_PROVIDER && process.env.AUTOQSAR_SMOKE_MODEL, '--live-role requires AUTOQSAR_SMOKE_PROVIDER and AUTOQSAR_SMOKE_MODEL, naming a model connection configured in this home')
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 45_000)
    try {
      const result = await ctx.tools.execute({ agent: handle.agent, callId: randomUUID(), name: 'qsar_idea', signal: controller.signal,
        arguments: { description: 'Tiny integration check', prompt: 'This is a software integration test. No research, no files, and no tools are needed. Reply with exactly AUTOQSAR_ROLE_OK and finish.' } })
      assert.equal(result.isError, false, JSON.stringify(result.content))
      assert.ok(JSON.stringify(result.content).includes('AUTOQSAR_ROLE_OK'))
      console.log(JSON.stringify({ smoke: 'real-specialist-provider', passed: true }))
    } finally { clearTimeout(timer) }
  }
  if (process.argv.includes('--live-recorder')) {
    const store = getResearchStore()
    recorder.stop()
    const smallWorkspace = path.join(home, 'recorder-tiny-workspace')
    mkdirSync(smallWorkspace, { recursive: true })
    const project = store.ensureProject(smallWorkspace)
    store.appendEvent(project.id, { type: 'validation/result', summary: 'Synthetic software test: the ID-overlap checker correctly rejected a deliberately duplicated sample ID between train and test. This verifies checker behavior only and is not a QSAR accuracy result.', session_id: handle.agent.id })
    try {
      const result = await recorder.checkpoint(project.id, { force: true })
      assert.equal(result.lastError, null)
      assert.ok(result.batches.some(batch => batch.project_id === project.id && batch.status === 'done'))
      console.log(JSON.stringify({ smoke: 'real-recorder-provider', passed: true, nodes: store.listNodes(project.id).length }))
    } finally { recorder.stop() }
  }
  if (process.argv.includes('--serve')) {
    console.log('AUTOQSAR_SMOKE_READY')
    await new Promise(resolve => { process.once('SIGINT', resolve); process.once('SIGTERM', resolve) })
  }
} finally {
  await handle?.dispose()
  await recorder.running?.catch(() => {})
  await shutdown.shutdown(0)
}
