import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { accountConnectionsMarkup, createAccountConnections, officialSignInUrl } from '../src/autoqsar/ui/account-connections.js'

const state = (changes = {}) => ({ mode: 'openai', codex: { configured: false, enabled: false, state: 'idle' }, claude: { installed: true, enabled: false, authState: 'unknown', executable: '', model: 'sonnet', timeoutSeconds: 180 }, ...changes })
const flush = () => new Promise(resolve => setImmediate(resolve))
function surface() {
  const listeners = new Map()
  return { innerHTML: '', addEventListener: (name, callback) => listeners.set(name, callback), removeEventListener: name => listeners.delete(name), querySelector: () => null, listeners }
}

test('the page leads with one choice between API and the OpenAI account and shows only that connection', () => {
  for (const language of ['en', 'zh']) {
    const api = accountConnectionsMarkup(state({ mode: 'api' }), language)
    assert.match(api, /role="radiogroup"/)
    assert.match(api, /aria-checked="true" data-account-action="mode\/api"/)
    assert.match(api, /aria-checked="false" data-account-action="mode\/openai"/)
    assert.match(api, /data-action="native-settings-models"/)
    assert.doesNotMatch(api, /data-account-action="codex\//)
    assert.doesNotMatch(api, /name="token"|connection tested|连接测试通过/i)
    // The only secret field of the API connection is the separate search API key, inside its own form.
    assert.equal((api.match(/type="password"/g) ?? []).length, 1)
    assert.match(api, /<form data-account-search>[^]*name="apiKey" type="password"[^]*<\/form>/)
    assert.doesNotMatch(accountConnectionsMarkup(state(), language), /type="password"|data-account-search/)
    assert.doesNotMatch(api, /deepseek/i, 'no vendor is named in the page')
    const openai = accountConnectionsMarkup(state(), language)
    assert.match(openai, /aria-checked="true" data-account-action="mode\/openai"/)
    assert.match(openai, /data-account-action="codex\/login"/)
    assert.doesNotMatch(openai, /data-action="native-settings-models"/)
    // Claude Code is no longer offered, in either language or mode.
    for (const html of [api, openai]) assert.doesNotMatch(html, /Claude|claude auth login|account-claude/)
  }
  // An unreadable or missing mode is the API.
  assert.match(accountConnectionsMarkup({ codex: {} }), /aria-checked="true" data-account-action="mode\/api"/)
})

test('the OpenAI panel says what the Recorder and web search do with the account', () => {
  const off = accountConnectionsMarkup(state({ codex: { configured: true, enabled: false, state: 'ready' } }))
  assert.match(off, /Signed in · not enabled/)
  assert.match(off, /data-account-action="codex\/enable"/)
  assert.doesNotMatch(off, /data-account-action="codex\/disable"/)
  assert.match(off, /After you sign in, the Recorder uses this account directly/)
  const on = accountConnectionsMarkup(state({ codex: { configured: true, enabled: true, state: 'ready' } }))
  assert.match(on, /Signed in · in use/)
  assert.match(on, /data-account-action="codex\/disable"/)
  assert.doesNotMatch(on, /data-account-action="codex\/enable"/)
  assert.match(on, /Recorder uses this account directly, so it needs no API of its own/)
  assert.match(on, /openai-codex/)
  for (const html of [off, on]) assert.match(html, /Web search runs through this account, so no search key is needed/)
  for (const html of [off, on]) assert.doesNotMatch(html, /data-account-search|name="apiKey"/, 'with the OpenAI account there is nothing to enter for search')
  assert.match(accountConnectionsMarkup(state({ mode: 'api' })), /Web search has its own API key, entered here/)
  for (const html of [off, on]) assert.match(html, /built-in web search[^<]*says why[^<]*does not switch to another provider/)
  assert.match(accountConnectionsMarkup(state({ mode: 'api' }), 'zh'), /联网搜索有自己的 API Key/)
  assert.match(accountConnectionsMarkup(state({ codex: { configured: true, enabled: true, state: 'ready' } }), 'zh'), /联网搜索通过此账号进行/)
  assert.match(accountConnectionsMarkup(state({ codex: { configured: true, enabled: true, state: 'ready' } }), 'zh'), /不会悄悄改用其他服务/)
})

test('the API connection has its own search API key form with provider-neutral wording; the OpenAI account has none', () => {
  for (const language of ['en', 'zh']) {
    const missing = accountConnectionsMarkup(state({ mode: 'api', search: { configured: false, dedicated: false, address: '', model: '' } }), language)
    assert.match(missing, /<form data-account-search>/)
    assert.match(missing, /name="apiKey" type="password" autocomplete="off"/)
    assert.doesNotMatch(missing, /value="[^"]*(synthetic|secret)/i)
    assert.doesNotMatch(missing, /deepseek/i)
    assert.doesNotMatch(missing, /data-account-action="search\/clear"/, 'nothing to remove yet')
    assert.doesNotMatch(accountConnectionsMarkup(state({ search: { configured: true } }), language), /data-account-search/)
  }
  const missing = accountConnectionsMarkup(state({ mode: 'api', search: { configured: false } }))
  assert.match(missing, /No search API key yet/)
  const saved = accountConnectionsMarkup(state({ mode: 'api', search: { configured: true, dedicated: true, address: 'https://search.example/v1?a="b"', model: 'm<1>' } }))
  assert.match(saved, /A search API key is saved/)
  assert.match(saved, /placeholder="Saved\. Enter a new key to replace it"/)
  assert.match(saved, /data-account-action="search\/clear"/)
  assert.match(saved, /value="https:\/\/search\.example\/v1\?a=&quot;b&quot;"/, 'the saved address is escaped')
  assert.match(saved, /value="m&lt;1&gt;"/)
  assert.doesNotMatch(accountConnectionsMarkup(state({ mode: 'api', search: { configured: null } })), /No search API key yet|A search API key is saved/, 'an unreadable state claims nothing')
  assert.match(accountConnectionsMarkup(state({ mode: 'api' }), 'zh'), /搜索 API Key/)
})

test('saving the search key is one POST that carries the key once, is never shown again and refreshes dependent state', async () => {
  const requests = [], element = surface(), changed = []
  let search = { configured: false, dedicated: false, address: '', model: '' }
  const controller = createAccountConnections({ api: async (path, data) => {
    requests.push({ path, data })
    if (path === 'accounts/search/save') search = { configured: true, dedicated: Boolean(data.apiKey) || search.dedicated, address: data.address, model: data.model }
    if (path === 'accounts/search/clear') search = { configured: false, dedicated: false, address: '', model: '' }
    return state({ mode: 'api', search })
  }, onConnectionChanged: () => changed.push('changed') })
  controller.mount(element); await flush()
  const fields = { apiKey: '  typed-search-key-123456  ', address: '', model: '' }
  const submit = overrides => element.listeners.get('submit')({ target: { matches: selector => selector === '[data-account-search]', querySelector: selector => ({ value: { ...fields, ...overrides }[/name="(\w+)"/.exec(selector)[1]] }) }, preventDefault() {} })
  submit({}); await flush()
  assert.deepEqual(requests.at(-1), { path: 'accounts/search/save', data: { apiKey: 'typed-search-key-123456', address: '', model: '' } })
  assert.doesNotMatch(element.innerHTML, /typed-search-key/)
  assert.match(element.innerHTML, /A search API key is saved/)
  assert.deepEqual(changed, ['changed'])
  // With a key already saved, options can be changed without typing the key again; it is then not sent.
  submit({ apiKey: '', address: 'https://search.example/v1', model: 'search-model-1' }); await flush()
  assert.deepEqual(requests.at(-1), { path: 'accounts/search/save', data: { address: 'https://search.example/v1', model: 'search-model-1' } })
  await controller.act('search/clear')
  assert.deepEqual(requests.at(-1), { path: 'accounts/search/clear', data: {} })
  assert.match(element.innerHTML, /No search API key yet/)
  assert.equal(changed.length, 3)
  // Nothing to save: no key typed and nothing saved yet, so no request is made and the user is told why.
  const before = requests.length
  submit({ apiKey: '', address: '', model: '' }); await flush()
  assert.equal(requests.length, before)
  assert.match(element.innerHTML, /role="alert">Enter a search API key first/)
  controller.mount(null)
})

test('a Claude Code connection from an earlier version can still be switched off but not set up', () => {
  const html = accountConnectionsMarkup(state({ claude: { enabled: true } }))
  assert.match(html, /still enabled/)
  assert.match(html, /data-account-action="claude\/disable"/)
  assert.doesNotMatch(html, /claude\/(check|enable)/)
  assert.doesNotMatch(accountConnectionsMarkup(state()), /claude\/disable/)
})

test('sign-in instructions escape server text and only link to official HTTPS hosts', () => {
  const value = state({ codex: { state: 'pending', interaction: { kind: 'select', message: '<img src=x onerror=alert(1)>', code: '<b>123</b>', url: 'https://auth.openai.com/device?x=%22', options: [{ id: '" onclick="alert(1)', label: '<script>bad</script>' }] } } })
  const html = accountConnectionsMarkup(value)
  assert.match(html, /&lt;img/)
  assert.match(html, /&lt;script&gt;bad/)
  assert.match(html, /target="_blank" rel="noopener noreferrer"/)
  assert.match(html, /data-account-action="codex\/cancel"/)
  assert.doesNotMatch(html, /<script>|<img|" onclick="/)
  for (const url of ['javascript:alert(1)', 'http://auth.openai.com/device', 'https://auth.openai.com.evil.test/a', 'https://evil@auth.openai.com/a', 'https://auth.openai.com:444/a']) assert.equal(officialSignInUrl(url), '')
  assert.equal(officialSignInUrl('https://chatgpt.com/device'), 'https://chatgpt.com/device')
})

test('pasting a code is folded away as a fallback while an official link exists, and shown when there is no other way', () => {
  const link = 'https://auth.openai.com/oauth/authorize?state=abc'
  const pending = interaction => state({ codex: { state: 'pending', interaction } })
  const folded = accountConnectionsMarkup(pending({ kind: 'text', message: 'Complete sign-in in your browser, or paste the authorization code / redirect URL here.', url: link }))
  assert.match(folded, /nothing to paste/)
  assert.match(folded, /<details class="account-manual"><summary>The browser did not come back here\?/)
  assert.match(folded, /<details[^]*<form data-account-answer>[^]*<\/details>/)
  assert.match(folded, /href="https:\/\/auth\.openai\.com\/oauth\/authorize\?state=abc"/)
  assert.match(accountConnectionsMarkup(pending({ kind: 'text', url: link, message: 'm' }), 'zh'), /不需要粘贴任何内容/)
  // Without a usable link the paste box is the only way and stays visible; a method choice is never folded away.
  for (const open of [pending({ kind: 'text', message: 'Paste it here.' }), pending({ kind: 'secret', message: 'Paste it here.', url: 'https://evil.example/x' }), pending({ kind: 'select', message: 'Choose', url: link, options: [{ id: 'browser', label: 'Browser' }] })]) {
    const html = accountConnectionsMarkup(open)
    assert.doesNotMatch(html, /<details/)
    assert.match(html, /<form data-account-answer>/)
  }
})

test('a sign-in started on this page opens its official link once; nothing else opens a browser', async () => {
  const opened = [], timers = []
  let phase = 'idle', link = 'https://auth.openai.com/oauth/authorize?state=abc'
  const codex = () => phase === 'pending' ? { configured: false, enabled: false, state: 'pending', interaction: { kind: 'text', message: 'm', ...(link ? { url: link } : {}) } } : { configured: false, enabled: false, state: 'idle' }
  const controller = createAccountConnections({ api: async path => {
    if (path === 'accounts/codex/login') phase = 'pending'
    if (path === 'accounts/codex/cancel') phase = 'idle'
    return state({ codex: codex() })
  }, openLink: url => opened.push(url), schedule: callback => { timers.push(callback); return timers.length }, unschedule: () => {} })
  // A login that is already pending when the page opens was not started here: the page only shows its link.
  phase = 'pending'
  controller.mount(surface()); await flush()
  assert.deepEqual(opened, [])
  await controller.act('codex/cancel')
  assert.deepEqual(opened, [])
  // Started here: the first answer carrying the link opens it, and later refreshes do not open it again.
  link = ''
  await controller.act('codex/login')
  assert.deepEqual(opened, [], 'no link yet')
  link = 'https://auth.openai.com/oauth/authorize?state=abc'
  await timers.at(-1)(); await flush()
  assert.deepEqual(opened, ['https://auth.openai.com/oauth/authorize?state=abc'])
  await controller.refresh(); await flush()
  assert.equal(opened.length, 1)
  // A link that is not an official sign-in address is never opened, and cancelling withdraws the request.
  await controller.act('codex/cancel')
  link = 'https://evil.example/phish'
  await controller.act('codex/login')
  await controller.refresh(); await flush()
  assert.equal(opened.length, 1)
  await controller.act('codex/cancel')
  link = 'https://auth.openai.com/oauth/authorize?state=def'
  await controller.refresh(); await flush()
  assert.equal(opened.length, 1, 'a cancelled sign-in does not open a link that arrives later')
  controller.mount(null)
})

test('a failing link opener never breaks the sign-in flow', async () => {
  const controller = createAccountConnections({ api: async path => state({ codex: path.endsWith('/login') ? { state: 'pending', configured: false, enabled: false, interaction: { kind: 'notice', message: 'm', url: 'https://auth.openai.com/a' } } : { state: 'idle', configured: false, enabled: false } }), openLink: () => { throw new Error('blocked') }, schedule: () => 1, unschedule: () => {} })
  controller.mount(surface()); await flush()
  await controller.act('codex/login')
  assert.match(controller.markup(), /data-account-action="codex\/cancel"/)
  controller.mount(null)
})

test('choosing a connection is one POST that refreshes dependent state; opening settings only reads status', async () => {
  const requests = [], element = surface(), changed = []
  const controller = createAccountConnections({ api: async (path, data) => { requests.push({ path, data }); return state({ mode: data?.mode ?? 'api' }) }, onConnectionChanged: () => changed.push('changed') })
  controller.mount(element)
  await flush()
  assert.deepEqual(requests, [{ path: 'accounts', data: undefined }])
  await controller.act('mode/openai')
  assert.deepEqual(requests[1], { path: 'accounts/mode/set', data: { mode: 'openai' } })
  assert.match(element.innerHTML, /aria-checked="true" data-account-action="mode\/openai"/)
  assert.deepEqual(changed, ['changed'])
  await controller.act('mode/other')
  assert.equal(requests.length, 2, 'an unknown mode is never sent')
  controller.mount(null)
})

test('enabling a saved login is a separate POST and never happens on opening settings', async () => {
  const requests = [], element = surface()
  const controller = createAccountConnections({ api: async (path, data) => { requests.push({ path, data }); return state({ codex: { configured: true, enabled: Boolean(data), state: 'ready' } }) } })
  controller.mount(element)
  await flush(); await flush()
  assert.deepEqual(requests, [{ path: 'accounts', data: undefined }])
  await controller.act('codex/enable')
  assert.deepEqual(requests[1], { path: 'accounts/codex/enable', data: {} })
  assert.match(element.innerHTML, /Signed in · in use/)
  controller.mount(null)
})

test('a login started on this page enables the account once it finishes, exactly once', async () => {
  const requests = [], timers = [], element = surface()
  let phase = 'idle'
  const codex = () => phase === 'pending' ? { configured: false, enabled: false, state: 'pending', interaction: { kind: 'notice', message: 'Sign in.' } } : phase === 'ready' ? { configured: true, enabled: false, state: 'ready' } : phase === 'enabled' ? { configured: true, enabled: true, state: 'ready' } : { configured: false, enabled: false, state: 'idle' }
  const controller = createAccountConnections({ api: async (path, data) => {
    requests.push({ path, data })
    if (path === 'accounts/codex/login') phase = 'pending'
    if (path === 'accounts/codex/enable') phase = 'enabled'
    return state({ codex: codex() })
  }, schedule: callback => { timers.push(callback); return timers.length }, unschedule: () => {} })
  controller.mount(element); await flush()
  await controller.act('codex/login')
  assert.equal(requests.at(-1).path, 'accounts/codex/login')
  phase = 'ready'
  await timers.at(-1)(); await flush(); await flush()
  assert.deepEqual(requests.map(request => request.path), ['accounts', 'accounts/codex/login', 'accounts', 'accounts/codex/enable'])
  assert.match(element.innerHTML, /Signed in · in use/)
  await controller.refresh(); await flush()
  assert.equal(requests.filter(request => request.path === 'accounts/codex/enable').length, 1)
  controller.mount(null)
})

test('a saved login that the user did not just start is never enabled automatically, and cancelling stops the follow-up', async () => {
  const requests = [], element = surface(), timers = []
  let phase = 'ready'
  const controller = createAccountConnections({ api: async (path, data) => {
    requests.push({ path, data })
    if (path === 'accounts/codex/login') phase = 'pending'
    if (path === 'accounts/codex/cancel') phase = 'ready'
    return state({ codex: phase === 'pending' ? { configured: false, enabled: false, state: 'pending', interaction: { kind: 'notice', message: 'Sign in.' } } : { configured: true, enabled: false, state: 'ready' } })
  }, schedule: callback => { timers.push(callback); return timers.length }, unschedule: () => {} })
  controller.mount(element); await flush(); await flush()
  assert.equal(requests.some(request => request.path.endsWith('/enable')), false)
  await controller.act('codex/login')
  await controller.act('codex/cancel')
  await controller.refresh(); await flush(); await flush()
  assert.equal(requests.some(request => request.path.endsWith('/enable')), false, 'a cancelled login is not turned into an enable')
  controller.mount(null)
})

test('pending login polls only on the active page and cancellation is explicit', async () => {
  const requests = [], timers = new Map()
  let nextTimer = 0
  const controller = createAccountConnections({ api: async (path, data) => { requests.push({ path, data }); return state({ codex: { configured: false, enabled: false, state: path.endsWith('/cancel') ? 'idle' : 'pending', interaction: { kind: 'notice', message: 'Sign in.' } } }) }, schedule: callback => { timers.set(++nextTimer, callback); return nextTimer }, unschedule: id => timers.delete(id) })
  controller.mount(surface()); await flush()
  assert.equal(timers.size, 1)
  controller.mount(null)
  assert.equal(timers.size, 0)
  controller.mount(surface()); await flush()
  await controller.act('codex/cancel')
  assert.equal(timers.size, 0)
  assert.equal(requests.at(-1).path, 'accounts/codex/cancel')
  assert.equal(requests.filter(request => request.path.includes('/login')).length, 0)
})

test('late responses after leaving settings cannot replace the current account snapshot', async () => {
  let resolve
  const controller = createAccountConnections({ api: () => new Promise(done => { resolve = done }) })
  const old = surface()
  controller.mount(old)
  controller.mount(null)
  resolve(state({ codex: { configured: true, enabled: true, state: 'ready' } }))
  await flush()
  assert.doesNotMatch(controller.markup(), /in use/)
})

test('backend errors stay visible and a failed login leaves nothing queued to enable', async () => {
  const requests = [], element = surface()
  const controller = createAccountConnections({ api: async (path, data) => {
    requests.push({ path, data })
    if (path.endsWith('/login')) throw new Error('Codex browser sign-in is unavailable in this installation.')
    return state()
  } })
  controller.mount(element); await flush()
  await controller.act('codex/login')
  assert.match(element.innerHTML, /role="alert">Codex browser sign-in is unavailable/)
  await controller.refresh(); await flush()
  assert.equal(requests.some(request => request.path.endsWith('/enable')), false)
  controller.mount(null)
})

test('secret responses are submitted once and never retained in rendered markup', async () => {
  const requests = [], element = surface(), secret = 'private-response'
  const controller = createAccountConnections({ api: async (path, data) => { requests.push({ path, data }); return state({ codex: { state: path.endsWith('/answer') ? 'ready' : 'pending', interaction: { kind: 'secret', message: 'Enter code' } } }) }, schedule: () => 1, unschedule: () => {} })
  controller.mount(element); await flush()
  assert.match(element.innerHTML, /type="password" autocomplete="off"/)
  await controller.act('codex/answer', secret)
  assert.equal(requests.at(-1).data.value, secret)
  assert.doesNotMatch(element.innerHTML, /private-response/)
  controller.mount(null)
})

test('global form draft handlers never retain OAuth response fields', () => {
  const source = readFileSync(new URL('../src/autoqsar/ui/app.js', import.meta.url), 'utf8')
  const fragment = source.slice(source.indexOf('function rememberDraft('), source.indexOf('function restoreDrafts('))
  const drafts = new Map(), context = vm.createContext({ drafts, project: 'P', formKey: () => 'P:undefined', form: { dataset: {}, querySelectorAll: () => [{ name: 'value', value: 'private-response', type: 'password' }] } })
  vm.runInContext(`${fragment}; rememberDraft(form)`, context)
  assert.equal(drafts.size, 0)
  assert.equal(context.form.dataset.dirty, undefined)
})
