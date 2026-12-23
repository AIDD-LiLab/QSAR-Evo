import z from '@deepseek-ai/schemastery'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { CodexAccountConnection } from './codex-auth.js'
import { SearchConnection } from './search-connection.js'
import { ClaudeCodeAdapter, probeClaude, resolveClaudeExecutable } from './claude-code-adapter.js'

const NAMESPACE = 'autoqsar-accounts'
/** `api`: the user's own provider API keys. `openai`: the OpenAI (ChatGPT) account signed in through Codex. */
export const CONNECTION_MODES = ['api', 'openai']
export const OPENAI_ACCOUNT_PROVIDER = 'openai-codex'
function accountError(message) { return Object.assign(new Error(message), { code: 'AUTOQSAR_ACCOUNT_CONNECTION', status: 409 }) }
const schema = z.object({ mode: z.string().default('api'), claude: z.object({
  enabled: z.boolean().default(false), executable: z.string().default(''),
  model: z.string().default('sonnet'), timeoutSeconds: z.number().default(180),
}).default({}) })

/** The one-line reason a Codex refusal carries (for example an unsupported model), only when it holds nothing that looks like a credential or an address. */
function providerReason(message) {
  const text = typeof message === 'string' ? message.replace(/^Codex error:\s*/i, '').trim() : ''
  if (!text || text.length > 200 || /\bBearer\b|\bsk-|eyJ[A-Za-z0-9_-]{10,}|https?:\/\/|[\x00-\x1f]/i.test(text)) return ''
  return `: ${text.replace(/\.$/, '')}`
}

export function normalizeConnectionMode(value) {
  if (value === undefined) return 'api'
  if (!CONNECTION_MODES.includes(value)) throw accountError('Choose API or OpenAI account.')
  return value
}

export function normalizeClaudeConnection(value = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !['executable', 'model', 'timeoutSeconds', 'enabled'].includes(key))) throw accountError('Only a local executable, model ID and timeout can configure this connection.')
  const executable = String(value.executable ?? '').trim()
  const model = String(value.model ?? 'sonnet').trim()
  const timeoutSeconds = Number(value.timeoutSeconds ?? 180)
  if (executable.length > 1024 || /[\r\n\0]/.test(executable)) throw accountError('Enter only the absolute path of the Claude Code executable.')
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._/\[\]:-]{0,159}$/.test(model)) throw accountError('Enter a valid Claude model ID or alias.')
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 30 || timeoutSeconds > 900) throw accountError('Set a request timeout between 30 and 900 seconds.')
  return { enabled: value.enabled === true, executable, model, timeoutSeconds }
}

/** User-controlled local connections. Status never starts login or inference. */
export class AccountConnections {
  constructor(ctx, options = {}) {
    this.ctx = ctx
    this.resolve = options.resolve ?? resolveClaudeExecutable
    this.probe = options.probe ?? probeClaude
    this.codex = options.codex ?? new CodexAccountConnection(ctx)
    this.search = options.search ?? new SearchConnection(ctx)
    this.scope = ctx.settings.register(NAMESPACE, schema, { validate: value => { normalizeConnectionMode(value.mode); return normalizeClaudeConnection(value.claude) } })
    this.listeners = new Set()
    this.generation = new AbortController()
    this.auth = { authState: 'unknown' }
    this.handle = null
    this.busy = false
    this.disposed = false
    this.revision = 0
    this.writes = Promise.resolve()
    this.adapter = new ClaudeCodeAdapter(() => ({ ...this.scope.get().claude, signal: this.generation.signal }))
    this.sync()
    this.unwatch = this.scope.watch(() => this.sync())
  }
  sync() {
    if (this.disposed) return
    const next = normalizeClaudeConnection(this.scope.get().claude)
    const signature = JSON.stringify(next)
    if (signature === this.signature && !this.generation.signal.aborted) return
    this.signature = signature
    this.generation.abort(new Error('The account connection changed.'))
    this.generation = new AbortController()
    this.auth = { authState: 'unknown' }
    if (next.enabled) {
      if (this.handle) this.handle.replace(['claude-code'])
      else this.handle = this.ctx.llm.registerAdapter(['claude-code'], this.adapter)
    } else this.handle?.replace([])
  }
  /** The saved choice between the user's API keys and the OpenAI account; an unreadable value means `api`. */
  mode() {
    const value = this.scope.get().mode
    return CONNECTION_MODES.includes(value) ? value : 'api'
  }
  /** Called after any change that can alter which connection research uses (mode, sign-in, enable/disable). */
  onChange(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener) }
  notify() {
    for (const listener of this.listeners) { try { void Promise.resolve(listener()).catch(() => {}) } catch { /* A listener must not break an account action. */ } }
  }
  async status() {
    const saved = normalizeClaudeConnection(this.scope.get().claude)
    let installed = false
    try { installed = Boolean(this.resolve(saved.executable)) } catch { /* Missing paths have a bounded public status. */ }
    return { mode: this.mode(), codex: await this.codex.status(), search: await this.search.status(), claude: { ...saved, installed, ...this.auth } }
  }
  /** Live answer to "may a request go through the OpenAI account right now": chosen, signed in and enabled. */
  async openaiAccess() {
    const mode = this.mode()
    let configured = false, enabled = false
    try { ({ configured, enabled } = await this.codex.status()) } catch { /* Unreadable account status is not access. */ }
    return { mode, configured, enabled, ready: mode === 'openai' && configured === true && enabled === true }
  }
  async setMode(value) {
    // A choice is always explicit; only a stored, never-chosen setting defaults to the API.
    const mode = normalizeConnectionMode(value ?? null)
    const result = this.writes.then(async () => {
      if (this.disposed) throw accountError('This account connection has closed.')
      await this.scope.update({ mode })
    })
    this.writes = result.catch(() => {})
    await result
    this.notify()
    return this.status()
  }
  /** One tool-less model turn through the signed-in OpenAI account, returned as the final text. */
  async complete({ model, system, user, signal, maxTokens } = {}) {
    if (this.disposed) throw accountError('This account connection has closed.')
    const access = await this.openaiAccess()
    if (!access.ready) throw accountError('Sign in with your OpenAI account and choose it in Settings before using it.')
    if (typeof model !== 'string' || !model.trim() || typeof user !== 'string') throw accountError('An OpenAI account request needs a model and text.')
    const options = { provider: OPENAI_ACCOUNT_PROVIDER, model, ...(typeof system === 'string' && system ? { system } : {}), messages: [createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: user }] })], ...(signal ? { signal } : {}), ...(Number.isInteger(maxTokens) ? { maxTokens } : {}) }
    let content = ''
    for await (const chunk of this.ctx.llm.stream(options)) {
      if (chunk.type === 'text-delta') content += chunk.text
      else if (chunk.type === 'finish') {
        const kind = chunk.reason?.kind
        if (kind === 'aborted') throw accountError('The OpenAI account request was cancelled.')
        if (kind === 'error') throw accountError(`The OpenAI account request failed${providerReason(chunk.reason?.failure?.message)}. Check the sign-in and the chosen model, then try again.`)
        if (kind === 'max-tokens') throw accountError('The OpenAI account answer reached its output limit.')
      }
    }
    return content
  }
  async setClaude(value, revision) {
    const result = this.writes.then(async () => {
      if (this.disposed) throw accountError('This account connection has closed.')
      if (revision !== undefined && revision !== this.revision) throw accountError('The Claude Code connection changed. Check it again before enabling.')
      await this.scope.update({ claude: value })
      if (this.disposed) throw accountError('This account connection has closed.')
      this.sync()
    })
    this.writes = result.catch(() => {})
    return result
  }
  async checkClaude(input = {}, enable = false) {
    if (this.disposed) throw accountError('This account connection has closed.')
    if (this.busy) throw accountError('A Claude Code login check is already running.')
    this.busy = true
    const before = normalizeClaudeConnection(this.scope.get().claude)
    const generation = this.generation
    const revision = this.revision
    try {
      const requested = normalizeClaudeConnection({ ...before, ...input, enabled: false })
      const executable = this.resolve(requested.executable)
      if (!executable) throw accountError('Claude Code is not installed at that path. Install it and run claude auth login separately, then check again.')
      const result = await this.probe({ executable, signal: generation.signal })
      generation.signal.throwIfAborted()
      const auth = {
        authState: ['signed-in', 'signed-out', 'unavailable'].includes(result.authState) ? result.authState : 'unavailable',
        ...(typeof result.version === 'string' && /^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?(?: \(Claude Code\))?$/.test(result.version) ? { version: result.version.slice(0, 100) } : {}),
        ...(['claude.ai', 'oauth', 'api-key', 'api_key', 'token', 'oauth_token', 'subscription', 'bedrock', 'vertex', 'foundry'].includes(result.authMethod) ? { authMethod: result.authMethod } : {}),
      }
      if (enable && auth.authState !== 'signed-in') throw accountError('Complete claude auth login in your own terminal first, then check and enable the connection.')
      const same = before.executable === executable && before.model === requested.model && before.timeoutSeconds === requested.timeoutSeconds
      await this.setClaude({ ...requested, executable, enabled: enable || (same && before.enabled && auth.authState === 'signed-in') }, revision)
      if (revision !== this.revision || this.disposed) throw accountError('The Claude Code connection changed. Check it again before enabling.')
      this.auth = auth
      return this.status()
    } catch (error) {
      if (error?.code === 'AUTOQSAR_ACCOUNT_CONNECTION') throw error
      throw accountError(generation.signal.aborted ? 'The Claude Code connection changed. Check it again before enabling.' : 'Claude Code login could not be checked. Run claude auth status in your terminal, then try again.')
    } finally { this.busy = false }
  }
  async disableClaude() {
    this.revision++
    this.generation.abort(new Error('The Claude Code connection was disabled.'))
    await this.setClaude({ ...normalizeClaudeConnection(this.scope.get().claude), enabled: false })
    this.auth = { authState: 'unknown' }
    return this.status()
  }
  async readiness(provider) {
    if (provider === 'openai-codex') {
      const status = await this.codex.status()
      return status.enabled && status.configured ? { state: 'configured', verification: 'not-tested' } : { state: 'missing-credential', reason: 'account-login-required' }
    }
    if (provider !== 'claude-code') return null
    const config = normalizeClaudeConnection(this.scope.get().claude)
    if (!config.enabled) return { state: 'unavailable', reason: 'account-connection-disabled' }
    const generation = this.generation
    try {
      const executable = this.resolve(config.executable)
      if (!executable) return { state: 'unavailable', reason: 'cli-unavailable' }
      const result = await this.probe({ executable, signal: generation.signal })
      if (generation.signal.aborted) return { state: 'unavailable', reason: 'account-connection-changed' }
      return result.authState === 'signed-in' ? { state: 'configured', verification: 'not-tested' } : { state: 'missing-credential', reason: 'account-login-required' }
    } catch { return { state: 'unavailable', reason: generation.signal.aborted ? 'account-connection-changed' : 'account-check-unavailable' } }
  }
  async action(action, input) {
    if (this.disposed) throw accountError('This account connection has closed.')
    if (action === 'claude/check') return this.checkClaude(input)
    if (action === 'claude/enable') return this.checkClaude(input, true)
    if (action === 'claude/disable') return this.disableClaude()
    if (action === 'mode/set') return this.setMode(input?.mode)
    if (action === 'search/save' || action === 'search/clear') {
      await (action === 'search/save' ? this.search.save(input) : this.search.clear())
      this.notify()
      return this.status()
    }
    const methods = { 'codex/login': 'begin', 'codex/answer': 'respond', 'codex/cancel': 'cancel', 'codex/enable': 'enable', 'codex/disable': 'disable' }
    if (!Object.hasOwn(methods, action)) throw accountError('Unknown account action.')
    await this.codex[methods[action]](input)
    this.notify()
    return this.status()
  }
  async dispose() {
    this.disposed = true
    this.revision++
    this.generation.abort(new Error('The application is closing.'))
    this.unwatch?.()
    this.handle?.()
    this.listeners.clear()
    await this.codex.dispose()
  }
}
