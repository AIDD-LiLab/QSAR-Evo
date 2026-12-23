import { randomUUID } from 'node:crypto'
import os from 'node:os'
import { WebError } from '@deepseek-ai/dsh-web'
import { CODEX_ACCOUNT_KEY } from './codex-auth.js'
import { webSearchReadiness } from './literature.js'
import { searchKeyConfigured, searchKeyRef } from './search-connection.js'

/**
 * web_search through the signed-in OpenAI (ChatGPT) account.
 *
 * The Codex route of the model runtime builds requests from function tools only, so OpenAI's hosted `web_search` tool
 * cannot be attached there. This provider makes one separate request to the same ChatGPT backend endpoint the Codex
 * clients use, with the hosted tool, and maps the answer's citations to the web seam's result. Whether the backend
 * accepts the tool for a given account and plan is the backend's decision: every refusal is reported with its reason
 * and never replaced by another provider's answer.
 */
export const OPENAI_SEARCH_PROVIDER = 'openai-account'
// A ChatGPT account accepts only some catalog models; the 5.6 family is the one verified to answer, and its smallest member is the cheapest.
export const SEARCH_MODEL = 'gpt-5.6-luna'
export const CODEX_BASE_URL = 'https://chatgpt.com/backend-api'
const PROVIDER_LABEL = 'OpenAI account'
const SIGN_IN_AGAIN = 'Sign in again under Settings → Models & preferences.'
const MAX_QUERY_CHARS = 2000
const MAX_SOURCES = 25
const MAX_CONTENT_CHARS = 8000
const MAX_STREAM_BYTES = 4_000_000
// Just under the 60 s search limit of the web tool, so this provider's own timeout message is the one reported.
const DEFAULT_TIMEOUT_MS = 55_000
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])
const INSTRUCTIONS = [
  'You are the web search backend of a research assistant.',
  "Run the web_search tool for the user's query (more than once when the first search is not enough), then report in at most 250 words only what the retrieved pages state, citing the pages you used.",
  'Do not answer from memory. If nothing relevant is found, say so.',
].join(' ')

/** The hosted tool declaration; the backend applies its own default between cached and live retrieval. */
export const WEB_SEARCH_TOOL = Object.freeze({ type: 'web_search' })

/** Strip anything that looks like a credential before backend text can reach a message. */
function scrub(value, limit = 240) {
  return String(value ?? '')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [hidden]')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]+){0,2}/g, '[hidden]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '[hidden]')
    .replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit)
}

function aborted(signal, cause) {
  const reason = signal?.aborted ? signal.reason : cause
  if (reason?.name === 'TimeoutError') return new WebError('The web search through the OpenAI account timed out.', 'WEB_SEARCH_TIMEOUT', { cause: reason })
  return new WebError('OpenAI account search aborted', 'WEB_ABORTED', { cause: reason })
}

/** Resolve with the operation, or reject as soon as the caller's signal aborts. */
function raceAbort(operation, signal) {
  if (!signal) return operation
  if (signal.aborted) return Promise.reject(aborted(signal))
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(aborted(signal))
    signal.addEventListener('abort', onAbort, { once: true })
    operation.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

export function searchRequestBody(query, model = SEARCH_MODEL) {
  return {
    model, store: false, stream: true, instructions: INSTRUCTIONS,
    input: [{ role: 'user', content: [{ type: 'input_text', text: `Web search query: ${query}` }] }],
    text: { verbosity: 'low' },
    // Low effort keeps a search inside the 60 s tool limit; the field has the same shape the chat route sends for reasoning models.
    reasoning: { effort: 'low', summary: 'auto' },
    include: ['reasoning.encrypted_content'],
    tool_choice: 'auto', parallel_tool_calls: true,
    tools: [{ ...WEB_SEARCH_TOOL }],
  }
}

function endpointFor(baseUrl) {
  let url
  try { url = new URL(baseUrl) } catch { throw new WebError('The OpenAI account search address is not valid.', 'WEB_PROVIDER_ERROR') }
  if (url.username || url.password || (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname)))) throw new WebError('The OpenAI account search address must be an https address.', 'WEB_PROVIDER_ERROR')
  const base = `${url.origin}${url.pathname.replace(/\/+$/, '')}`
  return base.endsWith('/codex/responses') ? base : base.endsWith('/codex') ? `${base}/responses` : `${base}/codex/responses`
}

/** The ChatGPT account id is a claim inside the access token; a token without it is not a Codex token. */
export function chatgptAccountId(token) {
  try {
    const claim = JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8'))?.['https://api.openai.com/auth']?.chatgpt_account_id
    if (typeof claim === 'string' && claim) return claim
  } catch { /* A malformed token has no account. */ }
  throw new WebError(`The OpenAI account sign-in is incomplete. ${SIGN_IN_AGAIN}`, 'WEB_PROVIDER_CREDENTIAL_MISSING')
}

function requestHeaders({ token, accountId, extra }) {
  const id = randomUUID()
  const headers = new Headers(extra)
  headers.set('Authorization', `Bearer ${token}`)
  headers.set('chatgpt-account-id', accountId)
  // The same client identity the model runtime already sends for this account's chat requests.
  headers.set('originator', 'pi')
  headers.set('User-Agent', `pi (${os.platform()} ${os.release()}; ${os.arch()})`)
  headers.set('OpenAI-Beta', 'responses=experimental')
  headers.set('accept', 'text/event-stream')
  headers.set('content-type', 'application/json')
  headers.set('session-id', id)
  headers.set('x-client-request-id', id)
  return headers
}

function backendMessage(text) {
  if (!text || /^\s*</.test(text)) return ''
  try {
    const json = JSON.parse(text)
    const error = json?.error ?? json?.detail ?? json
    const message = typeof error === 'string' ? error : error?.message ?? error?.detail?.message
    return typeof message === 'string' ? scrub(message) : ''
  } catch { return scrub(text) }
}

/** The failure for a non-2xx answer, naming what the backend said without echoing anything sensitive. */
export function failureFor(status, text) {
  const reason = backendMessage(text)
  const detail = reason ? ` (${reason})` : ''
  if (status === 401 || status === 403) return new WebError(`The ChatGPT backend did not accept the OpenAI account sign-in for web search${detail}. ${SIGN_IN_AGAIN}`, 'WEB_PROVIDER_CREDENTIAL_MISSING')
  if (status === 429) return new WebError(`The OpenAI account has reached a usage limit for now${detail}. Try again later.`, 'WEB_PROVIDER_ERROR')
  if (status >= 400 && status < 500) return new WebError(`The ChatGPT backend refused the web search request (HTTP ${status})${detail}. The hosted web_search tool may not be available for this account, plan or model.`, 'WEB_PROVIDER_ERROR')
  return new WebError(`The ChatGPT backend failed on the web search request (HTTP ${status})${detail}.`, 'WEB_PROVIDER_ERROR')
}

/** Server-sent events as parsed JSON objects, bounded in total size. */
async function* serverEvents(body, signal) {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = '', total = 0
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    for (;;) {
      if (signal?.aborted) throw aborted(signal)
      const { done, value } = await reader.read()
      if (signal?.aborted) throw aborted(signal)
      if (done) break
      total += value.byteLength
      if (total > MAX_STREAM_BYTES) throw new WebError('The ChatGPT backend answer was larger than the search limit.', 'WEB_PROVIDER_ERROR')
      buffer = (buffer + decoder.decode(value, { stream: true })).replaceAll('\r\n', '\n')
      for (let end = buffer.indexOf('\n\n'); end !== -1; end = buffer.indexOf('\n\n')) {
        const chunk = buffer.slice(0, end)
        buffer = buffer.slice(end + 2)
        const data = chunk.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n').trim()
        if (!data || data === '[DONE]') continue
        try { yield JSON.parse(data) } catch (cause) { throw new WebError('The ChatGPT backend sent an event that could not be read.', 'WEB_PROVIDER_ERROR', { cause }) }
      }
    }
  } finally {
    signal?.removeEventListener('abort', cancel)
    try { await reader.cancel() } catch { /* Already finished. */ }
  }
}

/** The finished output items of one streamed response, or the backend's own failure. */
export async function collectOutput(events) {
  const items = []
  let final
  for await (const event of events) {
    const type = typeof event?.type === 'string' ? event.type : ''
    if (type === 'error') throw new WebError(`The ChatGPT backend reported an error during web search: ${scrub(event.message ?? event.error?.message ?? event.code ?? event.error?.code ?? 'unknown error')}.`, 'WEB_PROVIDER_ERROR')
    if (type === 'response.failed') throw new WebError(`The ChatGPT backend could not finish the web search: ${scrub(event.response?.error?.message ?? event.response?.error?.code ?? 'unknown error')}.`, 'WEB_PROVIDER_ERROR')
    if (type === 'response.output_item.done' && event.item && typeof event.item === 'object') items.push(event.item)
    if (type === 'response.completed' || type === 'response.done' || type === 'response.incomplete') { final = event.response; break }
  }
  const output = Array.isArray(final?.output) && final.output.length ? final.output : items
  if (!final && !output.some(item => item?.type === 'message')) throw new WebError('The ChatGPT backend ended the web search before an answer arrived.', 'WEB_PROVIDER_ERROR')
  return output
}

function cleanUrl(value) {
  if (typeof value !== 'string' || value.length > 2048 || !URL.canParse(value)) return undefined
  const url = new URL(value)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
  // OpenAI marks the links it returns; the mark is not part of the page's address.
  if (url.searchParams.get('utm_source') === 'openai') url.searchParams.delete('utm_source')
  return url.href
}

/** The sentence-level context around one citation, with link markup removed. */
function snippetAround(text, index) {
  if (!Number.isInteger(index) || index < 0 || index > text.length) return undefined
  const start = text.lastIndexOf('\n', Math.max(0, index - 1)) + 1
  const next = text.indexOf('\n', index)
  const line = text.slice(start, next === -1 ? text.length : next)
    .replace(/\(?\[([^\]]*)\]\([^)]*\)\)?/g, '').replace(/^\s*(?:[>*#•-]+|\d+[.)])\s+/, '').replace(/\s+/g, ' ').trim()
  return line ? line.slice(0, 300) : undefined
}

/** Map the finished output items to the web seam's result; a response without a search is not a search result. */
export function resultFromOutput(output) {
  if (!output.some(item => item?.type === 'web_search_call')) throw new WebError('The ChatGPT backend answered without running a web search, so the hosted web_search tool was not used. It may not be available for this account, plan or model.', 'WEB_PROVIDER_ERROR')
  let text = ''
  const cited = []
  for (const item of output) {
    if (item?.type !== 'message' || !Array.isArray(item.content)) continue
    for (const part of item.content) {
      if (part?.type !== 'output_text' || typeof part.text !== 'string') continue
      const offset = text.length
      text += part.text
      for (const note of Array.isArray(part.annotations) ? part.annotations : []) {
        if (note?.type === 'url_citation') cited.push({ url: note.url, title: note.title, index: Number.isInteger(note.start_index) ? offset + note.start_index : undefined })
      }
    }
  }
  const sources = []
  const seen = new Set()
  const add = (url, title, snippet) => {
    const clean = cleanUrl(url)
    if (!clean || seen.has(clean) || sources.length >= MAX_SOURCES) return
    seen.add(clean)
    const label = typeof title === 'string' ? scrub(title, 300) : ''
    sources.push({ url: clean, ...(label ? { title: label } : {}), ...(snippet ? { snippet } : {}) })
  }
  for (const note of cited) add(note.url, note.title, snippetAround(text, note.index))
  // Pages the model consulted but did not cite, when the backend lists them.
  for (const item of output) {
    if (item?.type !== 'web_search_call') continue
    for (const source of Array.isArray(item.action?.sources) ? item.action.sources : []) add(source?.url, source?.title)
  }
  const content = text.trim().slice(0, MAX_CONTENT_CHARS)
  return { ...(content ? { content } : {}), sources, truncated: false }
}

/** The search provider for the signed-in OpenAI account. `getAuth(signal)` resolves `{ token, accountId?, baseUrl?, headers? }`. */
export class OpenAiAccountSearchProvider {
  id = OPENAI_SEARCH_PROVIDER
  constructor({ getAuth, fetch = globalThis.fetch, model = SEARCH_MODEL, baseUrl = CODEX_BASE_URL, timeoutMs = DEFAULT_TIMEOUT_MS, recordRequest } = {}) {
    this.getAuth = getAuth
    this.fetch = fetch
    this.model = model
    this.baseUrl = baseUrl
    this.timeoutMs = timeoutMs
    this.recordRequest = recordRequest
  }

  available() { return typeof this.getAuth === 'function' && typeof this.fetch === 'function' }

  async search(request, caller) {
    const query = typeof request?.query === 'string' ? request.query.trim() : ''
    if (!query) throw new WebError('A web search needs a query.', 'WEB_PROVIDER_ERROR')
    if (query.length > MAX_QUERY_CHARS) throw new WebError(`A web search query must be under ${MAX_QUERY_CHARS} characters.`, 'WEB_PROVIDER_ERROR')
    if (caller?.aborted) throw aborted(caller)
    const signal = caller ? AbortSignal.any([caller, AbortSignal.timeout(this.timeoutMs)]) : AbortSignal.timeout(this.timeoutMs)
    try {
      const auth = await raceAbort(Promise.resolve().then(() => this.getAuth(signal)), signal)
      const token = auth?.token
      if (typeof token !== 'string' || !token) throw new WebError(`The OpenAI account is not signed in. ${SIGN_IN_AGAIN}`, 'WEB_PROVIDER_CREDENTIAL_MISSING')
      const endpoint = endpointFor(auth.baseUrl ?? this.baseUrl)
      const body = searchRequestBody(query, this.model)
      try { this.recordRequest?.({ endpoint, model: this.model, tools: body.tools.map(tool => tool.type), query }) } catch { /* A record failure never blocks a search. */ }
      const headers = requestHeaders({ token, accountId: auth.accountId ?? chatgptAccountId(token), extra: auth.headers })
      let response
      try {
        response = await this.fetch(endpoint, { method: 'POST', redirect: 'error', headers, body: JSON.stringify(body), signal })
      } catch (error) {
        if (signal.aborted) throw aborted(signal, error)
        throw new WebError(`The web search request to the ChatGPT backend failed: ${scrub(error?.message ?? error)}`, 'WEB_PROVIDER_ERROR', { cause: error })
      }
      if (!response.ok) {
        let text = ''
        try { text = (await response.text()).slice(0, 4000) } catch { /* The status is enough. */ }
        throw failureFor(response.status, text)
      }
      if (!response.body) throw new WebError('The ChatGPT backend sent no answer body.', 'WEB_PROVIDER_ERROR')
      return resultFromOutput(await collectOutput(serverEvents(response.body, signal)))
    } catch (error) {
      if (error instanceof WebError) throw error
      if (signal.aborted) throw aborted(signal, error)
      throw new WebError(`The web search through the OpenAI account failed: ${scrub(error?.message ?? error)}`, 'WEB_PROVIDER_ERROR', { cause: error })
    }
  }
}

/** A pi-ai credential store over the one stored Codex grant. Search refreshes the token but never signs the user out. */
function grantStore(credentialsOf) {
  const service = () => {
    const credentials = credentialsOf()
    if (!credentials) throw new WebError(`The credential store is unavailable. ${SIGN_IN_AGAIN}`, 'WEB_PROVIDER_CREDENTIAL_MISSING')
    return credentials
  }
  const grant = record => record?.kind === 'grant' && record.payload && typeof record.payload === 'object' ? record.payload : undefined
  const own = id => id === 'openai-codex'
  return {
    read: async id => own(id) ? grant(await service().readRecord(CODEX_ACCOUNT_KEY)) : undefined,
    list: async () => [],
    modify: async (id, mutate) => {
      if (!own(id)) throw new WebError('Only the OpenAI account grant can be refreshed here.', 'WEB_PROVIDER_ERROR')
      return grant(await service().modifyRecord(CODEX_ACCOUNT_KEY, async current => {
        const next = await mutate(grant(current))
        return next === undefined ? undefined : { kind: 'grant', payload: next }
      }))
    },
    delete: async () => {},
  }
}

/**
 * Fresh access for the signed-in account, through the same token refresh the model runtime uses: pi-ai's own OAuth
 * refresh runs inside the credential record's exclusive write, so a rotated refresh token is never lost or used twice.
 * `loadModels` is replaceable for tests.
 */
export function codexAccountAuth(credentialsOf, { loadModels } = {}) {
  let models
  const load = loadModels ?? (async () => {
    const [{ createModels }, { openaiCodexProvider }] = await Promise.all([import('@earendil-works/pi-ai'), import('@earendil-works/pi-ai/providers/openai-codex')])
    const collection = createModels({ credentials: grantStore(credentialsOf), authContext: { env: async () => undefined, fileExists: async () => false } })
    collection.setProvider(openaiCodexProvider())
    return collection
  })
  return async () => {
    models ??= load().catch(error => { models = undefined; throw error })
    let resolution
    try { resolution = await (await models).getAuth('openai-codex') } catch (error) {
      if (error instanceof WebError) throw error
      throw new WebError(`The OpenAI account sign-in could not be refreshed. ${SIGN_IN_AGAIN}`, 'WEB_PROVIDER_CREDENTIAL_MISSING', { cause: error })
    }
    if (!resolution?.auth?.apiKey) throw new WebError(`The OpenAI account is not signed in. ${SIGN_IN_AGAIN}`, 'WEB_PROVIDER_CREDENTIAL_MISSING')
    const { apiKey, baseUrl, headers } = resolution.auth
    return { token: apiKey, ...(baseUrl ? { baseUrl } : {}), ...(headers ? { headers } : {}) }
  }
}

/**
 * Which provider answers a search now. The account is used only when it is the saved connection, signed in and enabled.
 * With the account chosen but not usable, a stored search key keeps the earlier behavior and no key means a clear
 * sign-in message instead of a missing-key error the user never asked about.
 */
export async function searchRoute(accounts, credentials, settings) {
  let access = null
  try { access = await accounts?.openaiAccess() } catch { /* Unreadable account state is not access. */ }
  if (access?.ready) return { route: 'openai' }
  if (access?.mode === 'openai' && await searchKeyConfigured(credentials, settings) !== true) return { route: 'blocked', reason: access.configured ? 'account-not-enabled' : 'account-login-required' }
  return { route: 'search-api' }
}

export const BLOCKED_MESSAGES = Object.freeze({
  'account-login-required': 'Web search uses your OpenAI account, which is not signed in. Sign in under Settings → Models & preferences, or choose API there and enter a search API key.',
  'account-not-enabled': 'Web search uses your OpenAI account, which is signed in but not enabled for research. Enable it under Settings → Models & preferences, or choose API there and enter a search API key.',
})

/** What the interface shows for web search: the account when it answers, otherwise the state of the search key. */
export async function webSearchStatus(accounts, credentials, settings) {
  const decision = await searchRoute(accounts, credentials, settings)
  if (decision.route === 'openai') return { provider: PROVIDER_LABEL, via: 'openai-account', ready: true }
  if (decision.route === 'blocked') return { provider: PROVIDER_LABEL, via: 'openai-account', ready: false, reason: decision.reason }
  return webSearchReadiness(credentials, searchKeyRef(settings))
}
