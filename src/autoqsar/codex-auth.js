import { credentialKey } from '@deepseek-ai/dsh-credentials'

export const CODEX_ACCOUNT_KEY = credentialKey('llm-pi-ai', 'openai-codex')
const NAMESPACE = 'llm-pi-ai'
const ROUTE_PATH = ['providers', 'openai-codex']
const SIGN_IN_FAILED = 'Codex sign-in did not finish. Cancel and start a new sign-in.'
const SECRET_PARAMETER = /^(?:access_token|refresh_token|id_token|token|client_secret|secret|password|passwd|api_?key|authorization|assertion|code|code_verifier|verifier)$/i

function failure(message, status = 409) { return Object.assign(new Error(message), { status, code: 'CODEX_ACCOUNT_CONNECTION' }) }
function abortError() { return new DOMException('Sign-in cancelled.', 'AbortError') }
function label(value, fallback) {
  if (typeof value !== 'string' || value.length > 240 || /[\x00-\x1f]|https?:\/\/|\bBearer\s|\bsk-|\beyJ[A-Za-z0-9_-]{20}/i.test(value)) return fallback
  return value.trim() || fallback
}
function publicNotice(value) {
  const notice = { kind: 'notice', message: 'Continue signing in on the official OpenAI page.' }
  if (value?.url !== undefined) {
    let url
    try { url = new URL(value.url) } catch { throw failure('The sign-in page was not valid.') }
    if (url.protocol !== 'https:' || url.hostname !== 'auth.openai.com' || url.username || url.password || url.port || url.hash || url.href.length > 4096) throw failure('The sign-in page was not valid.')
    // Refuse a link that carries a credential. Names are matched exactly: the real authorization link legitimately has
    // `code_challenge`, `state` and `id_token_add_organizations`, which are not secrets.
    for (const key of url.searchParams.keys()) if (SECRET_PARAMETER.test(key)) throw failure('The sign-in page was not valid.')
    notice.url = url.href
  }
  if (value?.code !== undefined) {
    if (typeof value.code !== 'string' || !/^[A-Z0-9-]{3,32}$/.test(value.code)) throw failure('The sign-in code was not valid.')
    notice.code = value.code
  }
  return notice
}

/** Explicit app-owned OAuth. This class never reads the Codex CLI's credentials. */
export class CodexAccountConnection {
  constructor(ctx, { timeoutMs = 15 * 60_000 } = {}) {
    this.ctx = ctx
    this.timeoutMs = Number.isFinite(timeoutMs) ? Math.max(1, Math.min(timeoutMs, 15 * 60_000)) : 15 * 60_000
    this.active = null
    this.error = null
    this.disposed = false
    this.revision = 0
    this.writes = Promise.resolve()
  }

  service(name) { return this.ctx.get?.(name) ?? this.ctx[name] }

  async status() {
    let configured = false, enabled = false, statusError
    try {
      const record = await this.service('credentials')?.describeRecord(CODEX_ACCOUNT_KEY)
      configured = record?.configured === true && record.kind === 'grant'
      const profile = this.service('settings')?.get(NAMESPACE)?.providers?.['openai-codex']
      enabled = Boolean(profile && typeof profile === 'object' && !Array.isArray(profile))
    } catch { statusError = 'Codex account status is unavailable. Try again.' }
    const error = this.error ?? statusError
    return {
      configured, enabled,
      state: this.active ? 'pending' : error ? 'error' : configured ? 'ready' : 'idle',
      ...(this.active?.interaction ? { interaction: structuredClone(this.active.interaction) } : {}),
      ...(error ? { error } : {}),
    }
  }

  async begin() {
    if (this.disposed) throw failure('This account connection is closed.')
    if (this.active) return this.status()
    let authorization, flow
    try {
      authorization = this.service('authorization')
      flow = authorization?.describe(CODEX_ACCOUNT_KEY)
    } catch { throw failure('Codex browser sign-in is unavailable in this installation.') }
    if (!flow?.methods?.some(method => method.id === 'oauth')) throw failure('Codex browser sign-in is unavailable in this installation.')
    this.revision++
    this.error = null
    const run = { controller: new AbortController(), interaction: null, notice: null, prompt: null, timer: null }
    this.active = run
    run.timer = setTimeout(() => {
      if (this.active !== run) return
      this.error = 'Codex sign-in timed out. Start a new sign-in.'
      this.stop(run)
    }, this.timeoutMs)
    run.timer.unref?.()
    // The promise is observed here; request handlers only poll public progress.
    run.task = Promise.resolve().then(() => authorization.begin({
      key: CODEX_ACCOUNT_KEY, method: 'oauth', signal: run.controller.signal,
      interaction: {
        notify: value => {
          if (this.active !== run || run.controller.signal.aborted) return
          try {
            run.notice = publicNotice(value)
            run.interaction = run.prompt ? { ...run.notice, ...run.prompt.public } : run.notice
          } catch {
            this.error = 'Codex returned an invalid sign-in page. Start a new sign-in.'
            this.stop(run)
          }
        },
        prompt: value => this.prompt(run, value),
      },
    })).then(async outcome => {
      if (this.active !== run) return
      if (outcome?.status === 'authorized') {
        const record = await this.service('credentials')?.describeRecord(CODEX_ACCOUNT_KEY)
        if (this.active !== run) return
        if (record?.configured !== true || record.kind !== 'grant') this.error = SIGN_IN_FAILED
      } else if (outcome?.status !== 'cancelled') this.error = SIGN_IN_FAILED
    }).catch(() => { if (this.active === run && !run.controller.signal.aborted) this.error = SIGN_IN_FAILED })
      .finally(() => { if (this.active === run) this.stop(run) })
    return this.status()
  }

  prompt(run, value) {
    if (this.active !== run || run.controller.signal.aborted || value?.signal?.aborted) return Promise.reject(abortError())
    if (!['text', 'secret', 'select'].includes(value?.kind) || run.prompt) return Promise.reject(failure('The sign-in prompt was not valid.'))
    const prompt = { kind: value.kind, message: value.kind === 'select' ? 'Choose how to sign in to Codex.' : 'Complete sign-in in your browser, or paste the authorization code / redirect URL here.' }
    if (value.kind === 'select') {
      if (!Array.isArray(value.options) || value.options.length < 1 || value.options.length > 10) return Promise.reject(failure('The sign-in choices were not valid.'))
      const ids = new Set()
      prompt.options = value.options.map((item, index) => {
        if (typeof item?.id !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(item.id) || ids.has(item.id)) throw failure('The sign-in choices were not valid.')
        ids.add(item.id)
        return { id: item.id, label: label(item.label, `Option ${index + 1}`) }
      })
    }
    return new Promise((resolve, reject) => {
      const pending = { public: prompt, settle: null }
      const onAbort = () => pending.settle(undefined, abortError())
      pending.settle = (answer, error) => {
        if (run.prompt !== pending) return
        run.prompt = null
        value.signal?.removeEventListener('abort', onAbort)
        run.controller.signal.removeEventListener('abort', onAbort)
        run.interaction = run.notice
        if (error) reject(error); else resolve(answer)
      }
      run.prompt = pending
      run.interaction = { ...run.notice, ...prompt }
      value.signal?.addEventListener('abort', onAbort, { once: true })
      run.controller.signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  async respond({ value } = {}) {
    const pending = this.active?.prompt
    if (!pending) throw failure('There is no Codex sign-in question waiting for an answer.')
    if (typeof value !== 'string' || !value.trim() || value.length > 8192 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)) throw failure('Enter a valid sign-in answer.', 400)
    if (pending.public.kind === 'select' && !pending.public.options.some(option => option.id === value)) throw failure('Choose one of the listed sign-in methods.', 400)
    pending.settle(value.trim())
    return this.status()
  }

  stop(run) {
    clearTimeout(run.timer)
    if (this.active === run) this.active = null
    run.controller.abort()
    run.prompt?.settle(undefined, abortError())
    run.interaction = null
    run.notice = null
  }

  async cancel() {
    this.revision++
    const run = this.active
    if (run) {
      this.stop(run)
      try { this.service('authorization')?.cancel(CODEX_ACCOUNT_KEY) } catch { /* No provider diagnostic reaches the UI. */ }
    }
    this.error = null
    return this.status()
  }

  write(operation) {
    const result = this.writes.then(operation)
    this.writes = result.catch(() => {})
    return result
  }

  async enable() {
    const revision = this.revision
    const stillCurrent = () => !this.disposed && !this.active && revision === this.revision
    return this.write(async () => {
      if (!stillCurrent()) throw failure('Finish the Codex sign-in before enabling this connection.')
      const status = await this.status()
      if (!stillCurrent()) throw failure('The Codex connection changed. Enable it again after signing in.')
      if (!status.configured) throw failure('Sign in to Codex in this application before enabling the connection.')
      const settings = this.service('settings')
      if (!settings?.mutate) throw failure('Model settings are unavailable.')
      const previous = settings.get(NAMESPACE)?.providers?.['openai-codex']
      // Keep the installed native endpoint/authentication and never inherit an API-key override.
      try { await settings.mutate(NAMESPACE, [{ op: 'set', path: ROUTE_PATH, value: {} }]) }
      catch { throw failure('The Codex connection could not be enabled. Review model settings and try again.') }
      if (!stillCurrent()) {
        // Settings persistence can be asynchronous. Withdraw this pending enable
        // before the next serialized write; retain an already-enabled profile.
        try { await settings.mutate(NAMESPACE, [previous === undefined ? { op: 'unset', path: ROUTE_PATH } : { op: 'set', path: ROUTE_PATH, value: previous }]) }
        catch { throw failure('The Codex connection changed while saving. Review its enabled state in Settings.') }
        throw failure('The Codex connection changed. Enable it again after signing in.')
      }
      this.error = null
      return this.status()
    })
  }

  async disable() {
    await this.cancel()
    return this.write(async () => {
      const settings = this.service('settings')
      if (!settings?.mutate) throw failure('Model settings are unavailable.')
      try { await settings.mutate(NAMESPACE, [{ op: 'unset', path: ROUTE_PATH }]) }
      catch { throw failure('The Codex connection could not be disabled. Review model settings and try again.') }
      return this.status()
    })
  }

  async dispose() { this.disposed = true; await this.cancel() }
}
