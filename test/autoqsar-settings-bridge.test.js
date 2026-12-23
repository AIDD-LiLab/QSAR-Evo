import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { patchSettingsBridge, patchResearchWelcome, patchResearchHeadlines, patchResearchHero, patchQsarHero, patchCompactSidebar } from '../scripts/prepare-branding.mjs'

const brandSource = readFileSync(new URL('../src/autoqsar/harness-brand-client.js', import.meta.url), 'utf8')
const settingsSource = readFileSync(new URL('../node_modules/@deepseek-ai/dsh-client-ui-settings-general/lib/client.js', import.meta.url), 'utf8')
const welcomeSource = readFileSync(new URL('../node_modules/@deepseek-ai/dsh-client-ui-settings-models/lib/client.js', import.meta.url), 'utf8')
const channel = 'autoqsar.settings.v1'

function fixture({ embedded = true, activate = true, parentPath = '/autoqsar', parentOrigin = 'http://127.0.0.1:5678' } = {}) {
  const listeners = new Map()
  const messages = []
  const disposers = []
  const registered = []
  const dictionaries = new Map()
  const localeListeners = new Set()
  let language = 'en'
  const parent = { location: { origin: parentOrigin, pathname: parentPath }, postMessage: (message, targetOrigin) => messages.push({ ...message, targetOrigin }) }
  const host = {
    location: { origin: 'http://127.0.0.1:5678' }, parent,
    crypto: { randomUUID: () => 'settings-fixture-project-bridge' },
    addEventListener(type, handler) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(handler)
    },
    removeEventListener(type, handler) { listeners.get(type)?.delete(handler) },
    dispatchEvent(event) { for (const handler of [...(listeners.get(event.type) ?? [])]) handler(event) },
  }
  if (!embedded) host.parent = host
  let registration
  host.__ModuleLoader__ = { load(value) { registration = value } }
  vm.runInNewContext(brandSource, { window: host, document: {}, Event: class { constructor(type) { this.type = type } } })
  assert.equal(registration.id, '@deepseek-ai/dsh-client-ui-brand-official')
  const plugin = registration.factory(name => {
    assert.equal(name, 'react/jsx-runtime')
    return { jsx: (type, props) => ({ type, props }) }
  })
  const activatePlugin = () => plugin.apply({
    effect(callback) { disposers.push(callback()) },
    sessions: { list: { subscribe: () => () => {} } },
    workspaces: { list: { subscribe: () => () => {} }, autoqsarInitialSelection: { subscribe: () => () => {}, getSnapshot: () => ({ ready: false }) } },
    slots: {
      inject(_name, callback) {
        const result = callback()
        if (result?.[Symbol.iterator]) for (const cleanup of result) disposers.push(cleanup)
      },
      register(options, Component) { registered.push({ options, Component }); return () => {} },
    },
    locale: {
      getLocale: () => ({ active: language }),
      subscribe(callback) { localeListeners.add(callback); return () => localeListeners.delete(callback) },
      register(namespace, values) { dictionaries.set(namespace, values); return () => dictionaries.delete(namespace) },
    },
  })
  if (activate) activatePlugin()
  return {
    host, messages, registered, dictionaries, activate: activatePlugin,
    get bridge() { return host.__AUTOQSAR_SETTINGS_BRIDGE__ },
    setLanguage(value) { language = value; localeListeners.forEach(callback => callback()) },
    receive(data, { origin = host.location.origin, source = parent } = {}) {
      host.dispatchEvent({ type: 'message', data, origin, source })
    },
    dispose() { disposers.reverse().forEach(dispose => dispose?.()) },
  }
}

test('settings bridge accepts only the exact same-origin parent and known sections', () => {
  const f = fixture()
  const opened = []
  f.bridge.bind({ openSection: section => opened.push(section), close() {} })
  const request = { channel, type: 'open', section: 'models', requestId: 'models-1' }
  f.receive(request, { origin: 'https://unrelated.invalid' })
  f.receive(request, { source: {} })
  f.receive({ ...request, channel: 'unrelated' })
  f.receive({ ...request, section: 'plugins' })
  f.receive({ ...request, requestId: 'x'.repeat(129) })
  f.receive(null)
  assert.deepEqual(opened, [])
  f.receive(request)
  assert.deepEqual(opened, ['models'])
  const ack = f.messages.find(message => message.type === 'opened')
  assert.equal(ack.requestId, 'models-1')
  assert.ok(f.messages.every(message => message.targetOrigin === f.host.location.origin))
  f.dispose()
  f.receive({ ...request, section: 'general' })
  assert.deepEqual(opened, ['models'])
  assert.equal(f.host.__AUTOQSAR_SETTINGS_BRIDGE__, undefined)
})

test('settings requests queue until native callbacks mount and stale cleanup cannot detach a new binding', () => {
  const f = fixture()
  const opened = []
  f.receive({ channel, type: 'open', section: 'models' })
  f.receive({ channel, type: 'open', section: 'general', requestId: 'latest' })
  const removeOld = f.bridge.bind({ openSection: section => opened.push(`old:${section}`), close() {} })
  assert.deepEqual(opened, ['old:general'])
  let closed = 0
  f.bridge.bind({ openSection: section => opened.push(`new:${section}`), close() { closed++; f.bridge.closed() } })
  removeOld()
  f.receive({ channel, type: 'open', section: 'models' })
  f.receive({ channel, type: 'close' })
  assert.deepEqual(opened, ['old:general', 'new:models'])
  assert.equal(closed, 1)
  assert.equal(f.messages.at(-1).type, 'closed')
  assert.equal(f.bridge.requestNavigation(), true)
  assert.equal(f.messages.at(-1).type, 'navigate')
  f.dispose()
})

test('standalone native settings remain usable and pending requests can be cancelled', () => {
  const standalone = fixture({ embedded: false })
  assert.equal(standalone.bridge.requestNavigation(), false)
  standalone.dispose()
  const f = fixture()
  assert.equal(f.bridge.requestNavigation(), false)
  f.receive({ channel, type: 'open', section: 'models' })
  f.receive({ channel, type: 'close' })
  let opened = 0
  f.bridge.bind({ openSection() { opened++ }, close() {} })
  assert.equal(opened, 0)
  f.dispose()
})

test('native language changes and hello use the locale service without writing back or reloading', () => {
  const f = fixture()
  assert.equal(f.messages.at(-1).type, 'locale')
  assert.equal(f.messages.at(-1).language, 'en')
  f.setLanguage('zh')
  assert.equal(f.messages.at(-1).language, 'zh')
  const before = f.messages.length
  f.setLanguage('zh')
  assert.equal(f.messages.length, before, 'Dictionary-only refreshes must not repeatedly notify the parent')
  f.receive({ channel, type: 'hello' })
  assert.equal(f.messages.at(-1).language, 'zh')
  f.dispose()
  f.setLanguage('en')
  assert.equal(f.messages.at(-1).language, 'zh', 'The locale subscription is removed on disposal')
})

test('closed acknowledgements identify their open request and stale close commands cannot close a new section', () => {
  const f = fixture()
  const opened = []
  f.bridge.bind({ openSection: section => opened.push(section), close() { f.bridge.closed() } })
  f.receive({ channel, type: 'open', section: 'models', requestId: 'old' })
  f.receive({ channel, type: 'close', requestId: 'old' })
  const oldClosed = f.messages.at(-1)
  assert.equal(oldClosed.type, 'closed')
  assert.equal(oldClosed.requestId, 'old')
  f.receive({ channel, type: 'open', section: 'general', requestId: 'new' })
  const before = f.messages.length
  f.receive({ channel, type: 'close', requestId: 'old' })
  assert.equal(f.messages.length, before)
  f.bridge.closed()
  assert.equal(f.messages.at(-1).requestId, 'new')
  assert.deepEqual(opened, ['models', 'general'])
  f.dispose()
})

// Exercise the actual pinned SettingsRoot, with only React's hook storage and
// JSX construction represented by a small test host. No copied open logic or
// DOM selector can make this pass if the real callback binding stops working.
function mountNativeSettings(f, { onboarding = false, wide = true } = {}) {
  const patched = patchSettingsBridge(settingsSource)
  const start = patched.indexOf('function SettingsRoot(props) {')
  const end = patched.indexOf('\n\t\t//#endregion', start)
  assert.ok(start >= 0 && end > start)
  const hooks = []
  let cursor = 0
  let effects = []
  const same = (left, right) => left?.length === right?.length && left.every((value, index) => value === right[index])
  const react = {
    useState(initial) {
      const index = cursor++
      hooks[index] ??= { value: typeof initial === 'function' ? initial() : initial }
      return [hooks[index].value, value => { hooks[index].value = typeof value === 'function' ? value(hooks[index].value) : value }]
    },
    useCallback(fn, dependencies) {
      const index = cursor++
      if (!same(hooks[index]?.dependencies, dependencies)) hooks[index] = { value: fn, dependencies }
      return hooks[index].value
    },
    useEffect(callback, dependencies) {
      const index = cursor++
      if (!same(hooks[index]?.dependencies, dependencies)) effects.push(() => {
        hooks[index]?.cleanup?.()
        hooks[index] = { dependencies, cleanup: callback() }
      })
    },
  }
  const context = vm.createContext({
    window: f.host, react,
    react_jsx_runtime: { Fragment: 'fragment', jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
    clsx: (...values) => values.filter(Boolean).join(' '),
    SettingsRoot_module_css_default: { trigger: 'trigger', rail: 'rail' },
    SettingsPanel: 'native-settings-panel',
  })
  vm.runInContext(patched.slice(start, end), context)
  const props = {
    wide,
    useSections: select => select([{ id: 'general' }, { id: 'models' }]),
    useOnboardingSteps: select => select(onboarding ? [{ id: 'welcome' }] : []),
    useSessions: select => select({ phase: 'ready', current: 'research', byId: { research: { blank: onboarding } } }),
    renderSlot: (name, props, options) => ({ name, props, options }),
  }
  return {
    render() {
      cursor = 0
      const tree = context.SettingsRoot(props)
      const pendingEffects = effects; effects = []
      pendingEffects.forEach(effect => effect())
      return tree.props.children
    },
    unmount() { hooks.forEach(hook => hook.cleanup?.()) },
  }
}

// Render the actual native panel as well as its root. The fake host supplies
// only React/DOM mechanics; section selection and close paths run upstream code.
function isolationDom() {
  const document = {}
  const observers = new Set()
  const element = (name, inert = false) => ({ name, inert, ownerDocument: document, children: [], parentElement: null })
  const append = (parent, child) => {
    if (child.parentElement) child.parentElement.children = child.parentElement.children.filter(node => node !== child)
    child.parentElement = parent
    parent.children.push(child)
  }
  const body = element('iframe-body'); document.body = body
  const root = element('app-root'); append(body, root)
  const existingBodySibling = element('existing-background-portal'); append(body, existingBodySibling)
  const sidebar = element('sidebar'); append(root, sidebar)
  const composer = element('conversation-composer'); append(root, composer)
  const alreadyInert = element('already-disabled', true); append(root, alreadyInert)
  const footer = element('sidebar-footer'); append(sidebar, footer)
  const sidebarControls = element('sidebar-controls'); append(sidebar, sidebarControls)
  const overlay = element('settings-overlay'); append(footer, overlay)
  const footerSibling = element('footer-controls'); append(footer, footerSibling)
  class MutationObserver {
    constructor(callback) { this.callback = callback; this.targets = new Map(); observers.add(this) }
    observe(target, options) { this.targets.set(target, options) }
    disconnect() { this.targets.clear() }
  }
  return {
    body, root, sidebar, footer, overlay, composer, alreadyInert, sidebarControls, footerSibling, existingBodySibling,
    element, append, MutationObserver, observers,
    notify(parent) { for (const observer of observers) if (observer.targets.has(parent)) observer.callback() },
    inertInTree(node) { for (let current = node; current; current = current.parentElement) if (current.inert) return true; return false },
  }
}

function mountNativePanel(props, { dom = isolationDom() } = {}) {
  const patched = patchSettingsBridge(settingsSource)
  const styleStart = patched.indexOf('var SettingsRoot_module_css_default = {')
  const styleEnd = patched.indexOf('\n\t\t//#endregion', styleStart)
  const panelStart = patched.indexOf('function SettingsPanel(')
  const panelEnd = patched.indexOf('\n\t\t/**', panelStart)
  assert.ok(styleStart >= 0 && styleEnd > styleStart && panelStart >= 0 && panelEnd > panelStart)
  const listeners = new Map()
  const effects = []
  const layoutEffects = []
  const cleanups = []
  let focused = 0
  const context = vm.createContext({
    react: { useId: () => 'native-settings-title', useRef: value => ({ current: value }), useEffect: callback => effects.push(callback), useLayoutEffect: callback => layoutEffects.push(callback) },
    react_jsx_runtime: { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
    clsx: (...values) => values.filter(Boolean).join(' '),
    navIcon: id => ({ type: 'native-nav-icon', props: { id } }),
    _deepseek_ai_dsh_client_ui_primitives: { IconCloseOutline16: 'native-close-icon' },
    MutationObserver: dom.MutationObserver,
    document: {
      addEventListener(type, handler) { listeners.set(type, handler) },
      removeEventListener(type, handler) { if (listeners.get(type) === handler) listeners.delete(type) },
    },
  })
  vm.runInContext(patched.slice(styleStart, styleEnd) + '\n' + patched.slice(panelStart, panelEnd), context)
  const tree = context.SettingsPanel(props)
  const nodes = []
  const walk = value => {
    if (!value || typeof value !== 'object') return
    if (Array.isArray(value)) { value.forEach(walk); return }
    nodes.push(value)
    if (value.props?.ref) value.props.ref.current = value === tree ? dom.overlay : { focus() { focused++ } }
    walk(value.props?.children)
  }
  walk(tree)
  layoutEffects.forEach(effect => cleanups.push(effect()))
  effects.forEach(effect => cleanups.push(effect()))
  return {
    tree, nodes, dom,
    styles: context.SettingsRoot_module_css_default,
    get focused() { return focused },
    key(value) { const event = { key: value, defaultPrevented: false, preventDefault() { this.defaultPrevented = true } }; listeners.get('keydown')?.(event); return event },
    get listenerCount() { return listeners.size },
    unmount() { cleanups.forEach(cleanup => cleanup?.()) },
  }
}

test('bridge opens and closes the real native SettingsRoot callbacks without remounting chat', () => {
  const f = fixture()
  const native = mountNativeSettings(f)
  assert.equal(native.render()[0], false, 'The native trigger is absent within the application shell')
  assert.equal(native.render()[1], false)
  f.receive({ channel, type: 'hello' })
  f.receive({ channel, type: 'open', section: 'models', requestId: 'models' })
  let tree = native.render()
  assert.equal(tree[1].type, 'native-settings-panel')
  assert.equal(tree[1].props.activeId, 'models')
  f.receive({ channel, type: 'open', section: 'general' })
  tree = native.render()
  assert.equal(tree[1].props.activeId, 'general')
  tree[1].props.onClose()
  assert.equal(native.render()[1], false)
  assert.equal(f.messages.at(-1).type, 'closed')
  assert.equal(tree[0], false)
  assert.equal(native.render()[1], false)
  native.unmount()
  f.dispose()
})

test('native SettingsRoot binds when the application bridge activates after its first render', () => {
  const f = fixture({ activate: false })
  const native = mountNativeSettings(f)
  let tree = native.render()
  assert.equal(tree[0], false, 'No duplicate trigger flashes while the application bridge is loading')
  assert.equal(tree[1], false)
  assert.equal(f.messages.length, 0)
  f.activate()
  assert.ok(f.messages.some(message => message.type === 'ready'))
  f.receive({ channel, type: 'open', section: 'models' })
  tree = native.render()
  assert.equal(tree[0], false)
  assert.equal(tree[1].props.activeId, 'models')
  f.receive({ channel, type: 'open', section: 'general' })
  assert.equal(native.render()[1].props.activeId, 'general')
  native.unmount()
  f.dispose()
})

test('both application shell paths omit the native trigger in wide and folded sidebars', () => {
  for (const parentPath of ['/autoqsar', '/autoqsar/']) {
    for (const wide of [true, false]) {
      const f = fixture({ parentPath })
      const native = mountNativeSettings(f, { wide })
      assert.equal(native.render()[0], false)
      f.receive({ channel, type: 'open', section: 'models', requestId: 'from-main-settings' })
      let tree = native.render()
      assert.equal(tree[0], false)
      assert.equal(tree[1].props.activeId, 'models')
      assert.deepEqual(Array.from(tree[1].props.rows, row => row.id), ['general', 'models'])
      tree[1].props.onSelect('general')
      tree = native.render()
      assert.equal(tree[1].props.activeId, 'general')
      assert.equal(tree[1].props.renderSlot('settings.section', { id: 'general' }).name, 'settings.section')
      tree[1].props.onClose()
      assert.equal(native.render()[1], false)
      assert.equal(f.messages.at(-1).requestId, 'from-main-settings')
      native.unmount()
      f.dispose()
    }
  }
})

test('main settings uses the real native sections in a full inline panel with working tabs, close and Escape', () => {
  const f = fixture()
  const native = mountNativeSettings(f)
  native.render()
  f.receive({ channel, type: 'open', section: 'models', requestId: 'inline-models' })
  let props = native.render()[1].props
  assert.equal(props.applicationShell, true)
  const panel = mountNativePanel(props)
  assert.equal(panel.tree.props['data-autoqsar-settings-inline'], '')
  assert.equal(panel.tree.props.children[0], false, 'The backdrop is absent, rather than painted over')
  const surface = panel.tree.props.children[1]
  assert.equal(surface.props.role, 'region')
  assert.equal(surface.props['aria-modal'], undefined)
  const title = panel.nodes.find(node => node.props?.id === surface.props['aria-labelledby'])
  assert.ok(title.props.className.includes(panel.styles.hiddenLabel), 'The duplicate heading remains only as an accessible label')
  assert.equal(title.props.children.name, 'settings.header')
  const buttons = panel.nodes.filter(node => node.type === 'button' && node.props.className.includes(panel.styles.navCell))
  assert.equal(buttons.length, 2)
  assert.equal(buttons[1].props['aria-current'], 'true')
  const content = panel.nodes.find(node => node.name === 'settings.section')
  assert.equal(content.options.only, 'models')
  assert.equal(content.props.close, props.onClose)
  assert.equal(panel.focused, 1, 'The close control retains initial keyboard focus')
  buttons[0].props.onClick()
  assert.equal(native.render()[1].props.activeId, 'general')
  panel.key('a')
  assert.equal(native.render()[1].props.activeId, 'general')
  panel.key('Escape')
  assert.equal(native.render()[1], false)
  assert.equal(f.messages.at(-1).requestId, 'inline-models')
  panel.unmount()
  assert.equal(panel.listenerCount, 0)
  f.receive({ channel, type: 'open', section: 'general', requestId: 'inline-general' })
  props = native.render()[1].props
  const second = mountNativePanel(props)
  assert.equal(second.nodes.find(node => node.name === 'settings.section').options.only, 'general')
  second.nodes.find(node => node.type === 'button' && node.props.className === second.styles.close).props.onClick()
  assert.equal(native.render()[1], false)
  assert.equal(f.messages.at(-1).requestId, 'inline-general')
  second.unmount()
  native.unmount()
  f.dispose()
})

test('standalone native settings retain their original modal, visible heading and mask close behavior', () => {
  const f = fixture({ embedded: false })
  const native = mountNativeSettings(f)
  native.render()[0].props.onClick()
  const props = native.render()[1].props
  assert.equal(props.applicationShell, false)
  const panel = mountNativePanel(props)
  assert.equal(panel.tree.props['data-autoqsar-settings-inline'], undefined)
  const surface = panel.tree.props.children[1]
  assert.equal(surface.props.role, 'dialog')
  assert.equal(surface.props['aria-modal'], 'true')
  const title = panel.nodes.find(node => node.props?.id === surface.props['aria-labelledby'])
  assert.equal(title.props.className, panel.styles.navTitle)
  const mask = panel.tree.props.children[0]
  assert.equal(mask.props.className, panel.styles.mask)
  mask.props.onClick()
  assert.equal(native.render()[1], false)
  panel.unmount()
  native.unmount()
  f.dispose()
})

test('inline settings CSS stays scoped to the native module and fills the iframe without altering standalone styling', () => {
  const patched = patchSettingsBridge(settingsSource)
  const match = patched.match(/const css\$3 = (".*?");/)
  assert.ok(match)
  const css = JSON.parse(match[1])
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  const inline = rules.filter(rule => rule[1].includes('[data-autoqsar-settings-inline]'))
  assert.equal(inline.length, 10)
  assert.ok(inline.every(rule => rule[1].startsWith('.VOzbGW_overlay[data-autoqsar-settings-inline]')))
  const surface = inline.find(rule => rule[1].endsWith('>.VOzbGW_panel'))[2]
  for (const required of ['width:100%', 'max-width:none', 'height:100%', 'min-height:0', 'border-radius:0', 'box-shadow:none']) assert.ok(surface.split(';').includes(required))
  const base = rules.find(rule => rule[1] === '.VOzbGW_panel')[2]
  assert.ok(base.includes('width:800px') && base.includes('border-radius:24px') && base.includes('box-shadow:var(--dsw-shadow-lv3)'))
  assert.match(css, /@media\(max-width:600px\)\{\.VOzbGW_overlay\[data-autoqsar-settings-inline\]>\.VOzbGW_panel\{flex-direction:column\}/)
  assert.ok(inline.some(rule => rule[1].endsWith('.VOzbGW_navList') && rule[2].includes('flex-direction:row')))
  assert.ok(inline.some(rule => rule[1].endsWith('.VOzbGW_content') && rule[2].includes('min-height:0')))
  assert.equal(patchSettingsBridge(patched), patched)
})

test('inline settings isolate covered chat and sidebar focus, preserve Tab navigation and restore every prior inert value', () => {
  const dom = isolationDom()
  const panel = mountNativePanel({
    applicationShell: true, rows: [{ id: 'general' }], activeId: 'general',
    renderSlot: (name, props) => ({ name, props }), onSelect() {}, onClose() {},
  }, { dom })
  for (const background of [dom.composer, dom.sidebarControls, dom.footerSibling, dom.existingBodySibling, dom.alreadyInert]) assert.equal(dom.inertInTree(background), true)
  for (const active of [dom.overlay, dom.footer, dom.sidebar, dom.root, dom.body]) assert.equal(dom.inertInTree(active), false)
  assert.equal(panel.key('Tab').defaultPrevented, false, 'The pane must allow focus to leave the iframe for the application navigation')
  for (const observer of dom.observers) for (const options of observer.targets.values()) {
    assert.equal(options.childList, true)
    assert.deepEqual(Object.keys(options), ['childList'])
  }
  panel.unmount()
  for (const background of [dom.composer, dom.sidebarControls, dom.footerSibling, dom.existingBodySibling]) assert.equal(background.inert, false)
  assert.equal(dom.alreadyInert.inert, true, 'A pre-existing disabled branch stays disabled after settings close')
  for (const observer of dom.observers) assert.equal(observer.targets.size, 0)
})

test('focus isolation covers new layout siblings but allows native settings body portals and restores moved branches', () => {
  const dom = isolationDom()
  const panel = mountNativePanel({
    applicationShell: true, rows: [], renderSlot: name => ({ name }), onSelect() {}, onClose() {},
  }, { dom })
  const lateBackground = dom.element('late-background-control')
  dom.append(dom.root, lateBackground); dom.notify(dom.root)
  assert.equal(lateBackground.inert, true)
  const backgroundDescendant = dom.element('late-composer-child')
  dom.append(dom.composer, backgroundDescendant)
  assert.equal(dom.inertInTree(backgroundDescendant), true, 'New children inherit the existing background isolation')
  const providerDialog = dom.element('settings-provider-dialog-portal')
  const modelDropdown = dom.element('settings-model-dropdown-portal')
  dom.append(dom.body, providerDialog); dom.append(dom.body, modelDropdown); dom.notify(dom.body)
  assert.equal(providerDialog.inert, false)
  assert.equal(modelDropdown.inert, false)
  assert.equal(dom.inertInTree(dom.overlay), false)
  dom.append(dom.footerSibling, dom.overlay); dom.notify(dom.footer)
  assert.equal(dom.inertInTree(dom.overlay), false, 'A former background sibling becoming an overlay ancestor must be restored')
  assert.equal(dom.footerSibling.inert, false)
  panel.unmount()
  assert.equal(lateBackground.inert, false)
  assert.equal(dom.composer.inert, false)
  assert.equal(dom.alreadyInert.inert, true)
  const afterClose = dom.element('after-close-control')
  dom.append(dom.root, afterClose); dom.notify(dom.root)
  assert.equal(afterClose.inert, false, 'No observer remains active after panel unmount')
})

test('standalone native modal does not apply application focus isolation', () => {
  const dom = isolationDom()
  const panel = mountNativePanel({
    applicationShell: false, rows: [], renderSlot: name => ({ name }), onSelect() {}, onClose() {},
  }, { dom })
  assert.equal(dom.observers.size, 0)
  for (const background of [dom.composer, dom.sidebarControls, dom.footerSibling, dom.existingBodySibling]) assert.equal(background.inert, false)
  panel.unmount()
})

test('standalone and non-application embeds retain a usable native settings entrance', () => {
  for (const config of [
    { embedded: false },
    { parentPath: '/' },
    { parentPath: '/autoqsar-other' },
    { parentPath: '/autoqsar/nested' },
    { parentOrigin: 'https://unrelated.invalid' },
  ]) {
    const f = fixture({ ...config, activate: false })
    const native = mountNativeSettings(f)
    let tree = native.render()
    assert.equal(tree[0].type, 'button')
    tree[0].props.onClick()
    assert.equal(native.render()[1].type, 'native-settings-panel', 'The native fallback works before the bridge activates')
    f.activate()
    tree = native.render()
    tree[1].props.onClose()
    tree = native.render()
    tree[0].props.onClick()
    assert.equal(native.render()[1].type, 'native-settings-panel', 'Bridge activation keeps the native fallback available')
    native.unmount()
    f.dispose()
  }
})

test('an inaccessible parent location cannot crash native settings or hide the standalone fallback', () => {
  const f = fixture({ activate: false })
  Object.defineProperty(f.host.parent, 'location', { get() { throw new Error('Cross-origin location is inaccessible') } })
  const native = mountNativeSettings(f)
  const tree = native.render()
  assert.equal(tree[0].type, 'button')
  tree[0].props.onClick()
  assert.equal(native.render()[1].type, 'native-settings-panel')
  native.unmount()
  f.dispose()
})

test('opening settings suspends fresh-install onboarding instead of stacking two dialogs', () => {
  const f = fixture()
  const native = mountNativeSettings(f, { onboarding: true })
  assert.equal(native.render()[2].name, 'settings.onboarding')
  f.receive({ channel, type: 'open', section: 'models' })
  let tree = native.render()
  assert.equal(tree[1].props.activeId, 'models')
  assert.equal(tree[2], false)
  tree[1].props.onClose()
  tree = native.render()
  assert.equal(tree[1], false)
  assert.equal(tree[2].name, 'settings.onboarding', 'Opening settings must not falsely mark onboarding complete')
  native.unmount()
  f.dispose()
})

test('pinned patches are idempotent and replace developer onboarding with bilingual application copy', () => {
  const settings = patchSettingsBridge(settingsSource)
  assert.equal(patchSettingsBridge(settings), settings)
  assert.throws(() => patchSettingsBridge(settings.replace('const rows = useSections((s) => s);', 'const rows = unsupportedSections();')), /pinned settings section/)
  const welcome = patchResearchWelcome(welcomeSource)
  assert.equal(patchResearchWelcome(welcome), welcome)
  assert.match(welcome, /欢迎使用 QSAR-Evo/)
  assert.match(welcome, /Welcome to QSAR-Evo/)
  assert.doesNotMatch(welcome, /DeepSeek Harness 0\.1|面向 Harness 开发者/)
  assert.throws(() => patchResearchWelcome('unknown upstream'), /pinned welcome notice/)
  const conversation = readFileSync(new URL('../node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js', import.meta.url), 'utf8')
  const headlines = patchResearchHeadlines(conversation)
  assert.equal(patchResearchHeadlines(headlines), headlines)
  assert.match(headlines, /"placeholder.hero": "描述你的研究问题"/)
  assert.match(headlines, /"placeholder.hero": "Describe your research question"/)
  assert.doesNotMatch(headlines, /描述你想要构建的内容|Describe what you want to build/)
  assert.ok(headlines.includes('"hero.headline": "从分子数据到可靠预测"'))
  assert.ok(headlines.includes('"hero.headline": "From molecular data to reliable predictions"'))
})

test('sidebar uses localized public conversation slots and a theme-following rail icon', () => {
  const f = fixture()
  const name = f.registered.find(item => item.options.name === 'sidebar.brand.name')
  const mark = f.registered.find(item => item.options.name === 'sidebar.brand.mark')
  assert.equal(name.options.locale, 'autoqsar.navigation')
  for (const [language, expected] of [['zh', '会话'], ['en', 'Conversations']]) {
    const tree = name.Component({ t: key => f.dictionaries.get(name.options.locale)[language][key] })
    assert.equal(tree.props.children, expected)
  }
  const icon = mark.Component({ size: 24, className: 'native-rail' })
  assert.equal(icon.type, 'svg')
  assert.equal(icon.props.stroke, 'currentColor')
  assert.equal(icon.props.className, 'native-rail')
  assert.equal(f.registered.some(item => item.options.name === 'conversation.hero.brand.mark'), false)
  f.dispose()
})

test('real HeroShell keeps the research heading and composer without a duplicate mark or product badge', () => {
  const source = readFileSync(new URL('../node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js', import.meta.url), 'utf8')
  const patched = patchQsarHero(patchResearchHero(patchResearchHeadlines(source)))
  assert.equal(patchResearchHero(patched), patched)
  const start = patched.indexOf('function HeroShell(')
  const end = patched.indexOf('\n\t\t//#endregion', start)
  assert.ok(start >= 0 && end > start)
  const context = vm.createContext({
    react_jsx_runtime: { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
    HeroShell_module_css_default: { root: 'root', stack: 'stack', headline: 'headline', headlineText: 'headlineText', body: 'body' },
  })
  vm.runInContext(patched.slice(start, end), context)
  const composer = { type: 'real-composer-sentinel' }
  const translated = []
  const tree = context.HeroShell({ t: key => { translated.push(key); return key === 'hero.headline' ? '从分子数据到可靠预测' : '目标端点、分子表征与可靠评估' }, renderSlot() { assert.fail('The hero should not render a second brand mark') }, children: composer })
  assert.deepEqual(translated, ['hero.headline', 'hero.subtitle'])
  assert.equal(tree.props.children[1], composer)
  assert.doesNotMatch(JSON.stringify(tree), /previewBadge|fishHitbox|QSAR-Evo/)
})

test('native sidebar geometry defaults and reopens at 232px while preserving custom widths and fold/drag actions', () => {
  const source = readFileSync(new URL('../node_modules/@deepseek-ai/dsh-client-ui-layout/lib/client.js', import.meta.url), 'utf8')
  const patched = patchCompactSidebar(source).replaceAll('\r\n', '\n')
  assert.equal(patchCompactSidebar(patched), patched)
  assert.throws(() => patchCompactSidebar(patched.replace('sidebar: 232,', 'sidebar: unsupported,')), /pinned sidebar geometry/)
  const context = vm.createContext({ _deepseek_ai_dsh_client_runtime_client: { defineStore: spec => spec } })
  for (const name of ['clampWidth', 'createLayoutStore']) {
    const start = patched.indexOf(`function ${name}(`)
    const end = patched.indexOf('\n\t\t//#endregion', start)
    assert.ok(start >= 0 && end > start)
    vm.runInContext(patched.slice(start, end), context)
  }
  const store = context.createLayoutStore()
  const state = store.init()
  assert.equal(state.sidebar, 232)
  assert.equal(context.computeColumns(1400, state.sidebar, 0).sidebar, 232)
  store.actions.setSidebar(state, 320)
  assert.equal(context.computeColumns(1400, state.sidebar, 0).sidebar, 320)
  store.actions.setSidebar(state, 200)
  assert.equal(state.sidebar, 232)
  store.actions.toggleSidebar(state)
  assert.equal(state.sidebar, 0)
  assert.equal(context.computeColumns(1400, 0, 0).sidebar, 56)
  store.actions.toggleSidebar(state)
  assert.equal(state.sidebar, 232)
  store.actions.setNarrow(state, true)
  store.actions.toggleSidebar(state)
  assert.equal(state.narrowExpanded, true)
  store.actions.openDetails(state)
  assert.equal(state.details, 360)
})

test('the chat shows the short name of the component that injected context, not the upstream package scope', async () => {
  const { patchContextSourceLabel } = await import('../scripts/prepare-branding.mjs')
  const source = readFileSync(new URL('../node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
  const patched = patchContextSourceLabel(source)
  assert.equal(patchContextSourceLabel(patched), patched, 'The patch is idempotent')
  const expression = patched.match(/"data-context-source": true,\n\t+children: (.+)\n/)[1]
  const label = value => Function('provenance', `return ${expression}`)({ label: value })
  assert.equal(label('@deepseek-ai/dsh-system-prompt'), 'system-prompt')
  assert.equal(label('skill-catalog'), 'skill-catalog', 'A name without a package scope is shown as it is')
  assert.throws(() => patchContextSourceLabel('unknown upstream'), /pinned context source label/)
})
