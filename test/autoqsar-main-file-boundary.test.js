import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import { runAutoqsar } from './helpers/required-recorder.mjs'
import { getResearchStore } from '../src/autoqsar/research-store.js'

// Guided ORCHESTRATOR coordinates: it cannot edit or write files (script fixes and corrected deliverables belong to EXECUTE),
// while expert ORCHESTRATOR keeps its file tools. Mounts the shipped application; no model reply or network is needed.
test('guided ORCHESTRATOR cannot edit or write files, expert ORCHESTRATOR still can, and neither can run commands', { timeout: 45_000 }, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-main-files-'))
  const home = path.join(directory, 'home')
  const envKeys = ['DSH_HOME', 'AUTOQSAR_HOME', 'AUTOQSAR_DESKTOP_PLUGIN', 'AUTOQSAR_CAPTURE_PLUGIN', 'DSH_TELEMETRY_DISABLED']
  const savedEnv = new Map(envKeys.map(key => [key, process.env[key]]))
  const originalFetch = globalThis.fetch
  let runtime
  const handles = []
  globalThis.fetch = async () => { throw new Error('Network forbidden in the isolated file-boundary fixture.') }
  t.after(async () => {
    try {
      for (const handle of handles.reverse()) await handle.dispose()
      await runtime?.shutdown.shutdown(0)
    } finally {
      globalThis.fetch = originalFetch
      for (const [key, value] of savedEnv) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
      fs.rmSync(directory, { recursive: true, force: true })
    }
  })
  const store = getResearchStore({ home })
  const projects = new Map(['guided', 'expert'].map(mode => {
    const workspace = path.join(directory, mode)
    fs.mkdirSync(workspace)
    return [mode, store.createProject({ name: `${mode} file fixture`, workspace, metrics: mode === 'expert' ? [{ name: 'error', direction: 'minimize' }] : [], research: { mode } })]
  }))
  runtime = await runAutoqsar({ home })
  const { ctx } = runtime
  const provider = 'file-boundary-no-inference'
  class NoInference extends LlmAdapter { async *stream() { throw new Error('No model request is authorized by the file-boundary fixture.') } }
  await ctx.plugin({ inject: ['llm'], apply(context) { context.llm.registerAdapter([provider], new NoInference()) } })
  const agents = new Map()
  for (const [mode, project] of projects) {
    const handle = await ctx.agents.create({
      sessionId: `file-boundary-${mode}`,
      meta: { cwd: project.workspace, agentPreset: 'autoqsar-evo' },
      agentOptions: { provider, model: 'no-inference', maxTokens: 128 },
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'autoqsar-evo').then(() => undefined),
    })
    handles.push(handle)
    agents.set(mode, handle.agent)
  }
  let calls = 0
  const run = (agent, name, args) => ctx.tools.execute({ name, arguments: args, callId: `file-boundary-${++calls}`, agent, signal: new AbortController().signal })
  const target = mode => path.join(projects.get(mode).workspace, 'note.txt')

  const guided = agents.get('guided')
  const refusedWrite = await run(guided, 'write', { file_path: target('guided'), content: 'edited by ORCHESTRATOR' })
  assert.equal(refusedWrite.isError, true)
  assert.match(JSON.stringify(refusedWrite), /Guided ORCHESTRATOR cannot edit or write files[^]*qsar_execute/)
  assert.equal(fs.existsSync(target('guided')), false, 'the refused call changed nothing')
  fs.writeFileSync(target('guided'), 'original')
  const refusedEdit = await run(guided, 'edit', { file_path: target('guided'), old_string: 'original', new_string: 'changed by ORCHESTRATOR' })
  assert.equal(refusedEdit.isError, true)
  assert.match(JSON.stringify(refusedEdit), /Guided ORCHESTRATOR cannot edit or write files/)
  assert.equal(fs.readFileSync(target('guided'), 'utf8'), 'original')
  const read = await run(guided, 'read', { file_path: target('guided') })
  assert.equal(read.isError, false, 'reading stays available to guided ORCHESTRATOR')
  for (const name of ['bash', 'pwsh', 'qsar_run_python']) assert.equal((await run(guided, name, { command: 'echo hi', script: 'x.py' })).isError, true, `guided ORCHESTRATOR cannot run ${name}`)

  const expert = agents.get('expert')
  const written = await run(expert, 'write', { file_path: target('expert'), content: 'expert note' })
  assert.doesNotMatch(JSON.stringify(written), /Guided ORCHESTRATOR cannot edit or write files/)
  assert.equal(fs.existsSync(target('expert')), true, 'expert ORCHESTRATOR keeps its file tools')
  assert.equal((await run(expert, 'bash', { command: 'echo hi' })).isError, true, 'expert ORCHESTRATOR still cannot run commands')
})
