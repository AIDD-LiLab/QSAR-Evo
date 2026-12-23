import { DISPATCH_ROLES, classifyEvaluation } from './research-store.js'

/**
 * Read-only summary of what each agent role was given and returned, grouped into research rounds.
 * It is derived from measured performance, the dispatch ledger and the captured
 * session events. Nothing here is a gate or an input to any agent.
 *
 * A group ends at an EVALUATE attempt; only a source-valid measured evaluation marks it complete.
 * The next IDEA, EXECUTE or EVALUATE starts a new group. REPRODUCE and CURATOR remain attached to
 * the preceding group. Transport completion alone is not measured research progress.
 *
 * ORCHESTRATOR's own part is attached like this: the tool call that starts a dispatch (and the step that made it)
 * belongs to that dispatch's round, found through the call ID the ledger keeps. Everything else follows the
 * person's last request: a request belongs to the round that starts after it, and what ORCHESTRATOR does until the
 * next request belongs to the same round. Requests made after the final round, and what ORCHESTRATOR says in answer,
 * are reported separately as `after_last_round` instead of being added to a finished round.
 */
export const AGENT_ROLES = ['main', ...DISPATCH_ROLES]
const EXCERPT = 1_200
const REQUEST_LIMIT = 5
const DETAILED_STEPS = 60
const DETAILED_ROUNDS = 20
const INJECTED = /^(?:Current runtime context[.:]|<system-reminder>)/
const TRAILING = -2
const NONE = -1

const dataOf = event => event.payload?.data ?? {}
const time = value => { const parsed = Date.parse(value ?? ''); return Number.isFinite(parsed) ? parsed : null }
const number = value => Number.isFinite(value) && value > 0 ? value : 0
const latest = (a, b) => a === null ? b : b === null ? a : Math.max(a, b)

function visibleText(event) {
  const data = dataOf(event)
  const content = (data.message ?? data)?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n')
}
function excerpt(text, event, detailed = true) {
  const value = String(text ?? '').replace(/\r\n/g, '\n').trim()
  if (!value) return null
  return { chars: value.length, event_id: event?.id ?? null, ...(detailed ? { text: value.slice(0, EXCERPT), truncated: value.length > EXCERPT } : {}) }
}
const messageSource = event => event.payload?.message_source ?? dataOf(event).message?.source?.kind ?? dataOf(event).source?.kind
const isInjected = text => INJECTED.test(text)
// A plain user message, as the person (or the application's own dispatch prompt) wrote it, not context a plugin added.
const isPlainUser = event => { const source = messageSource(event); return !source || source === 'user' }
const isHumanRequest = (event, text) => event.type === 'user/message' && Boolean(text) && isPlainUser(event) && !isInjected(text)

function resultText(event) {
  const content = dataOf(event).message?.content
  if (!Array.isArray(content)) return ''
  return content.filter(block => block?.type === 'tool-result').flatMap(block => Array.isArray(block.content) ? block.content : []).map(part => part?.text ?? '').join('\n')
}
// A tool that ran but failed: an error result, or a shell command that ended with a non-zero exit code.
const isToolError = event => {
  if (event.type !== 'tool/result') return false
  const data = dataOf(event)
  return data.isError === true || Boolean(data.message?.content?.some?.(block => block?.type === 'tool-result' && block.isError === true)) || /\[exit code: -?[1-9]\d*\]\s*$/.test(resultText(event))
}
const callIdsOf = event => {
  const ids = []
  const own = event.call_id ?? dataOf(event).callId ?? dataOf(event).call_id
  if (own) ids.push(String(own))
  const content = dataOf(event).message?.content
  if (event.type === 'assistant/message' && Array.isArray(content)) for (const block of content) if (block?.type === 'tool-call' && block.id) ids.push(String(block.id))
  return ids
}

function addTokens(total, usage) {
  if (!usage || typeof usage !== 'object') return
  total.reported = true
  total.input += number(usage.inputTokens)
  total.cached += number(usage.cacheReadTokens) + number(usage.cacheWriteTokens)
  total.output += number(usage.outputTokens)
}
const emptyTokens = () => ({ input: 0, cached: 0, output: 0, reported: false })
function mergeTokens(into, from) {
  into.input += from.input; into.cached += from.cached; into.output += from.output
  into.reported ||= from.reported
}
const emptyMain = () => ({ requests: [], requests_total: 0, replies: 0, last_reply: null, tool_calls: 0, tokens: emptyTokens() })

/** What one specialist session received and returned. */
function stepOf(dispatch, events, detailed, evaluation) {
  const tokens = emptyTokens()
  const tools = new Map()
  let model = null, calls = 0, toolErrors = 0, messagesIn = 0, messagesOut = 0, input = null, output = null
  for (const event of events) {
    if (event.type === 'user/message') {
      const text = visibleText(event)
      if (text && isPlainUser(event) && !isInjected(text)) { messagesIn++; input ??= { text, event } }
    } else if (event.type === 'assistant/message') {
      const text = visibleText(event)
      addTokens(tokens, dataOf(event).usage)
      model ??= dataOf(event).message?.source?.model ?? null
      if (text) { messagesOut++; output = { text, event } }
    } else if (event.type === 'tool/call') {
      calls++
      const name = String(dataOf(event).name ?? '').slice(0, 100)
      if (name) tools.set(name, (tools.get(name) ?? 0) + 1)
    } else if (isToolError(event)) toolErrors++
  }
  const started = time(dispatch.started_at), ended = time(dispatch.ended_at)
  const completed = dispatch.status === 'completed'
  return {
    id: dispatch.id, role: dispatch.role, label: dispatch.label, status: dispatch.status, run_id: dispatch.run_id,
    ...(dispatch.delivery_token ? { delivery: true } : {}),
    started_at: dispatch.started_at, ended_at: dispatch.ended_at, ms: started !== null && ended !== null && ended >= started ? ended - started : null,
    ...(dispatch.error ? { error: dispatch.error } : {}),
    ...(evaluation ? { evaluation } : {}),
    input: input ? excerpt(input.text, input.event, detailed) : null,
    // A run that failed or was cancelled never handed this to ORCHESTRATOR; it is shown as what the session had written so far.
    output: output ? { ...excerpt(output.text, output.event, detailed), ...(completed ? {} : { partial: true }) } : null,
    messages: { in: messagesIn, out: completed ? messagesOut : 0 },
    tool_calls: calls, tool_errors: toolErrors,
    tools: [...tools].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8).map(([name, count]) => ({ name, count })),
    tokens, model,
  }
}

function roundsOf(steps) {
  const rounds = []
  for (const step of steps) {
    let current = rounds.at(-1)
    if (!current || (!step.delivery && ['idea', 'execute', 'evaluate'].includes(step.role) && current.steps.some(item => item.role === 'evaluate'))) {
      current = { index: rounds.length + 1, steps: [] }
      rounds.push(current)
    }
    current.steps.push(step)
  }
  return rounds
}

// Index of the first element >= value in an ascending array (array.length when there is none).
function firstAtOrAfter(values, value) {
  let low = 0, high = values.length
  while (low < high) { const middle = (low + high) >> 1; if (values[middle] < value) low = middle + 1; else high = middle }
  return low
}
// Index of the last element <= value in an ascending array (-1 when there is none).
const lastAtOrBefore = (values, value) => { let low = 0, high = values.length; while (low < high) { const middle = (low + high) >> 1; if (values[middle] <= value) low = middle + 1; else high = middle } return low - 1 }

export function buildAgentActivity({ dispatches = [], events = [], points = [], loop = null, metrics = [] } = {}) {
  const bySession = new Map()
  const mainEvents = []
  for (const event of events) {
    if (event.role === 'ORCHESTRATOR' || event.role === 'MAIN') {
      if (['user/message', 'assistant/message', 'tool/call', 'tool/result'].includes(event.type)) mainEvents.push(event)
    } else if (event.role === 'specialist' && event.session_id) {
      if (!bySession.has(event.session_id)) bySession.set(event.session_id, [])
      bySession.get(event.session_id).push(event)
    }
  }
  const ordered = [...dispatches].sort((a, b) => (time(a.started_at) ?? 0) - (time(b.started_at) ?? 0))
  const metric = loop?.metric ?? metrics[0]?.name
  const definition = metrics.find(item => item.name === metric)
  const steps = ordered.map((dispatch, index) => stepOf(dispatch, bySession.get(dispatch.run_id) ?? [], index >= ordered.length - DETAILED_STEPS, dispatch.role === 'evaluate' && !dispatch.delivery_token ? classifyEvaluation(dispatch, points, loop?.enabled === true && loop.run_id && dispatch.loop_run_id === loop.run_id ? { metric, definition, config_revision: loop.config_revision, group_id: loop.group_id } : {}) : null))
  const evaluatedRuns = new Set(steps.filter(step => step.evaluation?.measured).flatMap(step => step.evaluation.evaluated_run_ids ?? []))
  const grouped = roundsOf(steps)
  const rounds = grouped.map(round => ({
    index: round.index, steps: round.steps,
    pending_execution_ids: round.steps.filter(step => !step.delivery && step.role === 'execute' && step.status === 'completed' && !evaluatedRuns.has(step.run_id)).map(step => step.run_id),
    started_at: round.steps[0].started_at, ended_at: round.steps.reduce((end, step) => step.ended_at && (!end || step.ended_at > end) ? step.ended_at : end, null),
    state: round.steps.some(step => step.evaluation?.measured) ? 'complete' : round.steps.some(step => step.role === 'evaluate') ? 'incomplete' : 'open',
    main: emptyMain(),
  }))

  // ORCHESTRATOR's own part.
  const starts = rounds.map(round => time(round.started_at) ?? 0)
  const lastEnd = rounds.length ? latest(time(rounds.at(-1).ended_at), starts.at(-1)) : null
  const roundOfCall = new Map()
  const dispatchById = new Map(ordered.map(dispatch => [dispatch.id, dispatch]))
  grouped.forEach((round, index) => round.steps.forEach(step => { const callId = dispatchById.get(step.id)?.parent_call_id; if (callId) roundOfCall.set(callId, index) }))
  const humanTimes = []
  for (const event of mainEvents) {
    if (event.type !== 'user/message') continue
    const at = time(event.created_at)
    if (at !== null && isHumanRequest(event, visibleText(event))) humanTimes.push(at)
  }
  humanTimes.sort((a, b) => a - b)
  const trailing = emptyMain()
  const owner = event => {
    if (!rounds.length) return NONE
    for (const id of callIdsOf(event)) if (roundOfCall.has(id)) return roundOfCall.get(id)
    const at = time(event.created_at)
    if (at === null) return NONE
    const byTime = lastAtOrBefore(starts, at)
    const humanIndex = lastAtOrBefore(humanTimes, at)
    if (humanIndex < 0) return Math.max(byTime, 0)
    const human = humanTimes[humanIndex]
    const candidate = firstAtOrAfter(starts, human)
    if (candidate < rounds.length) return Math.max(candidate, byTime)
    return human <= lastEnd ? Math.max(byTime, 0) : TRAILING
  }
  const detailedRound = index => index >= rounds.length - DETAILED_ROUNDS
  const main = { sessions: new Set(), requests: 0, replies: 0, tool_calls: 0, tokens: emptyTokens(), last_active: null }
  const section = target => target === TRAILING ? trailing : target >= 0 ? rounds[target].main : null
  for (const event of mainEvents) {
    if (event.session_id) main.sessions.add(event.session_id)
    main.last_active = event.created_at && (!main.last_active || event.created_at > main.last_active) ? event.created_at : main.last_active
    const target = owner(event)
    const part = section(target)
    const detailed = target === TRAILING || detailedRound(target)
    if (event.type === 'user/message') {
      const text = visibleText(event)
      if (!isHumanRequest(event, text)) continue
      main.requests++
      if (part) { part.requests_total++; if (part.requests.length < REQUEST_LIMIT) part.requests.push({ at: event.created_at, ...excerpt(text, event, detailed) }) }
    } else if (event.type === 'assistant/message') {
      const text = visibleText(event)
      addTokens(main.tokens, dataOf(event).usage)
      if (part) addTokens(part.tokens, dataOf(event).usage)
      if (!text) continue
      main.replies++
      if (part) { part.replies++; part.last_reply = { at: event.created_at, ...excerpt(text, event, detailed) } }
    } else if (event.type === 'tool/call') {
      main.tool_calls++
      if (part) part.tool_calls++
    }
  }

  const roles = AGENT_ROLES.map(role => {
    if (role === 'main') return { role, sessions: main.sessions.size, dispatches: null, completed: null, failed: null, cancelled: null, messages: { in: main.requests, out: main.replies }, tool_calls: main.tool_calls, tokens: main.tokens, ms: null, avg_ms: null, last_active: main.last_active }
    const own = steps.filter(step => step.role === role)
    const tokens = emptyTokens()
    for (const step of own) mergeTokens(tokens, step.tokens)
    const timed = own.filter(step => step.ms !== null)
    const finished = timed.filter(step => step.status === 'completed')
    return {
      role, sessions: own.length, dispatches: own.length,
      completed: own.filter(step => step.status === 'completed').length, failed: own.filter(step => step.status === 'failed').length, cancelled: own.filter(step => step.status === 'cancelled').length,
      messages: { in: own.reduce((sum, step) => sum + step.messages.in, 0), out: own.reduce((sum, step) => sum + step.messages.out, 0) },
      tool_calls: own.reduce((sum, step) => sum + step.tool_calls, 0), tokens,
      ms: timed.reduce((sum, step) => sum + step.ms, 0), avg_ms: finished.length ? Math.round(finished.reduce((sum, step) => sum + step.ms, 0) / finished.length) : null,
      last_active: own.reduce((end, step) => step.ended_at && (!end || step.ended_at > end) ? step.ended_at : end, null),
    }
  })

  const totalTokens = emptyTokens()
  for (const row of roles) mergeTokens(totalTokens, row.tokens)
  for (const round of rounds) {
    const tokens = emptyTokens()
    for (const step of round.steps) mergeTokens(tokens, step.tokens)
    mergeTokens(tokens, round.main.tokens)
    round.tokens = tokens
    round.counts = { steps: round.steps.length, failed: round.steps.filter(step => step.status !== 'completed').length, tool_calls: round.steps.reduce((sum, step) => sum + step.tool_calls, 0), tool_errors: round.steps.reduce((sum, step) => sum + step.tool_errors, 0) }
    const started = time(round.started_at), ended = time(round.ended_at)
    round.ms = started !== null && ended !== null && ended >= started ? ended - started : null
  }
  return {
    totals: {
      rounds: rounds.length, completed_rounds: rounds.filter(round => round.state === 'complete').length,
      dispatches: steps.length, completed: steps.filter(step => step.status === 'completed').length,
      failed: steps.filter(step => step.status === 'failed').length, cancelled: steps.filter(step => step.status === 'cancelled').length,
      evaluations: steps.filter(step => step.evaluation?.measured).length,
      evaluation_attempts: steps.filter(step => step.role === 'evaluate').length,
      tool_calls: roles.reduce((sum, row) => sum + row.tool_calls, 0), tool_errors: steps.reduce((sum, step) => sum + step.tool_errors, 0),
      agent_ms: roles.reduce((sum, row) => sum + (row.ms ?? 0), 0), tokens: totalTokens,
    },
    roles, rounds,
    after_last_round: { requests: trailing.requests, requests_total: trailing.requests_total, replies: trailing.replies, last_reply: trailing.last_reply },
  }
}
