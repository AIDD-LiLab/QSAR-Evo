import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { patchModelConnections } from '../scripts/prepare-branding.mjs'

const source = fs.readFileSync(new URL('../node_modules/@deepseek-ai/dsh-client-ui-settings-models/lib/client.js', import.meta.url), 'utf8')
const patched = patchModelConnections(source)
const protocols = ['openai-completions', 'openai-responses', 'anthropic-messages']
const getPath = (value, keys) => keys.reduce((object, key) => object?.[key], value)
const schema = { rehydrate: value => value, nodeAtPath: (_root, keys) => keys.at(-1) === 'api' ? { type: 'union', list: protocols.map(value => ({ value })) } : { meta: {} }, getPath, hasPath: (value, keys) => getPath(value, keys) !== undefined }
function moduleFixture() {
  const state = [], effects = []
  let index = 0, registration
  const host = { __ModuleLoader__: { load(value) { registration = value } } }
  const context = { window: host, console, structuredClone }
  const exposed = patched.replace('exports.apply = apply;', 'exports.inspected = { DeepSeekOnboardingDialog, ProviderEditor, CustomProviderCard, ModelListEditor, Loaded, validateDeepSeekModels, en, zh }; exports.apply = apply;')
  vm.runInNewContext(exposed, context)
  const jsx = (type, props) => ({ type, props })
  const react = {
    useState(initial) {
      const current = index++
      if (!(current in state)) state[current] = typeof initial === 'function' ? initial() : initial
      return [state[current], value => { state[current] = typeof value === 'function' ? value(state[current]) : value }]
    },
    useMemo: callback => callback(), useEffect: callback => effects.push(callback),
  }
  const module = registration.factory(name => name === 'react/jsx-runtime' ? { jsx, jsxs: jsx, Fragment: 'fragment' } : name === 'react' ? react : {})
  return { ...module.inspected, host, effects, render(Component, props) { index = 0; return Component(props) } }
}
function elements(node) {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!node || typeof node !== 'object') return []
  return [node, ...elements(node.props?.children), ...elements(node.props?.footer)]
}
const t = key => key

test('native connection patch is idempotent and fails if the pinned address/model layout drifts', () => {
  assert.equal(patchModelConnections(patched), patched)
  assert.throws(() => patchModelConnections(source.replaceAll('function CustomProviderCard(props)', 'function ChangedCard(props)')), /pinned custom provider/)
  new vm.Script(patched)
})

test('existing native connection editors expose API base URL and the model list outside a disclosure', () => {
  for (const ns of ['llm-deepseek', 'llm-pi-ai']) {
    const f = moduleFixture()
    const target = ns === 'llm-deepseek' ? [] : ['providers', 'lab']
    const profile = { baseURL: 'http://127.0.0.1:1234/v1', models: [{ id: 'my-local-model' }] }
    const value = target.length ? { providers: { lab: profile } } : profile
    const tree = f.render(f.ProviderEditor, { namespace: { ns, schema: {}, value, user: value, revision: 1 }, settingsPath: target, provider: 'lab', displayName: 'Lab', declared: true, schema, api: { credentials: {} }, t, onClose() {} })
    const nodes = elements(tree)
    assert.equal(nodes.some(node => node.type === 'details'), false)
    assert.ok(nodes.some(node => node.type === 'input' && node.props['aria-label'] === 'baseUrl' && node.props.value === profile.baseURL))
    assert.ok(nodes.some(node => typeof node.type === 'function' && node.props?.models?.[0]?.id === 'my-local-model'))
    assert.ok(nodes.some(node => node.type === 'input' && node.props.type === 'password' && node.props.value === ''), 'Stored credentials are never filled back into the input')
  }
})

test('connection actions are before provider rows and custom creation starts with a visible model field', () => {
  const f = moduleFixture()
  const namespace = { schema: {}, revision: 0 }
  const tree = f.render(f.Loaded, { injected: { controller: {}, api: {}, schema, t, useSnapshot: select => select({ status: 'ready', rows: [], namespaces: new Map([['llm-pi-ai', namespace]]), writable: true }) } })
  const children = tree.props.children
  assert.ok(children.findIndex(node => node?.props?.['data-autoqsar-model-actions']) < children.findIndex(node => node?.type === 'ul'))
  const action = elements(tree).find(node => node.type === 'button' && node.props.children?.includes?.('customAdd'))
  assert.match(action.props.className, /primaryButton/)
  assert.equal(action.props.disabled, false)
  const g = moduleFixture(), form = g.render(g.CustomProviderCard, { taken: [], protocols, revision: 0, api: {}, t, onClose() {} })
  const list = elements(form).find(node => node.type === g.ModelListEditor)
  assert.equal(list.props.models.length, 1)
  assert.equal(list.props.models[0].id, '')
  assert.equal(elements(form).at(-1).props.submitDisabled, true)
  const choices = elements(form).filter(node => node.type === 'option')
  assert.deepEqual(choices.map(node => node.props.value), protocols)
  assert.deepEqual(choices.map(node => node.props.children), ['Chat Completions', 'Responses', 'Anthropic Messages'])
})

test('adopting discovered models removes untouched placeholders while preserving partially edited rows', async () => {
  for (const partial of [false, true]) {
    const f = moduleFixture(), changes = []
    const models = partial ? [{ id: '' }, { id: '', name: 'Unsaved display name' }, { id: 'existing', contextWindow: 9999 }] : [{ id: '' }]
    const props = { models, onChange: value => changes.push(value), probe: { baseURL: 'http://127.0.0.1:1234/v1', settingsNs: 'llm-pi-ai' }, api: { llm: { discoverModels: async () => ({ result: { ok: true, value: { models: [{ id: 'discovered-model', name: 'Discovered' }] } } }) } }, t }
    let tree = f.render(f.ModelListEditor, props)
    elements(tree).find(node => node.type === 'button' && node.props.children === 'fetchModels').props.onClick()
    await new Promise(resolve => setImmediate(resolve))
    tree = f.render(f.ModelListEditor, props)
    elements(tree).find(node => node.props?.children === 'fetchAdopt').props.onClick()
    const adopted = changes[0]
    assert.equal(adopted.some(model => model.id === '' && Object.keys(model).length === 1), false)
    assert.ok(adopted.some(model => model.id === 'discovered-model'))
    if (partial) {
      assert.equal(adopted.find(model => model.id === '').name, 'Unsaved display name')
      assert.equal(adopted.find(model => model.id === 'existing').contextWindow, 9999)
    } else assert.equal(f.validateDeepSeekModels(adopted), undefined, 'Discovery is immediately saveable without deleting a hidden empty row')
  }
})

test('custom creation retains official separate credential writes and announces the saved connection', async () => {
  const f = moduleFixture(), calls = [], closed = []
  const api = { settings: { mutate: async payload => { calls.push({ kind: 'profile', payload }); return { result: { ok: true } } } }, credentials: { set: async payload => { calls.push({ kind: 'key', payload }); return { result: { ok: true } } } } }
  const props = { taken: [], protocols, revision: 7, api, t, onClose: (...args) => closed.push(args) }
  let tree = f.render(f.CustomProviderCard, props)
  for (const [label, value] of [['customRoute', 'lab-connection'], ['customDisplayName', 'Local lab'], ['baseUrl', 'http://127.0.0.1:1234/v1'], ['customApi', 'anthropic-messages'], ['keyInput', 'fixture-not-a-real-key']]) elements(tree).find(node => node.props?.['aria-label'] === label).props.onChange({ target: { value } })
  elements(tree).find(node => node.type === f.ModelListEditor).props.onChange([{ id: 'my-lab-model', contextWindow: 8192, maxTokens: 512 }])
  tree = f.render(f.CustomProviderCard, props)
  const footer = elements(tree).at(-1)
  assert.equal(footer.props.submitDisabled, false)
  footer.props.onSubmit()
  for (let index = 0; index < 10 && !closed.length; index++) await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls.length, 2)
  assert.equal(calls[0].payload.expectedRevision, 7)
  const profile = calls[0].payload.ops[0].value
  assert.equal(profile.baseURL, 'http://127.0.0.1:1234/v1')
  assert.equal(profile.models[0].id, 'my-lab-model')
  assert.equal(profile.api, 'anthropic-messages')
  assert.equal(profile.apiKeyEnv, 'LAB_CONNECTION_API_KEY')
  assert.equal(JSON.stringify(calls[0]).includes('fixture-not-a-real-key'), false)
  assert.equal(calls[1].payload.ref, 'LAB_CONNECTION_API_KEY')
  assert.equal(closed[0][0], true)
  assert.equal(closed[0][1].provider, 'lab-connection')
})

test('first-run connection choice opens the unified models page, with standalone fallback and later action', () => {
  for (const embedded of [false, true]) {
    const f = moduleFixture(), calls = []
    if (embedded) f.host.__AUTOQSAR_SETTINGS_BRIDGE__ = { requestNavigation() { calls.push('bridge'); return true } }
    const props = { complete: () => calls.push('complete'), openSection: section => calls.push(section), controller: {}, useModels: select => select({ status: 'ready', rows: [], writable: true }), t }
    const tree = f.render(f.DeepSeekOnboardingDialog, props)
    assert.equal(elements(tree).some(node => node.type === f.ProviderEditor), false)
    elements(tree).find(node => node.type === 'button' && node.props.children === 'onboardingConfigure').props.onClick()
    assert.deepEqual(calls, ['complete', embedded ? 'bridge' : 'models'])
    calls.length = 0
    elements(tree).find(node => node.type === 'button' && node.props.children === 'onboardingLater').props.onClick()
    assert.deepEqual(calls, ['complete'])
  }
  const f = moduleFixture(), calls = []
  const tree = f.render(f.DeepSeekOnboardingDialog, { complete: () => calls.push('complete'), controller: {}, useModels: select => select({ status: 'ready', rows: [{ entry: { active: true }, apiKeyEnv: 'FIXTURE', credential: { configured: true } }], writable: true }), t })
  assert.equal(tree, null, 'Any configured provider skips setup, not just DeepSeek')
  f.effects.forEach(effect => effect())
  assert.deepEqual(calls, ['complete'])
})

test('a profile saved before a credential failure can be cancelled without a false success announcement', async () => {
  const f = moduleFixture(), closed = [], writes = []
  const props = { taken: [], protocols, revision: 0, t, onClose: (...args) => closed.push(args), api: { settings: { mutate: async payload => { writes.push(payload); return { result: { ok: true } } } }, credentials: { set: async () => ({ result: { ok: false, error: { message: 'Fixture credential storage unavailable' } } }) } } }
  let tree = f.render(f.CustomProviderCard, props)
  for (const [label, value] of [['customRoute', 'lab-partial'], ['baseUrl', 'http://127.0.0.1:1234/v1'], ['keyInput', 'fixture-only-key']]) elements(tree).find(node => node.props?.['aria-label'] === label).props.onChange({ target: { value } })
  elements(tree).find(node => node.type === f.ModelListEditor).props.onChange([{ id: 'fixture-model' }])
  tree = f.render(f.CustomProviderCard, props)
  elements(tree).at(-1).props.onSubmit()
  await new Promise(resolve => setImmediate(resolve))
  tree = f.render(f.CustomProviderCard, props)
  assert.equal(closed.length, 0)
  assert.match(JSON.stringify(tree), /Fixture credential storage unavailable/)
  elements(tree).at(-1).props.onCancel()
  assert.deepEqual(closed, [[true]], 'The caller reloads the saved profile but receives no successful-connection target')
  assert.equal(writes.length, 1)

  const g = moduleFixture(), loads = []
  const loadedProps = { injected: { controller: { load: async () => { loads.push(true) } }, api: {}, schema, t, useSnapshot: select => select({ status: 'ready', rows: [], namespaces: new Map([['llm-pi-ai', { schema: {}, revision: 1 }]]), writable: true }) } }
  let page = g.render(g.Loaded, loadedProps)
  elements(page).find(node => node.type === 'button' && node.props.children?.includes?.('customAdd')).props.onClick()
  page = g.render(g.Loaded, loadedProps)
  elements(page).find(node => node.type === g.CustomProviderCard).props.onClose(true)
  await new Promise(resolve => setImmediate(resolve))
  page = g.render(g.Loaded, loadedProps)
  assert.equal(loads.length, 1)
  assert.equal(elements(page).some(node => node.props?.role === 'status'), false)
})

test('native copy tells both languages to select the saved connection model without changing active chat', () => {
  const f = moduleFixture()
  assert.match(f.zh.intro, /API 地址.*模型 ID/)
  assert.match(f.en.intro, /API address.*model ID/)
  assert.match(f.zh.savedProvider, /模型选择器/)
  assert.match(f.en.savedProvider, /Select a model/)
  assert.equal(f.zh.customRoute, '连接标识')
  assert.equal(f.zh.create, '保存连接')
  assert.equal(f.zh.onboardingDescription, '填写 API 地址、API Key 和模型 ID，添加兼容连接。在设置中配置后，到研究对话选择该模型。')
  assert.equal(f.en.onboardingDescription, 'Enter an API address, API key and model ID to add a compatible connection. Configure it in Settings, then select the model in research chat.')
  assert.doesNotMatch(`${f.zh.onboardingDescription} ${f.en.onboardingDescription}`, /deepseek/i)
  const earlierApp = patched
    .replace(f.en.onboardingDescription, 'Use DeepSeek or add a compatible model connection with your own API address, key and model ID. Configure it in Settings, then select it in research chat.')
    .replace(f.zh.onboardingDescription, '可以使用 DeepSeek，也可以填写自己的 API 地址、API Key 和模型 ID，添加兼容连接。在设置中配置后，到研究对话选择该模型。')
  assert.equal(patchModelConnections(earlierApp), patched, 'Already-installed wording upgrades without a duplicate configure action')
  const originalCopy = patched
    .replace(`onboardingDescription: "${f.en.onboardingDescription}",\n\t\t\tonboardingConfigure: "Configure model connection"`, 'onboardingDescription: "Configure the official DeepSeek provider to start building."')
    .replace(`onboardingDescription: "${f.zh.onboardingDescription}",\n\t\t\tonboardingConfigure: "配置模型连接"`, 'onboardingDescription: "配置 DeepSeek 官方模型，即可开始使用。"')
  assert.equal(patchModelConnections(originalCopy), patched, 'The upstream copy remains patchable on a fresh install')
  assert.equal(patchModelConnections(patched), patched)
})
