import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { WebError } from '@deepseek-ai/dsh-web'
import { DEEPSEEK_PROVIDER_ID } from '@deepseek-ai/dsh-web-search-deepseek'
import { CODEX_ACCOUNT_KEY } from '../src/autoqsar/codex-auth.js'
import { SEARCH_ROUTER_ID, SearchRouter, apply, neutralError } from '../src/autoqsar/web-search-plugin.js'
import { OpenAiAccountSearchProvider, codexAccountAuth, searchRequestBody, searchRoute, webSearchStatus } from '../src/autoqsar/web-search-openai.js'
import { runAutoqsar } from './helpers/required-recorder.mjs'

// Nothing here is a credential: the "token" is a structurally valid JWT carrying a made-up account id, unsigned, and every backend is a local fake.
const b64 = value => Buffer.from(JSON.stringify(value)).toString('base64url')
const fakeJwt = (account = 'acct-test') => `${b64({ alg: 'none' })}.${b64({ 'https://api.openai.com/auth': { chatgpt_account_id: account } })}.fake`
const TOKEN = fakeJwt()
const tick = () => new Promise(resolve => setTimeout(resolve, 0))
const code = async promise => { try { await promise } catch (error) { return error instanceof WebError ? error.code : `not a WebError: ${error}` } return 'resolved' }
const rejection = async promise => { try { await promise } catch (error) { return error } throw new Error('expected a rejection') }

const sse = events => events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')
const PAGE = 'PXR agonists are screened in cell assays. ([Example Journal](https://journal.example/a?utm_source=openai))\nA second claim. ([Other](https://other.example/b?utm_source=openai&x=1))'
const searchCall = { type: 'web_search_call', id: 'ws_1', status: 'completed', action: { type: 'search', query: 'pxr agonist assays', sources: [{ url: 'https://extra.example/page' }, { url: 'ftp://not-web.example/file' }, { url: 'https://journal.example/a' }] } }
const answer = { type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: PAGE, annotations: [
  { type: 'url_citation', start_index: PAGE.indexOf('([Example'), end_index: PAGE.indexOf('([Example') + 20, url: 'https://journal.example/a?utm_source=openai', title: 'Example Journal' },
  { type: 'url_citation', start_index: PAGE.indexOf('([Other'), end_index: PAGE.indexOf('([Other') + 20, url: 'https://other.example/b?utm_source=openai&x=1', title: 'Other' },
  { type: 'url_citation', start_index: PAGE.indexOf('([Other'), end_index: PAGE.indexOf('([Other') + 20, url: 'https://other.example/b?utm_source=openai&x=1', title: 'Other again' },
  { type: 'url_citation', start_index: 0, end_index: 3, url: 'javascript:alert(1)', title: 'Unsafe' },
] }] }
const fullStream = [
  { type: 'response.created', response: { status: 'in_progress' } },
  { type: 'response.output_item.added', item: { type: 'web_search_call', id: 'ws_1', status: 'in_progress' } },
  { type: 'response.output_item.done', item: searchCall },
  { type: 'response.output_item.done', item: answer },
  { type: 'response.completed', response: { id: 'resp_1', status: 'completed', output: [searchCall, answer] } },
]

async function backend(handler) {
  const requests = []
  const server = http.createServer((request, response) => {
    const chunks = []
    request.on('data', chunk => chunks.push(chunk))
    request.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      const record = { method: request.method, url: request.url, headers: request.headers, text, json: (() => { try { return JSON.parse(text) } catch { return undefined } })() }
      requests.push(record)
      handler(record, response)
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return { requests, baseUrl: `http://127.0.0.1:${server.address().port}/backend-api`, close: () => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve) }) }
}
const reply = (status, body, type = 'text/event-stream') => (_request, response) => { response.writeHead(status, { 'content-type': type }); response.end(body) }
const provider = (server, options = {}) => new OpenAiAccountSearchProvider({ getAuth: async () => ({ token: TOKEN }), baseUrl: server.baseUrl, ...options })

test('the request carries the hosted web_search tool with the account headers and the answer maps to cited sources', async t => {
  const server = await backend(reply(200, sse(fullStream)))
  t.after(server.close)
  const result = await provider(server).search({ query: 'pxr agonist assays', maxResults: 5 })
  assert.equal(server.requests.length, 1)
  const [request] = server.requests
  assert.equal(request.method, 'POST')
  assert.equal(request.url, '/backend-api/codex/responses')
  assert.equal(request.headers.authorization, `Bearer ${TOKEN}`)
  assert.equal(request.headers['chatgpt-account-id'], 'acct-test')
  assert.equal(request.headers['openai-beta'], 'responses=experimental')
  assert.equal(request.headers.accept, 'text/event-stream')
  assert.match(request.headers['content-type'], /^application\/json/)
  assert.ok(request.headers['session-id'] && request.headers['x-client-request-id'])
  assert.equal(request.json.stream, true)
  assert.equal(request.json.store, false)
  assert.deepEqual(request.json.tools, [{ type: 'web_search' }])
  assert.equal(request.json.model, 'gpt-5.6-luna')
  assert.deepEqual(request.json.reasoning, { effort: 'low', summary: 'auto' })
  assert.match(request.json.instructions, /web search backend/)
  assert.deepEqual(request.json.input, [{ role: 'user', content: [{ type: 'input_text', text: 'Web search query: pxr agonist assays' }] }])
  assert.equal(request.text.includes(TOKEN), false, 'the token travels only in the Authorization header')
  assert.deepEqual(result.sources, [
    { url: 'https://journal.example/a', title: 'Example Journal', snippet: 'PXR agonists are screened in cell assays.' },
    { url: 'https://other.example/b?x=1', title: 'Other', snippet: 'A second claim.' },
    { url: 'https://extra.example/page' },
  ])
  assert.equal(result.truncated, false)
  assert.equal(result.content, PAGE)
})

test('an answer is read from the finished items when the completion event carries no output, and the done spelling is accepted', async t => {
  const events = [
    { type: 'response.output_item.done', item: searchCall },
    { type: 'response.output_item.done', item: answer },
    { type: 'response.done', response: { status: 'completed' } },
  ]
  const server = await backend(reply(200, sse(events).replaceAll('\n', '\r\n')))
  t.after(server.close)
  const result = await provider(server).search({ query: 'pxr' })
  assert.deepEqual(result.sources.map(source => source.url), ['https://journal.example/a', 'https://other.example/b?x=1', 'https://extra.example/page'])
})

test('a refusal names the backend reason, never the token, and a missing tool is never presented as a search', async t => {
  const echoed = `Unsupported tool web_search for Bearer ${TOKEN} and key sk-abcdefghij123456`
  for (const [status, body, expectedCode, pattern] of [
    [400, JSON.stringify({ detail: echoed }), 'WEB_PROVIDER_ERROR', /refused the web search request \(HTTP 400\)[^]*Unsupported tool web_search[^]*hosted web_search tool may not be available/],
    [422, JSON.stringify({ error: { message: 'Unknown parameter: tools' } }), 'WEB_PROVIDER_ERROR', /Unknown parameter: tools/],
    [401, JSON.stringify({ detail: 'expired' }), 'WEB_PROVIDER_CREDENTIAL_MISSING', /did not accept the OpenAI account sign-in[^]*Sign in again/],
    [429, JSON.stringify({ error: { code: 'usage_limit_reached', message: 'The usage limit has been reached' } }), 'WEB_PROVIDER_ERROR', /usage limit[^]*Try again later/],
    [503, '<html>Cloudflare challenge</html>', 'WEB_PROVIDER_ERROR', /failed on the web search request \(HTTP 503\)\.$/],
  ]) {
    const server = await backend(reply(status, body, 'application/json'))
    try {
      const error = await rejection(provider(server).search({ query: 'q' }))
      assert.ok(error instanceof WebError)
      assert.equal(error.code, expectedCode, String(status))
      assert.match(error.message, pattern, String(status))
      assert.equal(error.message.includes(TOKEN), false)
      assert.equal(error.message.includes('sk-abcdefghij'), false)
    } finally { await server.close() }
  }
  const noSearch = await backend(reply(200, sse([{ type: 'response.output_item.done', item: answer }, { type: 'response.completed', response: { output: [answer] } }])))
  t.after(noSearch.close)
  await assert.rejects(provider(noSearch).search({ query: 'q' }), error => error instanceof WebError && /answered without running a web search/.test(error.message))
})

test('backend failure events and cut-off streams are errors, not empty results', async t => {
  for (const [events, pattern] of [
    [[{ type: 'error', code: 'rate_limit', message: 'slow down' }], /slow down/],
    [[{ type: 'response.failed', response: { error: { code: 'x', message: 'model overloaded' } } }], /model overloaded/],
    [[{ type: 'response.output_item.done', item: searchCall }], /ended the web search before an answer arrived/],
  ]) {
    const server = await backend(reply(200, sse(events)))
    try { await assert.rejects(provider(server).search({ query: 'q' }), error => error instanceof WebError && pattern.test(error.message)) } finally { await server.close() }
  }
})

test('the caller can cancel, a stalled backend times out, and an unsafe address never receives the token', async t => {
  const stalled = await backend(() => {})
  t.after(stalled.close)
  const controller = new AbortController()
  const pending = provider(stalled).search({ query: 'q' }, controller.signal)
  setTimeout(() => controller.abort(new Error('stop')), 30)
  assert.equal(await code(pending), 'WEB_ABORTED')
  assert.equal(await code(provider(stalled, { timeoutMs: 40 }).search({ query: 'q' })), 'WEB_SEARCH_TIMEOUT')
  assert.equal(await code(provider(stalled).search({ query: 'q' }, AbortSignal.abort())), 'WEB_ABORTED')

  let calls = 0
  const fetch = async () => { calls++; throw new Error('must not be reached') }
  for (const baseUrl of ['http://chatgpt.com/backend-api', 'https://user:pass@chatgpt.com/backend-api', 'ftp://chatgpt.com', 'not a url']) {
    assert.equal(await code(new OpenAiAccountSearchProvider({ getAuth: async () => ({ token: TOKEN }), fetch, baseUrl }).search({ query: 'q' })), 'WEB_PROVIDER_ERROR', baseUrl)
  }
  assert.equal(calls, 0)
  // Redirects are errors so the Authorization header can never be forwarded elsewhere.
  let init
  await code(new OpenAiAccountSearchProvider({ getAuth: async () => ({ token: TOKEN }), fetch: async (_url, options) => { init = options; throw new Error('stop') } }).search({ query: 'q' }))
  assert.equal(init.redirect, 'error')
  assert.equal(await code(provider(stalled).search({ query: '   ' })), 'WEB_PROVIDER_ERROR')
  assert.equal(await code(provider(stalled).search({ query: 'x'.repeat(2001) })), 'WEB_PROVIDER_ERROR')
  assert.equal(await code(new OpenAiAccountSearchProvider({ getAuth: async () => ({ token: '' }) }).search({ query: 'q' })), 'WEB_PROVIDER_CREDENTIAL_MISSING')
  assert.equal(await code(new OpenAiAccountSearchProvider({ getAuth: async () => ({ token: 'not-a-jwt' }), fetch }).search({ query: 'q' })), 'WEB_PROVIDER_CREDENTIAL_MISSING')
  assert.equal(searchRequestBody('q', 'm').tools[0].type, 'web_search')
})

function credentialsService(initial) {
  let record = initial
  const calls = []
  return { calls, current: () => record,
    async readRecord(key) { calls.push(['read', key]); return record },
    async modifyRecord(key, mutate) { calls.push(['modify', key]); const next = await mutate(record); if (next !== undefined) record = next; return record } }
}
function withFetch(t, handler) {
  const previous = globalThis.fetch
  globalThis.fetch = async (input, init) => handler(typeof input === 'string' || input instanceof URL ? String(input) : input.url, init)
  t.after(() => { globalThis.fetch = previous })
}
const grant = (overrides = {}) => ({ kind: 'grant', payload: { type: 'oauth', access: TOKEN, refresh: 'FAKE-REFRESH-OLD', expires: Date.now() + 3_600_000, accountId: 'acct-test', ...overrides } })

test('a fresh grant yields its access token without any network call or write', async t => {
  withFetch(t, url => { throw new Error(`unexpected request to ${url}`) })
  const credentials = credentialsService(grant())
  const auth = await codexAccountAuth(() => credentials)()
  assert.equal(auth.token, TOKEN)
  assert.deepEqual(credentials.calls.map(call => call[0]).filter(kind => kind === 'modify'), [])
  assert.equal(credentials.calls[0][1], CODEX_ACCOUNT_KEY)
})

test('an expired grant is refreshed inside the credential record write and the rotated grant is stored', async t => {
  const renewed = fakeJwt('acct-test')
  const requests = []
  withFetch(t, (url, init) => {
    requests.push({ url, body: String(init.body) })
    return new Response(JSON.stringify({ access_token: renewed, refresh_token: 'FAKE-REFRESH-NEW', expires_in: 3600 }), { status: 200, headers: { 'content-type': 'application/json' } })
  })
  const credentials = credentialsService(grant({ expires: 1, access: 'stale' }))
  const auth = await codexAccountAuth(() => credentials)()
  assert.equal(auth.token, renewed)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, 'https://auth.openai.com/oauth/token')
  assert.match(requests[0].body, /grant_type=refresh_token/)
  assert.match(requests[0].body, /refresh_token=FAKE-REFRESH-OLD/)
  assert.deepEqual(credentials.calls.map(call => call[0]).filter(kind => kind === 'modify'), ['modify'])
  assert.equal(credentials.current().kind, 'grant')
  assert.equal(credentials.current().payload.refresh, 'FAKE-REFRESH-NEW')
  assert.equal(credentials.current().payload.access, renewed)
  assert.ok(credentials.current().payload.expires > Date.now())
  // The next search reuses it without refreshing again.
  assert.equal((await codexAccountAuth(() => credentials)()).token, renewed)
  assert.equal(requests.length, 1)
})

test('no grant, a failed refresh and a missing credential store all ask for a new sign-in without leaking the refresh token', async t => {
  withFetch(t, () => new Response('invalid FAKE-REFRESH-OLD', { status: 400 }))
  assert.equal(await code(codexAccountAuth(() => credentialsService(undefined))()), 'WEB_PROVIDER_CREDENTIAL_MISSING')
  assert.equal(await code(codexAccountAuth(() => undefined)()), 'WEB_PROVIDER_CREDENTIAL_MISSING')
  const error = await rejection(codexAccountAuth(() => credentialsService(grant({ expires: 1 })))())
  assert.ok(error instanceof WebError)
  assert.equal(error.code, 'WEB_PROVIDER_CREDENTIAL_MISSING')
  assert.match(error.message, /could not be refreshed[^]*Sign in again/)
  assert.equal(error.message.includes('FAKE-REFRESH-OLD'), false)
  // An API-key record is not a Codex grant.
  assert.equal(await code(codexAccountAuth(() => credentialsService({ kind: 'api-key', key: 'x' }))()), 'WEB_PROVIDER_CREDENTIAL_MISSING')
})

function routing({ mode = 'api', configured = false, enabled = false, searchKey = false, openaiFails = false } = {}) {
  const calls = []
  const accounts = { mode: () => mode, openaiAccess: async () => ({ mode, configured, enabled, ready: mode === 'openai' && configured && enabled }) }
  const credentials = { describe: async ref => { assert.equal(ref, 'DEEPSEEK_API_KEY'); return { configured: searchKey } } }
  const searchApi = { id: 'search-api', available: () => true, search: async request => { calls.push(['search-api', request.query]); return { sources: [{ url: 'https://search-api.example/' }], truncated: false } } }
  const openai = { search: async request => { calls.push(['openai', request.query]); if (openaiFails) throw new WebError('The ChatGPT backend refused the web search request (HTTP 400).', 'WEB_PROVIDER_ERROR'); return { sources: [{ url: 'https://openai.example/' }], truncated: false } } }
  return { calls, accounts, credentials, router: new SearchRouter({ searchApi: () => searchApi, openai, accounts: () => accounts, credentials: () => credentials }) }
}

test('a search goes through the OpenAI account only when that is the saved, signed-in and enabled connection', async () => {
  const api = routing({ mode: 'api', configured: true, enabled: true, searchKey: true })
  assert.equal((await api.router.search({ query: 'a' })).sources[0].url, 'https://search-api.example/')
  assert.deepEqual(api.calls, [['search-api', 'a']], 'a signed-in account does not change the API choice')

  const account = routing({ mode: 'openai', configured: true, enabled: true })
  assert.equal((await account.router.search({ query: 'b' })).sources[0].url, 'https://openai.example/')
  assert.deepEqual(account.calls, [['openai', 'b']], 'no search API key is needed')

  const keep = routing({ mode: 'openai', configured: false, searchKey: true })
  await keep.router.search({ query: 'c' })
  assert.deepEqual(keep.calls, [['search-api', 'c']], 'an unusable account keeps the earlier search-API behavior when its key is stored')
})

test('an unusable account with no search key gets a sign-in message, and a failed account search is never retried elsewhere', async () => {
  for (const [options, pattern] of [
    [{ mode: 'openai', configured: false }, /not signed in/],
    [{ mode: 'openai', configured: true, enabled: false }, /not enabled for research/],
  ]) {
    const f = routing(options)
    const error = await rejection(f.router.search({ query: 'q' }))
    assert.ok(error instanceof WebError)
    assert.equal(error.code, 'WEB_PROVIDER_CREDENTIAL_MISSING')
    assert.match(error.message, pattern)
    assert.match(error.message, /choose API there and enter a search API key/)
    assert.doesNotMatch(error.message, /deepseek/i)
    assert.deepEqual(f.calls, [])
  }
  const failing = routing({ mode: 'openai', configured: true, enabled: true, searchKey: true, openaiFails: true })
  await assert.rejects(failing.router.search({ query: 'q' }), /refused the web search request/)
  assert.deepEqual(failing.calls, [['openai', 'q']], 'The search API is not asked after the account search failed')

  const missing = new SearchRouter({ searchApi: () => undefined, openai: {}, accounts: () => ({ mode: () => 'api', openaiAccess: async () => ({ mode: 'api', ready: false }) }), credentials: () => ({ describe: async () => ({ configured: false }) }) })
  assert.equal(missing.available(), false)
  assert.equal(await code(missing.search({ query: 'q' })), 'WEB_PROVIDER_UNAVAILABLE')
  assert.equal(new SearchRouter({ searchApi: () => undefined, openai: {}, accounts: () => ({ mode: () => 'openai' }), credentials: () => undefined }).available(), true)
  assert.equal(new SearchRouter({ searchApi: () => ({ available: () => true }), openai: {}, accounts: () => undefined, credentials: () => undefined }).available(), true)
})

test('the interface status says which connection answers search and what is missing', async () => {
  const status = options => { const f = routing(options); return webSearchStatus(f.accounts, f.credentials) }
  assert.deepEqual(await status({ mode: 'openai', configured: true, enabled: true }), { provider: 'OpenAI account', via: 'openai-account', ready: true })
  assert.deepEqual(await status({ mode: 'openai', configured: false }), { provider: 'OpenAI account', via: 'openai-account', ready: false, reason: 'account-login-required' })
  assert.deepEqual(await status({ mode: 'openai', configured: true, enabled: false }), { provider: 'OpenAI account', via: 'openai-account', ready: false, reason: 'account-not-enabled' })
  assert.deepEqual(await status({ mode: 'api', searchKey: true }), { provider: 'search-api', credential: 'DEEPSEEK_API_KEY', ready: true })
  assert.deepEqual(await status({ mode: 'api', searchKey: false }), { provider: 'search-api', credential: 'DEEPSEEK_API_KEY', ready: false })
  assert.deepEqual(await searchRoute(undefined, undefined), { route: 'search-api' })
})

test('errors from the search service are provider-neutral and keep their code and cause', async () => {
  const cases = [
    ['DeepSeek API error (HTTP 401)', 'WEB_PROVIDER_ERROR', /^Search API error \(HTTP 401\)$/],
    ['DeepSeek search request failed: TypeError: fetch failed', 'WEB_PROVIDER_ERROR', /^Search request failed/],
    ['DeepSeek search aborted', 'WEB_ABORTED', /^Search aborted$/],
    ['DeepSeek search has no API key for "DEEPSEEK_API_KEY"; store it through the credentials service', 'WEB_PROVIDER_ERROR', /^Web search has no API key\. Enter a search API key/],
  ]
  for (const [message, code, expected] of cases) {
    const cause = new WebError(message, code)
    const router = new SearchRouter({ searchApi: () => ({ available: () => true, search: async () => { throw cause } }), openai: {}, accounts: () => ({ mode: () => 'api', openaiAccess: async () => ({ mode: 'api', ready: false }) }), credentials: () => ({ describe: async () => ({ configured: true }) }) })
    const error = await rejection(router.search({ query: 'q' }))
    assert.ok(error instanceof WebError)
    assert.equal(error.code, code)
    assert.match(error.message, expected)
    assert.doesNotMatch(error.message, /deepseek/i)
    assert.equal(error.cause, cause)
  }
  // An error that is not a WebError passes through untouched.
  const plain = new Error('boom')
  assert.equal(neutralError(plain), plain)
})

test('the plugin registers one router that finds the search-API provider at search time', async () => {
  const registered = []
  const providers = new Map()
  const ctx = { web: { searchProviders: providers, registerSearchProvider: provider => { registered.push(provider); return () => {} } }, get: () => undefined }
  apply(ctx)
  assert.equal(registered.length, 1)
  assert.equal(registered[0].id, SEARCH_ROUTER_ID)
  assert.equal(registered[0].available(), false, 'no search-API provider mounted yet and the account is not chosen')
  providers.set(DEEPSEEK_PROVIDER_ID, { available: () => true, search: async () => ({ sources: [], truncated: false }) })
  assert.equal(registered[0].available(), true)
})

test('shipped runtime: the one configured search provider routes by the saved connection, with no network', { timeout: 60000 }, async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'qsar-search-runtime-'))
  const saved = new Map(['DSH_HOME', 'AUTOQSAR_HOME', 'AUTOQSAR_DESKTOP_PLUGIN', 'AUTOQSAR_CAPTURE_PLUGIN', 'DSH_TELEMETRY_DISABLED', 'DEEPSEEK_API_KEY'].map(key => [key, process.env[key]]))
  delete process.env.DEEPSEEK_API_KEY
  const previousFetch = globalThis.fetch
  const seen = []
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url)
    if (['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return previousFetch(input, init)
    seen.push({ url: url.href, authorization: new Headers(init?.headers).get('authorization'), body: init?.body ? JSON.parse(String(init.body)) : undefined })
    if (url.href === 'https://chatgpt.com/backend-api/codex/responses') return new Response(sse(fullStream), { status: 200, headers: { 'content-type': 'text/event-stream' } })
    if (url.href === 'https://api.deepseek.com/anthropic/v1/messages') return new Response(JSON.stringify({ content: [{ type: 'web_search_tool_result', content: [{ type: 'web_search_result', url: 'https://deepseek.example/hit', title: 'DeepSeek hit' }] }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    throw new Error(`External request is forbidden in this fixture: ${url.href}`)
  }
  let runtime
  t.after(async () => {
    try { await runtime?.shutdown.shutdown(0) } finally {
      globalThis.fetch = previousFetch
      for (const [key, value] of saved) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
      fs.rmSync(home, { recursive: true, force: true })
    }
  })
  runtime = await runAutoqsar({ home })
  const { ctx } = runtime, accounts = ctx.get('autoqsarAccounts')
  assert.equal(ctx.web.searchProviderId, SEARCH_ROUTER_ID, 'the composition names the router as the search provider')
  assert.ok(ctx.web.searchProviders.has(SEARCH_ROUTER_ID) && ctx.web.searchProviders.has(DEEPSEEK_PROVIDER_ID))

  // API is the saved choice: a signed-in account is not used, and the stored search API key is.
  await ctx.credentials.modifyRecord(CODEX_ACCOUNT_KEY, async () => grant())
  await accounts.codex.enable()
  await ctx.credentials.set('DEEPSEEK_API_KEY', 'test-value-not-a-real-key')
  seen.length = 0
  const viaSearchApi = await ctx.web.search({ query: 'pxr agonist', maxResults: 5 })
  assert.deepEqual(viaSearchApi.sources.map(source => source.url), ['https://deepseek.example/hit'])
  assert.deepEqual(seen.map(request => request.url), ['https://api.deepseek.com/anthropic/v1/messages'])

  seen.length = 0
  await accounts.setMode('openai')
  await tick()
  const viaAccount = await ctx.web.search({ query: 'pxr agonist assays', maxResults: 2 })
  assert.deepEqual(seen.map(request => request.url), ['https://chatgpt.com/backend-api/codex/responses'], 'one request, to the ChatGPT backend only')
  assert.equal(seen[0].authorization, `Bearer ${TOKEN}`, 'the stored grant supplied the token')
  assert.deepEqual(seen[0].body.tools, [{ type: 'web_search' }])
  assert.deepEqual(viaAccount.sources.map(source => source.url), ['https://journal.example/a', 'https://other.example/b?x=1'])
  assert.equal(viaAccount.truncated, true, 'the seam still caps to maxResults')

  // Signed out with the account chosen: the stored search API key keeps search working as before.
  seen.length = 0
  await accounts.action('codex/disable', {})
  await tick()
  await ctx.web.search({ query: 'fallback to stored key' })
  assert.deepEqual(seen.map(request => request.url), ['https://api.deepseek.com/anthropic/v1/messages'])
  // With no search API key either, the message points at the sign-in rather than at a key the user never asked for.
  await ctx.credentials.unset('DEEPSEEK_API_KEY')
  // A key supplied by the developer's own user-level .env files would still count as configured; the branch is also covered with fakes above.
  if (!(await ctx.credentials.describe('DEEPSEEK_API_KEY')).configured) await assert.rejects(ctx.web.search({ query: 'no route' }), error => error instanceof WebError && error.code === 'WEB_PROVIDER_CREDENTIAL_MISSING' && /signed in but not enabled for research/.test(error.message))
})
