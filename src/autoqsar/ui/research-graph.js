const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const geometry = { cardWidth: 220, cardHeight: 96, columnGap: 28, rowGap: 32, padding: 32 }
const words = {
  title: ['研究脉络', 'Research map'],
  empty: ['从第一条研究记录开始', 'Start with a research record'], emptyHint: ['添加问题或实验记录，再用子节点连接后续过程与结果。', 'Add a question or experiment, then connect its follow-up work with child records.'],
  add: ['添加记录', 'Add record'], child: ['添加子节点', 'Add child'], open: ['查看记录', 'Open record'],
  noMatch: ['没有匹配的记录', 'No matching records'], noMatchHint: ['换一个关键词；搜索会保留匹配节点的真实祖先。', 'Try another term. Search retains the actual ancestors of matching records.'],
  legend: ['父节点 → 子节点', 'Parent → child'], artifactLegend: ['虚线：文件由一条记录产出、被另一条使用（鼠标移到记录上查看）', 'Dashed: a file made by one record and used by another (hover a record)'], artifactToggle: ['全部文件关联', 'All file links'], artifactLinks: ['条产物关联', 'artifact links'],
  keyboard: ['按住左键拖动或滚动查看；Tab 选择节点，Enter 或空格打开。', 'Drag with the left mouse button or scroll to explore. Tab selects a node; Enter or Space opens it.'],
  nodes: ['个节点', 'nodes'], links: ['条关联', 'links'], matches: ['个匹配', 'matches'],
  parent: ['父节点', 'Parent'], root: ['独立根节点', 'Root record'], chapter: ['章节', 'Chapter'], unfiled: ['未分章', 'Unfiled'],
  missing: ['父节点不可用', 'Parent unavailable'], cycle: ['关系环', 'Relationship cycle'],
  missingNote: ['条父节点引用不在当前记录中，未绘制不存在的连线。', 'parent references are unavailable; no missing links are invented.'],
  cycleNote: ['个节点处于关系环中；虚线保留真实的返回关联。', 'nodes belong to a relationship cycle; dashed links retain actual return relationships.'],
  duplicateNote: ['条重复或无编号记录未重复绘制。', 'duplicate or unidentified records were not drawn twice.'],
  context: ['祖先上下文', 'Ancestor context'], untitled: ['未命名记录', 'Untitled record'],
  fit: ['适合宽度', 'Fit width'], reset: ['原始大小', 'Actual size'], zoomIn: ['放大', 'Zoom in'], zoomOut: ['缩小', 'Zoom out'],
}
const kinds = {
  record: ['研究记录', 'Record'],
  hypothesis: ['研究假设', 'Hypothesis'], procedure: ['实验过程', 'Procedure'], finding: ['研究发现', 'Finding'],
  decision: ['研究决策', 'Decision'], failure: ['失败记录', 'Failure'], closed_direction: ['已关闭方向', 'Closed direction'],
}
const label = (language, key) => words[key]?.[language === 'en' ? 1 : 0] ?? key
const titleOf = (node, language) => typeof node?.title === 'string' && node.title ? node.title : label(language, 'untitled')

/** Forest placement is iterative; corrupt cycles affect placement, never stored relationships. */
export function layoutResearchGraph({ nodes = [], chapters = [], query = '', lineage = null } = {}) {
  const items = [], byId = new Map(), chapterMap = new Map()
  for (const chapter of Array.isArray(chapters) ? chapters : []) if (chapter && typeof chapter.id === 'string' && !chapterMap.has(chapter.id)) chapterMap.set(chapter.id, chapter)
  let ignored = 0
  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (!node || typeof node.id !== 'string' || !node.id || byId.has(node.id)) { ignored++; continue }
    const item = { node, id: node.id, index: items.length }
    items.push(item); byId.set(item.id, item)
  }
  const parent = new Map(), missing = new Set()
  for (const item of items) if (item.node.parent_id) {
    if (byId.has(item.node.parent_id)) parent.set(item.id, item.node.parent_id)
    else missing.add(item.id)
  }
  const terms = String(query ?? '').toLocaleLowerCase().trim().split(/\s+/).filter(Boolean)
  const matches = new Set(items.filter(({ node }) => {
    const searchable = `${node.title ?? ''}\n${node.body ?? ''}\n${chapterMap.get(node.chapter_id)?.title ?? ''}`.toLocaleLowerCase()
    return terms.every(term => searchable.includes(term))
  }).map(item => item.id))
  const visible = new Set(matches)
  if (terms.length) for (const id of matches) {
    let next = parent.get(id)
    // Already visited ancestry has already been (or will be) expanded by this pass.
    while (next && !visible.has(next)) { visible.add(next); next = parent.get(next) }
  }
  const selected = items.filter(item => visible.has(item.id))
  const layoutParent = new Map([...parent].filter(([child, ancestor]) => visible.has(child) && visible.has(ancestor)))
  const visited = new Set(), cyclic = new Set(), broken = new Set()
  for (const item of selected) {
    if (visited.has(item.id)) continue
    const trail = [], positions = new Map()
    let id = item.id
    while (id && !visited.has(id) && !positions.has(id)) {
      positions.set(id, trail.length); trail.push(id); id = layoutParent.get(id)
    }
    if (id && positions.has(id)) {
      const cycle = trail.slice(positions.get(id))
      cycle.forEach(key => cyclic.add(key))
      const cut = cycle.reduce((best, key) => byId.get(key).index < byId.get(best).index ? key : best)
      layoutParent.delete(cut); broken.add(cut)
    }
    trail.forEach(key => visited.add(key))
  }
  const children = new Map(selected.map(item => [item.id, []]))
  for (const item of selected) if (layoutParent.has(item.id)) children.get(layoutParent.get(item.id)).push(item.id)
  const roots = selected.filter(item => !layoutParent.has(item.id)).map(item => item.id)
  const order = [], stack = [...roots].reverse()
  while (stack.length) {
    const id = stack.pop(); order.push(id)
    const descendants = children.get(id)
    for (let i = descendants.length - 1; i >= 0; i--) stack.push(descendants[i])
  }
  const { cardWidth, cardHeight, columnGap, rowGap, padding } = geometry
  const widths = new Map()
  for (let i = order.length - 1; i >= 0; i--) {
    const descendants = children.get(order[i])
    widths.set(order[i], Math.max(cardWidth, descendants.reduce((sum, id) => sum + widths.get(id), 0) + Math.max(0, descendants.length - 1) * columnGap))
  }
  let cursor = padding, maxDepth = 0
  const positions = new Map(), pending = []
  for (const id of roots) { pending.push({ id, left: cursor, depth: 0 }); cursor += widths.get(id) + columnGap }
  while (pending.length) {
    const { id, left, depth } = pending.pop(), width = widths.get(id)
    positions.set(id, { x: left + (width - cardWidth) / 2, y: padding + depth * (cardHeight + rowGap), depth })
    maxDepth = Math.max(maxDepth, depth)
    let next = left
    for (const child of children.get(id)) { pending.push({ id: child, left: next, depth: depth + 1 }); next += widths.get(child) + columnGap }
  }
  const links = [...parent].filter(([child, ancestor]) => visible.has(child) && visible.has(ancestor)).map(([child, ancestor]) => ({ parent: ancestor, child, cycle: broken.has(child) }))
  // Creation-to-use links come from files registered as an output and later as an input; only drawn between visible records.
  // A record that uses several files of another is one link (its files are listed in the tooltip), and a record that
  // builds on its own ancestor's files is already connected by the parent line, so neither is drawn again.
  const descends = (ancestor, id) => { for (let current = parent.get(id), steps = 0; current && steps <= items.length; current = parent.get(current), steps++) if (current === ancestor) return true; return false }
  const pairs = new Map()
  for (const edge of Array.isArray(lineage?.edges) ? lineage.edges : []) {
    if (!edge || edge.from === edge.to || !visible.has(edge.from) || !visible.has(edge.to) || descends(edge.from, edge.to) || descends(edge.to, edge.from)) continue
    const key = JSON.stringify([edge.from, edge.to])
    if (!pairs.has(key)) pairs.set(key, { from: edge.from, to: edge.to, files: [], changed: false })
    const pair = pairs.get(key)
    if (typeof edge.artifact === 'string' && !pair.files.includes(edge.artifact)) pair.files.push(edge.artifact)
    if (edge.content_match === false) pair.changed = true
  }
  const artifactLinks = [...pairs.values()]
  return {
    nodes: selected.map(item => ({ ...item, ...positions.get(item.id), width: cardWidth, height: cardHeight,
      parent: parent.get(item.id) ?? null, missingParent: missing.has(item.id), cycle: cyclic.has(item.id), context: terms.length > 0 && !matches.has(item.id), chapter: chapterMap.get(item.node.chapter_id) ?? null })),
    links, artifactLinks, width: Math.max(cardWidth + padding * 2, cursor - columnGap + padding), height: padding * 2 + (selected.length ? (maxDepth + 1) * cardHeight + maxDepth * rowGap : cardHeight),
    total: items.length, matchCount: matches.size, searching: terms.length > 0, ignored,
    missingCount: selected.filter(item => missing.has(item.id)).length, cycleCount: selected.filter(item => cyclic.has(item.id)).length,
  }
}

/**
 * Side-anchored curve, so artifact links read differently from the top-to-bottom parent links. Records in the same
 * column connect around the right edge (a loop that never crosses a card); records in different columns connect from
 * the facing sides. `lane` offsets overlapping loops so several links stay distinguishable.
 */
function artifactPath(from, to, lane = 0) {
  const overlap = Math.abs(from.x - to.x) < from.width + geometry.columnGap
  if (overlap) {
    const x = Math.max(from.x, to.x) + from.width, bulge = 26 + lane * 12
    const y1 = from.y + from.height * (0.3 + 0.1 * lane), y2 = to.y + to.height * (0.3 + 0.1 * lane)
    return `M ${from.x + from.width} ${y1} C ${x + bulge} ${y1}, ${x + bulge} ${y2}, ${to.x + to.width} ${y2}`
  }
  const rightward = to.x > from.x
  const x1 = rightward ? from.x + from.width : from.x, y1 = from.y + from.height / 2
  const x2 = rightward ? to.x : to.x + to.width, y2 = to.y + to.height / 2, bend = rightward ? 56 : -56
  return `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`
}

function linkPath(from, to, cycle) {
  if (from.id === to.id) {
    const x = from.x + from.width, y = from.y + from.height / 2
    return `M ${x} ${y + 18} C ${x + 30} ${y + 18}, ${x + 30} ${y - 30}, ${x} ${y - 30}`
  }
  if (cycle) {
    const x = Math.max(from.x + from.width, to.x + to.width) + 26
    return `M ${from.x + from.width} ${from.y + from.height * .7} C ${x} ${from.y + from.height * .7}, ${x} ${to.y + to.height * .3}, ${to.x + to.width} ${to.y + to.height * .3}`
  }
  const x1 = from.x + from.width / 2, y1 = from.y + from.height, x2 = to.x + to.width / 2, y2 = to.y, middle = (y1 + y2) / 2
  return `M ${x1} ${y1} C ${x1} ${middle}, ${x2} ${middle}, ${x2} ${y2}`
}

export function renderResearchGraph({ nodes = [], chapters = [], language = 'zh', query = '', lineage = null, showArtifacts = false } = {}) {
  const t = key => label(language, key), graph = layoutResearchGraph({ nodes, chapters, query, lineage })
  const heading = `<div class="research-graph-heading"><div><h2>${t('title')}</h2></div>`
  if (!graph.nodes.length) return `<section class="research-graph">${heading}</div><div class="research-graph-empty"><h3>${t(graph.searching ? 'noMatch' : 'empty')}</h3><p>${t(graph.searching ? 'noMatchHint' : 'emptyHint')}</p>${graph.searching ? '' : `<button type="button" class="button primary" data-action="node-new">${t('add')}</button>`}</div></section>`
  const index = new Map(graph.nodes.map(item => [item.id, item]))
  const count = `${graph.nodes.length} ${t('nodes')} · ${graph.links.length} ${t('links')}${graph.artifactLinks.length ? ` · ${graph.artifactLinks.length} ${t('artifactLinks')}` : ''}${graph.searching ? ` · ${graph.matchCount} ${t('matches')}` : ''}`
  const warnings = [graph.missingCount ? `${graph.missingCount} ${t('missingNote')}` : '', graph.cycleCount ? `${graph.cycleCount} ${t('cycleNote')}` : '', graph.ignored ? `${graph.ignored} ${t('duplicateNote')}` : ''].filter(Boolean)
  const controls = `<div class="research-graph-controls" aria-label="${t('title')}"><button type="button" data-action="graph-zoom" data-mode="out" aria-label="${t('zoomOut')}" title="${t('zoomOut')}">−</button><button type="button" data-action="graph-zoom" data-mode="in" aria-label="${t('zoomIn')}" title="${t('zoomIn')}">+</button><button type="button" data-action="graph-zoom" data-mode="fit">${t('fit')}</button><button type="button" data-action="graph-zoom" data-mode="reset" aria-label="${t('reset')}" title="${t('reset')}">100%</button>${graph.artifactLinks.length ? `<button type="button" class="research-graph-toggle" data-action="graph-artifacts" aria-pressed="${showArtifacts}">${t('artifactToggle')}</button>` : ''}</div>`
  const edges = graph.links.map(link => `<path class="research-graph-link${link.cycle ? ' research-graph-link-cycle' : ''}" data-parent-id="${escape(link.parent)}" data-child-id="${escape(link.child)}" d="${linkPath(index.get(link.parent), index.get(link.child), link.cycle)}" marker-end="url(#research-graph-arrow)"/>`).join('')
  const artifactEdges = graph.artifactLinks.map((edge, position) => `<path class="research-graph-link research-graph-link-artifact" data-artifact-from="${escape(edge.from)}" data-artifact-to="${escape(edge.to)}" d="${artifactPath(index.get(edge.from), index.get(edge.to), position % 3)}" marker-end="url(#research-graph-arrow)"><title>${escape([...edge.files.slice(0, 8), ...(edge.files.length > 8 ? [`… +${edge.files.length - 8}`] : [])].join('\n'))}</title></path>`).join('')
  const cards = graph.nodes.map(item => {
    const { node } = item, title = titleOf(node, language), kind = Object.hasOwn(kinds, node.kind) ? node.kind : 'record'
    const type = kinds[kind][language === 'en' ? 1 : 0], chapter = item.chapter?.title || t('unfiled')
    const ancestry = item.missingParent ? t('missing') : item.parent ? `${t('parent')}: ${titleOf(index.get(item.parent)?.node, language)}` : t('root')
    const notice = item.missingParent ? t('missing') : item.cycle ? t('cycle') : item.context ? t('context') : ''
    const revision = Number.isSafeInteger(node.revision) && node.revision > 0 ? `v${node.revision}` : ''
    return `<foreignObject x="${item.x}" y="${item.y}" width="${item.width}" height="${item.height}" data-node-id="${escape(item.id)}"><article xmlns="http://www.w3.org/1999/xhtml" class="research-graph-card graph-kind-${kind}${item.context ? ' research-graph-context' : ''}${item.missingParent || item.cycle ? ' research-graph-warning' : ''}"><button type="button" class="research-graph-node-open" data-action="node-open" data-id="${escape(item.id)}" title="${escape(title)}" aria-label="${escape(`${t('open')}: ${title}. ${type}. ${t('chapter')}: ${chapter}. ${ancestry}${notice ? `. ${notice}` : ''}`)}"><span class="research-graph-node-meta"><span>${escape(type)}</span><span>${revision}</span></span><strong>${escape(title)}</strong><span class="research-graph-node-context"><span class="research-graph-chapter" title="${escape(chapter)}">${escape(chapter)}</span>${notice ? `<span class="research-graph-notice" title="${escape(ancestry)}">${escape(notice)}</span>` : ''}</span></button><button type="button" class="research-graph-node-child" data-action="node-child" data-id="${escape(item.id)}" title="${escape(t('child'))}" aria-label="${escape(`${t('child')}: ${title}`)}">+</button></article></foreignObject>`
  }).join('')
  return `<section class="research-graph">${heading}${controls}</div><div class="research-graph-info"><span>${count}</span><span>${t('legend')}${graph.artifactLinks.length ? ` · ${t('artifactLegend')}` : ''}</span></div>${warnings.length ? `<p class="research-graph-notes">${warnings.map(escape).join(' ')}</p>` : ''}<div class="research-graph-viewport" tabindex="0" role="region" aria-label="${escape(`${t('title')}. ${t('keyboard')}`)}"><svg xmlns="http://www.w3.org/2000/svg" class="research-graph-canvas" data-artifacts="${showArtifacts ? 'all' : 'focus'}" role="group" aria-label="${escape(t('title'))}" width="${graph.width}" height="${graph.height}" viewBox="0 0 ${graph.width} ${graph.height}" data-base-width="${graph.width}" data-base-height="${graph.height}" data-scale="1"><defs><marker id="research-graph-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z"/></marker></defs><g aria-hidden="true">${edges}${artifactEdges}</g>${cards}</svg></div><p class="research-graph-hint">${t('keyboard')}</p></section>`
}

function graphView(container) {
  const root = container?.matches?.('.research-graph') ? container : container?.closest?.('.research-graph') ?? container?.querySelector?.('.research-graph')
  return { viewport: root?.querySelector('.research-graph-viewport'), canvas: root?.querySelector('.research-graph-canvas') }
}

const validViewState = state => state && [state.scale, state.scrollLeft, state.scrollTop].every(Number.isFinite) && state.scale >= Number.EPSILON && state.scale <= 1.6 && state.scrollLeft >= 0 && state.scrollTop >= 0

/** The caller scopes this view-only state by project and search, never by node data. */
export function researchGraphViewState(container) {
  const { viewport, canvas } = graphView(container)
  if (!viewport || !canvas) return null
  const state = { scale: Number(canvas.dataset.scale), scrollLeft: viewport.scrollLeft, scrollTop: viewport.scrollTop }
  return validViewState(state) ? state : null
}

/** Restore after DOM insertion; the browser clamps scrolling if the graph has shrunk. */
export function restoreResearchGraphView(container, state) {
  if (!validViewState(state)) return false
  const { viewport, canvas } = graphView(container)
  if (!viewport || !canvas) return false
  const width = Number(canvas.dataset.baseWidth), height = Number(canvas.dataset.baseHeight)
  if (![width, height, width * state.scale, height * state.scale].every(value => Number.isFinite(value) && value > 0)) return false
  canvas.setAttribute('width', String(Math.max(1, Math.round(width * state.scale))))
  canvas.setAttribute('height', String(Math.max(1, Math.round(height * state.scale))))
  canvas.dataset.scale = String(state.scale)
  viewport.scrollLeft = state.scrollLeft
  viewport.scrollTop = state.scrollTop
  return true
}

/** Attribute-only resizing works under the desktop's style-src 'self' policy. */
export function setResearchGraphZoom(container, command) {
  if (!['in', 'out', 'fit', 'reset'].includes(command)) return null
  const { viewport, canvas } = graphView(container)
  if (!viewport || !canvas) return null
  const width = Number(canvas.dataset.baseWidth), height = Number(canvas.dataset.baseHeight), previous = Number(canvas.dataset.scale) || 1
  if (![width, height, previous, viewport.clientWidth, viewport.clientHeight].every(value => Number.isFinite(value) && value > 0)) return null
  const proposed = command === 'fit' ? (viewport.clientWidth - 4) / width : command === 'reset' ? 1 : previous * (command === 'in' ? 1.2 : 1 / 1.2)
  // Fit must also fit wide forests; manual zoom retains readable limits.
  const scale = command === 'fit' ? Math.max(Number.EPSILON, Math.min(1, proposed)) : Math.max(.35, Math.min(1.6, proposed))
  const centerX = (viewport.scrollLeft + viewport.clientWidth / 2) / previous, centerY = (viewport.scrollTop + viewport.clientHeight / 2) / previous
  canvas.setAttribute('width', String(Math.max(1, Math.round(width * scale))))
  canvas.setAttribute('height', String(Math.max(1, Math.round(height * scale))))
  canvas.dataset.scale = String(scale)
  viewport.scrollLeft = command === 'fit' || command === 'reset' ? 0 : Math.max(0, centerX * scale - viewport.clientWidth / 2)
  viewport.scrollTop = command === 'fit' || command === 'reset' ? 0 : Math.max(0, centerY * scale - viewport.clientHeight / 2)
  return scale
}

const panBindings = new WeakMap()

/** Bind once to a stable parent. Delegation also covers graphs rendered later. */
export function bindResearchGraphPan(container) {
  const doc = container?.ownerDocument ?? (container?.nodeType === 9 ? container : null)
  if (!container?.addEventListener || !doc?.addEventListener) return () => {}
  if (panBindings.has(container)) return panBindings.get(container)
  let gesture = null, suppressed = null, disposed = false
  const viewportFor = target => target?.closest?.('.research-graph-viewport') ?? target?.parentElement?.closest?.('.research-graph-viewport')
  const within = viewport => viewport && container.contains(viewport) && viewport.isConnected !== false
  const finish = (suppress = false) => {
    const active = gesture
    gesture = null
    if (!active) return
    if (suppress && active.dragging) suppressed = { viewport: active.viewport, pointerId: active.pointerId }
    active.viewport.classList.remove('is-panning')
    // Clear active first: releasing capture can synchronously dispatch lostpointercapture.
    try { if (active.viewport.hasPointerCapture?.(active.pointerId)) active.viewport.releasePointerCapture(active.pointerId) } catch { /* Detached view: document listeners still clean up. */ }
  }
  const down = event => {
    // A fresh press can never consume an earlier drag's suppressed click.
    suppressed = null
    if (gesture) finish()
    if (event.button !== 0 || event.pointerType !== 'mouse' || event.isPrimary === false || event.defaultPrevented) return
    const viewport = viewportFor(event.target)
    if (!within(viewport)) return
    // Native scrollbar dragging remains an alternative to canvas panning.
    const rect = viewport.getBoundingClientRect?.()
    if (rect && (event.clientX < rect.left + viewport.clientLeft || event.clientX >= rect.left + viewport.clientLeft + viewport.clientWidth || event.clientY < rect.top + viewport.clientTop || event.clientY >= rect.top + viewport.clientTop + viewport.clientHeight)) return
    const control = event.target?.closest?.('button,a,input,select,textarea,[contenteditable],[role="button"]')
    // A node body supports click-or-drag; independent actions retain ordinary clicks.
    if (control && control.dataset?.action !== 'node-open') return
    if (![event.clientX, event.clientY].every(Number.isFinite)) return
    gesture = { viewport, pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: viewport.scrollLeft, top: viewport.scrollTop, dragging: false }
  }
  const move = event => {
    const active = gesture
    if (!active || active.pointerId !== event.pointerId) return
    if (!within(active.viewport) || !(event.buttons & 1)) { finish(true); return }
    if (![event.clientX, event.clientY].every(Number.isFinite)) return
    const dx = event.clientX - active.x, dy = event.clientY - active.y
    if (!active.dragging) {
      if (Math.hypot(dx, dy) < 6) return
      active.dragging = true
      active.viewport.classList.add('is-panning')
      try { active.viewport.setPointerCapture?.(active.pointerId) } catch { /* Document listeners cover capture unavailable or a detached pointer. */ }
    }
    event.preventDefault()
    active.viewport.scrollLeft = active.left - dx
    active.viewport.scrollTop = active.top - dy
  }
  const up = event => {
    if (gesture?.pointerId === event.pointerId) finish(true)
  }
  const cancel = event => {
    if (gesture?.pointerId === event.pointerId) finish(true)
  }
  const click = event => {
    // Keyboard/screen-reader activation remains available after any gesture.
    if (!suppressed || event.detail === 0) return
    const pending = suppressed
    suppressed = null
    if (viewportFor(event.target) !== pending.viewport || (event.pointerId !== undefined && event.pointerId !== pending.pointerId)) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  const blur = () => { finish(); suppressed = null }
  const win = doc.defaultView
  // Hovering or focusing a record lights up its file links; the rest stay out of the way.
  const lit = (event, on) => {
    const card = event.target?.closest?.('[data-node-id]')
    const id = card?.getAttribute?.('data-node-id')
    for (const path of container.querySelectorAll?.('.research-graph-link-artifact') ?? []) {
      const related = Boolean(on && id) && (path.getAttribute('data-artifact-from') === id || path.getAttribute('data-artifact-to') === id)
      path.classList?.toggle('is-focus', related)
    }
  }
  const over = event => lit(event, true), out = event => lit(event, false)
  container.addEventListener('mouseover', over)
  container.addEventListener('mouseleave', out)
  container.addEventListener('focusin', over)
  container.addEventListener('focusout', out)
  container.addEventListener('pointerdown', down)
  container.addEventListener('click', click, true)
  doc.addEventListener('pointermove', move, { passive: false })
  doc.addEventListener('pointerup', up)
  doc.addEventListener('pointercancel', cancel)
  doc.addEventListener('lostpointercapture', cancel)
  win?.addEventListener('blur', blur)
  const dispose = () => {
    if (disposed) return
    disposed = true
    blur()
    container.removeEventListener('pointerdown', down)
    container.removeEventListener('click', click, true)
    doc.removeEventListener('pointermove', move)
    doc.removeEventListener('pointerup', up)
    doc.removeEventListener('pointercancel', cancel)
    doc.removeEventListener('lostpointercapture', cancel)
    win?.removeEventListener('blur', blur)
    panBindings.delete(container)
  }
  panBindings.set(container, dispose)
  return dispose
}
