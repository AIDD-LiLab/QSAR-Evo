import path from 'node:path'

const key = workspace => process.platform === 'win32' ? path.resolve(workspace).toLowerCase() : path.resolve(workspace)
export const TRACE_REQUIRED_MESSAGE = 'Research Trace is required. Research has paused because its local evidence could not be saved. Check the project storage, then send a new request. Automatic iteration requires a new start confirmation.'
const unavailable = () => Object.assign(new Error(TRACE_REQUIRED_MESSAGE), { code: 'RESEARCH_TRACE_REQUIRED' })
const lastTurn = session => session.events?.findLast(event => event.type === 'turn/start')?.seq ?? -1

/** A required local journal, alongside the required model-based Recorder.
 * Native session observers cannot veto an append. Enforce at the request and
 * tool boundaries as well, and retain failed events for exact, idempotent replay.
 */
export class RequiredResearchTrace {
  constructor({ store, capture, onFailure = () => {} }) {
    this.store = store
    this.capture = capture
    this.onFailure = onFailure
    this.required = true
    this.sessions = new Map()
  }
  _entry(session) {
    let state = this.sessions.get(session.id)
    if (!state) {
      state = { session, workspace: key(session.header.cwd), projectId: null, scanned: 0, pending: new Map(), failed: false }
      this.sessions.set(session.id, state)
    }
    if (state.workspace !== key(session.header.cwd)) { this._fail(state, new Error('Research session workspace changed')); throw unavailable() }
    // A reopened native session retains the earlier failed queue and block.
    if (state.session !== session) { state.session = session; state.scanned = 0; state.retired = false }
    return state
  }
  _scan(state, event) {
    const history = state.session.events ?? []
    for (let index = state.scanned; index < history.length; index++) state.pending.set(history[index].seq, history[index])
    state.scanned = history.length
    if (event) state.pending.set(event.seq, event)
  }
  _flush(state) {
    if (key(state.session.header.cwd) !== state.workspace) throw new Error('Research Trace cannot transfer a session between projects.')
    const project = this.store.ensureProject(state.session.header.cwd)
    if (state.projectId && state.projectId !== project.id) throw new Error('Research Trace project identity changed.')
    state.projectId = project.id
    let captured
    for (const [seq, event] of [...state.pending].sort(([a], [b]) => a - b)) {
      captured = this.capture(this.store, state.session, event) ?? captured
      state.pending.delete(seq)
    }
    return captured
  }
  _fail(state, error) {
    if (state.failed) return
    state.failed = true
    for (const peer of this.sessions.values()) if (peer.workspace === state.workspace || (state.projectId && peer.projectId === state.projectId)) peer.blockedTurn = lastTurn(peer.session)
    // Best effort now; check() repeats this after storage recovers, before work.
    try { if (state.projectId) this.store.haltLoop(state.projectId, 'storage_unavailable') } catch { /* Keep the in-memory block and pending native events. */ }
    this.onFailure(state, error)
  }
  observe(session, event) {
    if (!session.header?.cwd) return undefined
    const state = this._entry(session)
    this._scan(state, event)
    if (state.failed) return undefined
    try { return this._flush(state) }
    catch (error) { this._fail(state, error); throw unavailable() }
  }
  check(agent) {
    if (!agent?.session?.header?.cwd) throw Object.assign(new Error('Research Trace requires a selected research project. Choose a project before starting research.'), { code: 'RESEARCH_TRACE_REQUIRED' })
    const state = this._entry(agent.session)
    this._scan(state)
    try {
      if (agent.status === 'running' && state.blockedTurn !== undefined && lastTurn(state.session) <= state.blockedTurn) throw unavailable()
      const project = this.store.ensureProject(agent.session.header.cwd)
      state.projectId = project.id
      const peers = [...this.sessions.values()].filter(item => item.projectId === project.id || item.workspace === state.workspace)
      this.store.assertTraceWritable(project.id)
      for (const peer of peers) { this._scan(peer); this._flush(peer) }
      // A recovered journal never silently re-authorizes its interrupted loop.
      if (peers.some(peer => peer.failed)) this.store.haltLoop(project.id, 'storage_unavailable')
      for (const peer of peers) {
        peer.failed = false; delete peer.blockedTurn
        if (peer.retired) this.sessions.delete(peer.session.id)
      }
      return project
    } catch (error) { this._fail(state, error); throw unavailable() }
  }
  release(session) {
    const state = this.sessions.get(session.id)
    if (!state) return
    if (!state.failed && !state.pending.size) { this.sessions.delete(session.id); return }
    // Keep only missing events from disposed specialists, not their full logs.
    state.retired = true
    state.session = { id: session.id, header: { ...session.header }, events: [...state.pending.values()] }
    state.scanned = state.session.events.length
  }
  status(projectId) {
    const sessions = [...this.sessions.values()].filter(state => !projectId || state.projectId === projectId || (!state.projectId && state.failed))
    return { required: true, enabled: true, state: sessions.some(state => state.failed) ? 'blocked' : 'ready', pendingEvents: sessions.reduce((sum, state) => sum + state.pending.size, 0) }
  }
}
