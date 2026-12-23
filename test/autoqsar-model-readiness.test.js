import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { modelReadiness, requireModelConnection } from '../src/autoqsar/model-readiness.js'
import { patchModelConnectionChecks } from '../scripts/prepare-branding.mjs'

function fixture() {
  const calls = []
  let configured = false, routable = true
  const services = {
    apiProxy: { sessions: { models: async request => { calls.push(['models', request.payload.sessionId]); return { result: { ok: true, value: { current: { provider: 'lab', model: 'assay-model' }, routable } } } } } },
    llm: { listConfigurableProviders: () => [{ provider: 'lab', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'lab'] }] },
    settings: { get: () => ({ providers: { lab: { apiKeyEnv: 'LAB_API_KEY' }, other: { apiKeyEnv: 'OTHER_KEY' } } }) },
    credentials: { describe: async ref => { calls.push(['describe', ref]); return { configured } }, get: () => { throw new Error('Secrets must never be read') } },
  }
  return { ctx: { get: key => services[key] }, services, calls, configured: value => { configured = value }, routable: value => { routable = value } }
}

test('readiness follows the current session route, checks presence afresh and never reads a key or sends a completion', async () => {
  const f = fixture()
  assert.equal((await modelReadiness(f.ctx, 'session-A')).state, 'missing-credential')
  f.configured(true)
  const status = await modelReadiness(f.ctx, 'session-A')
  assert.deepEqual(status, { provider: 'lab', model: 'assay-model', state: 'configured', verification: 'not-tested' })
  f.configured(false)
  assert.equal((await modelReadiness(f.ctx, 'session-A')).state, 'missing-credential')
  assert.deepEqual(f.calls, Array.from({ length: 3 }, () => [['models', 'session-A'], ['describe', 'LAB_API_KEY']]).flat())
  assert.doesNotMatch(JSON.stringify(status), /LAB_API_KEY|OTHER_KEY/)
  assert.throws(() => requireModelConnection({ state: 'missing-credential', reason: 'missing-credential' }), { code: 'MODEL_CONNECTION_REQUIRED', status: 409 })
  assert.equal(requireModelConnection(status), status)
})

test('local or provider-managed auth is allowed, but missing routes and unavailable credential metadata fail closed', async () => {
  const f = fixture()
  f.services.settings.get = () => ({ providers: { lab: {} } })
  assert.equal((await modelReadiness(f.ctx, 'A')).state, 'configured')
  assert.equal(f.calls.some(([kind]) => kind === 'describe'), false)
  f.services.settings.get = () => ({ providers: {} })
  assert.equal((await modelReadiness(f.ctx, 'A')).reason, 'configuration-unavailable')
  f.services.settings.get = () => ({ providers: { lab: { apiKeyEnv: 'LAB_API_KEY' } } })
  f.services.credentials.describe = async () => { throw new Error('Private connection diagnostic') }
  assert.deepEqual(await modelReadiness(f.ctx, 'A'), { state: 'unavailable', reason: 'check-unavailable' })
  f.routable(false)
  assert.equal((await modelReadiness(f.ctx, 'A')).reason, 'provider-unavailable')
  assert.equal((await modelReadiness(f.ctx, '')).reason, 'session-unavailable')
})

const nativeSource = fs.readFileSync(new URL('../node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js', import.meta.url), 'utf8')
const patched = patchModelConnectionChecks(nativeSource)
function client({ embedded = true, language = 'en', status = { state: 'configured' }, failingFetch, fetchImpl } = {}) {
  const calls = [], notices = []
  let registration, current = 'current-session'
  const subscribers = new Set()
  const scope = { parent: { location: { origin: 'http://localhost', pathname: '/autoqsar' }, document: { documentElement: { lang: language } }, postMessage: value => notices.push(value) }, location: { origin: 'http://localhost' }, __ModuleLoader__: { load: value => { registration = value } } }
  if (!embedded) scope.parent = scope
  const context = vm.createContext({ window: scope, AbortController, URL, console, fetch: async (...args) => { calls.push(args); if (failingFetch) throw failingFetch; if (fetchImpl) return fetchImpl(...args); return { ok: true, json: async () => status } } })
  const exposed = patched.replace('exports.apply = apply;', 'exports.testTurnErrorItem = TurnErrorItem; exports.apply = apply;')
  vm.runInContext(exposed, context)
  const jsx = (type, props) => ({ type, props })
  const module = registration.factory(name => name === '@deepseek-ai/cordis' ? { Service: class { constructor(ctx) { this.ctx = ctx } } } : name === 'react/jsx-runtime' ? { jsx, jsxs: jsx } : name === 'react' ? { memo: component => component } : {})
  const submissions = [], releases = []
  const session = { sessionId: 'current-session', prompt: async (...args) => { submissions.push(args); return { ok: true } } }
  const sessions = { scopeOf: () => session.sessionId, binding: () => ({ session }), list: { getSnapshot: () => ({ current }), subscribe: fn => { subscribers.add(fn); return () => subscribers.delete(fn) } } }
  const sender = new module.ConversationController({ effect() {}, get: name => name === 'sessions' ? sessions : undefined }, {})
  Object.assign(sender, { draftImages: () => [{ id: 'image', file: 'fixture' }], serializeImages: async () => [{ type: 'image' }], releaseDraftImages: files => releases.push(files) })
  return { context, calls, notices, sender, session, submissions, releases, subscribers, renderError: node => module.testTurnErrorItem({ node, t: key => key }), switchSession(id) { current = id; for (const fn of subscribers) fn() } }
}

test('the native send adapter is idempotent and stays pinned to real send and error handlers', () => {
  assert.equal(patchModelConnectionChecks(patched), patched)
  new vm.Script(patched)
  assert.throws(() => patchModelConnectionChecks(nativeSource.replace('async sendSession(', 'async renamedSendSession(')), /composer model preflight/)
})

test('ordinary chat and composer sends both check each time, and missing keys retain unsent image drafts', async () => {
  const f = client({ status: { state: 'missing-credential', reason: 'missing-credential' } })
  await assert.rejects(f.sender.send('study'), /was not sent/)
  await assert.rejects(f.sender.sendSession(f.session, 'study', ['image'], 'queue'), /was not sent/)
  assert.equal(f.submissions.length, 0)
  assert.equal(f.releases.length, 0)
  assert.equal(f.calls.length, 2)
  assert.equal(f.notices[0].sessionId, 'current-session')
  assert.equal(f.notices[0].reason, 'missing-credential')
  const ready = client()
  await ready.sender.send('first')
  await ready.sender.sendSession(ready.session, 'second', ['image'], 'queue')
  assert.equal(ready.calls.length, 2)
  assert.equal(ready.submissions.length, 2)
  assert.equal(ready.releases.length, 1)
})

test('standalone chat stays unchanged and aborting a preflight never opens setup or sends', async () => {
  const standalone = client({ embedded: false })
  await standalone.sender.send('hello')
  assert.equal(standalone.calls.length, 0)
  assert.equal(standalone.submissions.length, 1)
  const f = client({ failingFetch: new Error('Aborted') }), controller = new AbortController()
  controller.abort(new Error('Aborted'))
  await assert.rejects(f.sender.sendSession(f.session, 'hello', [], 'queue', controller.signal), /Aborted/)
  assert.equal(f.notices.length, 0)
  assert.equal(f.submissions.length, 0)
})

test('known credential, quota and network failures have readable bilingual messages while unrelated errors remain intact', () => {
  for (const language of ['en', 'zh']) {
    const f = client({ language })
    for (const code of ['MISSING_CREDENTIAL', '401 invalid API key', '402 insufficient balance', '429 rate limit', 'ECONNREFUSED']) {
      const value = JSON.stringify(f.renderError({ code, message: 'raw diagnostic' }))
      assert.doesNotMatch(value, /raw diagnostic|MISSING_CREDENTIAL|ECONNREFUSED/)
      assert.match(value, language === 'en' ? /model service|selected model/ : /模型/)
    }
    assert.match(JSON.stringify(f.renderError({ code: 'TOOL_ERROR', message: 'Missing dataset file' })), /Missing dataset file/)
  }
})

test('both real send paths cancel on navigation during preflight, including switching away and back', async () => {
  for (const method of ['send', 'sendSession']) for (const returnToOriginal of [false, true]) {
    let resolve
    const f = client({ fetchImpl: () => new Promise(done => { resolve = done }) })
    const sending = method === 'send' ? f.sender.send('study') : f.sender.sendSession(f.session, 'study', ['image'], 'queue')
    f.switchSession('other-session')
    if (returnToOriginal) f.switchSession('current-session')
    resolve({ ok: true, json: async () => ({ state: 'configured' }) })
    await assert.rejects(sending, /conversation changed/)
    assert.equal(f.submissions.length, 0)
    assert.equal(f.releases.length, 0)
    assert.equal(f.notices.length, 0)
    assert.equal(f.subscribers.size, 0)
  }
})

test('the real composer also cancels navigation during asynchronous attachment preparation', async () => {
  let resolve, prepared
  const preparing = new Promise(done => { prepared = done })
  const f = client()
  f.sender.serializeImages = () => { prepared(); return new Promise(done => { resolve = done }) }
  const sending = f.sender.sendSession(f.session, 'study', ['image'], 'queue')
  await preparing
  f.switchSession('other-session'); f.switchSession('current-session')
  resolve([{ type: 'image' }])
  await assert.rejects(sending, /conversation changed/)
  assert.equal(f.submissions.length, 0)
  assert.equal(f.releases.length, 0)
  assert.equal(f.subscribers.size, 0)
})
