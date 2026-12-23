import AgentRegistry from '@deepseek-ai/dsh-agent'
import { createScope } from '@deepseek-ai/dsh-scope'
import { dispatchResearchRole } from '../../src/autoqsar/role-runtime.js'

// Real registry ownership/publication and application capability dispatch, with
// inert Agent handles: these focused tool tests do not run a model or driver.
export async function researchAgent(t, ctx, { workspace, role = 'evaluate', id = 'fixture-evaluator', evaluationScope, delivery, evaluationContext }) {
  if (!ctx.get('agents')) await ctx.plugin(AgentRegistry)
  const parent = { id: `${id}-main`, options: {}, session: { id: `${id}-main`, header: { cwd: workspace }, events: [] } }
  parent.ctx = createScope(ctx, parent).ctx
  const detachParent = ctx.agents.enter(parent, undefined)
  ctx.agents.announce(parent)
  const agent = { id, options: { subagentDepth: 1 }, session: { id, header: { cwd: workspace, origin: 'subagent', parentSession: parent.id, delegationDepth: 1 }, events: [] } }
  agent.ctx = createScope(ctx, agent, { parent }).ctx
  let detach
  await dispatchResearchRole(parent, role, async () => {
    detach = ctx.agents.enter(agent, parent)
    ctx.agents.announce(agent)
  }, { evaluationScope, delivery, evaluationContext })
  t.after(() => { detach(); detachParent() })
  return { agent, parent, detach }
}
