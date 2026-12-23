import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import vm from 'node:vm'
import { scopeProjectSessions } from '../src/autoqsar/project-session-scope.js'
import { patchProjectSessionBrowser, patchProjectConversationPicker, patchProjectNewSession } from '../scripts/prepare-branding.mjs'

const rows = [
  { id: 'a1', cwd: 'C:\\Data\\Alpha', title: 'first alpha', updatedAt: 1 },
  { id: 'a2', cwd: 'c:/data/ALPHA/', title: 'second alpha', updatedAt: 2 },
  { id: 'b', cwd: 'C:/Data/Beta', title: 'beta private', updatedAt: 3 },
  { id: 'alias', cwd: 'C:/Links/Alpha', title: 'linked alpha', updatedAt: 4 },
  { id: 'child', cwd: 'C:/Data/Beta', parentId: 'a1', origin: 'subagent', title: 'alpha specialist', updatedAt: 5 },
  { id: 'orphan', cwd: 'C:/Data/Alpha', parentId: 'missing', origin: 'subagent' },
  { id: 'cycle1', parentId: 'cycle2' }, { id: 'cycle2', parentId: 'cycle1' },
]
const list = { current: 'a1', ids: rows.map(row => row.id), byId: Object.fromEntries(rows.map(row => [row.id, row])) }
const workspaces = [{ workspaceId: 'wa', path: 'C:/Data/Alpha', title: 'Alpha', sessionIds: ['a1', 'alias'] }, { workspaceId: 'wb', path: 'C:/Data/Beta', title: 'Beta', sessionIds: ['b'] }]

test('a selected project exposes its conversations and descendants without moving drafts or data', () => {
  const before = JSON.stringify({ list, workspaces })
  const scoped = scopeProjectSessions(list, workspaces)
  assert.deepEqual(scoped.list.ids, ['a1', 'a2', 'alias', 'child'])
  assert.equal(scoped.workspaces.length, 1)
  assert.equal(scoped.list.byId.b, undefined)
  assert.equal(JSON.stringify({ list, workspaces }), before)
  assert.deepEqual(scopeProjectSessions({ ...list, current: 'child' }, workspaces).list.ids, scoped.list.ids, 'Child follows parent project, never its incidental cwd')
  assert.deepEqual(scopeProjectSessions({ ...list, current: 'b' }, workspaces).list.ids, ['b'])
  for (const current of [undefined, 'missing', 'orphan', 'cycle1']) assert.deepEqual(scopeProjectSessions({ ...list, current }, workspaces).list.ids, [])
  const rootList = { ids: ['root', 'other'], current: 'root', byId: { root: { id: 'root', cwd: '/' }, other: { id: 'other', cwd: '/tmp' } } }
  assert.deepEqual(scopeProjectSessions(rootList).list.ids, ['root'], 'POSIX filesystem root remains a real project')
})

function extract(source, signature) {
  const start = source.indexOf(`\t\tfunction ${signature}`)
  assert.ok(start >= 0)
  return source.slice(start, source.indexOf('\n\t\t}', start) + 5)
}
const browserFile = new URL('../node_modules/@deepseek-ai/dsh-client-ui-workspace/lib/client.js', import.meta.url)
const browserSource = patchProjectSessionBrowser(fs.readFileSync(browserFile, 'utf8'))

test('actual patched title/content search and flat history exclude other projects', () => {
  const context = vm.createContext({
    autoqsarProjectShell: () => true, scopeProjectSessions,
    _deepseek_ai_dsh_client_runtime_client: { indexSubagentDescendants: () => new Map() },
    sessionVisible: (row, _current, archived) => !archived.has(row.id), sessionTitle: row => row.title || '',
    workspaceLabel: cwd => cwd || 'Ungrouped', byRecency: (a,b) => b.updatedAt - a.updatedAt, sessionNode: row => row,
  })
  vm.runInContext(extract(browserSource, 'deriveSearchResults(') + '\n' + extract(browserSource, 'deriveFlat('), context)
  const content = { items: [{ sessionId: 'b', snippet: 'must not appear' }, { sessionId: 'a2', snippet: 'owned result' }], hasMore: false }
  const result = context.deriveSearchResults(list, workspaces, 'private', [], content, 30)
  assert.deepEqual(Array.from(result.items, row => row.id), ['a2'])
  assert.ok(!JSON.stringify(result).includes('must not appear'))
  assert.deepEqual(Array.from(context.deriveFlat(list, ['a2'], workspaces), row => row.id).sort(), ['a1', 'alias', 'child'])
  context.autoqsarProjectShell = () => false
  assert.ok(context.deriveSearchResults(list, workspaces, 'private', [], content, 30).items.some(row => row.id === 'b'), 'Adapter only changes embedded application')
})

test('pinned project adapters are idempotent and reject changed upstream boundaries', () => {
  assert.equal(patchProjectSessionBrowser(browserSource), browserSource)
  const conversation = fs.readFileSync(new URL('../node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js', import.meta.url), 'utf8')
  const runtime = fs.readFileSync(new URL('../node_modules/@deepseek-ai/dsh-client-runtime/lib/client.js', import.meta.url), 'utf8')
  for (const [patch, source] of [[patchProjectConversationPicker, conversation], [patchProjectNewSession, runtime]]) assert.equal(patch(patch(source)), patch(source))
  assert.throws(() => patchProjectSessionBrowser('upstream changed'), /pinned/)
  const previousHelper = browserSource.replace('const normalized = /', 'const normalized = /* previous local revision */ /')
  const updated = patchProjectSessionBrowser(previousHelper)
  assert.equal(updated, browserSource, 'Updating the embedded helper replaces it once')
  assert.equal((updated.match(/function scopeProjectSessions\(/g) || []).length, 1)
})

test('new conversation started from a specialist retains its parent project', async () => {
  const source = patchProjectNewSession(fs.readFileSync(new URL('../node_modules/@deepseek-ai/dsh-client-runtime/lib/client.js', import.meta.url), 'utf8'))
  const start = source.indexOf('\t\t\tstartSession(workspaceId) {')
  const method = source.slice(start, source.indexOf('\n\t\t\t}', start) + 6)
  const window = { location: { origin: 'http://127.0.0.1' }, parent: { location: { origin: 'http://127.0.0.1', pathname: '/autoqsar' } } }
  const context = vm.createContext({ window, console })
  const instance = vm.runInContext(`({ ${method} })`, context)
  const connected = [], opened = []
  instance.list = { getSnapshot: () => ({ items: workspaces, recentWorkspaceId: 'wb' }) }
  const listeners = new Set()
  instance.sessions = { list: { getSnapshot: () => ({ ...list, current: 'child' }), subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn) } }, open: id => opened.push(id), clear: () => assert.fail('Must stay in selected project') }
  instance.connectWorkspace = async id => { connected.push(id); return 'new-alpha' }
  instance.startSession()
  for (let i = 0; i < 6; i++) await Promise.resolve()
  assert.deepEqual(connected, ['wa'])
  assert.deepEqual(opened, ['new-alpha'])
  opened.length = 0
  connected.length = 0
  let selected = { ...list, current: 'a1' }, release
  instance.sessions.list.getSnapshot = () => selected
  instance.connectWorkspace = id => { connected.push(id); return new Promise(resolve => { release = resolve }) }
  instance.startSession()
  selected = { ...list, current: 'b' }
  for (const fn of listeners) fn()
  selected = { ...list, current: 'a1' }
  for (const fn of listeners) fn()
  release('late-alpha')
  for (let i = 0; i < 6; i++) await Promise.resolve()
  assert.deepEqual(opened, [], 'A late new conversation must not take selection away after A → B → A navigation')
  assert.equal(listeners.size, 0, 'Completion and cancellation release selection subscriptions')

  selected = { ...list, current: 'a1' }
  connected.length = 0
  const registered = []
  instance.list.getSnapshot = () => ({ items: workspaces.filter(item => item.workspaceId === 'wb'), recentWorkspaceId: 'wb' })
  instance.create = async input => { registered.push(input.path); return workspaces[0] }
  instance.connectWorkspace = async id => { connected.push(id); return 'rebound-alpha' }
  instance.startSession()
  for (let i = 0; i < 8; i++) await Promise.resolve()
  assert.deepEqual(registered, ['C:\\Data\\Alpha'])
  assert.deepEqual(connected, ['wa'], 'Missing membership registers the actual current folder and never falls back to B')
})
