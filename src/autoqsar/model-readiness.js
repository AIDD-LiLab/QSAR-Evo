/** Read existing route metadata and credential presence, never secret values or a test completion. */
export async function modelReadiness(ctx, sessionId) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) return { state: 'unavailable', reason: 'session-unavailable' }
  try {
    const response = await ctx.get('apiProxy')?.sessions.models({ rpcId: 'autoqsar-model-readiness', payload: { sessionId } })
    if (!response?.result?.ok) return { state: 'unavailable', reason: 'session-unavailable' }
    const { current, routable } = response.result.value
    if (!current?.provider || !current?.model) return { state: 'unavailable', reason: 'model-unselected' }
    const route = { provider: current.provider, model: current.model }
    if (!routable) return { ...route, state: 'unavailable', reason: 'provider-unavailable' }
    if (['openai-codex', 'claude-code'].includes(current.provider)) {
      const accountStatus = await ctx.get('autoqsarAccounts')?.readiness(current.provider)
      return { ...route, ...(accountStatus ?? { state: 'unavailable', reason: 'account-check-unavailable' }) }
    }
    const directory = ctx.get('llm')?.listConfigurableProviders()
    if (!directory) return { ...route, state: 'unavailable', reason: 'configuration-unavailable' }
    const entry = directory.find(item => item.provider === current.provider)
    if (entry) {
      let profile = ctx.get('settings')?.get(entry.settingsNs)
      if (profile === undefined) return { ...route, state: 'unavailable', reason: 'configuration-unavailable' }
      for (const key of entry.settingsPath) profile = profile?.[key]
      if (!profile) return { ...route, state: 'unavailable', reason: 'configuration-unavailable' }
      const ref = profile?.apiKeyEnv
      // No reference can mean provider-owned authentication or a local endpoint.
      // Do not invent a required key or fall back to another provider's key.
      if (typeof ref === 'string' && ref.length) {
        const credential = await ctx.get('credentials')?.describe(ref)
        if (credential?.configured === false) return { ...route, state: 'missing-credential', reason: 'missing-credential' }
        if (credential?.configured !== true) return { ...route, state: 'unavailable', reason: 'credential-status-unavailable' }
      }
    }
    return { ...route, state: 'configured', verification: 'not-tested' }
  } catch {
    // Provider diagnostics can contain configuration details. Return only a bounded status.
    return { state: 'unavailable', reason: 'check-unavailable' }
  }
}

export function requireModelConnection(status) {
  if (status?.state === 'configured') return status
  throw Object.assign(new Error(status?.state === 'missing-credential'
    ? 'The selected model has no active credential or login. Configure its connection in Settings before sending research requests.'
    : 'The selected model connection could not be checked. Review Models in Settings and try again.'), {
    status: 409, code: 'MODEL_CONNECTION_REQUIRED', reason: status?.reason ?? 'check-unavailable',
  })
}
