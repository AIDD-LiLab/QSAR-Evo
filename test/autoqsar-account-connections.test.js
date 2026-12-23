import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer, request as httpRequest } from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AccountConnections, normalizeClaudeConnection } from '../src/autoqsar/account-connections.js'
import { CODEX_ACCOUNT_KEY } from '../src/autoqsar/codex-auth.js'
import { runAutoqsar } from './helpers/required-recorder.mjs'
import { createDesktopHandler } from '../src/autoqsar/desktop-plugin.js'
import { modelReadiness } from '../src/autoqsar/model-readiness.js'
import { getResearchStore } from '../src/autoqsar/research-store.js'
import { getRecorder } from '../src/autoqsar/recorder.js'

const tick = () => new Promise(resolve => setTimeout(resolve, 0))
function deferred() { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
function fixture(initial = {}) {
  let value = { claude: normalizeClaudeConnection(initial) }, probeResult = { authState: 'signed-in', version: '2.1.296', authMethod: 'claude.ai' }
  let probeHandler, updateHandler, current = { provider: 'claude-code', model: 'sonnet' }, routable = true
  const watches = new Set(), routes = new Set(), probes = [], codexCalls = [], writes = []
  let codexStatus = { configured: false, enabled: false, state: 'idle' }
  const codex = { status: async () => ({ ...codexStatus }), dispose: async () => {} }
  for (const method of ['begin', 'respond', 'cancel', 'enable', 'disable']) codex[method] = async input => { codexCalls.push({ method, input }); return codexStatus }
  const scope = {
    get: () => structuredClone(value),
    watch(fn) { watches.add(fn); return () => watches.delete(fn) },
    async update(patch) { await updateHandler?.(patch); value = { ...value, ...(patch.mode === undefined ? {} : { mode: patch.mode }), claude: normalizeClaudeConnection({ ...value.claude, ...patch.claude }) }; writes.push(structuredClone(value)); for (const fn of watches) fn() },
  }
  const streamed = []
  let streamHandler
  const ctx = {
    settings: { register: (ns, schema, options) => { assert.equal(ns, 'autoqsar-accounts'); options.validate(value); return scope } },
    llm: {
      registerAdapter(names) { for (const route of names) routes.add(route); const remove = () => routes.delete('claude-code'); remove.replace = next => { routes.delete('claude-code'); for (const route of next) routes.add(route) }; return remove },
      async *stream(options) { streamed.push(options); yield* streamHandler ? streamHandler(options) : [{ type: 'text-delta', index: 0, text: 'ok' }, { type: 'finish', reason: { kind: 'stop' } }] },
    },
    apiProxy: { sessions: { models: async () => ({ result: { ok: true, value: { current, routable } } }) } },
    get(name) { return this[name] },
  }
  const accounts = new AccountConnections(ctx, {
    codex,
    resolve: executable => executable === 'missing' ? undefined : executable || 'C:/Tools/claude.exe',
    probe: async input => { probes.push(input); return probeHandler ? probeHandler(input) : probeResult },
  })
  ctx.autoqsarAccounts = accounts
  return { accounts, ctx, probes, codexCalls, routes, writes, scope, streamed, onStream: fn => { streamHandler = fn },
    setProbe: result => { probeResult = result }, onProbe: fn => { probeHandler = fn }, onUpdate: fn => { updateHandler = fn },
    setCodex: status => { codexStatus = status }, setRoute: (route, available = true) => { current = route; routable = available },
  }
}

test('account startup and status never log in or probe CLI authentication; check and enable are separate actions', async t => {
  const f = fixture()
  t.after(() => f.accounts.dispose())
  await f.accounts.status(); await f.accounts.status()
  assert.equal(f.probes.length, 0)
  assert.deepEqual(f.codexCalls, [])
  assert.equal(f.routes.size, 0)
  const checked = await f.accounts.action('claude/check', {})
  assert.equal(checked.claude.authState, 'signed-in')
  assert.equal(checked.claude.enabled, false)
  assert.equal(f.routes.size, 0)
  assert.equal(f.probes.length, 1)
  const enabled = await f.accounts.action('claude/enable', { model: 'opus', timeoutSeconds: 240 })
  assert.equal(enabled.claude.enabled, true)
  assert.deepEqual([...f.routes], ['claude-code'])
  assert.equal(enabled.claude.model, 'opus')
  assert.equal(enabled.claude.timeoutSeconds, 240)
  await f.accounts.action('codex/login', {})
  assert.deepEqual(f.codexCalls.map(call => call.method), ['begin'])
})

test('repeated disable leaves a fresh generation and explicit check works afterward', async t => {
  const f = fixture()
  t.after(() => f.accounts.dispose())
  f.onProbe(async input => { assert.equal(input.signal.aborted, false); return { authState: 'signed-in' } })
  await f.accounts.disableClaude(); await f.accounts.disableClaude()
  const checked = await f.accounts.checkClaude()
  assert.equal(checked.claude.authState, 'signed-in')
  await f.accounts.checkClaude({}, true)
  const old = f.accounts.generation
  await f.accounts.disableClaude()
  assert.equal(old.signal.aborted, true)
  assert.equal(f.routes.size, 0)
  assert.equal((await f.accounts.checkClaude()).claude.enabled, false)
})

test('disabling during a slow authentication check prevents late route activation', async t => {
  const f = fixture(), probe = deferred()
  t.after(() => f.accounts.dispose())
  f.onProbe(() => probe.promise)
  const checking = f.accounts.checkClaude({}, true)
  const checked = assert.rejects(checking, /connection changed/)
  await tick()
  await f.accounts.disableClaude()
  probe.resolve({ authState: 'signed-in' })
  await checked
  assert.equal((await f.accounts.status()).claude.enabled, false)
  assert.equal(f.routes.size, 0)
})

test('disable wins when an earlier successful check is still saving its settings', async t => {
  const f = fixture(), write = deferred(), entered = deferred()
  t.after(() => f.accounts.dispose())
  f.onUpdate(async patch => { if (patch.claude.enabled) { entered.resolve(); await write.promise } })
  const checking = f.accounts.checkClaude({}, true)
  const checked = assert.rejects(checking, /connection changed/)
  await entered.promise
  const disabling = f.accounts.disableClaude()
  write.resolve()
  await Promise.all([checked, disabling])
  assert.equal((await f.accounts.status()).claude.enabled, false)
  assert.equal((await f.accounts.status()).claude.authState, 'unknown')
  assert.equal(f.routes.size, 0)
})

test('disposing during a delayed settings write never re-registers a Claude route or renews its aborted generation', async t => {
  const f = fixture(), write = deferred(), entered = deferred()
  t.after(() => f.accounts.dispose())
  let registrations = 0
  const register = f.ctx.llm.registerAdapter
  f.ctx.llm.registerAdapter = (...args) => { registrations++; return register(...args) }
  f.onUpdate(async () => { entered.resolve(); await write.promise })
  const rejected = assert.rejects(f.accounts.checkClaude({}, true), error => error.code === 'AUTOQSAR_ACCOUNT_CONNECTION' && /closed/.test(error.message))
  await entered.promise
  const generation = f.accounts.generation
  await f.accounts.dispose()
  write.resolve()
  await rejected
  assert.equal(registrations, 0)
  assert.equal(f.routes.size, 0)
  assert.equal(f.accounts.generation, generation)
  assert.equal(generation.signal.aborted, true)
})

test('changing a checked model does not implicitly enable it; missing login disables an active route', async t => {
  const f = fixture()
  t.after(() => f.accounts.dispose())
  await f.accounts.checkClaude({}, true)
  assert.equal((await f.accounts.checkClaude({ model: 'claude-new' })).claude.enabled, false)
  assert.equal(f.routes.size, 0)
  await f.accounts.checkClaude({}, true)
  f.setProbe({ authState: 'signed-out' })
  assert.equal((await f.accounts.checkClaude()).claude.enabled, false)
  assert.equal(f.routes.size, 0)
  await assert.rejects(f.accounts.checkClaude({}, true), /Complete claude auth login/)
})

test('session readiness checks only its selected account route and requires explicit enable', async t => {
  const f = fixture()
  t.after(() => f.accounts.dispose())
  assert.equal((await modelReadiness(f.ctx, 'session-A')).reason, 'account-connection-disabled')
  assert.equal(f.probes.length, 0)
  await f.accounts.checkClaude({}, true)
  assert.deepEqual(await modelReadiness(f.ctx, 'session-A'), { provider: 'claude-code', model: 'sonnet', state: 'configured', verification: 'not-tested' })
  f.setProbe({ authState: 'signed-out' })
  assert.equal((await modelReadiness(f.ctx, 'session-A')).reason, 'account-login-required')
  const probeCount = f.probes.length
  f.setRoute({ provider: 'openai-codex', model: 'gpt-current' })
  f.setCodex({ configured: true, enabled: false, state: 'ready' })
  assert.equal((await modelReadiness(f.ctx, 'session-A')).reason, 'account-login-required')
  f.setCodex({ configured: true, enabled: true, state: 'ready' })
  assert.equal((await modelReadiness(f.ctx, 'session-A')).state, 'configured')
  assert.equal(f.probes.length, probeCount)
  f.setRoute({ provider: 'claude-code', model: 'sonnet' }, false)
  assert.equal((await modelReadiness(f.ctx, 'session-A')).reason, 'provider-unavailable')
  assert.equal(f.probes.length, probeCount)
})

test('CLI failures and unexpected metadata cannot expose raw diagnostics or credential values', async t => {
  const f = fixture(), secret = 'do-not-expose-private-token'
  t.after(() => f.accounts.dispose())
  f.setProbe({ authState: 'signed-in', version: secret, authMethod: secret, token: secret, email: 'private@example.test' })
  const result = await f.accounts.checkClaude()
  assert.doesNotMatch(JSON.stringify(result), /private-token|private@example/)
  f.onProbe(async () => { throw new Error(secret) })
  await assert.rejects(f.accounts.checkClaude(), error => !error.message.includes(secret) && /could not be checked/.test(error.message))
  assert.throws(() => normalizeClaudeConnection({ apiKey: secret }), /Only a local executable/)
  assert.throws(() => normalizeClaudeConnection({ executable: 'claude\nsecret' }), /absolute path/)
})

test('the connection mode defaults to API, is saved by an explicit choice, notifies listeners and rejects anything else', async t => {
  const f = fixture()
  t.after(() => f.accounts.dispose())
  assert.equal((await f.accounts.status()).mode, 'api')
  const seen = []
  const unlisten = f.accounts.onChange(() => seen.push(f.accounts.mode()))
  const chosen = await f.accounts.action('mode/set', { mode: 'openai' })
  assert.equal(chosen.mode, 'openai')
  assert.deepEqual(f.writes.at(-1).mode, 'openai')
  await tick()
  assert.deepEqual(seen, ['openai'])
  for (const bad of ['claude', '', null, 5, {}]) await assert.rejects(f.accounts.action('mode/set', { mode: bad }), /Choose API or OpenAI account/)
  assert.equal(f.accounts.mode(), 'openai', 'a refused choice changes nothing')
  assert.equal((await f.accounts.action('mode/set', { mode: 'api' })).mode, 'api')
  // Codex actions also notify, since signing in or out changes what the Recorder may use.
  await f.accounts.action('codex/enable', {})
  await tick()
  assert.equal(seen.length, 3)
  unlisten()
  await f.accounts.action('mode/set', { mode: 'openai' })
  assert.equal(seen.length, 3)
  // The mode does not touch the Claude Code route or its settings.
  assert.equal(f.routes.size, 0)
  assert.equal((await f.accounts.status()).claude.enabled, false)
})

test('an unreadable saved mode is the API and a listener failure never breaks an account action', async t => {
  const f = fixture()
  t.after(() => f.accounts.dispose())
  await f.scope.update({ mode: 'something-old' })
  assert.equal(f.accounts.mode(), 'api')
  f.accounts.onChange(() => { throw new Error('listener bug') })
  f.accounts.onChange(() => Promise.reject(new Error('async listener bug')))
  assert.equal((await f.accounts.action('mode/set', { mode: 'openai' })).mode, 'openai')
})

test('the OpenAI account is usable only when it is chosen, signed in and enabled', async t => {
  const f = fixture()
  t.after(() => f.accounts.dispose())
  const states = [[{ configured: false, enabled: false, state: 'idle' }, false], [{ configured: true, enabled: false, state: 'ready' }, false], [{ configured: true, enabled: true, state: 'ready' }, true]]
  for (const mode of ['api', 'openai']) {
    await f.accounts.setMode(mode)
    for (const [codex, usable] of states) {
      f.setCodex(codex)
      const access = await f.accounts.openaiAccess()
      assert.equal(access.mode, mode)
      assert.equal(access.ready, mode === 'openai' && usable, `${mode} ${JSON.stringify(codex)}`)
    }
  }
  f.accounts.codex.status = async () => { throw new Error('credentials unavailable') }
  assert.equal((await f.accounts.openaiAccess()).ready, false)
})

test('one account turn is a tool-less user message on the openai-codex route; refusal and failures never leak provider text', async t => {
  const f = fixture()
  t.after(() => f.accounts.dispose())
  const request = { model: 'gpt-5.4-mini', system: 'Return JSON only.', user: '{"events":[]}' }
  await assert.rejects(f.accounts.complete(request), /Sign in with your OpenAI account/)
  assert.equal(f.streamed.length, 0)
  await f.accounts.setMode('openai')
  f.setCodex({ configured: true, enabled: false, state: 'ready' })
  await assert.rejects(f.accounts.complete(request), /Sign in with your OpenAI account/)
  f.setCodex({ configured: true, enabled: true, state: 'ready' })
  f.onStream(async function* () { yield { type: 'text-delta', index: 0, text: '{"status":' }; yield { type: 'reasoning-delta', index: 1, text: 'private reasoning' }; yield { type: 'text-delta', index: 0, text: '"skip","records":[]}' }; yield { type: 'finish', reason: { kind: 'stop' } } })
  const controller = new AbortController()
  assert.equal(await f.accounts.complete({ ...request, signal: controller.signal }), '{"status":"skip","records":[]}')
  const sent = f.streamed.at(-1)
  assert.equal(sent.provider, 'openai-codex')
  assert.equal(sent.model, 'gpt-5.4-mini')
  assert.equal(sent.system, 'Return JSON only.')
  assert.equal(sent.tools, undefined)
  assert.equal(sent.signal, controller.signal)
  assert.equal(sent.messages.length, 1)
  assert.equal(sent.messages[0].role, 'user')
  assert.deepEqual(sent.messages[0].content, [{ type: 'text', text: '{"events":[]}' }])
  for (const [kind, expected] of [['error', /request failed/], ['aborted', /cancelled/], ['max-tokens', /output limit/]]) {
    f.onStream(async function* () { yield { type: 'text-delta', index: 0, text: 'partial' }; yield { type: 'finish', reason: { kind, failure: { message: 'Bearer provider-secret-token' } } } })
    await assert.rejects(f.accounts.complete(request), error => expected.test(error.message) && !/provider-secret-token/.test(error.message) && error.code === 'AUTOQSAR_ACCOUNT_CONNECTION')
  }
  // A refusal that names the problem (here an unsupported model) is shown; anything that looks like a credential or an address is not.
  f.onStream(async function* () { yield { type: 'finish', reason: { kind: 'error', failure: { message: "Codex error: The 'gpt-x' model is not supported when using Codex with a ChatGPT account.", code: 'PI_AI_ERROR' } } } })
  await assert.rejects(f.accounts.complete(request), error => /request failed: The 'gpt-x' model is not supported when using Codex with a ChatGPT account\. Check the sign-in and the chosen model/.test(error.message))
  for (const message of ['Codex error: see https://chatgpt.com/x', 'Codex error: Bearer abc', `Codex error: ${'x'.repeat(250)}`, 'Codex error: badbyte', 'Codex error: eyJhbGciOiJIUzI1NiJ9abcdef']) {
    f.onStream(async function* () { yield { type: 'finish', reason: { kind: 'error', failure: { message } } } })
    await assert.rejects(f.accounts.complete(request), error => /^The OpenAI account request failed\. Check the sign-in/.test(error.message), message)
  }
  await assert.rejects(f.accounts.complete({ ...request, model: '' }), /needs a model and text/)
  await assert.rejects(f.accounts.complete({ ...request, user: undefined }), /needs a model and text/)
  await f.accounts.dispose()
  await assert.rejects(f.accounts.complete(request), /closed/)
})

async function httpFixture(t, accounts, extra = {}) {
  const handler = createDesktopHandler({ store: {}, recorder: { readiness: () => ({ required: true, configured: false, state: 'configuration-required' }) }, accounts, catalog: { items: [] }, ...extra })
  const server = createServer((req, res) => { void handler(req, res) })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) })
  return (route, { method = 'GET', data, headers = {} } = {}) => new Promise((resolve, reject) => {
    const req = httpRequest(`${origin}${route}`, { method, headers: { ...(method === 'POST' ? { 'Content-Type': 'application/json', 'X-AutoQSAR-Request': '1', Origin: origin } : {}), ...headers } }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject); req.end(data === undefined ? undefined : JSON.stringify(data))
  })
}

test('account HTTP status is read-only; login actions require local origin, POST, JSON and request marker', async t => {
  const f = fixture(), request = await httpFixture(t, f.accounts)
  t.after(() => f.accounts.dispose())
  assert.equal((await request('/autoqsar/api/accounts')).status, 200)
  assert.deepEqual(f.codexCalls, [])
  assert.equal(f.probes.length, 0)
  const url = '/autoqsar/api/accounts/codex/login'
  for (const options of [
    {},
    { method: 'POST', data: {}, headers: { Origin: 'https://evil.example' } },
    { method: 'POST', data: {}, headers: { 'X-AutoQSAR-Request': '' } },
    { method: 'POST', data: {}, headers: { 'Content-Type': 'text/plain' } },
    { method: 'POST', data: {}, headers: { Host: 'evil.example' } },
    { method: 'POST', data: {}, headers: { 'Sec-Fetch-Site': 'cross-site' } },
    { method: 'POST', data: [] },
  ]) assert.ok((await request(url, options)).status >= 400)
  assert.deepEqual(f.codexCalls, [])
  const accepted = await request(url, { method: 'POST', data: {} })
  assert.equal(accepted.status, 200)
  assert.equal(accepted.headers['cache-control'], 'no-store')
  assert.deepEqual(f.codexCalls.map(call => call.method), ['begin'])
})

test('the connection choice is a guarded POST, an invalid one is refused, and Recorder state is refreshed from the account before it is reported', async t => {
  let refreshed = 0
  const f = fixture(), request = await httpFixture(t, f.accounts, { refreshConnection: async () => { refreshed++ } })
  t.after(() => f.accounts.dispose())
  const url = '/autoqsar/api/accounts/mode/set'
  assert.ok((await request(url)).status >= 400, 'a GET cannot change the choice')
  assert.ok((await request(url, { method: 'POST', data: { mode: 'openai' }, headers: { Origin: 'https://evil.example' } })).status >= 400)
  assert.equal(f.accounts.mode(), 'api')
  const refused = await request(url, { method: 'POST', data: { mode: 'claude' } })
  assert.ok(refused.status >= 400)
  assert.match(refused.text, /Choose API or OpenAI account/)
  const missing = await request(url, { method: 'POST', data: {} })
  assert.ok(missing.status >= 400)
  assert.equal(f.accounts.mode(), 'api')
  const accepted = await request(url, { method: 'POST', data: { mode: 'openai' } })
  assert.equal(accepted.status, 200)
  assert.equal(JSON.parse(accepted.text).mode, 'openai')
  assert.equal(f.accounts.mode(), 'openai')
  assert.equal(refreshed, 0)
  assert.equal((await request('/autoqsar/api/recorder/readiness')).status, 200)
  assert.equal(refreshed, 1)
})

test('account HTTP errors mask a submitted OAuth answer even if an underlying service echoes it', async t => {
  const secret = 'authorization-response-secret'
  const request = await httpFixture(t, { action: async (_, input) => { throw new Error(`Rejected ${input.value}`) } })
  const response = await request('/autoqsar/api/accounts/codex/answer', { method: 'POST', data: { value: secret } })
  assert.ok(response.status >= 400)
  assert.ok(!response.text.includes(secret))
  assert.match(response.text, /\[hidden\]/)
})

test('shipped runtime registers native Codex OAuth and exposes its real catalog after an explicit app-owned enable', { timeout: 30000 }, async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'qsar-account-runtime-'))
  const saved = new Map(['DSH_HOME', 'AUTOQSAR_HOME', 'AUTOQSAR_DESKTOP_PLUGIN', 'AUTOQSAR_CAPTURE_PLUGIN', 'DSH_TELEMETRY_DISABLED'].map(key => [key, process.env[key]]))
  const previousFetch = globalThis.fetch
  globalThis.fetch = (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Error('External login/inference is forbidden in this fixture.')
    return previousFetch(input, init)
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
  assert.ok(ctx.authorization.describe(CODEX_ACCOUNT_KEY)?.methods.some(item => item.id === 'oauth'))
  assert.equal((await accounts.status()).codex.configured, false)
  assert.ok(!ctx.llm.listProviders().some(item => item.id === 'openai-codex'))
  await assert.rejects(accounts.codex.enable(), /Sign in to Codex/)
  // Synthetic grant presence tests wiring only; no provider validates it or receives a request.
  await ctx.credentials.modifyRecord(CODEX_ACCOUNT_KEY, async () => ({ kind: 'grant', payload: { type: 'oauth', access: 'synthetic-non-credential', refresh: 'synthetic-non-credential', expires: 0 } }))
  const before = structuredClone(ctx.settings.get('llm-pi-ai'))
  await accounts.codex.enable()
  await tick()
  assert.ok(ctx.llm.listProviders().some(item => item.id === 'openai-codex'))
  const models = await ctx.llm.listModels('openai-codex')
  assert.ok(models.length > 0)
  assert.ok(models.every(model => model.provider === 'openai-codex' && model.id))
  // The Recorder follows the saved choice and the account's real state, with no API of its own configured.
  const recorder = getRecorder({ store: getResearchStore({ home }) })
  recorder.configure({ batchMinEvents: 12 })
  assert.equal(recorder.getSettings().source, 'api')
  assert.equal((await accounts.setMode('openai')).mode, 'openai')
  await tick()
  assert.equal(ctx.settings.get('autoqsar-accounts').mode, 'openai', 'the choice is stored in the real settings')
  assert.equal(recorder.getSettings().source, 'account')
  assert.equal(recorder.readiness().configured, true)
  assert.equal(recorder.readiness().source, 'account')
  await accounts.action('codex/disable', {})
  await tick()
  assert.ok(!ctx.llm.listProviders().some(item => item.id === 'openai-codex'))
  assert.equal(recorder.readiness().configured, false)
  assert.equal(recorder.readiness().reason, 'account-login-required')
  await accounts.setMode('api')
  await tick()
  assert.equal(recorder.getSettings().source, 'api')
  assert.deepEqual(ctx.settings.get('llm-pi-ai'), before)
})
