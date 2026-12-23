import { createHash } from 'node:crypto'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { deliveryCapability, trustedResearchRole } from './role-runtime.js'

/**
 * Model attempts include retries of the same step. These are work limits, not prices.
 * IDEA's 14 requests are 12 of work plus its two final-text requests: project and
 * memory reads, one batch of public model-card or package-page checks for download
 * candidates, an optional literature batch, and a ranked handoff with its coverage ledger.
 * EXECUTE's 32 requests are 30 of work plus the same two final-text requests: in live runs most
 * dispatches that built a non-trivial arm used 23 or 24 of the former 24 before any arm was fitted.
 */
/**
 * An operator may enlarge EXECUTE's work allowance (for a model that works in more, smaller steps) with AUTOQSAR_EXECUTE_REQUESTS and
 * AUTOQSAR_EXECUTE_TOOLS. Each must be a whole number: requests 8 to 512, tool calls 8 to 1024; a missing or invalid value keeps the
 * default, and the two final-text requests are still part of the request allowance. Other roles are unaffected.
 */
export function executeLimitOverrides(env = process.env) {
  const whole = (text, low, high) => { const value = typeof text === 'string' && /^\d{1,4}$/.test(text.trim()) ? Number(text) : NaN; return Number.isInteger(value) && value >= low && value <= high ? value : undefined }
  const requests = whole(env?.AUTOQSAR_EXECUTE_REQUESTS, 8, 512), tools = whole(env?.AUTOQSAR_EXECUTE_TOOLS, 8, 1024)
  return { ...(requests === undefined ? {} : { requests }), ...(tools === undefined ? {} : { tools }) }
}

export const GUIDED_DISPATCH_LIMITS = Object.freeze(Object.fromEntries(Object.entries({
  idea: [14, 30], execute: [32, 64], evaluate: [24, 48], reproduce: [12, 24], curator: [8, 18],
}).map(([role, [requests, tools]]) => [role, Object.freeze({ requests, tools, handoffRequests: role === 'evaluate' ? 4 : 2, repeatedCommandFailures: 2 })])))

// Final delivery needs two independent Python invocations plus artifact audit
// and persistence. This allowance applies only to the live delivery evaluator;
// its fixed closing allowance and the original run's hard limits stay intact.
export const GUIDED_DELIVERY_EVALUATE_LIMIT = Object.freeze({ requests: 24, tools: 48, handoffRequests: 4, repeatedCommandFailures: 2 })

const commandTools = new Set(['bash', 'pwsh'])
const commandKey = exec => createHash('sha256').update(JSON.stringify([exec.name, exec.arguments?.command, exec.arguments?.workdir ?? null])).digest('hex')
const commandFailed = result => result.isError || (result.value && (
  (result.value.exitCode !== undefined && result.value.exitCode !== null && result.value.exitCode !== 0) ||
  result.value.timedOut === true || result.value.aborted === true || Boolean(result.value.signal) || result.value.sandbox?.denied === true
))

function validateLimit(limit) {
  for (const key of ['requests', 'tools', 'handoffRequests', 'repeatedCommandFailures']) {
    if (!Number.isSafeInteger(limit[key]) || limit[key] < 1) throw new Error(`Invalid guided dispatch budget: ${key}.`)
  }
  if (limit.handoffRequests >= limit.requests) throw new Error('A guided dispatch needs work requests before its handoff allowance.')
  return Object.freeze({ ...limit })
}

/**
 * Bound only freshly dispatched, runtime-trusted guided specialists. The caller
 * supplies project mode and an optional absolute soft deadline, snapshotted on
 * the child's first use. The parent still owns cancellation at its hard deadline.
 *
 * The pre-step notice is guidance; request/tool gates are the actual limits.
 * The final normal step is reserved for text without tool schemas. Same-step
 * retries may retain an earlier assembly, but final-slot tool execution is blocked.
 * A model that still ignores handoff fails normally at the request ceiling. Nothing
 * here marks a dispatch or a scientific experiment successful.
 */
export function registerGuidedDispatchBudget(ctx, { isGuided, deadlineFor = () => null, closingToolsFor = () => 3, closingRequestsFor = () => 4, limits = GUIDED_DISPATCH_LIMITS, now = Date.now } = {}) {
  if (typeof isGuided !== 'function') throw new Error('A guided dispatch budget requires a project-mode resolver.')
  // Operator overrides apply only to the shipped limits; limits passed in explicitly (tests, embedding code) are used as given.
  const overrides = limits === GUIDED_DISPATCH_LIMITS ? { execute: executeLimitOverrides() } : {}
  const settings = Object.fromEntries(Object.entries(GUIDED_DISPATCH_LIMITS).map(([role, defaults]) => [role, validateLimit({ ...defaults, ...limits[role], ...overrides[role] })]))
  const states = new WeakMap()
  let disposed = false
  function stateFor(agent) {
    if (disposed || !trustedResearchRole(agent)) return null
    if (states.has(agent)) return states.get(agent)
    const role = trustedResearchRole(agent)
    if (!isGuided(agent)) { states.set(agent, null); return null }
    const deadline = deadlineFor(agent, role)
    if (deadline !== null && deadline !== undefined && !Number.isFinite(deadline)) throw new Error('Invalid guided dispatch handoff deadline.')
    const closingLimit = closingToolsFor(agent, role)
    if (!Number.isSafeInteger(closingLimit) || closingLimit < 0 || closingLimit > 62) throw new Error('The assisted evidence-closing allowance must be between 0 and 62 calls.')
    const delivery = Boolean(deliveryCapability(agent))
    const configuredLimit = delivery && role === 'evaluate' ? GUIDED_DELIVERY_EVALUATE_LIMIT : settings[role]
    const closingRequests = role === 'evaluate' && !delivery ? closingRequestsFor(agent, role) : configuredLimit.handoffRequests
    if (!Number.isSafeInteger(closingRequests) || closingRequests < 1 || closingRequests > 63) throw new Error('The assisted evidence-closing request allowance must be between 1 and 63 requests.')
    // A metric write may take its own model turn after the research node exists.
    // The project reserves two save attempts, each metric, and a final response.
    // Keep at least eight work requests in the ordinary 24-request allowance;
    // more metrics must batch or report partial closure, never raise the ceiling.
    // Smaller custom budgets retain their explicitly configured handoff floor.
    const limit = role === 'evaluate' && !delivery ? Object.freeze({
      ...configuredLimit,
      handoffRequests: Math.min(Math.max(configuredLimit.handoffRequests, configuredLimit.requests - 8), Math.max(configuredLimit.handoffRequests, closingRequests)),
    }) : configuredLimit
    const state = { role, delivery, limit, deadline, closingLimit, closingTools: 0, memorySaves: 0, requests: 0, tools: 0, handoff: null, exhausted: false, commands: new Map(), executions: new Map() }
    states.set(agent, state)
    return state
  }
  function refresh(state, beforeRequest = false) {
    if (state.handoff) return
    if (state.deadline != null && now() >= state.deadline) state.handoff = 'the reserved work time is over'
    else if (state.requests + Number(beforeRequest) > state.limit.requests - state.limit.handoffRequests) state.handoff = 'the model-request allowance is nearly used'
    else if (state.tools >= state.limit.tools) state.handoff = 'the tool-work allowance is used'
  }
  const evidenceHandoffText = state => state.delivery ? `Delivery work limit: ${state.handoff}. Stop inspection, commands and edits. Only qsar_memory_save (at most two saves) and, for EVALUATE, qsar_delivery_record remain, with ${Math.max(0, state.closingLimit - state.closingTools)} closing calls. Certify only checks already completed with real evidence; otherwise report delivery incomplete. Never register development metrics or start more work.` : `Runtime work limit for ${state.role.toUpperCase()}: ${state.handoff}. No further inspection, execution, file edits or repairs may run. ${state.closingLimit === 0 ? 'No tool calls remain. Component tools persist their own verified evidence; return only their existing results and report any stage that was not completed. Do not create generic memory or performance records, retry a component operation, or advance the finite workflow.' : `Only evidence-closing tools remain: qsar_memory_save (at most two closing saves)${state.role === 'evaluate' ? ' and qsar_performance_record for metrics you already independently validated' : ''}, with ${Math.max(0, state.closingLimit - state.closingTools)} closing calls left. Preserve already-established evidence before the final response; if its research node is not yet saved, save it with real evidence first, then use the returned node ID/revision to record already-validated configured metrics${state.role === 'evaluate' ? ' (independent metric records can share one tool-call batch)' : ' through ORCHESTRATOR and EVALUATE, never record scores yourself'}. Prioritize the primary project metric if there is insufficient allowance, and report any metrics not persisted. These tools still enforce their normal role, source and revision validation; no invalid or missing value may be invented.`} Return a concise handoff now, in the user's language: actual task status (completed, failed or blocked), existing artifact paths, checks that really ran, the exact unresolved error if any, and the next action for ORCHESTRATOR. Do not regenerate a plan or mark your self-check as independent evaluation. Existing predictions remain provisional until EVALUATE checks them. There are at most ${Math.max(0, state.limit.requests - state.requests)} model requests left for ${state.closingLimit === 0 ? 'the final response' : 'closing evidence and the final response'}, including retries.`
  const textOnly = (state, beforeRequest = false) => state.requests >= state.limit.requests - Number(beforeRequest) || Boolean(state.handoff && state.closingLimit === 0)
  const finalText = state => `Runtime final text-only handoff for ${state.role.toUpperCase()}. No tool calls remain. No further inspection, execution, file edits, repairs or tool calls are permitted, including memory saves and metric writes. Return a concise handoff now using only existing evidence: actual task status, proposal or findings, real artifact/record references already obtained, any unsaved or unverified work, and the next action for ORCHESTRATOR. A proposal may be returned without a saved memory node. Do not claim an experiment ran, a score was registered, a file was saved or an independent check passed unless its successful result already exists. ORCHESTRATOR receives this response and decides the next authorized action; you cannot restart or extend the loop. At most ${Math.max(0, state.limit.requests - state.requests)} model requests remain within the original ${state.limit.requests}-request ceiling, including retries.`
  const handoffText = state => textOnly(state, true) ? finalText(state) : evidenceHandoffText(state)
  // The official loop assembles schemas before agent/pre-step. Transform that
  // supported assembly, not frozen outbound requests or provider-specific fields.
  const offAssembly = ctx.root.on('system-prompt/assemble', async (_assembly, context, next) => {
    const assembly = await next()
    const state = stateFor(context.agent)
    if (!state) return assembly
    refresh(state, true)
    return textOnly(state, true) ? { ...assembly, tools: [] } : assembly
  })
  const offStep = ctx.root.on('agent/pre-step', async ({ agent }, next) => {
    const decision = await next()
    if (decision.kind !== 'enter') return decision
    const state = stateFor(agent)
    if (!state) return decision
    refresh(state, true)
    if (!state.handoff) return decision
    return { ...decision, messages: [...decision.messages, createUserMessage({
      source: { kind: 'plugin', plugin: 'autoqsar-roles', form: 'notice', summary: 'Specialist work is bounded; return the available evidence.' },
      content: [{ type: 'text', text: handoffText(state) }],
    })] }
  })
  const offRequest = ctx.root.on('agent/request', async ({ agent }, next) => {
    const config = await next()
    const state = stateFor(agent)
    if (!state) return config
    if (state.requests >= state.limit.requests) {
      state.exhausted = true
      throw new Error(`Guided ${state.role.toUpperCase()} exhausted its ${state.limit.requests} model-request allowance, including handoff and retries. Preserve existing artifacts; no completed scientific result is implied.`)
    }
    // Synchronous reservation after the waterfall: retries and concurrent calls
    // cannot each see the same remaining request slot.
    state.requests++
    return config
  })
  const offGuard = ctx.tools.guard(exec => {
    const state = stateFor(exec.agent)
    if (!state) return
    refresh(state)
    const token = exec.token ?? exec
    if (state.executions.has(token)) return
    if (textOnly(state)) return finalText(state)
    if (state.handoff) {
      const memory = exec.name === 'qsar_memory_save'
      const permitted = memory || (state.role === 'evaluate' && exec.name === (state.delivery ? 'qsar_delivery_record' : 'qsar_performance_record'))
      if (!permitted || state.closingTools >= state.closingLimit || (memory && state.memorySaves >= 2)) return handoffText(state)
      // Separate, finite metadata allowance. Ordinary tool work remains capped;
      // this cannot reopen commands, arbitrary file reads/writes or new models.
      state.closingTools++
      if (memory) state.memorySaves++
      state.executions.set(token, null)
      return
    }
    let key
    if (commandTools.has(exec.name)) {
      key = commandKey(exec)
      const previous = state.commands.get(key) ?? { failures: 0, running: 0 }
      if (previous.failures >= state.limit.repeatedCommandFailures) {
        state.handoff = 'the same command has already failed repeatedly'
        return handoffText(state)
      }
      if (previous.running > 0) return 'This exact command is already running in this dispatch. Await its result instead of launching duplicate work.'
      previous.running++
      state.commands.set(key, previous)
    }
    state.tools++
    state.executions.set(token, key ?? null)
  })
  const offResult = ctx.root.on('tools/result', (exec, result) => {
    const state = states.get(exec.agent)
    const token = exec.token ?? exec
    if (!state?.executions.has(token)) return
    const key = state.executions.get(token)
    // Keep the token to prevent double charging, but settle a command once.
    state.executions.set(token, null)
    if (!key) return
    const command = state.commands.get(key)
    command.running = Math.max(0, command.running - 1)
    command.failures = commandFailed(result) ? command.failures + 1 : 0
  })
  function dispose() {
    if (disposed) return
    disposed = true
    offAssembly(); offStep(); offRequest(); offGuard(); offResult()
  }
  ctx.on('dispose', dispose)
  return {
    dispose,
    snapshot(agent) {
      const state = states.get(agent)
      return state ? { role: state.role, requests: state.requests, tools: state.tools, closing_tools: state.closingTools, closing_tool_limit: state.closingLimit, total_tools: state.tools + state.closingTools, text_only: textOnly(state), handoff: state.handoff, exhausted: state.exhausted, limit: { ...state.limit }, deadline: state.deadline ?? null } : null
    },
  }
}
