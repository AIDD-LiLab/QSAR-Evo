import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import test from 'node:test'
import { createPythonExecutionTool, pythonCommand, registerPythonExecution } from '../src/autoqsar/python-execution.js'
import { dispatchResearchRole } from '../src/autoqsar/role-runtime.js'

const python = [process.env.QSAR_TEST_PYTHON, 'C:/ProgramData/anaconda3/python.exe', '/usr/bin/python3', '/usr/local/bin/python3'].filter(Boolean).find(file => fs.existsSync(file))
const pwsh = process.env.QSAR_TEST_PWSH ?? 'C:/Users/Administrator/.cache/codex-runtimes/codex-primary-runtime/dependencies/native/powershell/pwsh.exe'
const shell = process.platform === 'win32' ? (fs.existsSync(pwsh) ? pwsh : 'powershell.exe') : '/bin/bash'

async function fixture(t, role = 'execute', execute) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qsar-python-'))
  const workspace = path.join(root, "project space ' \u4e2d\u6587 $()")
  fs.mkdirSync(workspace)
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const listeners = new Set()
  const agents = new Map()
  const registry = { get: id => agents.get(id), isOwnedBy: (id, parent) => agents.get(id)?.session.header.parentSession === parent.id }
  const runtime = { on: (_event, listener) => { listeners.add(listener); return () => listeners.delete(listener) } }
  const parent = { id: 'main', options: {}, session: { header: { cwd: workspace } }, ctx: { root: runtime, get: () => registry } }
  const agent = { id: 'child', options: {}, session: { header: { cwd: workspace, parentSession: parent.id, origin: 'subagent', delegationDepth: 1 } } }
  agents.set(parent.id, parent); agents.set(agent.id, agent)
  if (role) await dispatchResearchRole(parent, role, () => { for (const listener of listeners) listener({ agent }); return Promise.resolve() })
  const controller = new AbortController()
  const deferred = []
  const exec = { callId: 'outer-call', rootCallId: 'root-call', token: Symbol('parent'), agent, signal: controller.signal, deferContext: context => deferred.push(context) }
  const calls = []
  const guards = []
  const ctx = { tools: { get: () => ({}), register: () => {}, guard: guard => guards.push(guard), execute: async input => { calls.push(input); return execute ? execute(input, calls.length) : runShell(input) } } }
  fs.writeFileSync(path.join(workspace, 'simple.py'), 'print("hello")\n')
  return { root, workspace, parent, agent, agents, controller, exec, deferred, calls, guards, ctx, tool: createPythonExecutionTool(ctx) }
}

async function runShell(input) {
  const argv = process.platform === 'win32' ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $OutputEncoding = [System.Text.UTF8Encoding]::new($false); ${input.arguments.command}`] : ['-c', input.arguments.command]
  const child = spawn(shell, argv, { cwd: input.arguments.workdir, windowsHide: true })
  let stdout = '', stderr = ''
  child.stdout.on('data', chunk => { stdout += chunk })
  child.stderr.on('data', chunk => { stderr += chunk })
  let timedOut = false
  const abort = () => child.kill()
  input.signal.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(() => { timedOut = true; child.kill() }, input.arguments.timeoutMs)
  return new Promise((resolve, reject) => {
    const cleanup = () => { clearTimeout(timer); input.signal.removeEventListener('abort', abort) }
    child.on('error', error => { cleanup(); reject(error) })
    child.on('close', (exitCode, signal) => { cleanup(); resolve({ isError: false, value: { kind: 'foreground', exitCode, signal, timedOut, aborted: input.signal.aborted, stdout: { text: stdout, truncated: false }, stderr: { text: stderr, truncated: false } } }) })
  })
}

const input = overrides => ({ executable: python, script: 'simple.py', ...overrides })
const completedCheck = () => ({ isError: false, value: { kind: 'foreground', exitCode: 0, signal: null, timedOut: false, aborted: false, stdout: { text: 'QSAR_PYTHON_CHECK:{"status":"syntax_ok","version":"3.12.0","executable":"verified-python","sha256":"fixture"}\n', truncated: false }, stderr: { text: '', truncated: false } } })

test('Python wrapper rejects ORCHESTRATOR, IDEA, CURATOR, unbound, copied and disposed callers before shell dispatch', { skip: !python }, async t => {
  for (const role of ['idea', 'curator', null]) {
    const f = await fixture(t, role)
    await assert.rejects(f.tool.execute(input(), f.exec), /live, application-dispatched/)
    assert.equal(f.calls.length, 0)
  }
  const f = await fixture(t)
  for (const agent of [undefined, f.parent, { ...f.agent }]) await assert.rejects(f.tool.execute(input(), { ...f.exec, agent }), /live, application-dispatched/)
  f.agents.delete(f.agent.id)
  await assert.rejects(f.tool.execute(input(), f.exec), /live, application-dispatched/)
  assert.equal(f.calls.length, 0)
})

test('registration installs an execution guard as well as body authorization', async t => {
  const f = await fixture(t)
  const tool = registerPythonExecution(f.ctx)
  assert.equal(tool.name, 'qsar_run_python')
  assert.equal(f.guards.length, 1)
  assert.equal(f.guards[0]({ name: tool.name, agent: f.agent }), undefined)
  assert.match(f.guards[0]({ name: tool.name, agent: f.parent }), /Only application-dispatched/)
})

test('normal execution preserves original file, sys.argv, __file__, local imports, cwd and process exit', { skip: !python, timeout: 30_000 }, async t => {
  const f = await fixture(t)
  const sub = path.join(f.workspace, 'folder')
  fs.mkdirSync(sub)
  const script = path.join(sub, "run ' \u4e2d\u6587.py")
  const source = 'import json, os, sys\nimport neighbour\nprint(json.dumps({"argv": sys.argv, "file": __file__, "cwd": os.getcwd(), "local": neighbour.VALUE}, ensure_ascii=False))\nsys.exit(7)\n'
  fs.writeFileSync(script, source)
  fs.writeFileSync(path.join(sub, 'neighbour.py'), 'VALUE = 42\n')
  const args = ['', 'a b', 'say "hi"', "O'Brien", '$()', '`whoami`', '; never-run', '\u4e2d\u6587', 'line\nnew', 'ending\\']
  const result = await f.tool.execute(input({ script: path.relative(f.workspace, script), args }), f.exec)
  assert.equal(result.status, 'failed')
  assert.equal(result.phases[1].exit_code, 7)
  const actual = JSON.parse(result.phases[1].stdout.text.trim())
  assert.deepEqual(actual.argv, [fs.realpathSync.native(script), ...args])
  assert.equal(actual.file, fs.realpathSync.native(script))
  assert.equal(actual.cwd.toLowerCase(), fs.realpathSync.native(f.workspace).toLowerCase())
  assert.equal(actual.local, 42)
  assert.equal(fs.readFileSync(script, 'utf8'), source)
  assert.equal(f.calls.length, 2)
  for (const call of f.calls) {
    assert.equal(call.agent, f.agent)
    assert.equal(call.signal, f.exec.signal)
    assert.equal(call.parent, f.exec.token)
    assert.equal(call.rootCallId, f.exec.rootCallId)
    assert.equal(call.arguments.workdir, fs.realpathSync.native(f.workspace))
    assert.equal(call.arguments.sandbox_permissions, undefined)
    assert.equal(call.arguments.run_in_background, undefined)
  }
  assert.ok(f.calls[1].arguments.timeoutMs < 60_000, 'the run receives only the remaining shared budget')
})

test('syntax failure returns the real Unicode traceback and never executes the body or modifies source', { skip: !python, timeout: 30_000 }, async t => {
  const f = await fixture(t)
  const source = 'from pathlib import Path\nPath("BODY_RAN").write_text("bad")\nmessage = "unclosed string\n\u4e2d\u6587\u7684\u8bf4\u660e\n'
  fs.writeFileSync(path.join(f.workspace, 'simple.py'), source)
  const result = await f.tool.execute(input(), f.exec)
  assert.equal(result.status, 'syntax_error')
  assert.equal(result.ran_script, false)
  assert.equal(f.calls.length, 1)
  assert.match(result.phases[0].stderr.text, /SyntaxError/)
  assert.match(result.phases[0].stderr.text, /line 3/)
  assert.match(result.next_action, /preceding lines/)
  assert.equal(fs.existsSync(path.join(f.workspace, 'BODY_RAN')), false)
  assert.equal(fs.readFileSync(path.join(f.workspace, 'simple.py'), 'utf8'), source)
  assert.equal(fs.existsSync(path.join(f.workspace, '__pycache__')), false)
})

test('check_only compiles valid scripts without imports, body execution or bytecode writes', { skip: !python, timeout: 30_000 }, async t => {
  for (const role of ['execute', 'evaluate', 'reproduce']) {
    const f = await fixture(t, role)
    fs.writeFileSync(path.join(f.workspace, 'simple.py'), 'import nonexistent_package\nraise Exception("body must not run")\n')
    const result = await f.tool.execute(input({ check_only: true }), f.exec)
    assert.equal(result.status, 'syntax_ok')
    assert.equal(result.ran_script, false)
    assert.equal(f.calls.length, 1)
    assert.match(result.check.sha256, /^[a-f0-9]{64}$/)
    assert.equal(fs.existsSync(path.join(f.workspace, '__pycache__')), false)
  }
})

test('relative aliases, traversal, symlink escapes, non-Python files and malformed options cannot reach shell', { skip: !python }, async t => {
  const f = await fixture(t)
  const outside = path.join(f.root, 'outside.py')
  fs.writeFileSync(outside, 'print("outside")')
  fs.writeFileSync(path.join(f.workspace, 'script.txt'), 'print(1)')
  const invalid = [{ executable: 'python' }, { executable: process.execPath }, { script: outside }, { script: '../outside.py' }, { script: 'script.txt' }, { script: 'C:relative.py' }, { script: 'simple.py\0' }, { args: ['ok', 1] }, { args: ['\0'] }, { args: Array(65).fill('x') }, { args: ['x'.repeat(32769)] }, { timeout_ms: 0 }, { timeout_ms: 300001 }, { timeout_ms: 1000.5 }, { check_only: 'yes' }, { workspace: f.root }, { sandbox_permissions: 'danger-full-access' }]
  for (const options of invalid) await assert.rejects(f.tool.execute(input(options), f.exec))
  const outsideDirectory = path.join(f.root, 'external')
  fs.mkdirSync(outsideDirectory); fs.writeFileSync(path.join(outsideDirectory, 'outside.py'), 'print(1)')
  fs.symlinkSync(outsideDirectory, path.join(f.workspace, 'link'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(f.tool.execute(input({ script: 'link/outside.py' }), f.exec), /inside the selected project/)
  assert.equal(f.calls.length, 0)
})

test('permissions stay on the original shell chain, failed checks stop, and deferred contexts survive', { skip: !python }, async t => {
  const context = { id: 'approval-context', content: [] }
  const f = await fixture(t, 'execute', async () => ({ isError: true, error: { message: 'Denied by the original shell policy.' }, additionalContexts: [context] }))
  const result = await f.tool.execute(input(), f.exec)
  assert.equal(result.status, 'check_failed')
  assert.equal(result.phases[0].status, 'tool_rejected')
  assert.match(result.phases[0].error, /original shell policy/)
  assert.deepEqual(f.deferred, [context])
  assert.equal(f.calls.length, 1)
  f.ctx.tools.get = () => undefined
  await assert.rejects(f.tool.execute(input(), f.exec), /cannot bypass/)
  assert.equal(f.calls.length, 1)
})

test('caller cancellation before and between phases prevents running a script', { skip: !python }, async t => {
  const f = await fixture(t, 'execute', async () => { f.controller.abort(new Error('user stopped')); return completedCheck() })
  await assert.rejects(f.tool.execute(input(), f.exec), /user stopped/)
  assert.equal(f.calls.length, 1)
  await assert.rejects(f.tool.execute(input(), f.exec), /user stopped/)
  assert.equal(f.calls.length, 1)
})

test('shared deadline consumed by syntax check prevents another execution and role revocation is rechecked', { skip: !python, timeout: 5000 }, async t => {
  const f = await fixture(t, 'execute', async () => { await new Promise(resolve => setTimeout(resolve, 1100)); return completedCheck() })
  const result = await f.tool.execute(input({ timeout_ms: 1000 }), f.exec)
  assert.equal(result.status, 'timed_out')
  assert.equal(f.calls.length, 1)
  const g = await fixture(t, 'execute', async () => { g.agents.delete(g.agent.id); return completedCheck() })
  await assert.rejects(g.tool.execute(input(), g.exec), /live, application-dispatched/)
  assert.equal(g.calls.length, 1)
})

test('shell commands quote interpreter paths and contain no output capture or user-supplied source', () => {
  assert.match(pythonCommand("/tmp/python's folder/python3", 'print(1)', 'bash'), /^exec '\/tmp\/python'\\''s folder\/python3'/)
  assert.match(pythonCommand("C:\\Python's folder\\python.exe", 'print(1)', 'pwsh'), /^& 'C:\\Python''s folder\\python.exe'/)
  assert.match(pythonCommand('python', 'raise Exception("\u4f60\u597d")', 'pwsh'), /\nexit \$LASTEXITCODE$/)
})

test('Windows PowerShell 5 preserves exact script arguments and actual exit status', { skip: !python || process.platform !== 'win32', timeout: 30_000 }, async t => {
  const f = await fixture(t, 'execute', async call => {
    const command = `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $OutputEncoding = [System.Text.UTF8Encoding]::new($false); ${call.arguments.command}`
    const child = spawn('C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], { cwd: call.arguments.workdir, windowsHide: true })
    let stdout = '', stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    return new Promise((resolve, reject) => {
      child.on('error', reject)
      child.on('close', exitCode => resolve({ isError: false, value: { kind: 'foreground', exitCode, signal: null, timedOut: false, aborted: false, stdout: { text: stdout, truncated: false }, stderr: { text: stderr, truncated: false } } }))
    })
  })
  fs.writeFileSync(path.join(f.workspace, 'simple.py'), 'import json, sys\nprint(json.dumps(sys.argv[1:], ensure_ascii=False))\nsys.exit(9)\n')
  const argv = ['', '"quoted"', '\u4e2d\u6587', 'line\nnew', "' $(not_a_command) "]
  const result = await f.tool.execute(input({ args: argv }), f.exec)
  assert.equal(result.status, 'failed')
  assert.equal(result.phases[1].exit_code, 9)
  assert.deepEqual(JSON.parse(result.phases[1].stdout.text.trim()), argv)
})

test('real tool registry preserves the native shell policy and root/parent execution chain', { skip: !python, timeout: 45_000 }, async t => {
  const { runAutoqsar } = await import('./helpers/required-recorder.mjs')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qsar-python-registry-'))
  const workspace = path.join(root, 'workspace')
  fs.mkdirSync(workspace)
  fs.writeFileSync(path.join(workspace, 'never_run.py'), 'raise Exception("native policy must stop before this body")')
  const variables = ['DSH_HOME', 'AUTOQSAR_HOME', 'AUTOQSAR_DESKTOP_PLUGIN', 'AUTOQSAR_CAPTURE_PLUGIN', 'DSH_TELEMETRY_DISABLED']
  const saved = new Map(variables.map(key => [key, process.env[key]]))
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => { throw new Error('Network forbidden in Python registry fixture.') }
  let runtime
  const handles = []
  t.after(async () => {
    try { for (const handle of handles.reverse()) await handle.dispose(); await runtime?.shutdown.shutdown(0) } finally {
      globalThis.fetch = originalFetch
      for (const [key, value] of saved) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
  runtime = await runAutoqsar({ home: path.join(root, 'home') })
  const ctx = runtime.ctx
  const create = async parent => {
    const handle = await (parent?.ctx ?? ctx).agents.create({
      sessionId: parent ? 'python-policy-child' : 'python-policy-main',
      meta: { cwd: workspace, agentPreset: 'autoqsar-evo', ...(parent ? { parentSession: parent.id, origin: 'subagent', delegationDepth: 1 } : {}) },
      agentOptions: { provider: 'unused-local-fixture', model: 'no-requests', maxTokens: 128 },
      setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'autoqsar-evo').then(() => undefined),
    })
    handles.push(handle)
    return handle.agent
  }
  const parent = await create()
  const child = await dispatchResearchRole(parent, 'execute', () => create(parent))
  const shellCalls = []
  const outerCalls = []
  ctx.tools.guard(exec => {
    if (exec.name === 'qsar_run_python') outerCalls.push(exec)
    if (['pwsh', 'bash'].includes(exec.name)) { shellCalls.push(exec); return 'Native shell denied by registry fixture.' }
  })
  const controller = new AbortController()
  const result = await ctx.tools.execute({ name: 'qsar_run_python', callId: 'policy-wrapper', rootCallId: 'policy-root', agent: child, signal: controller.signal, arguments: input({ script: 'never_run.py' }) })
  assert.equal(result.isError, false, JSON.stringify(result))
  assert.equal(result.value.status, 'check_failed')
  assert.equal(result.value.ran_script, false)
  assert.match(result.value.phases[0].error, /Native shell denied/)
  assert.equal(shellCalls.length, 1)
  assert.equal(outerCalls.length, 1)
  assert.equal(shellCalls[0].agent, child)
  assert.equal(shellCalls[0].rootCallId, 'policy-root')
  assert.equal(shellCalls[0].parent, outerCalls[0].token)
  assert.equal(shellCalls[0].arguments.sandbox_permissions, undefined)
  const denied = await ctx.tools.execute({ name: 'qsar_run_python', callId: 'policy-main-reject', agent: parent, signal: controller.signal, arguments: input({ script: 'never_run.py' }) })
  assert.equal(denied.isError, true)
  assert.equal(shellCalls.length, 1)
})
