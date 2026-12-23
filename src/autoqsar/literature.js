/** Literature tools that are really connected to this application, read from the live tool registry. */
const ZOTERO_TOOL = /^mcp__.*zotero/i

export function literatureStatus(toolNames) {
  if (!Array.isArray(toolNames)) return { known: false, zotero: [], web_search: false, web_fetch: false }
  return {
    known: true,
    zotero: toolNames.filter(name => ZOTERO_TOOL.test(name)).sort(),
    web_search: toolNames.includes('web_search'),
    web_fetch: toolNames.includes('web_fetch'),
  }
}

/** Zotero MCP tools that change the user's library; matched by name because the server publishes no read/write flag. */
const ZOTERO_WRITE = /(?:^|[_-])(?:add|create|update|delete|remove|merge|manage|batch|switch|import|upload|write)(?:[_-]|$)/i
export const isZoteroWriteTool = name => ZOTERO_TOOL.test(name) && ZOTERO_WRITE.test(name)

/** Zotero's local API answers on this port while the Zotero app runs with external access enabled. */
export async function probeZoteroLocalApi({ fetchImpl = globalThis.fetch, port = 23119, timeoutMs = 600 } = {}) {
  try { await fetchImpl(`http://127.0.0.1:${port}/connector/ping`, { signal: AbortSignal.timeout(timeoutMs) }); return 'reachable' } catch { return 'unreachable' }
}

/** Whether web_search can run: the search API needs this credential. Only presence is read, never the value. */
export async function webSearchReadiness(credentials, ref = 'DEEPSEEK_API_KEY') {
  try { return { provider: 'search-api', credential: ref, ready: Boolean((await credentials.describe(ref))?.configured) } } catch { return { provider: 'search-api', credential: ref, ready: null } }
}

/** Visible tool names for one agent, or null when the registry cannot be read (never guessed). */
export function visibleToolNames(tools, agent) {
  try { return tools.schemas(agent).map(schema => schema.name) } catch { return null }
}

/** What IDEA is told about its own literature access; appended to its persona for each dispatch. */
export function literatureNote(status) {
  if (!status.known) return 'Literature tools: the live tool list could not be read for this dispatch. Check which literature tools you actually have before citing anything, and say which you could not use.'
  const shown = status.zotero.slice(0, 12).join(', ')
  return [
    'Literature tools exposed to this dispatch (from the live tool catalog; successful service access is not yet verified):',
    status.zotero.length
      ? `- Zotero tools: ${status.zotero.length} exposed (${shown}${status.zotero.length > 12 ? ', …' : ''}). For literature questions, search these library tools first.`
      : '- Zotero tools: none exposed to this dispatch. This does not establish whether a server is configured, disabled or restricted. Do not claim a library search occurred. Report the access limitation only when it affects the current literature question; relevant supplied evidence or a suitable local baseline may still be usable.',
    `- web_search: ${status.web_search ? 'exposed; service access is confirmed only by successful use' : 'not exposed'}.`,
    `- web_fetch: ${status.web_fetch ? 'exposed; service access is confirmed only by successful use' : 'not exposed; retrieved snippets and URLs do not verify unopened page content'}.`,
  ].join('\n')
}
