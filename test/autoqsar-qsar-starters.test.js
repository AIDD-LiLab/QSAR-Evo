import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { patchQsarHero, patchResearchHero, patchResearchHeadlines } from '../scripts/prepare-branding.mjs'

const brand = readFileSync(new URL('../src/autoqsar/harness-brand-client.js', import.meta.url), 'utf8')
const original = readFileSync(new URL('../node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
const conversation = patchQsarHero(patchResearchHero(patchResearchHeadlines(original)))
const jsx = (type, props, key) => ({ type, props, key })
const flatten = tree => {
  const nodes = []
  const walk = value => {
    if (!value || typeof value !== 'object') return
    if (Array.isArray(value)) { value.forEach(walk); return }
    nodes.push(value); walk(value.props?.children)
  }
  walk(tree); return nodes
}

function nativeInput() {
  const start = conversation.indexOf('//#region lib/types/client/input/machine.js')
  const end = conversation.indexOf('//#region lib/types/client/input/hub.js', start)
  assert.ok(start >= 0 && end > start)
  const context = vm.createContext({
    AbortController, Date,
    _deepseek_ai_dsh_client_runtime_client: {
      createSnapshotStore(initial) {
        let value = initial
        const listeners = new Set()
        return { getSnapshot: () => value, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) }, set(next) { value = next; listeners.forEach(fn => fn()) } }
      },
    },
  })
  vm.runInContext(conversation.slice(start, end), context)
  let sends = 0
  const shell = new context.SessionInputShell({ defaultSink() { sends++; assert.fail('A task starter must never enter the send pipeline') } })
  const mirrored = []
  shell.bindMirror(text => mirrored.push(text))
  return { shell, mirrored, get sends() { return sends } }
}

function fixture() {
  let registration
  const registered = []
  const dictionaries = new Map()
  const disposers = []
  const host = { location: { origin: 'http://127.0.0.1:5678' }, addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, __ModuleLoader__: { load(value) { registration = value } } }
  host.parent = host
  vm.runInNewContext(brand, { window: host, document: {}, Event: class { constructor(type) { this.type = type } } })
  const plugin = registration.factory(name => { assert.equal(name, 'react/jsx-runtime'); return { jsx } })
  const inputA = nativeInput(); const inputB = nativeInput()
  const scopeA = { id: 'A' }; const scopeB = { id: 'B' }
  const snapshots = { A: { composerPhase: 'blank', openState: 'open', running: false, removed: false }, B: { composerPhase: 'blank', openState: 'open', running: false, removed: false } }
  let current = 'A'
  const sessions = {
    list: { getSnapshot: () => ({ current }) },
    scope: id => id === 'A' ? scopeA : id === 'B' ? scopeB : undefined,
    sessionOf: scope => snapshots[scope.id] && ({ getSnapshot: () => snapshots[scope.id] }),
    open() { assert.fail('A starter must not switch or create sessions') },
  }
  plugin.apply({
    sessions,
    conversation: { input: { for(scope) { return scope.id === 'A' ? inputA.shell : inputB.shell } }, send() { assert.fail('A starter must not send a message') } },
    slots: {
      inject(_name, callback) { const result = callback(); if (result?.[Symbol.iterator]) for (const cleanup of result) disposers.push(cleanup) },
      register(options, Component) { registered.push({ options, Component }); return () => {} },
    },
    locale: { register(namespace, values) { dictionaries.set(namespace, values); return () => {} }, getLocale: () => ({ active: 'en' }), subscribe: () => () => {} },
    effect(callback) { disposers.push(callback()) },
  })
  const slot = registered.find(entry => entry.options.name === 'conversation.hero.tasks')
  assert.ok(slot)
  return {
    slot, dictionaries, inputA, inputB, snapshots,
    setCurrent(value) { current = value },
    render({ language = 'en', sessionId = current, disabled = false } = {}) {
      const input = sessionId === undefined ? undefined : (sessionId === 'A' ? inputA : inputB).shell.state.getSnapshot()
      return slot.Component({ session: snapshots[sessionId], input, disabled, ...slot.options.inject(sessionId), t: key => dictionaries.get(slot.options.locale)[language][key] })
    },
    dispose() { disposers.reverse().forEach(dispose => dispose?.()) },
  }
}

test('all four starters, labelled in either language, fill an English draft into the real input machine and persistence mirror without submitting', () => {
  const f = fixture()
  for (const language of ['zh', 'en']) {
    for (let i = 0; i < 4; i++) {
      f.inputA.shell.setDraft('')
      const nodes = flatten(f.render({ language }))
      const buttons = nodes.filter(node => node.type === 'button')
      assert.equal(buttons.length, 4)
      assert.ok(buttons.every(button => button.props.type === 'button' && button.props.disabled === false))
      assert.ok(buttons.every(button => flatten(button).filter(node => node.type === 'span').every(node => typeof node.props.children === 'string' && node.props.children.length > 0)))
      buttons[i].props.onClick()
      const draft = f.inputA.shell.state.getSnapshot().draft
      assert.match(draft, /QSAR/)
      assert.match(draft, /^(Help|Design|Compare|Find)/, 'The draft is a prompt: English in either interface language')
      assert.doesNotMatch(draft, /[\u3400-\u9fff]/)
      assert.equal(f.inputA.mirrored.at(-1), draft)
      assert.equal(f.inputA.sends, 0)
      f.inputA.shell.setDraft(draft + '\nUser revision')
      assert.equal(f.inputA.mirrored.at(-1), draft + '\nUser revision', 'The same native editor path remains editable')
    }
  }
  assert.equal(f.inputB.shell.state.getSnapshot().draft, '')
  f.dispose()
})

test('existing text including whitespace and image drafts disable starters without shifting their layout', () => {
  const f = fixture()
  for (const draft of ['Important user draft', '   \n']) {
    f.inputA.shell.setDraft(draft)
    const buttons = flatten(f.render()).filter(node => node.type === 'button')
    assert.equal(buttons.length, 4)
    assert.ok(buttons.every(button => button.props.disabled))
    buttons[0].props.onClick()
    assert.equal(f.inputA.shell.state.getSnapshot().draft, draft)
    assert.match(JSON.stringify(f.render()), /draft is preserved/)
  }
  f.inputA.shell.setDraft('')
  f.inputA.shell.addImages(['unsent-image'])
  const buttons = flatten(f.render()).filter(node => node.type === 'button')
  assert.ok(buttons.every(button => button.props.disabled))
  buttons[1].props.onClick()
  assert.deepEqual(Array.from(f.inputA.shell.state.getSnapshot().imageIds), ['unsent-image'])
  assert.equal(f.inputA.shell.state.getSnapshot().draft, '')
  f.dispose()
})

test('click-time checks reject double clicks, late draft changes, busy states, removed scopes and session switches', () => {
  const f = fixture()
  const buttons = flatten(f.render()).filter(node => node.type === 'button')
  buttons[0].props.onClick()
  const first = f.inputA.shell.state.getSnapshot().draft
  buttons[1].props.onClick()
  assert.equal(f.inputA.shell.state.getSnapshot().draft, first)
  f.inputA.shell.setDraft('Late user edit')
  buttons[2].props.onClick()
  assert.equal(f.inputA.shell.state.getSnapshot().draft, 'Late user edit')
  f.inputA.shell.setDraft('')
  const fillA = f.slot.options.inject('A').prefill
  for (const state of [{ running: true }, { removed: true }, { composerPhase: 'active' }, { openState: 'loading' }]) {
    const original = { ...f.snapshots.A }; Object.assign(f.snapshots.A, state)
    assert.equal(fillA('Must remain empty'), false)
    assert.ok(flatten(f.render()).filter(node => node.type === 'button').every(node => node.props.disabled))
    Object.assign(f.snapshots.A, original)
  }
  for (const phase of ['claimed', 'adjudicating', 'submitting']) {
    const state = f.inputA.shell.state.getSnapshot()
    f.inputA.shell.state.set({ ...state, phase })
    assert.equal(fillA('Must remain empty'), false)
    assert.ok(flatten(f.render()).filter(node => node.type === 'button').every(node => node.props.disabled))
    f.inputA.shell.state.set(state)
  }
  f.setCurrent('B'); assert.equal(fillA('Wrong session'), false)
  assert.equal(f.inputA.shell.state.getSnapshot().draft, '')
  assert.equal(f.inputB.shell.state.getSnapshot().draft, '')
  f.setCurrent('A'); delete f.snapshots.A
  assert.equal(fillA('Removed session'), false)
  assert.equal(f.slot.options.inject(undefined).prefill('No workspace'), false)
  assert.equal(f.inputA.sends + f.inputB.sends, 0)
  f.dispose()
})

test('empty workspace starters explain the prerequisite and native buttons have no key submission handlers', () => {
  const f = fixture()
  f.setCurrent(undefined)
  for (const language of ['zh', 'en']) {
    const tree = f.render({ language, disabled: true })
    const nodes = flatten(tree); const buttons = nodes.filter(node => node.type === 'button')
    assert.equal(buttons.length, 4)
    for (const button of buttons) {
      assert.equal(button.props.disabled, true)
      assert.equal(button.props.type, 'button')
      assert.equal(button.props.onKeyDown, undefined)
      assert.equal(button.props.tabIndex, undefined)
      button.props.onClick()
    }
    assert.match(nodes.find(node => node.props?.role === 'status').props.children, language === 'en' ? /working folder/ : /工作目录/)
  }
  assert.equal(f.inputA.shell.state.getSnapshot().draft, '')
  f.dispose()
})

test('actual ConversationRoot renders the declared task seat only in its hero and keeps the original composer', () => {
  const start = conversation.indexOf('function ConversationRoot(')
  const end = conversation.indexOf('\n\t\t//#endregion', start)
  assert.ok(start >= 0 && end > start)
  const context = vm.createContext({
    react: { useState: value => [value, () => {}], useRef: value => ({ current: value }), useCallback: fn => fn, useEffect() {} },
    react_jsx_runtime: { jsx, jsxs: jsx },
    clsx: (...values) => values.filter(Boolean).join(' '),
    ConversationRoot_module_css_default: new Proxy({}, { get: (_target, key) => String(key) }),
    WorkspaceChip: 'native-workspace-chip', HeroGlow: 'native-hero-glow', HeroShell: 'native-hero',
  })
  vm.runInContext(conversation.slice(start, end), context)
  const f = fixture()
  for (const [sessionId, phase] of [[undefined, 'blank'], ['A', 'blank'], ['A', 'active']]) {
    f.setCurrent(sessionId)
    f.snapshots.A.composerPhase = phase
    const calls = []
    context.ConversationRoot({
      sessionId,
      useSession: select => sessionId === undefined ? undefined : select(f.snapshots.A),
      useInput: select => sessionId === undefined ? undefined : select(f.inputA.shell.state.getSnapshot()),
      useSessions: select => select({ byId: { A: { cwd: 'fixture-data', blank: phase === 'blank' } } }),
      useWorkspaces: select => select({ phase: 'ready', items: [{ title: 'Fixture data', workspaceId: 'fixture', sessionIds: ['A'] }] }),
      useComposerBlock: select => select(undefined),
      selectWorkspace() { assert.fail('Rendering tasks must not select or create a workspace') },
      t: key => key,
      renderSlot(name, owner) { calls.push({ name, owner }); return { name, owner } },
      renderSlotChain(_name, _owner, options) { return options.fallback },
    })
    const tasks = calls.filter(call => call.name === 'conversation.hero.tasks')
    assert.equal(tasks.length, phase === 'active' ? 0 : 1)
    assert.equal(calls.filter(call => call.name === 'conversation.composer.bar').length, 1)
    if (tasks.length) {
      assert.equal(tasks[0].owner.disabled, sessionId === undefined)
      assert.equal(tasks[0].owner.input, sessionId === undefined ? undefined : f.inputA.shell.state.getSnapshot())
    }
  }
  f.dispose()
})

test('QSAR slot declaration, hero-only placement, responsive styles and application copy are pinned and idempotent', () => {
  assert.equal(patchQsarHero(conversation), conversation)
  assert.match(conversation, /"conversation\.hero\.tasks":\s*\{\s*kind: "single",\s*scope: "session-maybe"/)
  assert.match(conversation, /hero && renderSlot\("conversation\.hero\.tasks", \{ session, input: inputState, disabled: inert \}\)/)
  assert.throws(() => patchQsarHero(conversation.replace('scope: "session-maybe"\n\t\t\t\t\t},\n\t\t\t\t\t"conversation.hero.brand.mark"', 'scope: "unsupported"\n\t\t\t\t\t},\n\t\t\t\t\t"conversation.hero.brand.mark"')), /pinned|changed/)
  for (const copy of ['从分子数据到可靠预测', 'From molecular data to reliable predictions', '目标端点、分子表征与可靠评估', 'Define endpoints, explore molecular representations']) assert.ok(conversation.includes(copy))
  const css = JSON.parse(conversation.match(/const css\$7 = (".*?");/)[1])
  assert.match(css, /\.aq-qsar-grid\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/)
  assert.match(css, /@media\(max-width:480px\)\{\.aq-qsar-grid\{grid-template-columns:minmax\(0,1fr\)\}/)
  assert.match(css, /\.aq-qsar-task:focus-visible\{outline:2px solid var\(--dsw-alias-state-business-primary\)/)
  assert.match(css, /overflow-wrap:anywhere/)
  assert.match(css, /\.pXSMma_headline\{[^}]*display:block/)
  const layoutCss = JSON.parse(conversation.match(/const css\$6 = ("(?:\\.|[^"\\])*");/)[1])
  assert.ok(layoutCss.includes('.wSkVaW_root[data-phase=hero] .wSkVaW_scrollBody{justify-content:safe center;overflow-y:auto}'), 'A short viewport must start-align overflowing hero content so its heading remains reachable')
})
