import fs from 'node:fs'
import path from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { scopeFromAgent } from './research-store.js'
import { trustedResearchRole } from './role-runtime.js'

const ALLOWED_ROLES = new Set(['execute', 'evaluate', 'reproduce'])
const CHECK_MARKER = 'QSAR_PYTHON_CHECK:'
const MAX_OUTPUT = 8000
const MAX_TIMEOUT = 300_000
const output = { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] }

function requireExecutionRole(agent) {
  if (!ALLOWED_ROLES.has(trustedResearchRole(agent))) throw new Error('qsar_run_python is available only to a live, application-dispatched EXECUTE, EVALUATE or REPRODUCE specialist. ORCHESTRATOR must delegate the task.')
}

function quote(value, shell) {
  return shell === 'pwsh' ? `'${value.replaceAll("'", "''")}'` : `'${value.replaceAll("'", "'\\''")}'`
}

/** Only the interpreter path enters shell syntax. Python receives a base64 JSON
 * argv, so empty strings, quotes, dollar signs and Unicode survive both pwsh 7
 * and Windows PowerShell 5. No user-authored Python or shell source is embedded.
 */
export function pythonCommand(executable, source, shell) {
  const encoded = Buffer.from(source, 'utf8').toString('base64')
  const bootstrap = `import base64;exec(compile(base64.b64decode('${encoded}'),'<qsar-python-launcher>','exec'))`
  const invocation = `${quote(executable, shell)} '-c' ${quote(bootstrap, shell)}`
  // PowerShell otherwise reports successful invocation even for a Python exit 1.
  return shell === 'pwsh' ? `& ${invocation}\nexit $LASTEXITCODE` : `exec ${invocation}`
}

function scriptCheckSource(script) {
  const encoded = Buffer.from(JSON.stringify(script), 'utf8').toString('base64')
  return [
    'import base64, hashlib, json, sys, traceback',
    "if sys.version_info < (3, 8): raise RuntimeError('QSAR-Evo requires an existing Python 3.8 or newer interpreter; choose its absolute path.')",
    "sys.stdout.reconfigure(encoding='utf-8', errors='backslashreplace')",
    "sys.stderr.reconfigure(encoding='utf-8', errors='backslashreplace')",
    `script = json.loads(base64.b64decode('${encoded}').decode('utf-8'))`,
    "with open(script, 'rb') as stream: source = stream.read()",
    "result = {'executable': sys.executable, 'version': sys.version.split()[0], 'sha256': hashlib.sha256(source).hexdigest()}",
    'try:',
    "    compile(source, script, 'exec')",
    'except (SyntaxError, ValueError, TypeError):',
    '    traceback.print_exc()',
    "    result['status'] = 'syntax_error'",
    `    print('${CHECK_MARKER}' + json.dumps(result))`,
    '    sys.exit(2)',
    "result['status'] = 'syntax_ok'",
    `print('${CHECK_MARKER}' + json.dumps(result))`,
  ].join('\n')
}

function scriptRunSource(executable, script, args) {
  const encoded = Buffer.from(JSON.stringify([executable, script, ...args]), 'utf8').toString('base64')
  // Execute the original file as a normal Python script, rather than exec() or
  // runpy of its contents: __file__, sys.path[0], argv and multiprocessing retain
  // their normal semantics. Windows execv detaches from the invoking shell's
  // exit status; wait explicitly there and propagate the child's actual code.
  // Both processes remain inside the shell sandbox/process-tree cancellation.
  return `import base64, json, os, subprocess, sys\nargv = json.loads(base64.b64decode('${encoded}').decode('utf-8'))\nenv = dict(os.environ, PYTHONIOENCODING='utf-8:backslashreplace')\nif os.name == 'nt': sys.exit(subprocess.call(argv, env=env))\nos.execve(argv[0], argv, env)`
}

function validateArgs(args, workspace) {
  for (const key of Object.keys(args)) if (!['executable', 'script', 'args', 'check_only', 'timeout_ms', 'run_in_background'].includes(key)) throw new Error(`Unsupported Python execution option: ${key}.`)
  if (typeof args.executable !== 'string' || !path.isAbsolute(args.executable) || /[\0\r\n]/.test(args.executable)) throw new Error('executable must be the absolute path of an existing Python interpreter, not a shell command or PATH alias.')
  const executable = fs.realpathSync.native(args.executable)
  if (!fs.statSync(executable).isFile() || !/^python(?:\d+(?:\.\d+)*)?(?:\.exe)?$/i.test(path.basename(executable))) throw new Error('executable must identify an existing Python interpreter file.')
  if (process.platform !== 'win32') fs.accessSync(executable, fs.constants.X_OK)
  if (typeof args.script !== 'string' || !args.script || args.script.length > 4096 || /[\0\r\n]/.test(args.script) || path.isAbsolute(args.script) || /^[A-Za-z]:/.test(args.script)) throw new Error('script must be a workspace-relative Python file path.')
  const script = fs.realpathSync.native(path.resolve(workspace, args.script))
  const relative = path.relative(workspace, script)
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error('The Python script must remain inside the selected project workspace, including symlink targets.')
  if (!fs.statSync(script).isFile() || path.extname(script).toLowerCase() !== '.py') throw new Error('script must be an existing .py file.')
  const argv = args.args ?? []
  if (!Array.isArray(argv) || argv.length > 64 || argv.some(value => typeof value !== 'string' || value.includes('\0')) || argv.reduce((sum, value) => sum + value.length, 0) > 32_768) throw new Error('args must contain at most 64 strings, without NUL, totaling at most 32768 characters.')
  if (args.check_only !== undefined && typeof args.check_only !== 'boolean') throw new Error('check_only must be a boolean.')
  if (args.run_in_background !== undefined && typeof args.run_in_background !== 'boolean') throw new Error('run_in_background must be a boolean.')
  if (args.check_only && args.run_in_background) throw new Error('check_only and run_in_background cannot both be true.')
  const timeout = args.timeout_ms ?? 60_000
  if (!Number.isInteger(timeout) || timeout < 1000 || timeout > MAX_TIMEOUT) throw new Error(`timeout_ms must be an integer from 1000 to ${MAX_TIMEOUT}.`)
  return { executable, script, relative, argv, timeout }
}

function streamSummary(stream) {
  const text = String(stream?.text ?? '')
  // The end contains the exception type and failing line; retain a little initial
  // context for ordinary progress logs. Never infer encoding or environment faults.
  return { text: text.length > MAX_OUTPUT ? `${text.slice(0, 1500)}\n[output shortened]\n${text.slice(-(MAX_OUTPUT - 1500))}` : text, truncated: Boolean(stream?.truncated || text.length > MAX_OUTPUT), ...(stream?.spillPath ? { path: stream.spillPath } : {}) }
}

function phaseResult(result, phase, background = false) {
  if (result.isError) return { phase, status: 'tool_rejected', error: result.error?.message ?? 'The underlying shell tool rejected this call.' }
  const value = result.value
  if (background) {
    if (phase !== 'run' || value?.kind !== 'background' || typeof value.jobId !== 'string' || !value.jobId.trim()) throw new Error('The Python execution shell did not return an owned background job identifier.')
    return { phase, status: 'started', job_id: value.jobId }
  }
  if (value?.kind !== 'foreground') throw new Error('The Python execution shell did not return a foreground result.')
  return {
    phase, status: value.aborted ? 'cancelled' : value.timedOut ? 'timed_out' : value.sandbox?.denied ? 'sandbox_denied' : value.exitCode === 0 ? 'completed' : 'failed',
    exit_code: value.exitCode, signal: value.signal, stdout: streamSummary(value.stdout), stderr: streamSummary(value.stderr),
    ...(value.sandbox ? { sandbox: value.sandbox } : {}),
  }
}

function executionNextAction(status) {
  if (status === 'completed') return 'Inspect the produced artifacts; process success does not validate the model or metrics.'
  if (status === 'timed_out') return 'The foreground execution deadline expired; this is not evidence of a source error. Preserve partial artifacts and inspect the actual process status before considering a retry; do not duplicate any still-running work. Only for a next attempt already authorized within the remaining assignment budget, use run_in_background: true when available and collect its owned job with job_output; do not restart a stopped dispatch or claim completion.'
  if (status === 'cancelled') return 'Execution was cancelled. Preserve partial artifacts and report the interruption; do not automatically restart or switch execution routes.'
  if (status === 'tool_rejected' || status === 'sandbox_denied') return 'The original tool or sandbox rejected execution. Preserve the actual policy error and report it; do not retry through another route, background mode or relaxed permissions.'
  return 'Use the real traceback to fix the smallest demonstrated error. Keep valid artifacts and stop when the assignment repair budget is exhausted.'
}

export function createPythonExecutionTool(ctx) {
  return defineTool({
    name: 'qsar_run_python',
    description: 'Preferred way for EXECUTE/EVALUATE/REPRODUCE to run an existing workspace Python script: checks syntax without running its body, then runs the original file with exact arguments using the current shell sandbox and permissions. Provide the absolute path of an already located Python 3 interpreter. No package installs, code rewriting or shell redirection are performed; child stdout/stderr use UTF-8 for readable diagnostics. A syntax error means inspect the reported line AND preceding lines for unclosed quotes/brackets; non-ASCII text in a SyntaxError is not evidence of a broken encoding or interpreter. Repair the smallest actual code error, then retry within the assignment budget. Output contains real exit status, traceback, source fingerprint and any output spill-file paths. Success means process completion, not scientific validation; EVALUATE must inspect predictions and register verified metrics separately. For a long authorized run, explicitly set run_in_background true: syntax is still checked first, then started/job_id acknowledges an owned shell job only, not completion. Track that job with job_output in this same specialist session and use job_kill when it is no longer needed. Collect its actual terminal result before handing off; do not launch duplicate work. A terminal job may be marked completed even with a nonzero exit code; treat nonzero exit as failure. Background execution has no foreground timeout and is cancelled when the owning specialist is disposed.',
    parameters: {
      executable: { type: 'string', required: true, description: 'Absolute path of an existing, previously located Python interpreter.' },
      script: { type: 'string', required: true, description: 'Existing .py file relative to the current project workspace; it remains unchanged.' },
      args: { type: 'array', items: { type: 'string' }, description: 'Exact script arguments, each a separate string. Do not add shell quoting.' },
      check_only: { type: 'boolean', description: 'Check syntax without running the script body; default false.' },
      timeout_ms: { type: 'integer', description: 'Foreground: shared syntax-check plus execution budget, 1000 to 300000 milliseconds; default 60000. Background: bounds the pre-launch checking deadline only; it does not time-limit the running job.' },
      run_in_background: { type: 'boolean', description: 'Default false. Check syntax in foreground, then start an owned background job for an authorized long run. Cannot combine with check_only. Collect the actual job result in this specialist session before handoff; started is not completed.' },
    },
    output,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      requireExecutionRole(exec.agent)
      exec.signal.throwIfAborted()
      const { workspace } = scopeFromAgent(exec.agent)
      const { executable, script, relative, argv, timeout } = validateArgs(args, workspace)
      const shell = process.platform === 'win32' ? 'pwsh' : 'bash'
      if (!ctx.tools.get(shell, exec.agent)) throw new Error(`The ${shell} tool is not available to this specialist; Python execution cannot bypass its permissions.`)
      if (args.run_in_background && (!ctx.tools.get('job_output', exec.agent) || !ctx.tools.get('job_kill', exec.agent))) throw new Error('Background Python requires job_output and job_kill in this specialist session; it cannot bypass job permissions.')
      const deadline = performance.now() + timeout
      const phases = []
      const dispatch = async (phase, source) => {
        requireExecutionRole(exec.agent)
        exec.signal.throwIfAborted()
        const remaining = Math.floor(deadline - performance.now())
        if (remaining <= 0) return { phase, status: 'timed_out', error: 'The shared Python execution deadline expired.' }
        const background = phase === 'run' && args.run_in_background === true
        const nested = await ctx.tools.execute({
          name: shell, callId: `${exec.callId}:python:${phase}`, rootCallId: exec.rootCallId ?? exec.callId, parent: exec.token, agent: exec.agent, signal: exec.signal,
          arguments: { command: pythonCommand(executable, source, shell), description: phase === 'syntax' ? 'Check Python script syntax without running it' : 'Run the checked Python research script', workdir: workspace, ...(background ? { run_in_background: true } : { timeoutMs: phase === 'syntax' ? Math.min(10_000, remaining) : remaining }) },
        })
        // Nested approval/context instructions must survive the composite tool.
        for (const context of nested.additionalContexts ?? []) exec.deferContext?.(context)
        return phaseResult(nested, phase, background)
      }
      const syntax = await dispatch('syntax', scriptCheckSource(script))
      phases.push(syntax)
      const marker = syntax.stdout?.text.split(/\r?\n/).find(line => line.startsWith(CHECK_MARKER))
      let interpreter
      try { if (marker) interpreter = JSON.parse(marker.slice(CHECK_MARKER.length)) } catch { /* A malformed check is never a successful check. */ }
      const base = { script: relative, executable, phases }
      if (syntax.status !== 'completed' || interpreter?.status !== 'syntax_ok') return { ...base, status: interpreter?.status === 'syntax_error' ? 'syntax_error' : 'check_failed', ran_script: false, ...(interpreter ? { check: interpreter } : {}), next_action: interpreter?.status === 'syntax_error' ? 'Read the exact failing line and preceding lines; check unclosed strings and brackets. Correct the source error without replacing the environment. The script body did not run.' : 'Inspect the actual check exit status and stderr. Do not infer an encoding or dependency problem without evidence.' }
      if (args.check_only) return { ...base, status: 'syntax_ok', ran_script: false, check: interpreter }
      const execution = await dispatch('run', scriptRunSource(executable, script, argv))
      phases.push(execution)
      if (execution.status === 'started') return { ...base, status: 'started', run_attempted: true, job_id: execution.job_id, check: interpreter, next_action: 'Track this existing job with job_output in the same specialist session; wait only when blocked, and use job_kill if the work is no longer needed. Collect its actual terminal output and exit status before the final handoff. A terminal job may be marked completed even with a nonzero exit code; treat nonzero exit as failure. Do not duplicate this run or claim completed artifacts from a start acknowledgement.' }
      return { ...base, status: execution.status, run_attempted: !['tool_rejected', 'sandbox_denied'].includes(execution.status) && execution.exit_code !== undefined, check: interpreter, next_action: executionNextAction(execution.status) }
    },
  })
}

export function registerPythonExecution(ctx) {
  const tool = createPythonExecutionTool(ctx)
  // Defense in depth: even fabricated calls and nested transports hit a guard.
  ctx.tools.guard(exec => exec.name === tool.name && !ALLOWED_ROLES.has(trustedResearchRole(exec.agent)) ? 'Only application-dispatched EXECUTE, EVALUATE and REPRODUCE specialists may execute Python.' : undefined)
  ctx.tools.register(tool)
  return tool
}
