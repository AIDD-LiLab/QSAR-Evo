import assert from 'node:assert/strict'
import test from 'node:test'
import { CodexAccountConnection, CODEX_ACCOUNT_KEY } from '../src/autoqsar/codex-auth.js'

const tick = () => new Promise(resolve => setTimeout(resolve, 0))
function fixture(login = async () => ({ status: 'cancelled' }), options) {
  let record = { configured: false, writable: true }
  let settings = { providers: { 'lab-api': { apiKeyEnv: 'LAB_KEY', models: [{ id: 'lab' }] } }, defaultMaxTokens: 1234 }
  const calls = [], secrets = []
  const services = {
    credentials: {
      async describeRecord(key) { assert.equal(key, CODEX_ACCOUNT_KEY); return { ...record } },
      readRecord() { throw new Error('The connector must never read tokens.') },
    },
    settings: {
      get(ns) { assert.equal(ns, 'llm-pi-ai'); return structuredClone(settings) },
      async mutate(ns, ops) {
        assert.equal(ns, 'llm-pi-ai')
        for (const op of ops) {
          assert.deepEqual(op.path, ['providers', 'openai-codex'])
          if (op.op === 'set') settings.providers['openai-codex'] = structuredClone(op.value)
          else delete settings.providers['openai-codex']
        }
      },
    },
    authorization: {
      describe(key) { assert.equal(key, CODEX_ACCOUNT_KEY); return { methods: [{ id: 'oauth', label: 'Sign in' }] } },
      async begin(request) { calls.push(request); return login(request, value => { record = value }, secrets) },
      cancel(key) { assert.equal(key, CODEX_ACCOUNT_KEY) },
    },
  }
  const connection = new CodexAccountConnection({ get: name => services[name] }, options)
  return { connection, calls, services, get settings() { return settings }, setRecord: value => { record = value } }
}

test('Codex starts idle without touching CLI credentials, requires its own OAuth and explicit enable', async t => {
  const f = fixture(async (_, commit) => { commit({ configured: true, kind: 'grant', writable: true }); return { status: 'authorized' } })
  t.after(() => f.connection.dispose())
  assert.deepEqual(await f.connection.status(), { configured: false, enabled: false, state: 'idle' })
  assert.equal(f.calls.length, 0)
  await assert.rejects(f.connection.enable(), /Sign in to Codex/)
  await f.connection.begin()
  await tick()
  assert.deepEqual(await f.connection.status(), { configured: true, enabled: false, state: 'ready' })
  assert.equal(f.calls[0].method, 'oauth')
  const before = structuredClone(f.settings)
  assert.equal((await f.connection.enable()).enabled, true)
  assert.deepEqual(f.settings.providers['lab-api'], before.providers['lab-api'])
  assert.equal(f.settings.defaultMaxTokens, before.defaultMaxTokens)
  assert.deepEqual(f.settings.providers['openai-codex'], {})
  await f.connection.disable()
  assert.deepEqual(f.settings, before)
  assert.deepEqual(await f.connection.status(), { configured: true, enabled: false, state: 'ready' })
})

test('Codex rejects stored API-key records and strips old route overrides when enabling OAuth', async t => {
  const f = fixture()
  t.after(() => f.connection.dispose())
  f.setRecord({ configured: true, kind: 'api-key', writable: true })
  await assert.rejects(f.connection.enable(), /Sign in to Codex/)
  f.setRecord({ configured: true, kind: 'grant', writable: true })
  f.settings.providers['openai-codex'] = { apiKeyEnv: 'OLD_KEY', baseURL: 'https://other.example', headers: { Authorization: 'never-copy-me' } }
  await f.connection.enable()
  assert.deepEqual(f.settings.providers['openai-codex'], {})
})

test('Codex publishes an official link alongside prompts and never retains the answer', async t => {
  let accepted
  const f = fixture(async ({ interaction }, commit) => {
    const method = await interaction.prompt({ kind: 'select', message: 'Select method', options: [{ id: 'browser', label: 'Browser login' }, { id: 'device_code', label: 'Device code' }] })
    assert.equal(method, 'browser')
    interaction.notify({ message: 'ignored upstream prose', url: 'https://auth.openai.com/oauth/authorize?state=opaque&code_challenge=challenge' })
    accepted = await interaction.prompt({ kind: 'text', message: 'Paste code' })
    commit({ configured: true, kind: 'grant' })
    return { status: 'authorized' }
  })
  t.after(() => f.connection.dispose())
  await f.connection.begin()
  assert.equal((await f.connection.status()).interaction.kind, 'select')
  await assert.rejects(f.connection.respond({ value: 'bad-choice' }), /listed/)
  await f.connection.respond({ value: 'browser' })
  await tick()
  const pending = await f.connection.status()
  assert.equal(pending.interaction.kind, 'text')
  assert.equal(new URL(pending.interaction.url).hostname, 'auth.openai.com')
  await f.connection.respond({ value: 'private-authorization-response' })
  await tick()
  assert.equal(accepted, 'private-authorization-response')
  assert.ok(!JSON.stringify(await f.connection.status()).includes(accepted))
  assert.equal((await f.connection.status()).state, 'ready')
})

test('Codex accepts the real authorization link, which carries code_challenge, state and id_token_add_organizations', async t => {
  // The parameter set the installed Codex provider puts on its authorization link (pi-ai createAuthorizationFlow).
  const link = new URL('https://auth.openai.com/oauth/authorize')
  for (const [name, value] of Object.entries({ response_type: 'code', client_id: 'app_synthetic', redirect_uri: 'http://localhost:1455/auth/callback', scope: 'openid profile email offline_access', code_challenge: 'synthetic-challenge', code_challenge_method: 'S256', state: 'synthetic-state', id_token_add_organizations: 'true', codex_cli_simplified_flow: 'true', originator: 'pi' })) link.searchParams.set(name, value)
  const f = fixture(async ({ interaction }, commit) => {
    interaction.notify({ type: 'auth_url', url: link.href })
    await interaction.prompt({ kind: 'text', message: 'Paste code' })
    commit({ configured: true, kind: 'grant' })
    return { status: 'authorized' }
  })
  t.after(() => f.connection.dispose())
  await f.connection.begin()
  await tick()
  const pending = await f.connection.status()
  assert.equal(pending.state, 'pending', pending.error)
  assert.equal(pending.error, undefined)
  assert.equal(pending.interaction.url, link.href)
})

test('Codex still refuses a link that carries a credential, whatever the parameter is called in upper or lower case', async () => {
  for (const name of ['access_token', 'refresh_token', 'id_token', 'token', 'client_secret', 'password', 'code', 'CODE', 'code_verifier', 'api_key', 'Authorization']) {
    const bad = fixture(async ({ interaction }) => { interaction.notify({ url: `https://auth.openai.com/oauth/authorize?state=ok&${name}=private-value` }); return { status: 'cancelled' } })
    await bad.connection.begin()
    await tick()
    const state = await bad.connection.status()
    assert.equal(state.state, 'error', name)
    assert.ok(!JSON.stringify(state).includes('private-value'))
    await bad.connection.dispose()
  }
})

test('Codex concurrent begin starts one flow, cancel withdraws its prompt, and old completion cannot change a new flow', async t => {
  const requests = []
  const f = fixture(async request => {
    requests.push(request)
    await request.interaction.prompt({ kind: 'secret', message: 'Authorization code' })
    return { status: 'authorized' }
  })
  t.after(() => f.connection.dispose())
  await Promise.all([f.connection.begin(), f.connection.begin(), f.connection.begin()])
  assert.equal(f.calls.length, 1)
  assert.equal((await f.connection.status()).state, 'pending')
  await f.connection.cancel()
  assert.equal(requests[0].signal.aborted, true)
  assert.deepEqual(await f.connection.status(), { configured: false, enabled: false, state: 'idle' })
  await f.connection.begin()
  await tick()
  assert.equal(f.calls.length, 2)
  assert.equal((await f.connection.status()).state, 'pending')
  await assert.rejects(f.connection.enable(), /Finish/)
})

test('Codex timeout and unsafe links fail with bounded credential-free errors', async t => {
  const f = fixture(async ({ interaction }) => { await interaction.prompt({ kind: 'text' }); return { status: 'cancelled' } }, { timeoutMs: 8 })
  t.after(() => f.connection.dispose())
  await f.connection.begin()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.match((await f.connection.status()).error, /timed out/)
  for (const url of ['javascript:alert(1)', 'https://auth.openai.com.evil.test/', 'https://auth.openai.com/?access_token=private', 'https://user:private@auth.openai.com/']) {
    const bad = fixture(async ({ interaction }) => { interaction.notify({ url }); return { status: 'cancelled' } })
    await bad.connection.begin()
    await tick()
    const state = await bad.connection.status()
    assert.equal(state.state, 'error')
    assert.ok(!JSON.stringify(state).includes(url))
    assert.equal(state.interaction, undefined)
    await bad.connection.dispose()
  }
})

test('Codex provider failures and settings errors never expose raw diagnostics or tokens', async t => {
  const secret = 'sk-do-not-render-provider-diagnostic'
  const f = fixture(async () => { throw new Error(secret) })
  t.after(() => f.connection.dispose())
  await f.connection.begin()
  await tick()
  assert.equal((await f.connection.status()).state, 'error')
  assert.ok(!JSON.stringify(await f.connection.status()).includes(secret))
  f.setRecord({ configured: true, kind: 'grant' })
  f.services.settings.mutate = async () => { throw new Error(secret) }
  await assert.rejects(f.connection.enable(), error => !error.message.includes(secret) && /could not be enabled/.test(error.message))
  f.services.credentials.describeRecord = async () => { throw new Error(secret) }
  assert.ok(!JSON.stringify(await f.connection.status()).includes(secret))
  f.services.authorization.describe = () => { throw new Error(secret) }
  await assert.rejects(f.connection.begin(), error => !error.message.includes(secret) && /unavailable/.test(error.message))
})

test('Codex withdrawn manual prompt accepts browser callback without leaving a stale input', async t => {
  const promptController = new AbortController()
  let callback
  const f = fixture(async ({ interaction }, commit) => {
    const prompt = interaction.prompt({ kind: 'text', signal: promptController.signal }).catch(() => undefined)
    await new Promise(resolve => { callback = resolve })
    promptController.abort()
    await prompt
    commit({ configured: true, kind: 'grant' })
    return { status: 'authorized' }
  })
  t.after(() => f.connection.dispose())
  await f.connection.begin()
  callback()
  await tick()
  assert.deepEqual(await f.connection.status(), { configured: true, enabled: false, state: 'ready' })
  await assert.rejects(f.connection.respond({ value: 'stale' }), /no Codex sign-in question/)
})

test('Codex enable cannot write after dispose, a new login, or cancel during its credential check', async () => {
  for (const action of ['dispose', 'begin', 'cancel']) {
    const f = fixture(async ({ interaction }) => { await interaction.prompt({ kind: 'text' }); return { status: 'cancelled' } })
    f.setRecord({ configured: true, kind: 'grant' })
    const original = f.services.credentials.describeRecord
    let release, entered
    const started = new Promise(resolve => { entered = resolve })
    f.services.credentials.describeRecord = async key => {
      if (!release) { entered(); await new Promise(resolve => { release = resolve }) }
      return original(key)
    }
    const rejected = assert.rejects(f.connection.enable(), /connection changed/)
    await started
    await f.connection[action]()
    release()
    await rejected
    assert.equal(f.settings.providers['openai-codex'], undefined, action)
    await f.connection.dispose()
  }
})

test('Codex cancels a queued enable before it reaches the settings writer', async () => {
  const f = fixture()
  f.setRecord({ configured: true, kind: 'grant' })
  let release
  f.connection.writes = new Promise(resolve => { release = resolve })
  const rejected = assert.rejects(f.connection.enable(), /Finish the Codex sign-in/)
  await f.connection.cancel()
  release()
  await rejected
  assert.equal(f.settings.providers['openai-codex'], undefined)
  await f.connection.dispose()
})

test('Codex invalidation during asynchronous persistence restores the preceding route state', async () => {
  for (const previous of [undefined, { models: [{ id: 'existing-model' }] }]) {
    const f = fixture()
    f.setRecord({ configured: true, kind: 'grant' })
    if (previous) f.settings.providers['openai-codex'] = structuredClone(previous)
    const mutate = f.services.settings.mutate
    let release, entered, writes = 0
    const started = new Promise(resolve => { entered = resolve })
    f.services.settings.mutate = async (...args) => {
      if (++writes === 1) { entered(); await new Promise(resolve => { release = resolve }) }
      return mutate(...args)
    }
    const rejected = assert.rejects(f.connection.enable(), /connection changed/)
    await started
    await f.connection.cancel()
    release()
    await rejected
    assert.deepEqual(f.settings.providers['openai-codex'], previous)
    await f.connection.dispose()
  }
})
