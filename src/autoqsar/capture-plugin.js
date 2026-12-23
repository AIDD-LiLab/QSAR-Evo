import { getResearchStore } from './research-store.js'
import { getRecorder, RECORDER_REQUIRED_MESSAGE } from './recorder.js'
import { COMPONENT_CONTEXT_PREFIX, MAX_COMPONENT_CONTEXT_CHARS } from './component-library-context.js'
import { RequiredResearchTrace, TRACE_REQUIRED_MESSAGE } from './research-trace.js'
import { researchContextForAgent } from './role-plugin.js'

export const name = 'autoqsar-capture'
export const inject = ['sessions', 'tools', 'agents']
const CAPTURE_TYPES = new Set(['user/message', 'assistant/message', 'tool/call', 'tool/result', 'turn/start', 'turn/end'])
const SECRET_FIELD = /^(authorization|api[-_]?key|access[-_]?token|refresh[-_]?token|password|secret|credentials)$/i
const PRIVATE_FIELD = /^(thinking|reasoning|reasoning_content|redacted_thinking|replayState)$/i

export function redactText(value) {
  return String(value)
    .replace(/\b(?:sk-|olp_|gh[pousr]_|github_pat_)[A-Za-z0-9_-]{10,}/g, '[credential removed]')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{10,}/gi, '$1[credential removed]')
}

export function sanitizeEvidence(value, depth = 0) {
  if (depth > 7) return '[nested content omitted]'
  // The complete component catalog block is captured whole; every other string keeps the general excerpt budget.
  if (typeof value === 'string') return redactText(value).slice(0, value.startsWith(COMPONENT_CONTEXT_PREFIX) ? MAX_COMPONENT_CONTEXT_CHARS : 12000)
  if (Array.isArray(value)) return value.filter(item => !PRIVATE_FIELD.test(item?.type ?? '')).slice(0, 40).map(item => sanitizeEvidence(item, depth + 1))
  if (value && typeof value === 'object') {
    if (PRIVATE_FIELD.test(value.type ?? '')) return '[private reasoning omitted]'
    const result = {}
    for (const [key, item] of Object.entries(value).slice(0, 60)) {
      if (PRIVATE_FIELD.test(key)) continue
      if (SECRET_FIELD.test(key)) result[key] = '[credential removed]'
      else if (['image_url', 'image', 'base64', 'audio', 'signature'].includes(key)) result[key] = '[binary content omitted]'
      else result[key] = sanitizeEvidence(item, depth + 1)
    }
    return result
  }
  return value ?? null
}

function textContent(value) {
  if (!value || typeof value !== 'object') return ''
  if (typeof value.text === 'string') return value.text
  if (Array.isArray(value)) return value.map(textContent).filter(Boolean).join('\n')
  for (const key of ['content', 'message', 'output', 'result']) {
    if (value[key]) return textContent(value[key])
  }
  return ''
}

export function captureSessionEvent(store, session, event) {
  if (!CAPTURE_TYPES.has(event.type) || !session.header?.cwd) return undefined
  if (!Number.isSafeInteger(event.seq) || event.seq < 0) throw new Error('Invalid DSH evidence sequence.')
  const project = store.ensureProject(session.header.cwd)
  let data = sanitizeEvidence(event.data)
  const summary = (textContent(data) || JSON.stringify(data)).slice(0, 6000)
  const callId = data?.callId ?? data?.call_id ?? data?.message?.source?.callId
  const messageSource = data?.source?.kind ?? data?.message?.source?.kind ?? null
  const serialized = JSON.stringify(data)
  if (serialized.length > 75_000) data = {
    capture_note: 'Payload excerpt truncated to the research-log budget; the source ID identifies the complete Harness session event.',
    excerpt: serialized.slice(0, 60_000),
  }
  const captured = store.appendEvent(project.id, {
    type: event.type,
    summary,
    session_id: session.id,
    call_id: callId,
    role: session.header.parentSession ? 'specialist' : 'ORCHESTRATOR',
    payload: {
      source: 'qsar-evo-runtime',
      source_event_id: `dsh:${session.id}:${event.seq}`,
      dsh_seq: event.seq,
      parent_session: session.header.parentSession ?? null,
      // Direct user input is distinguished from plugin/goal/subagent injections.
      message_source: messageSource,
      data,
    },
  })
  return { project, event: captured }
}

export function apply(ctx) {
  const store = getResearchStore()
  const recorder = getRecorder()
  const trace = new RequiredResearchTrace({ store, capture: captureSessionEvent, onFailure: state => {
    ctx.logger.error(TRACE_REQUIRED_MESSAGE)
    // Cancellation must run outside Session.append's publication boundary.
    queueMicrotask(() => {
      const ids = new Set([state.session.id, state.session.header.parentSession,
        ...[...trace.sessions.values()].filter(peer => peer.workspace === state.workspace || (state.projectId && peer.projectId === state.projectId)).map(peer => peer.session.id)])
      for (const id of ids) { try { ctx.agents.get(id)?.cancel({ kind: 'hook', reason: TRACE_REQUIRED_MESSAGE }) } catch { /* Boundary guards remain authoritative. */ } }
    })
  } })
  ctx.provide('autoqsarTrace', trace)
  ctx.provide('autoqsarRecorder', recorder)
  const pauseForRecorder = (projectId, reason = 'recorder_failed') => {
    const affected = [...trace.sessions.values()].filter(state => !projectId || state.projectId === projectId)
    for (const id of new Set(affected.map(state => state.projectId).filter(Boolean))) {
      try { if (store.getProject(id).loop.enabled) store.haltLoop(id, reason) } catch { /* The trace guard also prevents unsaved continuation. */ }
    }
    queueMicrotask(() => {
      const ids = new Set(affected.flatMap(state => [state.session.id, state.session.header.parentSession]))
      for (const id of ids) { try { ctx.agents.get(id)?.cancel({ kind: 'hook', reason: RECORDER_REQUIRED_MESSAGE }) } catch { /* Execution guards remain authoritative. */ } }
    })
  }
  const offRecorderFailure = recorder.onFailure(({ projectId }) => pauseForRecorder(projectId))
  const checkRecorder = agent => {
    const project = trace.check(agent)
    try { recorder.assertReady(project.id) }
    catch (error) { pauseForRecorder(project.id, 'recorder_required'); throw error }
    return project
  }
  // The native loop assembles project context before pre-step/request hooks.
  // Wait here too, then refresh the variable from the newly committed memory.
  const offAssembly = ctx.root.on('system-prompt/assemble', async (_assembly, context, next) => {
    if (!context.agent?.session?.header?.cwd) return next()
    const project = checkRecorder(context.agent)
    try { await recorder.checkpoint(project.id) }
    catch (error) { pauseForRecorder(project.id); throw error }
    const assembly = await next()
    if (!Object.hasOwn(assembly.variables ?? {}, 'autoqsar_research_state')) return assembly
    return { ...assembly, variables: { ...assembly.variables, autoqsar_research_state: researchContextForAgent(context.agent, { store, tools: ctx.tools }) } }
  })
  const offStep = ctx.root.on('agent/pre-step', async ({ agent }, next) => {
    const decision = await next()
    if (decision.kind === 'enter') checkRecorder(agent)
    return decision
  })
  const offRequest = ctx.root.on('agent/request', async ({ agent }, next) => {
    const request = await next()
    const project = checkRecorder(agent)
    try { await recorder.checkpoint(project.id) }
    catch (error) { pauseForRecorder(project.id); throw error }
    trace.check(agent)
    return request
  })
  const offGuard = ctx.tools.guard(exec => {
    try { checkRecorder(exec.agent) } catch (error) { return error.message }
  })
  recorder.start()
  const warn = error => ctx.logger.warn(`QSAR-Evo Recorder: ${redactText(error.message)}`)
  // Root (research) sessions only: a specialist child ending after each dispatch is not the end of a session.
  const rootProjects = new Map()
  ctx.on('session/event', (session, event) => {
    try {
      const captured = trace.observe(session, event)
      if (captured && !session.header.parentSession) rootProjects.set(session.id, captured.project.id)
      // A specialist turn checks thresholds; a lead-agent turn drains the remainder.
      if (captured && event.type === 'turn/end') Promise.resolve(recorder.notifyTurnEnd(captured.project.id, { force: !session.header.parentSession })).catch(warn)
    } catch { /* The required trace latched the failure and paused research. */ }
  })
  // The end of a research session seals whatever is left of its activity into a final batch.
  ctx.on('session/disposed', session => {
    trace.release(session)
    const projectId = rootProjects.get(session?.id)
    if (!projectId) return
    rootProjects.delete(session.id)
    try { Promise.resolve(recorder.sealSession(projectId)).catch(warn) } catch (error) { warn(error) }
  })
  ctx.on('dispose', () => {
    offAssembly(); offStep(); offRequest(); offGuard(); offRecorderFailure()
    // Application exit: remember which sessions were still open so the next start seals them.
    for (const projectId of new Set(rootProjects.values())) { try { recorder.sealSession(projectId, { run: false }) } catch (error) { warn(error) } }
    recorder.stop()
  })
}
