import { AsyncLocalStorage } from 'node:async_hooks'
import { delegationDepthOf } from '@deepseek-ai/dsh-subagent'

const dispatches = new AsyncLocalStorage()
const identities = new WeakMap()
const roleNames = new Set(['idea', 'execute', 'evaluate', 'reproduce', 'curator'])

function isLiveChild(agent, parent) {
  const registry = parent?.ctx?.get?.('agents')
  return Boolean(agent && agent !== parent && registry?.get(agent.id) === agent && registry.get(parent.id) === parent &&
    registry.isOwnedBy(agent.id, parent) && agent.session?.header?.origin === 'subagent' &&
    agent.session.header.parentSession === parent.id && delegationDepthOf(agent) === delegationDepthOf(parent) + 1)
}

/** Bind only the exact live child announced inside the application's dispatch.
 * Session metadata, prompts, persisted role strings and model arguments are not
 * authority. A reopened child has no process-local capability and fails closed.
 */
export async function dispatchResearchRole(parent, role, start, { onChild, evaluationScope, delivery, evaluationContext } = {}) {
  if (!roleNames.has(role)) throw new Error('Unknown research role.')
  const dispatch = Object.freeze({ parent, role })
  return dispatches.run(dispatch, async () => {
    // Agent event scopes are exact; the child's event is not delivered to the
    // parent's scoped listener. Listen at the host root only during creation,
    // then narrow by asynchronous dispatch identity AND actual registry owner.
    const unsubscribe = parent.ctx.root.on('agent/created', ({ agent }) => {
      if (dispatches.getStore() === dispatch && isLiveChild(agent, parent)) {
        identities.set(agent, Object.freeze({ parent, role, id: agent.id, evaluationContext, delivery: delivery ? Object.freeze({ ...delivery }) : null, evaluationScope: role === 'evaluate' && Array.isArray(evaluationScope) ? Object.freeze([...evaluationScope]) : null }))
        onChild?.(agent)
      }
    })
    try { return await start() } finally { unsubscribe() }
  })
}

/** Runtime-only role capability; undefined for ORCHESTRATOR, resumed or unrelated agents. */
export function trustedResearchRole(agent) {
  const identity = agent && identities.get(agent)
  return identity && identity.id === agent.id && isLiveChild(agent, identity.parent) ? identity.role : undefined
}

export function deliveryCapability(agent) {
  return trustedResearchRole(agent) ? identities.get(agent).delivery : null
}

/** Performance coverage comes from the live evaluator, within ORCHESTRATOR's frozen
 * assignment. Session metadata and model-provided run IDs never widen it. */
export function evaluationRunIds(agent, requested) {
  if (trustedResearchRole(agent) !== 'evaluate') throw new Error('Only an independently dispatched EVALUATE can confirm execution coverage.')
  const assigned = identities.get(agent).evaluationScope
  if (requested !== undefined) {
    if (!Array.isArray(requested) || requested.length > 100 || requested.some(id => typeof id !== 'string' || !id.trim()) || new Set(requested).size !== requested.length) throw new Error('evaluated_run_ids must be a unique list of execution run IDs.')
    if (requested.some(id => !assigned?.includes(id))) throw new Error('Performance coverage cannot include execution runs outside this evaluator\'s explicit assignment.')
    return [...requested]
  }
  if (assigned?.length > 1) throw new Error('This evaluation covers multiple executions. Set evaluated_run_ids on each performance point to only the execution(s) independently checked by that result.')
  return assigned === null ? undefined : [...assigned]
}

export function evaluationContextOf(agent) {
  return trustedResearchRole(agent) === 'evaluate' ? identities.get(agent).evaluationContext : null
}
