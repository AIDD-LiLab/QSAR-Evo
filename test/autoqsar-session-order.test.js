import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { patchProjectSessionBrowser, patchProjectSessionOrder } from '../scripts/prepare-branding.mjs'
import { scopeProjectSessions } from '../src/autoqsar/project-session-scope.js'

const original = fs.readFileSync(new URL('../node_modules/@deepseek-ai/dsh-client-ui-workspace/lib/client.js', import.meta.url), 'utf8')
const patched = patchProjectSessionOrder(patchProjectSessionBrowser(original))
const segment = (from, to) => {
  const start = patched.indexOf(from), end = patched.indexOf(to, start + from.length)
  assert.ok(start >= 0 && end > start, `Pinned segment exists: ${from}`)
  return patched.slice(start, end)
}
const plain = value => JSON.parse(JSON.stringify(value))
const prefix = '__autoqsar_project_order__:'
const row = (id, cwd, extra = {}) => ({ id, cwd, updatedAt: 10, blank: false, running: false, ...extra })

function runtime() {
  const rows = [row('a1', 'C:\\Data\\A'), row('a2', 'C:\\Data\\A'), row('b1', 'C:\\Data\\B'), row('b2', 'C:\\Data\\B')]
  const list = { ids: rows.map(x => x.id), byId: Object.fromEntries(rows.map(x => [x.id, x])), current: 'a1', phase: 'ready' }
  const workspaces = [{ workspaceId: 'wa', path: 'C:\\Data\\A', sessionIds: ['a1', 'a2'] }, { workspaceId: 'wb', path: 'C:\\Data\\B', sessionIds: ['b1', 'b2'] }]
  const hooks = [], effects = [], writes = []
  let index = 0, embedded = true
  const context = vm.createContext({
    scopeProjectSessions,
    autoqsarProjectShell: () => embedded,
    FLAT_SESSION_ORDER_KEY: '__flat_session_order__',
    _deepseek_ai_dsh_client_runtime_client: { indexSubagentDescendants: () => new Map(), defineStore: spec => spec },
    sessionVisible: (session, current, archived) => !archived.has(session.id) && (!session.blank || session.id === current),
    sessionNode: session => ({ ...session }),
    byRecency: (a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id),
    useNativeDragAcceptance: () => {},
    clsx: (...values) => values.filter(Boolean).join(' '),
    WorkspaceBrowser_module_css_default: {}, SessionNodeItem: 'SessionNodeItem',
    react_jsx_runtime: { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
    react: {
      useMemo: callback => callback(),
      useEffect: callback => effects.push(callback),
      useRef: value => { const slot = index++; return hooks[slot] ??= { current: value } },
      useState: value => { const slot = index++; if (!(slot in hooks)) hooks[slot] = value; return [hooks[slot], next => { hooks[slot] = typeof next === 'function' ? next(hooks[slot]) : next }] },
    },
  })
  vm.runInContext(segment('function createWorkspaceViewStore()', '\n\t\t//#endregion'), context)
  vm.runInContext(segment('function deriveFlat(', '\n\t\t/**'), context)
  vm.runInContext(segment('function reconciledSessionOrder(', '\n\t\t/** Grouping and ordering menu'), context)
  vm.runInContext(segment('function autoqsarProjectOrderKey(', '\n\t\t/** Flat search body:'), context)
  const spec = context.createWorkspaceViewStore()
  const state = plain(spec.init())
  const actions = Object.fromEntries(Object.entries(spec.actions).map(([name, callback]) => [name, (...args) => { writes.push({ name, args: plain(args) }); callback(state, ...args) }]))
  const key = () => context.autoqsarProjectOrderKey(list, workspaces)
  function render() {
    index = 0; effects.length = 0
    const tree = context.FlatList({ workspaces, useSessions: selector => selector(list), open() {}, forkSession() {}, onSessionRename() {}, onSessionArchive() {}, archivedSessionIds: [], orderBy: 'manual', sessionOrderByAccount: state.sessionOrderByAccount, sessionUpdatedAtByAccount: state.sessionUpdatedAtByAccount, syncSessionOrderAccount: actions.syncSessionOrderAccount, setSessionOrder: actions.setSessionOrder, t: value => value })
    for (const effect of effects) effect()
    const found = []
    const visit = node => { if (Array.isArray(node)) return node.forEach(visit); if (!node || typeof node !== 'object') return; if (node.type === 'SessionNodeItem') found.push(node.props); visit(node.props?.children) }
    visit(tree)
    return found
  }
  return { context, list, workspaces, state, actions, writes, render, key, standalone: () => { embedded = false } }
}

test('actual patched FlatList preserves separate manual orders across project switches and drag reorder', () => {
  const f = runtime()
  const keyA = f.key(); f.list.current = 'b1'; const keyB = f.key(); f.list.current = 'a1'
  f.state.sessionOrderByAccount = { [keyA]: ['a2', 'a1'], [keyB]: ['b2', 'b1'], __flat_session_order__: ['b2', 'a2', 'b1', 'a1'] }
  const originalGlobal = [...f.state.sessionOrderByAccount.__flat_session_order__]
  assert.deepEqual(f.render().map(item => item.node.id), ['a2', 'a1'])
  f.list.current = 'b1'
  assert.deepEqual(f.render().map(item => item.node.id), ['b2', 'b1'])
  f.list.current = 'a1'
  let items = f.render()
  items.find(item => item.node.id === 'a1').drag.start()
  items = f.render()
  items.find(item => item.node.id === 'a2').drag.drop('before')
  assert.deepEqual(plain(f.state.sessionOrderByAccount[keyA]), ['a1', 'a2'])
  assert.deepEqual(plain(f.state.sessionOrderByAccount[keyB]), ['b2', 'b1'])
  assert.deepEqual(plain(f.state.sessionOrderByAccount.__flat_session_order__), originalGlobal)
  assert.ok(f.writes.every(write => write.args[0] === keyA || write.args[0] === keyB))
  f.list.current = 'b1'; assert.deepEqual(f.render().map(item => item.node.id), ['b2', 'b1'])
  f.list.current = 'a1'; assert.deepEqual(f.render().map(item => item.node.id), ['a1', 'a2'])
})

test('actual retainAccountKeys keeps inactive project orders and timestamps without retaining obsolete ordinary accounts', () => {
  const f = runtime()
  const keyA = f.key(); f.list.current = 'b1'; const keyB = f.key()
  f.state.sessionOrderByAccount = { [keyA]: ['a2', 'a1'], [keyB]: ['b2', 'b1'], obsolete: ['removed'], __flat_session_order__: ['b1'] }
  f.state.sessionUpdatedAtByAccount = { [keyA]: { a1: 10 }, [keyB]: { b1: 20 }, obsolete: { removed: 5 } }
  f.actions.retainAccountKeys(['', '__flat_session_order__', 'wb'])
  assert.deepEqual(plain(f.state.sessionOrderByAccount[keyA]), ['a2', 'a1'])
  assert.deepEqual(plain(f.state.sessionOrderByAccount[keyB]), ['b2', 'b1'])
  assert.deepEqual(plain(f.state.sessionUpdatedAtByAccount[keyA]), { a1: 10 })
  assert.equal(f.state.sessionOrderByAccount.obsolete, undefined)
  assert.equal(f.state.sessionUpdatedAtByAccount.obsolete, undefined)
  f.standalone(); f.actions.retainAccountKeys(['__flat_session_order__'])
  assert.deepEqual(plain(f.state.sessionOrderByAccount[keyA]), ['a2', 'a1'])
})

test('a drag begun in one project cannot insert its session into the next project order', () => {
  const f = runtime()
  const keyA = f.key(); f.list.current = 'b1'; const keyB = f.key(); f.list.current = 'a1'
  f.state.sessionOrderByAccount = { [keyA]: ['a2', 'a1'], [keyB]: ['b2', 'b1'] }
  f.render().find(item => item.node.id === 'a1').drag.start()
  f.list.current = 'b1'
  f.render().find(item => item.node.id === 'b2').drag.drop('before')
  assert.deepEqual(plain(f.state.sessionOrderByAccount[keyA]), ['a2', 'a1'])
  assert.deepEqual(plain(f.state.sessionOrderByAccount[keyB]), ['b2', 'b1'])
  assert.equal(f.writes.filter(write => write.name === 'setSessionOrder').length, 0)
})

test('blank-session promotion writes the workspace and selected project account without replacing the standalone order', () => {
  const f = runtime(), projectKey = f.key()
  const effectStart = patched.indexOf('\t\t\t(0, react.useEffect)(() => {\n\t\t\t\tif (currentBlankSessionId')
  const bodyStart = patched.indexOf('{', effectStart) + 1, bodyEnd = patched.indexOf('\n\t\t\t}, [', bodyStart)
  assert.ok(effectStart > 0 && bodyEnd > bodyStart)
  const promote = new Function('currentBlankSessionId', 'currentBlankAccount', 'projectOrderAccountKey', 'promotedBlank', 'sessionOrderByAccount', 'actions', patched.slice(bodyStart, bodyEnd))
  f.state.sessionOrderByAccount = { [projectKey]: ['a2'], __flat_session_order__: ['b1', 'a2'] }
  promote('a1', 'wa', projectKey, {}, f.state.sessionOrderByAccount, f.actions)
  assert.deepEqual(plain(f.state.sessionOrderByAccount[projectKey]), ['a1', 'a2'])
  assert.deepEqual(plain(f.state.sessionOrderByAccount.wa), ['a1'])
  assert.deepEqual(plain(f.state.sessionOrderByAccount.__flat_session_order__), ['b1', 'a2'])
})

test('project order identity follows ORCHESTRATOR membership and retains meaningful root and pending keys', () => {
  const f = runtime(), mainKey = f.key()
  f.list.byId.child = row('child', 'C:\\Other', { parentId: 'a1', origin: 'subagent' }); f.list.current = 'child'
  assert.equal(f.key(), mainKey)
  f.workspaces[0].path = 'c:/DATA/a/'
  assert.equal(f.key(), mainKey)
  f.list.current = 'root'; f.list.byId.root = row('root', '/')
  const rootKey = f.key()
  assert.equal(rootKey, `${prefix}%2F`)
  f.list.current = undefined
  assert.equal(f.key(), `${prefix}pending`)
  assert.notEqual(f.key(), rootKey)
  f.list.current = 'cycle'; f.list.byId.cycle = row('cycle', '/a', { parentId: 'cycle' })
  assert.equal(f.key(), `${prefix}pending`)
})

test('standalone FlatList still uses its original shared account and project patch is idempotent', () => {
  const f = runtime(); f.standalone()
  f.state.sessionOrderByAccount.__flat_session_order__ = ['b2', 'a2', 'b1', 'a1']
  assert.deepEqual(f.render().map(item => item.node.id), ['b2', 'a2', 'b1', 'a1'])
  assert.ok(f.writes.every(write => write.args[0] === '__flat_session_order__'))
  assert.equal(patchProjectSessionOrder(patched), patched)
  assert.equal([...patched.matchAll(/function autoqsarProjectOrderKey\(/g)].length, 1)
  assert.throws(() => patchProjectSessionOrder(patched.replace('projectOrderAccountKey', 'brokenAccountKey').replace('const orderAccountKey = autoqsarProjectShell()', 'const changedKey = autoqsarProjectShell()')), /review before upgrading/)
})
