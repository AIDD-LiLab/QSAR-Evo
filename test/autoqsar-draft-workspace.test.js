import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { patchProjectDraftWorkspace } from '../scripts/prepare-branding.mjs'

const prepared = readFileSync(new URL('../node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
const source = patchProjectDraftWorkspace(prepared)
const jsx = (type, props) => ({ type, props })

function section(start, end) {
  const begin = source.indexOf(start)
  const finish = source.indexOf(end, begin)
  assert.ok(begin >= 0 && finish > begin)
  return source.slice(begin, finish)
}

function fixture({ embedded = true, parentOrigin = 'http://127.0.0.1:1234' } = {}) {
  const host = { location: { origin: 'http://127.0.0.1:1234' } }
  host.parent = embedded ? { location: { origin: parentOrigin, pathname: '/autoqsar/' } } : host
  const sends = []
  const rows = {
    A: { id: 'A', cwd: 'C:/research/project-A', blank: true },
    B: { id: 'B', cwd: 'C:/research/project-B', blank: true },
  }
  const bindings = Object.fromEntries(Object.keys(rows).map(id => [id, {
    sessionId: id,
    session: { sessionId: id, getSnapshot: () => ({ queue: [] }) },
    ctx: { id, effect() {}, on: () => () => {} },
  }]))
  const context = vm.createContext({
    window: host, AbortController, Date,
    react: { useState: value => [value, () => {}], useRef: value => ({ current: value }), useCallback: fn => fn, useEffect() {} },
    react_jsx_runtime: { jsx, jsxs: jsx },
    clsx: (...values) => values.filter(Boolean).join(' '),
    ConversationRoot_module_css_default: new Proxy({}, { get: (_target, key) => String(key) }),
    WorkspaceChip: 'native-workspace-chip', HeroGlow: 'native-hero-glow', HeroShell: 'native-hero',
    workspaceLabel: value => value.replaceAll('\\', '/').split('/').filter(Boolean).at(-1) ?? '/',
    queueReadFaceOf: () => ({ getSnapshot: () => [], subscribe: () => () => {} }),
    _deepseek_ai_dsh_client_runtime_client: {
      createSnapshotStore(initial) {
        let value = initial
        const listeners = new Set()
        return { getSnapshot: () => value, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) }, set(next) { value = next; listeners.forEach(fn => fn()) } }
      },
    },
  })
  vm.runInContext(section('//#region lib/types/client/input/machine.js', '//#region lib/types/client/input/hub.js') +
    section('var InputHub = class {', '\n\t\t//#endregion') +
    section('function ConversationRoot(', '\n\t\t//#endregion'), context)
  const hub = new context.InputHub({ get(name) {
    if (name === 'sessions') return { binding: id => bindings[id], scopeOf: scope => scope.id }
    if (name === 'conversation') return { sendSession(session, text, images) {
      sends.push({ sessionId: session.sessionId, cwd: rows[session.sessionId].cwd, text, images: Array.from(images) })
      return Promise.resolve({ kind: 'success' })
    } }
  } }, key => key)
  const shells = { A: hub.shell('A'), B: hub.shell('B') }
  function render(id, { items = [], phase = 'ready', composerPhase = 'blank', block } = {}) {
    const calls = []
    const session = id === undefined ? undefined : { sessionId: id, composerPhase, openState: 'open', pending: [] }
    context.ConversationRoot({
      sessionId: id,
      useSession: select => id === undefined ? undefined : select(session),
      useInput: select => id === undefined ? undefined : select(shells[id].state.getSnapshot()),
      useSessions: select => select({ current: id, byId: rows }),
      useWorkspaces: select => select({ phase, items }),
      useComposerBlock: select => select(block),
      selectWorkspace() { assert.fail('Rendering a restored draft must not register, move or select a workspace') },
      t: key => key,
      renderSlot(name, props) { calls.push({ name, props }); return { name, props } },
      renderSlotChain(_name, _owner, options) { return options.fallback },
    })
    return {
      bar: calls.find(call => call.name === 'conversation.composer.bar').props,
      tasks: calls.find(call => call.name === 'conversation.hero.tasks')?.props,
    }
  }
  return { render, rows, shells, hub, sends }
}

test('restored blank project with cwd stays usable when ready registry has no membership or entry', () => {
  const f = fixture()
  for (const items of [[], [{ workspaceId: 'registered-A', path: f.rows.A.cwd, title: 'A', sessionIds: [] }], [{ workspaceId: 'other', path: f.rows.B.cwd, title: 'B', sessionIds: ['B'] }]]) {
    const { bar, tasks } = f.render('A', { items })
    assert.equal(bar.disabled, undefined)
    assert.equal(bar.placeholder, 'placeholder.hero')
    assert.equal(tasks.disabled, false)
    assert.equal(tasks.session.sessionId, 'A')
    assert.equal(tasks.input, f.shells.A.state.getSnapshot())
  }
  assert.equal(f.sends.length, 0)
})

test('A to B to A renders resident drafts and images; native sink stays bound to selected session cwd', async () => {
  const f = fixture()
  f.shells.A.actions.setDraft('Unsent A research draft')
  f.shells.A.actions.addImages(['image-A'])
  f.shells.B.actions.setDraft('Unsent B research draft')
  f.shells.B.actions.addImages(['image-B'])
  const before = JSON.stringify(f.rows)
  for (const id of ['A', 'B', 'A']) {
    const { bar, tasks } = f.render(id)
    assert.equal(bar.disabled, undefined)
    assert.equal(tasks.input, f.hub.for({ id }).state.getSnapshot())
    assert.equal(tasks.input.draft, `Unsent ${id} research draft`)
    assert.deepEqual(Array.from(tasks.input.imageIds), [`image-${id}`])
    assert.equal(tasks.session.sessionId, id)
    assert.equal(f.rows[id].cwd, `C:/research/project-${id}`)
  }
  assert.equal(f.sends.length, 0, 'Navigation/render must never submit a draft')
  // Exercise the actual InputHub shellFor defaultSink closure with a local fake
  // transport. This checks addressing without calling a model or clearing drafts.
  await f.hub.for({ id: 'B' }).deps.defaultSink('explicit test', ['image-B'], 'queue', new AbortController().signal)
  assert.deepEqual(f.sends, [{ sessionId: 'B', cwd: 'C:/research/project-B', text: 'explicit test', images: ['image-B'] }])
  assert.equal(f.shells.A.snapshot.draft, 'Unsent A research draft')
  assert.equal(f.shells.B.snapshot.draft, 'Unsent B research draft')
  assert.deepEqual(Array.from(f.shells.A.snapshot.imageIds), ['image-A'])
  assert.deepEqual(Array.from(f.shells.B.snapshot.imageIds), ['image-B'])
  assert.equal(JSON.stringify(f.rows), before, 'View fallback must not rewrite headers or cwd')
})

test('missing session or cwd still requires project selection and cannot borrow another workspace', () => {
  const f = fixture()
  const items = [{ workspaceId: 'other', path: f.rows.B.cwd, title: 'B', sessionIds: ['B'] }]
  assert.equal(f.render(undefined, { items }).bar.disabled, true)
  for (const cwd of [undefined, '', '   ']) {
    f.rows.A.cwd = cwd
    const { bar, tasks } = f.render('A', { items })
    assert.equal(bar.disabled, true)
    assert.equal(tasks.disabled, true)
    assert.equal(bar.placeholder, 'placeholder.workspace')
  }
})

test('standalone and foreign-parent behavior remain unchanged, while real membership and block still work', () => {
  for (const options of [{ embedded: false }, { parentOrigin: 'http://localhost:9999' }]) {
    const f = fixture(options)
    assert.equal(f.render('A').bar.disabled, true)
    assert.equal(f.render('A', { items: [{ title: 'A', workspaceId: 'a', sessionIds: ['A'] }] }).bar.disabled, undefined)
  }
  const f = fixture()
  const block = { reason: 'Existing configured composer block' }
  assert.equal(f.render('A', { block }).bar.blocked, block)
  assert.equal(f.render('A', { block }).bar.placeholder, block.reason)
  assert.equal(f.render('A', { composerPhase: 'active' }).tasks, undefined)
})

test('draft workspace adapter is pinned, idempotent, and changes only the display expression', () => {
  assert.equal(patchProjectDraftWorkspace(source), source)
  const start = source.indexOf('const chipTitle =')
  const end = source.indexOf('\n\t\t\tconst heroWorkspaceRow', start)
  const patchedExpression = source.slice(start, end)
  const original = patchedExpression.slice(0, patchedExpression.indexOf(' ?? ((function autoqsarProjectShell')) + ';'
  const unpatched = source.slice(0, start) + original + source.slice(end)
  assert.equal(patchProjectDraftWorkspace(unpatched), source)
  assert.throws(() => patchProjectDraftWorkspace(unpatched.replace('const chipTitle =', 'const changedChipTitle =')), /pinned.*workspace/)
  assert.equal(section('var InputHub = class {', '\n\t\t//#endregion'), prepared.slice(prepared.indexOf('var InputHub = class {'), prepared.indexOf('\n\t\t//#endregion', prepared.indexOf('var InputHub = class {'))))
})
