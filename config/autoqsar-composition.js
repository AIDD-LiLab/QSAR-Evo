import { AgentPresets } from '@deepseek-ai/dsh-agent-presets'
import { AUTOQSAR_AGENT_ID } from '../src/autoqsar/bootstrap.js'

// Retain the official agentPresets service and mount/composeFrom lifecycle.
// Historical DSH defaults and authored presets cannot change the research mode.
export default class AutoqsarComposition extends AgentPresets {
  constructor(ctx, config) {
    // Standing agent compositions live in the data directory, while their bare
    // package imports belong to this installation, including after relocation.
    super(ctx.extend({ baseUrl: new URL('../', import.meta.url).href }), {
      default: AUTOQSAR_AGENT_ID,
      roots: config.roots.map(root => ({ path: root.path, trust: 'system' })),
      includeUserRoot: false,
    })
  }

  get defaultId() { return AUTOQSAR_AGENT_ID }

  async list() {
    return (await super.list()).filter(entry => entry.id === AUTOQSAR_AGENT_ID)
  }
}
