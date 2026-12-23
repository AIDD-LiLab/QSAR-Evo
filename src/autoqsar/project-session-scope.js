/** A read-only view: actual conversations and drafts stay in the official runtime. */
export function scopeProjectSessions(list, workspaces = []) {
  const key = value => {
    if (typeof value !== 'string') return null
    const normalized = /^(?:[a-z]:[\\/]|\\\\|\/\/)/i.test(value) ? value.replaceAll('\\', '/').toLowerCase() : value
    return normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized
  }
  const rootOf = id => {
    const seen = new Set()
    while (id && !seen.has(id)) {
      seen.add(id)
      const item = list.byId[id]
      if (!item) return null
      if (!item.parentId) return item.origin === 'subagent' ? null : item
      id = item.parentId
    }
    return null
  }
  const current = rootOf(list.current)
  const registry = current ? workspaces.find(item => item.sessionIds.includes(current.id)) : null
  const paths = new Set([key(current?.cwd), key(registry?.path)].filter(Boolean))
  const selectedWorkspaces = workspaces.filter(item => paths.has(key(item.path)))
  const members = new Set(selectedWorkspaces.flatMap(item => item.sessionIds))
  const ids = list.ids.filter(id => {
    const root = rootOf(id)
    return Boolean(current && root && (members.has(root.id) || paths.has(key(root.cwd))))
  })
  const allowed = new Set(ids)
  return {
    list: { ...list, ids, byId: Object.fromEntries(ids.map(id => [id, list.byId[id]])) },
    workspaces: selectedWorkspaces.map(item => ({ ...item, sessionIds: item.sessionIds.filter(id => allowed.has(id)) })),
  }
}
