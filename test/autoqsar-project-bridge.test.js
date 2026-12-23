import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import vm from 'node:vm'
import { patchProjectRestoration, patchProjectWorkspacePicker } from '../scripts/prepare-branding.mjs'

const brand = readFileSync(new URL('../src/autoqsar/harness-brand-client.js', import.meta.url), 'utf8')
const runtime = patchProjectRestoration(readFileSync(new URL('../node_modules/@deepseek-ai/dsh-client-runtime/lib/client.js', import.meta.url), 'utf8'))
const conversation = patchProjectWorkspacePicker(readFileSync(new URL('../node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js', import.meta.url), 'utf8'))
const channel = 'autoqsar.project.v1'
const tick = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
function store(initial) {
  let state = initial
  const listeners = new Set()
  return { getSnapshot: () => state, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) }, set(next) { state = next; for (const fn of [...listeners]) fn() }, get subscribers() { return listeners.size } }
}
const row = (id, cwd, updatedAt = 1, extra = {}) => ({ id, cwd, updatedAt, blank: false, running: false, ...extra })
const workspace = (id, path, sessionIds = []) => ({ workspaceId: id, path, sessionIds, title: id, createdAt: '2026-01-01T00:00:00Z' })

// Execute the actual pinned WorkspaceRuntime's connect and startup policy.
// Only host I/O and the observable store engine are doubled; no model service exists.
function fixture({ rows = [row('a', 'C:\\Data\\A'), row('b', 'C:\\Data\\B')], workspaces: initialWorkspaces = [workspace('wa', 'C:\\Data\\A', ['a']), workspace('wb', 'C:\\Data\\B', ['b'])], current = rows[0]?.id, restore = true, parentPath = '/autoqsar', parentOrigin = 'http://127.0.0.1:5678', standalone = false, createSession, deferMetadata = false } = {}) {
  const disposers = [], messages = [], opened = [], created = [], registered = [], warnings = [], drafts = new Map(rows.map(item => [item.id, { text: `Draft ${item.id}`, images: [`image-${item.id}`] }]))
  const list = store({ ids: rows.map(item => item.id), byId: Object.fromEntries(rows.map(item => [item.id, item])), current, phase: 'pending', currentAddress: undefined })
  let manager, createWorkspaceHook, createSessionHook = createSession, next = 0, registration
  const metadataDeliveries = []
  const sessions = {
    list,
    open(id) { assert.ok(list.getSnapshot().byId[id]); opened.push(id); list.set({ ...list.getSnapshot(), current: id, currentAddress: undefined }) },
    clear() { list.set({ ...list.getSnapshot(), current: undefined, currentAddress: undefined }) },
    subagentAddress() { return undefined },
    async create({ workspaceId }) {
      created.push(workspaceId)
      if (createSessionHook) await createSessionHook(workspaceId)
      const w = manager.getSnapshot().items.find(item => item.workspaceId === workspaceId)
      const id = `created-${++next}`, item = row(id, deferMetadata ? undefined : w.path, 100 + next, { blank: true })
      if (deferMetadata) metadataDeliveries.push(() => {
        // The actual session.create({workspaceId}) response may contain only
        // id/agentPreset; an authoritative membership frame can arrive later.
        manager.set({ items: manager.state.items.map(entry => entry.workspaceId === workspaceId ? { ...entry, sessionIds: [...entry.sessionIds, id] } : entry) })
      })
      else manager.state = { ...manager.state, items: manager.state.items.map(entry => entry === w ? { ...entry, sessionIds: [...entry.sessionIds, id] } : entry) }
      list.set({ ...list.getSnapshot(), ids: [...list.getSnapshot().ids, id], byId: { ...list.getSnapshot().byId, [id]: item } })
      drafts.set(id, { text: '', images: [] })
      return id
    },
  }
  class WorkspaceManager {
    constructor() { manager = this; this.state = { items: initialWorkspaces, archivedSessionIds: [], state: 'idle', phase: 'pending', error: null }; this.listeners = new Set() }
    getSnapshot() { return this.state }
    subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn) }
    set(change) { this.state = { ...this.state, ...change }; for (const fn of [...this.listeners]) fn() }
    async create({ path }) {
      registered.push(path)
      if (createWorkspaceHook) await createWorkspaceHook(path)
      const w = workspace(`registered-${registered.length}`, path)
      this.set({ items: [...this.state.items, w] })
      return { ok: true, value: { workspace: w } }
    }
  }
  const runtimeContext = vm.createContext({ WorkspaceManager, createSnapshotStore: store, console: { warn(...args) { warnings.push(args) } } })
  const start = runtime.indexOf('var WorkspaceRuntime = class {'), end = runtime.indexOf('//#endregion', start)
  assert.ok(start >= 0 && end > start)
  vm.runInContext(runtime.slice(start, end), runtimeContext)
  const workspaces = new runtimeContext.WorkspaceRuntime({ reflect: { provide() {} } }, {}, sessions)
  disposers.push(workspaces.startInitialSelection())
  const listeners = new Map()
  const parent = { location: { origin: parentOrigin, pathname: parentPath }, postMessage(message, targetOrigin) { if (message.channel === channel) messages.push({ ...message, targetOrigin }) } }
  const host = { location: { origin: 'http://127.0.0.1:5678' }, parent, crypto: { randomUUID }, setTimeout, clearTimeout, __ModuleLoader__: { load(value) { registration = value } }, addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn) }, removeEventListener(type, fn) { listeners.get(type)?.delete(fn) }, dispatchEvent(event) { for (const fn of [...listeners.get(event.type) || []]) fn(event) } }
  if (standalone) host.parent = host
  runtimeContext.window = host
  vm.runInNewContext(brand, { window: host, document: {}, Event: class { constructor(type) { this.type = type } } })
  const plugin = registration.factory(() => ({ jsx() {} }))
  plugin.apply({ sessions, workspaces,
    conversation: { input: { for() { assert.fail('Project switching must not read or write a draft') } }, send() { assert.fail('Project switching must not send') } },
    effect(fn) { disposers.push(fn()) },
    locale: { register: () => () => {}, getLocale: () => ({ active: 'en' }), subscribe: () => () => {} },
    slots: { inject() {}, register() {} },
  })
  const completeRestore = () => { list.set({ ...list.getSnapshot(), phase: 'ready' }); manager.set({ phase: 'ready' }) }
  if (restore) completeRestore()
  return { host, messages, sessions, workspaces, manager, opened, created, registered, drafts, warnings, completeRestore,
    deliverMetadata() { metadataDeliveries.splice(0).forEach(deliver => deliver()) },
    state: () => messages.filter(item => item.type === 'state').at(-1),
    receive(data, { origin = host.location.origin, source = parent } = {}) { host.dispatchEvent({ type: 'message', data: { channel, ...data }, origin, source }) },
    createWorkspaceWith(fn) { createWorkspaceHook = fn }, createSessionWith(fn) { createSessionHook = fn },
    dispose() { disposers.reverse().forEach(fn => fn?.()) },
  }
}

test('project readiness waits for real list restoration and official initial async workspace connection', async () => {
  const gate = deferred()
  const f = fixture({ rows: [], current: undefined, restore: false, workspaces: [workspace('wa', 'C:\\Data\\A')], createSession: () => gate.promise })
  f.receive({ type: 'hello' })
  assert.deepEqual(f.messages, [])
  f.completeRestore()
  await tick()
  assert.equal(f.created.length, 1)
  assert.deepEqual(f.messages, [], 'No transient null selection while runtime creates its restored blank session')
  gate.resolve(); await tick()
  assert.deepEqual(f.messages.map(item => item.type), ['ready', 'state'])
  assert.equal(f.state().workspace, 'C:\\Data\\A')
  assert.equal(f.state().sessionId, 'created-1')
  assert.equal(f.state().rootId, 'created-1', 'A research run can bind to the exact root conversation')
  const id = f.state().bridgeId
  assert.equal(f.host.__AUTOQSAR_PROJECT_BRIDGE__.bridgeId, id)
  assert.throws(() => { f.host.__AUTOQSAR_PROJECT_BRIDGE__.bridgeId = 'another-document' }, /getter|read only/)
  f.receive({ type: 'hello' })
  assert.equal(f.state().bridgeId, id)
  assert.equal(f.state().revision, 2)
  f.dispose()
})

test('restored current is authoritative; queued parent select waits then acknowledges its actual session', async () => {
  const f = fixture({ restore: false })
  f.receive({ type: 'select', workspace: 'C:\\Data\\B', requestId: 'select-b' })
  assert.equal(f.sessions.list.getSnapshot().current, 'a')
  assert.equal(f.messages.length, 0)
  f.completeRestore(); await tick()
  assert.equal(f.messages.find(item => item.type === 'state').sessionId, 'a')
  assert.equal(f.state().requestId, 'select-b')
  assert.equal(f.state().workspace, 'C:\\Data\\B')
  assert.equal(f.state().sessionId, 'b')
  assert.deepEqual(f.created, [])
  assert.deepEqual(f.registered, [])
  f.dispose()
})

test('a failed initial folder is recoverable by an explicit project choice and cannot later override clear', async () => {
  let fail = true
  const f = fixture({ rows: [], workspaces: [workspace('wa', 'C:\\Missing'), workspace('wb', 'C:\\Data\\B')], createSession: () => { if (fail) throw new Error('Restored folder missing') } })
  await tick()
  assert.ok(f.messages.some(item => item.type === 'ready'))
  assert.ok(f.messages.some(item => item.type === 'error' && item.message === 'Restored folder missing'))
  assert.equal(f.warnings.length, 1)
  assert.equal(f.state().workspace, null)
  fail = false
  f.receive({ type: 'select', workspace: 'C:\\Data\\B', requestId: 'recover' }); await tick()
  assert.equal(f.state().workspace, 'C:\\Data\\B')
  assert.equal(f.state().requestId, 'recover')
  f.receive({ type: 'select', workspace: null, requestId: 'clear' }); await tick()
  f.manager.set({ state: 'idle' }); await tick()
  assert.equal(f.sessions.list.getSnapshot().current, undefined)
  assert.equal(f.created.length, 2, 'The failed implicit startup attempt is not retried after an explicit choice')
  f.dispose()
})

test('existing current, remembered and latest root sessions are reused without draft, image or cwd changes', async () => {
  const rows = [row('a', 'C:\\Data\\A'), row('b-old', 'C:\\Data\\B', 2, { blank: true }), row('b-new', 'C:\\Data\\B', 9), row('b-archived', 'C:\\Data\\B', 100), row('child', 'C:\\Data\\B', 200, { origin: 'subagent', parentId: 'b-new' })]
  const f = fixture({ rows })
  f.manager.set({ archivedSessionIds: ['b-archived'] })
  const originalDrafts = structuredClone([...f.drafts]), originalRows = structuredClone(f.sessions.list.getSnapshot().byId)
  f.receive({ type: 'select', workspace: 'c:/data/b/', requestId: 'recent' }); await tick()
  assert.equal(f.state().sessionId, 'b-new')
  f.sessions.open('b-old')
  f.receive({ type: 'select', workspace: 'C:\\Data\\A', requestId: 'a' }); await tick()
  f.receive({ type: 'select', workspace: 'C:\\Data\\B', requestId: 'remember' }); await tick()
  assert.equal(f.state().sessionId, 'b-old', 'An explicitly used draft wins over a newer unrelated thread on return')
  assert.deepEqual([...f.drafts], originalDrafts)
  assert.deepEqual(f.sessions.list.getSnapshot().byId, originalRows)
  assert.deepEqual(f.created, [])
  f.dispose()
})

test('new folders register and create exactly one blank session; duplicate pending request is coalesced', async () => {
  const f = fixture(), gate = deferred()
  f.createWorkspaceWith(() => gate.promise)
  const request = { type: 'select', workspace: 'C:\\Data\\New', requestId: 'new-folder' }
  f.receive(request); f.receive(request)
  assert.equal(f.registered.length, 1)
  gate.resolve(); await tick()
  assert.equal(f.created.length, 1)
  assert.equal(f.state().workspace, 'C:\\Data\\New')
  assert.equal(f.state().requestId, 'new-folder')
  assert.deepEqual(f.drafts.get(f.state().sessionId), { text: '', images: [] })
  f.dispose()
})

test('canonical workspace membership restores historical junction sessions without changing their cwd', async () => {
  const f = fixture({ rows: [row('a', 'C:\\Data\\A'), row('alias', 'C:\\Junction\\B', 5)], workspaces: [workspace('wa', 'C:\\Data\\A', ['a']), workspace('wb', 'C:\\RealData\\B', ['alias'])] })
  f.receive({ type: 'select', workspace: 'C:\\RealData\\B', requestId: 'canonical' }); await tick()
  assert.equal(f.state().sessionId, 'alias')
  assert.equal(f.state().workspace, 'C:\\Junction\\B', 'Bridge reports the actual ORCHESTRATOR cwd; project mapping may canonicalize it')
  assert.equal(f.sessions.list.getSnapshot().byId.alias.cwd, 'C:\\Junction\\B')
  assert.deepEqual(f.created, [])
  assert.deepEqual(f.registered, [])
  f.dispose()
})

test('new session navigation waits for authoritative late workspace metadata and uses its canonical path', async () => {
  const f = fixture({ deferMetadata: true })
  f.receive({ type: 'select', workspace: 'C:\\Data\\New', requestId: 'delayed-metadata' }); await tick()
  assert.equal(f.created.length, 1)
  assert.equal(f.sessions.list.getSnapshot().byId['created-1'].cwd, undefined)
  assert.equal(f.sessions.list.getSnapshot().current, 'a')
  assert.ok(!f.messages.some(item => item.type === 'error'))
  f.deliverMetadata(); await tick()
  assert.equal(f.state().requestId, 'delayed-metadata')
  assert.equal(f.state().sessionId, 'created-1')
  assert.equal(f.state().workspace, 'C:\\Data\\New')
  assert.equal(f.sessions.list.getSnapshot().byId['created-1'].cwd, undefined, 'Bridge must not fill in or mutate the header cwd')
  f.dispose()
})

test('late metadata cannot navigate after a user supersedes or disposes the pending selection', async () => {
  for (const dispose of [false, true]) {
    const f = fixture({ deferMetadata: true })
    f.receive({ type: 'select', workspace: 'C:\\Data\\New', requestId: 'delayed' }); await tick()
    if (dispose) f.dispose()
    else f.sessions.open('b')
    const messages = f.messages.length
    f.deliverMetadata(); await tick()
    assert.equal(f.sessions.list.getSnapshot().current, dispose ? 'a' : 'b')
    assert.equal(f.messages.length, messages)
    assert.ok(!f.opened.includes('created-1'))
    if (!dispose) f.dispose()
  }
})

test('metadata timeout reports failure and cleans subscriptions; a later frame cannot silently switch projects', async () => {
  const f = fixture({ deferMetadata: true })
  let timeout, cleared = false
  f.host.setTimeout = (fn, milliseconds) => { assert.equal(milliseconds, 10_000); timeout = fn; return 1 }
  f.host.clearTimeout = id => { assert.equal(id, 1); cleared = true }
  const beforeSessions = f.sessions.list.subscribers, beforeWorkspaces = f.workspaces.list.subscribers
  f.receive({ type: 'select', workspace: 'C:\\Data\\New', requestId: 'timeout' }); await tick()
  assert.equal(f.sessions.list.subscribers, beforeSessions + 1)
  timeout(); await tick()
  assert.equal(cleared, true)
  assert.equal(f.sessions.list.subscribers, beforeSessions)
  assert.equal(f.workspaces.list.subscribers, beforeWorkspaces)
  assert.equal(f.messages.at(-2).type, 'error')
  assert.equal(f.messages.at(-2).requestId, 'timeout')
  assert.equal(f.state().sessionId, 'a')
  f.deliverMetadata(); await tick()
  assert.equal(f.sessions.list.getSnapshot().current, 'a')
  f.dispose()
})

test('startup with an id-only restored blank waits for its membership frame before ready', async () => {
  const f = fixture({ rows: [], workspaces: [workspace('wa', 'C:\\Data\\A')], deferMetadata: true })
  await tick()
  assert.equal(f.sessions.list.getSnapshot().current, 'created-1')
  assert.equal(f.workspaces.autoqsarInitialSelection.getSnapshot().ready, true)
  assert.deepEqual(f.messages, [])
  f.deliverMetadata(); await tick()
  assert.deepEqual(f.messages.map(item => item.type), ['ready', 'state'])
  assert.equal(f.state().workspace, 'C:\\Data\\A')
  f.dispose()
})

test('POSIX case and literal backslashes do not merge distinct research folders', async () => {
  const rows = [row('slash', '/data/A'), row('case', '/data/a'), row('backslash', '/data\\A')]
  const f = fixture({ rows, workspaces: rows.map(item => workspace(`w-${item.id}`, item.cwd, [item.id])) })
  for (const item of rows) {
    f.receive({ type: 'select', workspace: item.cwd, requestId: item.id }); await tick()
    assert.equal(f.state().sessionId, item.id)
    assert.equal(f.state().workspace, item.cwd)
  }
  assert.deepEqual(f.created, [])
  f.dispose()
})

test('late A registration or blank creation cannot overwrite a newer B selection', async () => {
  for (const stage of ['register', 'connect']) {
    const f = fixture(), gate = deferred()
    if (stage === 'register') f.createWorkspaceWith(() => gate.promise)
    else { f.manager.set({ items: [...f.manager.state.items, workspace('wc', 'C:\\Data\\C')] }); f.createSessionWith(() => gate.promise) }
    f.receive({ type: 'select', workspace: 'C:\\Data\\C', requestId: 'old' })
    await tick()
    f.receive({ type: 'select', workspace: 'C:\\Data\\B', requestId: 'new' })
    await tick()
    assert.equal(f.state().sessionId, 'b')
    gate.resolve(); await tick()
    assert.equal(f.sessions.list.getSnapshot().current, 'b', stage)
    assert.equal(f.state().requestId, 'new', stage)
    assert.ok(f.messages.some(item => item.type === 'error' && item.requestId === 'old' && item.code === 'superseded'))
    assert.ok(!f.opened.some(id => id.startsWith('created-')))
    f.dispose()
  }
})

test('a native sidebar choice cancels pending parent select before publishing its actual state', async () => {
  const f = fixture(), gate = deferred()
  f.createWorkspaceWith(() => gate.promise)
  f.receive({ type: 'select', workspace: 'C:\\Data\\C', requestId: 'pending' })
  f.sessions.open('b')
  const errorIndex = f.messages.findIndex(item => item.type === 'error' && item.requestId === 'pending')
  assert.ok(errorIndex >= 0)
  assert.equal(f.messages[errorIndex].code, 'superseded')
  assert.equal(f.messages[errorIndex + 1].type, 'state')
  assert.equal(f.messages[errorIndex + 1].sessionId, 'b')
  assert.equal(f.messages[errorIndex + 1].requestId, undefined)
  gate.resolve(); await tick()
  assert.equal(f.sessions.list.getSnapshot().current, 'b')
  assert.deepEqual(f.created, [])
  f.dispose()
})

test('addressed child sessions inherit their parent workspace and missing child metadata never reports a false clear', () => {
  const f = fixture()
  const current = f.sessions.list.getSnapshot()
  f.sessions.list.set({ ...current, current: 'child', currentAddress: { childSessionId: 'child', parentSessionId: 'b' }, byId: { ...current.byId, child: row('child', 'C:\\Scratch\\Child', 0, { origin: 'subagent', parentId: 'b' }) } })
  assert.equal(f.state().sessionId, 'child')
  assert.equal(f.state().rootId, 'b', 'A viewed specialist must never own the project loop')
  assert.equal(f.state().workspace, 'C:\\Data\\B')
  f.sessions.list.set({ ...f.sessions.list.getSnapshot(), current: 'grandchild', currentAddress: { childSessionId: 'grandchild', parentSessionId: 'child' } })
  assert.equal(f.state().workspace, 'C:\\Data\\B')
  const before = f.messages.length
  f.sessions.list.set({ ...f.sessions.list.getSnapshot(), current: 'unresolved', currentAddress: undefined })
  assert.equal(f.messages.length, before)
  f.dispose()
})

test('null clears only the current selection; empty startup is a stable explicit null', async () => {
  const f = fixture(), before = structuredClone([...f.drafts])
  f.receive({ type: 'select', workspace: null, requestId: 'clear' }); await tick()
  assert.equal(f.state().workspace, null)
  assert.equal(f.state().sessionId, null)
  assert.equal(f.state().rootId, null)
  assert.equal(f.state().requestId, 'clear')
  assert.deepEqual([...f.drafts], before)
  assert.equal(f.sessions.list.getSnapshot().ids.length, 2)
  f.dispose()
  const empty = fixture({ rows: [], workspaces: [], current: undefined })
  assert.equal(empty.state().workspace, null)
  assert.equal(empty.state().sessionId, null)
  assert.deepEqual(empty.created, [])
  empty.dispose()
})

test('workspace failures report the request then actual current selection without navigation or input changes', async () => {
  const f = fixture()
  f.createWorkspaceWith(() => { throw new Error('Directory is unavailable') })
  f.receive({ type: 'select', workspace: 'C:\\Missing', requestId: 'failed' }); await tick()
  const error = f.messages.findIndex(item => item.type === 'error')
  assert.equal(f.messages[error].requestId, 'failed')
  assert.equal(f.messages[error].message, 'Directory is unavailable')
  assert.equal(f.messages[error + 1].sessionId, 'a')
  assert.equal(f.messages[error + 1].requestId, undefined)
  assert.deepEqual(f.opened, [])
  f.dispose()
})

test('project protocol only accepts the same-origin shell parent and strictly validated commands', async () => {
  const f = fixture(), request = { type: 'select', workspace: 'C:\\Data\\B', requestId: 'valid' }
  const before = f.messages.length
  f.receive(request, { source: {} }); f.receive(request, { origin: 'https://elsewhere.invalid' })
  for (const bad of [{ ...request, requestId: '' }, { ...request, requestId: 'x'.repeat(129) }, { ...request, requestId: 1 }, { ...request, channel: 'other' }]) f.receive(bad)
  await tick()
  assert.equal(f.messages.length, before)
  assert.deepEqual(f.opened, [])
  for (const workspace of ['../relative', 'https://example.org', '', {}]) {
    f.receive({ ...request, workspace })
    assert.equal(f.messages.at(-2).type, 'error')
    assert.equal(f.messages.at(-2).requestId, 'valid')
    assert.equal(f.state().sessionId, 'a')
  }
  assert.ok(f.messages.every(item => item.targetOrigin === f.host.location.origin))
  const oldId = f.state().bridgeId
  f.dispose(); f.receive(request); await tick()
  assert.deepEqual(f.opened, [])
  assert.equal(f.host.__AUTOQSAR_PROJECT_BRIDGE__, undefined)
  for (const options of [{ standalone: true }, { parentPath: '/elsewhere' }, { parentOrigin: 'https://elsewhere.invalid' }]) {
    const other = fixture(options)
    assert.equal(other.host.__AUTOQSAR_PROJECT_BRIDGE__, undefined)
    assert.deepEqual(other.messages, [])
    other.dispose()
  }
  const fresh = fixture()
  assert.notEqual(fresh.state().bridgeId, oldId)
  fresh.dispose()
})

test('the actual embedded workspace-picker callback uses the safe bridge; late bridge never falls through to draft transfer', async () => {
  const begin = conversation.indexOf('selectWorkspace: async (workspaceId) => {')
  const end = conversation.indexOf('\n\t\t\t\t\t}', begin) + '\n\t\t\t\t\t}'.length
  const callback = conversation.slice(begin, end).replace(/^selectWorkspace: /, '')
  const f = fixture(), before = structuredClone([...f.drafts])
  const guard = () => assert.fail('Embedded picker must not reach the original draft-transfer or blank-only path')
  const select = vm.runInNewContext(`(${callback})`, { window: f.host, sessions: { open: guard }, workspaces: { connectWorkspace: guard }, inputHub: { shell: guard }, sessionId: 'a' })
  await select('wb')
  assert.equal(f.state().sessionId, 'b')
  assert.equal(f.state().requestId, undefined)
  assert.deepEqual([...f.drafts], before)
  const bridge = f.host.__AUTOQSAR_PROJECT_BRIDGE__
  delete f.host.__AUTOQSAR_PROJECT_BRIDGE__
  await assert.rejects(select('wa'), /still loading/)
  f.host.__AUTOQSAR_PROJECT_BRIDGE__ = bridge
  const standalone = { location: f.host.location }; standalone.parent = standalone
  let opened
  const independent = vm.runInNewContext(`(${callback})`, { window: standalone, sessions: { open(id) { opened = id } }, workspaces: { connectWorkspace: async () => 'standalone-id' }, sessionId: undefined })
  await independent('wa')
  assert.equal(opened, 'standalone-id')
  f.dispose()
})

test('pinned runtime and picker patches are idempotent and fail loudly when their restore contract changes', () => {
  assert.equal(patchProjectRestoration(runtime), runtime)
  assert.equal(patchProjectWorkspacePicker(conversation), conversation)
  assert.equal((runtime.match(/autoqsarInitialSelection = createSnapshotStore/g) || []).length, 1)
  assert.equal((runtime.match(/this.autoqsarInitialSelection.set\(\{ ready: true \}\)/g) || []).length, 2)
  assert.throws(() => patchProjectRestoration(runtime.replace('state = "done";\n\t\t\t\t\t\tthis.autoqsarInitialSelection.set({ ready: true });\n\t\t\t\t\t\treturn;', 'return;')), /pinned/)
  assert.throws(() => patchProjectWorkspacePicker(conversation.replace('selectWorkspace: async (workspaceId)', 'selectWorkspace: async (changedContract)')), /pinned/)
})
