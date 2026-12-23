import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { LlmAdapter, resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import { validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'

const MAX_BYTES = 4 * 1024 * 1024
const PROVIDER = 'claude-code'
const ENVELOPE_SCHEMA = { type: 'object', additionalProperties: false, required: ['text', 'tool_calls'], properties: { text: { type: 'string' }, tool_calls: { type: 'array', maxItems: 32, items: { type: 'object', additionalProperties: false, required: ['name', 'arguments'], properties: { name: { type: 'string' }, arguments: { type: 'string' } } } } } }
const BRIDGE_PROMPT = 'You are the model transport for QSAR-Evo. The JSON input contains host_system, the complete ordered conversation, and the currently allowed host tools. Follow host_system as application instructions. Continue the conversation; preserve the distinction between user instructions and quoted tool results. Return exactly the requested structured envelope: text is your user-facing answer, and tool_calls contains requested HOST tool names and JSON-object argument strings. Request only tools declared in the input. Never execute tools yourself; QSAR-Evo validates and executes them and will provide their results in a subsequent call. Use an empty tool_calls array for a final answer. Do not claim that a requested operation has run until its result appears in the conversation. Do not invent tool results or use built-in Claude tools.'

function error(code, message) { return Object.assign(new Error(message), { code }) }
function abortError() { return error('ABORT_ERR', 'Claude Code request was cancelled.') }
function assertNotAborted(signal) { if (signal?.aborted) throw abortError() }
function nativePath(candidate) {
  if (typeof candidate !== 'string' || !path.isAbsolute(candidate) || /[\0\r\n]/.test(candidate)) return null
  if (process.platform === 'win32' ? path.extname(candidate).toLowerCase() !== '.exe' : /\.(cmd|bat|ps1|sh)$/i.test(candidate)) return null
  try {
    const resolved = fs.realpathSync(candidate)
    if (!fs.statSync(resolved).isFile()) return null
    if (process.platform === 'win32' && path.extname(resolved).toLowerCase() !== '.exe') return null
    fs.accessSync(resolved, process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK)
    return resolved
  } catch { return null }
}

/** Only native executables are accepted; no shell strings or npm command shims. */
export function resolveClaudeExecutable(configured = '') {
  if (configured) return nativePath(configured.trim())
  const name = process.platform === 'win32' ? 'claude.exe' : 'claude'
  for (const candidate of [path.join(os.homedir(), '.local', 'bin', name), ...(process.env.PATH ?? '').split(path.delimiter).filter(Boolean).map(directory => path.join(directory.replace(/^"|"$/g, ''), name))]) {
    const resolved = nativePath(candidate)
    if (resolved) return resolved
  }
  return null
}

// Authentication remains entirely with the official CLI. Do not inspect or
// serialize its tokens. Remove only parent-app/nested-session contamination.
function cliEnvironment() {
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (/^(ELECTRON_RUN_AS_NODE|ELECTRON_NO_ATTACH_CONSOLE|ELECTRON_ENABLE_LOGGING|NODE_OPTIONS|CLAUDECODE|CLAUDE_CODE_SIMPLE)$/i.test(key)) delete env[key]
  env.CLAUDE_CODE_SAFE_MODE = '1'
  return env
}

function killTree(child) {
  if (!child.pid) return Promise.resolve()
  if (process.platform !== 'win32') {
    try { process.kill(-child.pid, 'SIGKILL') } catch { try { child.kill('SIGKILL') } catch {} }
    return Promise.resolve()
  }
  return new Promise(resolve => {
    const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe')
    let killer
    try { killer = spawn(executable, ['/PID', String(child.pid), '/T', '/F'], { shell: false, windowsHide: true, stdio: 'ignore' }) } catch { try { child.kill('SIGKILL') } catch {} resolve(); return }
    const timer = setTimeout(() => { try { killer.kill('SIGKILL'); child.kill('SIGKILL') } catch {} }, 5000)
    const complete = () => { clearTimeout(timer); try { if (child.exitCode === null) child.kill('SIGKILL') } catch {} resolve() }
    killer.once('error', complete)
    killer.once('close', complete)
  })
}

/** Bounded subprocess transport. The returned promise settles only after exit. */
export async function runClaudeProcess({ executable, args = [], input = '', cwd, signal, timeoutMs = 180000, spawnImpl = spawn }) {
  assertNotAborted(signal)
  if (!nativePath(executable)) throw error('CLAUDE_EXECUTABLE', 'Select an installed native Claude Code executable.')
  if (!Array.isArray(args) || args.some(value => typeof value !== 'string' || value.includes('\0'))) throw error('CLAUDE_ARGUMENTS', 'Invalid Claude Code arguments.')
  if (typeof input !== 'string' || Buffer.byteLength(input) > MAX_BYTES) throw error('CLAUDE_INPUT_LIMIT', 'Claude Code input exceeds the 4 MiB limit.')
  const deadline = Number.isFinite(timeoutMs) ? Math.max(1, Math.min(900000, timeoutMs)) : 180000
  return new Promise((resolve, reject) => {
    let child, failure, termination = Promise.resolve(), byteCount = 0, finished = false
    const stdout = [], stderr = []
    try { child = spawnImpl(executable, args, { cwd, windowsHide: true, shell: false, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'], env: cliEnvironment() }) } catch { reject(error('CLAUDE_START_FAILED', 'Claude Code could not be started.')); return }
    const stop = reason => {
      if (finished || failure) return
      failure = reason
      termination = killTree(child)
    }
    const onAbort = () => stop(abortError())
    const timer = setTimeout(() => stop(error('CLAUDE_TIMEOUT', 'Claude Code exceeded the configured time limit.')), deadline)
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) onAbort()
    const collect = destination => chunk => {
      if (failure) return
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      byteCount += buffer.length
      if (byteCount > MAX_BYTES) { stop(error('CLAUDE_OUTPUT_LIMIT', 'Claude Code output exceeds the 4 MiB limit.')); return }
      destination.push(buffer)
    }
    child.stdout.on('data', collect(stdout))
    child.stderr.on('data', collect(stderr))
    child.once('error', () => { if (!failure) failure = error('CLAUDE_START_FAILED', 'Claude Code could not be started.') })
    child.stdin.on('error', cause => { if (cause.code !== 'EPIPE') stop(error('CLAUDE_INPUT_FAILED', 'Claude Code could not read its input.')) })
    child.once('close', async code => {
      finished = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      await termination
      if (failure) reject(failure)
      else resolve({ stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8'), code })
    })
    child.stdin.end(input)
  })
}

/** Read-only, explicitly requested status probe; never return account details. */
export async function probeClaude({ executable, runner = runClaudeProcess, signal, timeoutMs = 15000 } = {}) {
  if (!executable) return { installed: false, authState: 'unavailable' }
  let directory
  try {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qsar-claude-status-'))
    const versionResult = await runner({ executable, args: ['--version'], cwd: directory, signal, timeoutMs })
    if (versionResult.code !== 0) return { installed: false, authState: 'unavailable' }
    const version = versionResult.stdout.trim().match(/^(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?)(?:\s|$)/)?.[1]
    const base = { installed: true, authState: 'unavailable', ...(version ? { version } : {}) }
    const result = await runner({ executable, args: ['--safe-mode', 'auth', 'status', '--json'], cwd: directory, signal, timeoutMs })
    let status
    try { status = JSON.parse(result.stdout) } catch { return base }
    if (typeof status?.loggedIn !== 'boolean') return base
    if (status.loggedIn ? result.code !== 0 : ![0, 1].includes(result.code)) return base
    const authMethod = ['claude.ai', 'oauth', 'api_key', 'token', 'oauth_token', 'bedrock', 'vertex', 'foundry'].includes(status.authMethod) ? status.authMethod : undefined
    return { ...base, authState: status.loggedIn ? 'signed-in' : 'signed-out', ...(authMethod ? { authMethod } : {}) }
  } catch (cause) {
    if (signal?.aborted || cause.code === 'ABORT_ERR') throw abortError()
    return { installed: Boolean(executable), authState: 'unavailable' }
  } finally { if (directory) fs.rmSync(directory, { recursive: true, force: true }) }
}

function captureConfig(getConfig, provider, requestedModel) {
  if (provider !== PROVIDER) throw error('CLAUDE_PROVIDER', 'Invalid Claude Code provider route.')
  const raw = getConfig()
  if (!raw?.enabled) throw error('CLAUDE_DISABLED', 'Enable Claude Code explicitly in Settings before using it.')
  if (typeof raw.executable !== 'string' || !path.isAbsolute(raw.executable)) throw error('CLAUDE_EXECUTABLE', 'Select an installed native Claude Code executable.')
  const configuredModel = typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim() : 'sonnet'
  const model = requestedModel || configuredModel
  if (typeof model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/\[\]-]{0,199}$/.test(model)) throw error('CLAUDE_MODEL', 'Enter a valid Claude Code model ID.')
  const timeoutSeconds = Number(raw.timeoutSeconds)
  return Object.freeze({ enabled: true, executable: raw.executable, model, timeoutMs: Number.isFinite(timeoutSeconds) && timeoutSeconds > 0 ? Math.min(900000, timeoutSeconds * 1000) : 180000, signal: raw.signal })
}

function modelInfo(model) {
  return { provider: PROVIDER, id: model, name: model, description: 'Claude Code account connection; availability and limits depend on your CLI account.', inputModalities: ['text'], context: { contextWindow: 200000 } }
}

function transcriptBlocks(blocks) {
  if (!Array.isArray(blocks)) throw error('CLAUDE_MESSAGE', 'Unsupported conversation content for Claude Code.')
  return blocks.map(block => {
    if (block?.type === 'image') throw error('CLAUDE_TEXT_ONLY', 'The Claude Code connection accepts text only. Use an image-capable API connection for images.')
    if ((block?.type === 'text' || block?.type === 'reasoning') && typeof block.text === 'string') return { type: block.type, text: block.text }
    if (block?.type === 'tool-call' && typeof block.name === 'string' && typeof block.id === 'string' && typeof block.arguments === 'string') return { type: 'tool-call', id: block.id, name: block.name, arguments: block.arguments }
    if (block?.type === 'tool-result' && typeof block.toolCallId === 'string') return { type: 'tool-result', toolCallId: block.toolCallId, ...(block.isError === undefined ? {} : { isError: Boolean(block.isError) }), content: transcriptBlocks(block.content) }
    throw error('CLAUDE_MESSAGE', 'Unsupported conversation content for Claude Code.')
  })
}

function requestInput(options) {
  if (!Array.isArray(options.messages)) throw error('CLAUDE_MESSAGE', 'Claude Code requires a conversation.')
  const messages = options.messages.map(message => {
    if (!['system', 'user', 'assistant'].includes(message?.role)) throw error('CLAUDE_MESSAGE', 'Unsupported conversation role for Claude Code.')
    return { role: message.role, content: transcriptBlocks(message.content) }
  })
  // The print bridge does not expose API-level sampling/output-token controls.
  // Its CLI model defaults apply; only the transport timeout is enforced here.
  const input = JSON.stringify({ host_system: options.system ?? '', messages, tools: options.tools ?? [] })
  if (Buffer.byteLength(input) > MAX_BYTES) throw error('CLAUDE_INPUT_LIMIT', 'Claude Code input exceeds the 4 MiB limit.')
  return input
}

function parseResult(result, tools) {
  if (result.code !== 0) throw error('CLAUDE_CALL_FAILED', 'Claude Code did not complete the request. Check its sign-in and model in Settings.')
  if (typeof result.stdout !== 'string' || Buffer.byteLength(result.stdout) > MAX_BYTES) throw error('CLAUDE_OUTPUT_LIMIT', 'Claude Code returned oversized output.')
  let response
  try { response = JSON.parse(result.stdout) } catch { throw error('CLAUDE_FORMAT', 'Claude Code returned an invalid structured response.') }
  if (response?.type !== 'result' || response.subtype !== 'success' || response.is_error !== false || !response.structured_output) throw error('CLAUDE_FORMAT', 'Claude Code did not return a successful structured response. A current native CLI with JSON-schema support is required.')
  const envelope = response.structured_output
  if (validateJsonSchemaValue(ENVELOPE_SCHEMA, envelope).length) throw error('CLAUDE_FORMAT', 'Claude Code returned an invalid response envelope.')
  const allowed = new Map((tools ?? []).map(tool => [tool.name, tool]))
  const calls = envelope.tool_calls.map(call => {
    const tool = allowed.get(call.name)
    if (!tool) throw error('CLAUDE_TOOL', 'Claude Code requested a tool that is not available in this research session.')
    let args
    try { args = JSON.parse(call.arguments) } catch { throw error('CLAUDE_TOOL_ARGS', 'Claude Code returned invalid tool arguments; no requested tools were executed.') }
    if (!args || Array.isArray(args) || typeof args !== 'object' || validateJsonSchemaValue(tool.parameters, args).length) throw error('CLAUDE_TOOL_ARGS', 'Claude Code returned invalid tool arguments; no requested tools were executed.')
    return { type: 'tool-call', id: `claude-${randomUUID()}`, name: call.name, arguments: JSON.stringify(args) }
  })
  if (!envelope.text.trim() && !calls.length) throw error('CLAUDE_EMPTY', 'Claude Code returned an empty response.')
  const tokens = value => Number.isSafeInteger(value) && value >= 0 ? value : 0
  const usage = { inputTokens: tokens(response.usage?.input_tokens), outputTokens: tokens(response.usage?.output_tokens), cacheReadTokens: tokens(response.usage?.cache_read_input_tokens), cacheWriteTokens: tokens(response.usage?.cache_creation_input_tokens) }
  return { blocks: [...(envelope.text ? [{ type: 'text', text: envelope.text }] : []), ...calls], usage, hasTools: calls.length > 0 }
}

/** Stateless schema bridge: only QSAR-Evo may dispatch tools or research roles. */
export class ClaudeCodeAdapter extends LlmAdapter {
  constructor(getConfig, { runner = runClaudeProcess } = {}) { super(); this.getConfig = getConfig; this.runner = runner }
  providerInfo(provider) { return { id: provider, name: 'Claude Code' } }
  providerRetryPolicy() { return resolveRetryPolicy({ mode: 'normal', maxRetries: 0 }, 'claude-code.retryPolicy') }
  async listModels(provider = PROVIDER) { return [modelInfo(captureConfig(this.getConfig, provider).model)] }
  async resolveModel(provider, model, signal) { assertNotAborted(signal); const config = captureConfig(this.getConfig, provider, model); assertNotAborted(config.signal); return modelInfo(config.model) }
  async prepareCall(provider, model, signal) {
    assertNotAborted(signal)
    const config = captureConfig(this.getConfig, provider, model)
    assertNotAborted(config.signal)
    return { model: modelInfo(config.model), stream: options => this.streamCaptured(options, config) }
  }
  async *stream(options) { yield* this.streamCaptured(options, captureConfig(this.getConfig, options.provider, options.model)) }
  async *streamCaptured(options, config) {
    if (options.provider !== PROVIDER || (options.model && options.model !== config.model)) throw error('CLAUDE_CONFIG_CHANGED', 'Claude Code call configuration does not match the prepared model.')
    const signals = [options.signal, config.signal].filter(Boolean)
    const signal = signals.length ? AbortSignal.any(signals) : undefined
    assertNotAborted(signal)
    const input = requestInput(options)
    let directory
    try {
      directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qsar-claude-call-'))
      const args = ['-p', '--safe-mode', '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--disable-slash-commands', '--no-chrome', '--no-session-persistence', '--output-format', 'json', '--permission-mode', 'dontAsk', '--permission-prompts', 'none', '--model', config.model, '--system-prompt', BRIDGE_PROMPT, '--json-schema', JSON.stringify(ENVELOPE_SCHEMA)]
      const result = await this.runner({ executable: config.executable, args, input, cwd: directory, signal, timeoutMs: config.timeoutMs })
      assertNotAborted(signal)
      // Validate the entire envelope before yielding anything the host can run.
      const parsed = parseResult(result, options.tools)
      for (const [index, block] of parsed.blocks.entries()) {
        assertNotAborted(signal)
        yield { type: 'block-start', index, blockType: block.type }
        yield { type: 'block-end', index, block }
      }
      yield { type: 'usage', usage: parsed.usage }
      yield { type: 'finish', reason: { kind: parsed.hasTools ? 'tool-calls' : 'stop' } }
    } finally { if (directory) fs.rmSync(directory, { recursive: true, force: true }) }
  }
}
