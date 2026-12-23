import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { patchModelSelection } from '../scripts/prepare-branding.mjs'

const source = fs.readFileSync(new URL('../node_modules/@deepseek-ai/dsh-client-ui-model-selection/lib/client.js', import.meta.url), 'utf8')
const patched = patchModelSelection(source)

function moduleFixture(bridge) {
  let registration
  const host = { __ModuleLoader__: { load(value) { registration = value } }, __AUTOQSAR_SETTINGS_BRIDGE__: bridge }
  const exposed = patched.replace('exports.apply = apply;', 'exports.inspected = { ModelSelect, en, zh }; exports.apply = apply;')
  vm.runInNewContext(exposed, { window: host, console, document: undefined })
  const jsx = (type, props) => ({ type, props })
  const render = (props, { open = true, pane = 'root' } = {}) => {
    const state = [open, pane, null]
    let index = 0
    const react = {
      useState(initial) { const current = index++; return [state[current] ?? initial, value => { state[current] = value }] },
      useRef: initial => ({ current: initial }), useId: () => ':r0:', useMemo: callback => callback(), useEffect() {},
      useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
    }
    const module = registration.factory(name => name === 'react/jsx-runtime' ? { jsx, jsxs: jsx, Fragment: 'fragment' } : name === 'react' ? react : name === '@deepseek-ai/cordis' ? { Service: class {} } : {})
    return { tree: module.inspected.ModelSelect(props), locales: module.inspected }
  }
  return { host, render }
}
const flatten = node => Array.isArray(node) ? node.flatMap(flatten) : !node || typeof node !== 'object' ? [] : [node, ...flatten(node.props?.children)]
const ready = groups => ({ current: { provider: 'lab', model: 'my-model' }, routable: true, groups, failures: [], status: 'ready', error: null })
const model = { id: 'my-model', name: 'My Model' }
const props = (groups = [{ id: 'lab', name: 'Lab', models: [model] }]) => ({
  locked: false, available: true, t: (key, values) => values ? `${key}:${JSON.stringify(values)}` : key, load() {}, select: async () => true,
  directory: { subscribe: () => () => {}, getSnapshot: () => ready(groups) },
})
const entry = tree => flatten(tree).filter(node => node.props?.['data-autoqsar-model-connections'])

test('model picker patch is idempotent and fails loudly if the pinned picker layout drifts', () => {
  assert.equal(patchModelSelection(patched), patched)
  assert.throws(() => patchModelSelection(source.replaceAll('t("empty.models")', 't("empty.changed")')), /pinned model picker list/)
  assert.throws(() => patchModelSelection(source.replaceAll('"menu.effort": "Effort",', '"menu.effort": "Level",')), /pinned model picker English copy/)
  new vm.Script(patched)
})

test('the root menu and the model list both offer adding your own API and model, which opens the models page', () => {
  let opened = 0
  const f = moduleFixture({ requestNavigation: () => { opened += 1; return true } })
  for (const pane of ['root', 'model']) {
    const { tree } = f.render(props(), { pane })
    const [wrapper, ...others] = entry(tree)
    assert.equal(others.length, 0, `one entry in the ${pane} pane`)
    const text = flatten(wrapper).map(node => node.props?.children).filter(child => typeof child === 'string')
    assert.deepEqual(text, ['menu.manage', 'menu.manageHint'])
    const button = flatten(wrapper).find(node => node.type === 'button')
    assert.equal(button.props.role, 'menuitem')
    button.props.onClick()
  }
  assert.equal(opened, 2)
})

test('the entry also shows when no model is configured, so a first connection can be added from the picker', () => {
  const f = moduleFixture({ requestNavigation: () => true })
  const { tree } = f.render(props([]), { pane: 'model' })
  const nodes = flatten(tree)
  assert.ok(nodes.some(node => node.props?.children === 'empty.models'))
  assert.equal(entry(tree).length, 1)
})

test('without the application settings bridge (standalone page) the picker is unchanged', () => {
  for (const bridge of [undefined, {}]) {
    const f = moduleFixture(bridge)
    for (const pane of ['root', 'model']) assert.equal(entry(f.render(props(), { pane }).tree).length, 0)
  }
})

test('a refused navigation leaves the menu open instead of pretending it worked', () => {
  const f = moduleFixture({ requestNavigation: () => false })
  const { tree } = f.render(props(), { pane: 'root' })
  const button = flatten(entry(tree)[0]).find(node => node.type === 'button')
  assert.doesNotThrow(() => button.props.onClick())
})

test('both languages carry the new copy and stay neutral about the provider', () => {
  const f = moduleFixture({ requestNavigation: () => true })
  const { locales } = f.render(props())
  for (const dictionary of [locales.zh, locales.en]) {
    assert.ok(dictionary['menu.manage'] && dictionary['menu.manageHint'])
    assert.doesNotMatch(`${dictionary['menu.manage']}${dictionary['menu.manageHint']}`, /deepseek/i)
  }
  assert.match(locales.zh['menu.manage'], /API/)
  assert.match(locales.en['menu.manage'], /API/)
  assert.deepEqual(Object.keys(locales.zh).sort(), Object.keys(locales.en).sort(), 'The two dictionaries keep the same keys')
})
