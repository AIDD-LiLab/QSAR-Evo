import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { SearchConnection, SEARCH_KEY_REF, DEFAULT_SEARCH_KEY_REF, normalizeSearchInput, searchKeyConfigured, searchKeyRef } from '../src/autoqsar/search-connection.js'
import { webSearchStatus, searchRoute } from '../src/autoqsar/web-search-openai.js'
import { runAutoqsar } from './helpers/required-recorder.mjs'

const KEY = 'synthetic-search-key-0123456789'
const tick = () => new Promise(resolve => setTimeout(resolve, 0))

// In-memory credential store and settings section with the same shapes the runtime services have.
function fakes({ failCredentials = false, failSettings = false } = {}) {
  const store = new Map(), section = { baseURL: 'https://api.deepseek.com/anthropic/v1', model: 'deepseek-v4-flash' }, calls = []
  const credentials = {
    describe: async ref => ({ configured: store.has(String(ref)) }),
    set: async (ref, value) => { calls.push(['set', String(ref)]); if (failCredentials) throw new Error(`stored ${value}`); store.set(String(ref), value) },
    unset: async ref => { calls.push(['unset', String(ref)]); store.delete(String(ref)) },
  }
  const settings = {
    get: () => structuredClone(section),
    mutate: async (_namespace, ops) => {
      calls.push(['mutate', ops])
      if (failSettings) throw new Error('internal settings detail')
      for (const op of ops) {
        const key = op.path[0]
        if (op.op === 'set') section[key] = op.value
        else if (key === 'baseURL') section.baseURL = 'https://api.deepseek.com/anthropic/v1'
        else if (key === 'model') section.model = 'deepseek-v4-flash'
        else delete section[key]
      }
    },
  }
  return { store, section, calls, credentials, settings, connection: new SearchConnection({ get: name => ({ credentials, settings })[name] }) }
}

test('input is validated before anything is stored: key shape, address and model', () => {
  assert.deepEqual(normalizeSearchInput({ apiKey: `  ${KEY}  `, address: ' https://search.example/v1/ ', model: ' search-model-1 ' }), { apiKey: KEY, address: 'https://search.example/v1', model: 'search-model-1' })
  assert.deepEqual(normalizeSearchInput({ address: '', model: '' }), { address: '', model: '' })
  assert.deepEqual(normalizeSearchInput({}), {})
  for (const input of [null, [], 'key', { apiKey: KEY, extra: 1 }, { token: KEY }]) assert.throws(() => normalizeSearchInput(input), /Only a search API key/)
  for (const apiKey of ['', 'short', 'has space in the key 123', 'line\nbreak123456', 42, `x${'y'.repeat(1030)}`, null]) assert.throws(() => normalizeSearchInput({ apiKey }), /search API key exactly as provided/)
  for (const address of ['javascript:alert(1)', 'ftp://search.example/', 'https://user:pw@search.example/', 'https://search.example/?key=1', 'https://search.example/#x', 'not a url']) assert.throws(() => normalizeSearchInput({ address }), /search API address/, address)
  for (const model of ['has space', '-leading', 'x'.repeat(129), 'a;b']) assert.throws(() => normalizeSearchInput({ model }), /search model/, model)
})

test('saving stores the key under its own reference, points the provider at it and reports no secret', async () => {
  const f = fakes()
  assert.deepEqual(await f.connection.status(), { configured: false, dedicated: false, address: '', model: '' })
  const saved = await f.connection.save({ apiKey: KEY })
  assert.deepEqual(saved, { configured: true, dedicated: true, address: '', model: '' })
  assert.equal(f.store.get(SEARCH_KEY_REF), KEY)
  assert.equal(f.section.apiKeyEnv, SEARCH_KEY_REF)
  assert.equal(searchKeyRef(f.settings), SEARCH_KEY_REF)
  assert.ok(!JSON.stringify([saved, await f.connection.status()]).includes(KEY))
  // Address and model are reported only when they differ from the defaults, so a default never looks like user input.
  const custom = await f.connection.save({ address: 'https://search.example/v1', model: 'search-model-1' })
  assert.equal(custom.address, 'https://search.example/v1')
  assert.equal(custom.model, 'search-model-1')
  assert.equal(f.store.get(SEARCH_KEY_REF), KEY, 'saving options alone keeps the key')
  const reset = await f.connection.save({ address: '', model: '' })
  assert.deepEqual([reset.address, reset.model, reset.configured], ['', '', true])
  // A replaced key is used; an unrelated save never touches it.
  await f.connection.save({ apiKey: 'replacement-search-key-9876543210' })
  assert.equal(f.store.get(SEARCH_KEY_REF), 'replacement-search-key-9876543210')
})

test('a key saved by an earlier version keeps working until a new one is entered, and clearing returns to it', async () => {
  const f = fakes()
  f.store.set(DEFAULT_SEARCH_KEY_REF, 'legacy-key-from-an-earlier-version')
  assert.equal(searchKeyRef(f.settings), DEFAULT_SEARCH_KEY_REF)
  assert.deepEqual(await f.connection.status(), { configured: true, dedicated: false, address: '', model: '' })
  await f.connection.save({ apiKey: KEY })
  assert.equal((await f.connection.status()).dedicated, true)
  const cleared = await f.connection.clear()
  assert.equal(f.store.has(SEARCH_KEY_REF), false)
  assert.equal(f.section.apiKeyEnv, undefined)
  assert.deepEqual(cleared, { configured: true, dedicated: false, address: '', model: '' }, 'the earlier key is back in effect and untouched')
  assert.equal(f.store.get(DEFAULT_SEARCH_KEY_REF), 'legacy-key-from-an-earlier-version')
  f.store.delete(DEFAULT_SEARCH_KEY_REF)
  assert.equal((await f.connection.clear()).configured, false)
})

test('failures are bounded: nothing internal and no key reaches the message, and a refused input stores nothing', async () => {
  const credentialFailure = fakes({ failCredentials: true })
  await assert.rejects(credentialFailure.connection.save({ apiKey: KEY }), error => error.code === 'AUTOQSAR_SEARCH_CONNECTION' && !error.message.includes(KEY) && /could not be saved/.test(error.message))
  assert.equal(credentialFailure.section.apiKeyEnv, undefined, 'the provider is not pointed at a key that was not stored')
  const settingsFailure = fakes({ failSettings: true })
  await assert.rejects(settingsFailure.connection.save({ apiKey: KEY }), error => !/internal settings detail/.test(error.message) && /settings could not be saved/.test(error.message))
  const refused = fakes()
  await assert.rejects(refused.connection.save({ apiKey: 'no' }), /exactly as provided/)
  assert.deepEqual(refused.calls, [])
  await assert.rejects(new SearchConnection({ get: () => undefined }).save({ apiKey: KEY }), error => error.status === 503)
  await assert.rejects(new SearchConnection({ get: () => undefined }).clear(), error => error.status === 503)
  assert.equal(await searchKeyConfigured({ describe: async () => { throw new Error('unavailable') } }, undefined), null)
})

test('readiness and routing follow the key in effect, not a fixed credential name', async () => {
  const f = fakes()
  const accounts = { openaiAccess: async () => ({ mode: 'api', ready: false }) }
  assert.deepEqual(await webSearchStatus(accounts, f.credentials, f.settings), { provider: 'search-api', credential: DEFAULT_SEARCH_KEY_REF, ready: false })
  await f.connection.save({ apiKey: KEY })
  assert.deepEqual(await webSearchStatus(accounts, f.credentials, f.settings), { provider: 'search-api', credential: SEARCH_KEY_REF, ready: true })
  // The OpenAI account chosen but not usable: a saved search key still answers, and no key gives the sign-in message.
  const chosen = { openaiAccess: async () => ({ mode: 'openai', ready: false, configured: false }) }
  assert.deepEqual(await searchRoute(chosen, f.credentials, f.settings), { route: 'search-api' })
  await f.connection.clear()
  assert.deepEqual(await searchRoute(chosen, f.credentials, f.settings), { route: 'blocked', reason: 'account-login-required' })
})

test('shipped runtime: the entered key and address are the ones a search request really uses', { timeout: 60000 }, async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'qsar-search-key-runtime-'))
  const saved = new Map(['DSH_HOME', 'AUTOQSAR_HOME', 'AUTOQSAR_DESKTOP_PLUGIN', 'AUTOQSAR_CAPTURE_PLUGIN', 'DSH_TELEMETRY_DISABLED', 'DEEPSEEK_API_KEY'].map(key => [key, process.env[key]]))
  delete process.env.DEEPSEEK_API_KEY
  const previousFetch = globalThis.fetch, seen = []
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url)
    if (['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return previousFetch(input, init)
    const headers = new Headers(init?.headers)
    seen.push({ url: url.href, key: headers.get('x-api-key'), model: JSON.parse(String(init.body)).model })
    return new Response(JSON.stringify({ content: [{ type: 'web_search_tool_result', content: [{ type: 'web_search_result', url: 'https://hit.example/a', title: 'Hit' }] }] }), { status: 200, headers: { 'content-type': 'application/json' } })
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
  assert.equal((await accounts.status()).search.configured, false)
  await assert.rejects(ctx.web.search({ query: 'before a key exists' }))
  assert.equal(seen.length, 0)

  const after = await accounts.action('search/save', { apiKey: KEY })
  assert.deepEqual(after.search, { configured: true, dedicated: true, address: '', model: '' })
  assert.ok(!JSON.stringify(after).includes(KEY))
  assert.equal(ctx.settings.get('web-search-deepseek').apiKeyEnv, SEARCH_KEY_REF)
  assert.equal((await ctx.credentials.describe(SEARCH_KEY_REF)).configured, true)
  await ctx.web.search({ query: 'with the entered key' })
  assert.equal(seen.at(-1).key, KEY, 'the request carries the key entered on the page')
  assert.equal(seen.at(-1).url, 'https://api.deepseek.com/anthropic/v1/messages', 'the default service when no address is given')

  const custom = await accounts.action('search/save', { address: 'https://search.example/v1', model: 'search-model-1' })
  assert.equal(custom.search.address, 'https://search.example/v1')
  await ctx.web.search({ query: 'with another service' })
  assert.deepEqual([seen.at(-1).url, seen.at(-1).model, seen.at(-1).key], ['https://search.example/v1/messages', 'search-model-1', KEY])

  const cleared = await accounts.action('search/clear', {})
  assert.deepEqual(cleared.search, { configured: false, dedicated: false, address: '', model: '' })
  assert.equal((await ctx.credentials.describe(SEARCH_KEY_REF)).configured, false)
  await assert.rejects(ctx.web.search({ query: 'after clearing' }))
  await tick()
})
