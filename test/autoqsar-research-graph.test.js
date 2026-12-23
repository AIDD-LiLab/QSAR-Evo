import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { layoutResearchGraph, renderResearchGraph, setResearchGraphZoom, bindResearchGraphPan, researchGraphViewState, restoreResearchGraphView } from '../src/autoqsar/ui/research-graph.js'

const node = (id, parent_id = null, extra = {}) => ({ id, parent_id, title: `Record ${id}`, body: `Observed details for ${id}.`, kind: 'finding', revision: 1, chapter_id: 'chapter-a', ...extra })
const finite = graph => {
  for (const item of graph.nodes) for (const key of ['x', 'y', 'width', 'height', 'depth']) assert.ok(Number.isFinite(item[key]), `${item.id}.${key}`)
  assert.ok(Number.isFinite(graph.width) && Number.isFinite(graph.height))
  for (const item of graph.nodes) {
    assert.ok(item.x >= 0 && item.y >= 0)
    assert.ok(item.x + item.width <= graph.width && item.y + item.height <= graph.height)
  }
}

test('tree branches and independent roots use only real directed parents; chapters never invent hierarchy', () => {
  const nodes = [node('a'), node('b', 'a'), node('c', 'a', { chapter_id: 'chapter-b' }), node('d', 'b'), node('isolated')]
  const chapters = [{ id: 'chapter-a', title: 'Inputs' }, { id: 'chapter-b', title: 'Assessment' }]
  const before = structuredClone({ nodes, chapters })
  const graph = layoutResearchGraph({ nodes, chapters })
  finite(graph)
  assert.deepEqual(graph.links.map(link => [link.parent, link.child]), [['a', 'b'], ['a', 'c'], ['b', 'd']])
  const byId = new Map(graph.nodes.map(item => [item.id, item]))
  for (const { parent, child } of graph.links) assert.ok(byId.get(child).y > byId.get(parent).y)
  for (const first of graph.nodes) for (const second of graph.nodes) if (first.id < second.id && first.depth === second.depth) assert.ok(first.x + first.width < second.x || second.x + second.width < first.x, 'Same-level cards must not overlap')
  assert.equal(byId.get('isolated').depth, 0)
  assert.equal(byId.get('c').chapter.title, 'Assessment')
  assert.deepEqual({ nodes, chapters }, before)
  const html = renderResearchGraph({ nodes, chapters, language: 'en' })
  assert.equal((html.match(/data-action="node-open"/g) || []).length, 5)
  assert.equal((html.match(/data-action="node-child"/g) || []).length, 5)
  assert.equal((html.match(/data-parent-id=/g) || []).length, 3)
  assert.match(html, /Parent → child/)
  assert.doesNotMatch(html, /Unreviewed|待审核|data-id="chapter-/)
})

test('search retains exact ancestor context without inventing bypass edges or hiding an ancestor match chain', () => {
  const nodes = [node('root'), node('middle', 'root', { title: 'Target intermediate' }), node('leaf', 'middle', { title: 'Target finding' }), node('sibling', 'root'), node('other')]
  const graph = layoutResearchGraph({ nodes, query: 'tArGeT' })
  assert.deepEqual(graph.nodes.map(item => item.id), ['root', 'middle', 'leaf'])
  assert.equal(graph.matchCount, 2)
  assert.equal(graph.nodes[0].context, true)
  assert.deepEqual(graph.links.map(link => [link.parent, link.child]), [['root', 'middle'], ['middle', 'leaf']])
  const empty = renderResearchGraph({ nodes, query: 'absent words', language: 'en' })
  assert.match(empty, /No matching records/)
  assert.doesNotMatch(empty, /<foreignObject|data-parent-id=/)
  assert.match(renderResearchGraph({ nodes: [], language: 'zh' }), /data-action="node-new"/)
})

test('missing parents, self links, cycles and malformed identities remain finite and honest', () => {
  const nodes = [node('missing', 'not-present'), node('a', 'c'), node('b', 'a'), node('c', 'b'), node('self', 'self'), node('a'), null, { title: 'No identity' }]
  const graph = layoutResearchGraph({ nodes })
  finite(graph)
  assert.equal(graph.nodes.length, 5)
  assert.equal(graph.ignored, 3)
  assert.equal(graph.missingCount, 1)
  assert.equal(graph.cycleCount, 4)
  assert.equal(graph.links.length, 4)
  assert.equal(graph.links.filter(link => link.cycle).length, 2)
  assert.ok(!graph.links.some(link => link.parent === 'not-present'))
  assert.ok(graph.nodes.find(item => item.id === 'missing').missingParent)
  const html = renderResearchGraph({ nodes, language: 'en' })
  assert.match(html, /Parent unavailable/)
  assert.match(html, /dashed links retain actual return relationships/)
  assert.doesNotMatch(html, /NaN|Infinity|undefined/)
})

test('very deep parent chains use iterative layout and preserve every link', () => {
  const nodes = Array.from({ length: 3000 }, (_, i) => node(`n${i}`, i ? `n${i - 1}` : null))
  const graph = layoutResearchGraph({ nodes })
  finite(graph)
  assert.equal(graph.nodes.length, 3000)
  assert.equal(graph.links.length, 2999)
  assert.equal(graph.nodes.at(-1).depth, 2999)
  assert.equal(graph.width, graph.nodes[0].width + 64)
})

test('text, identifiers and metadata are escaped; long titles remain accessible and unknown kinds are neutral', () => {
  const hostile = '\"><img src=x onerror=alert(1)><script>bad()</script>&\''
  const title = `Long ${'molecular research '.repeat(60)} ${hostile}`
  const nodes = [node(hostile, null, { title, body: hostile, kind: hostile, chapter_id: hostile }), node('child', hostile)]
  const html = renderResearchGraph({ nodes, chapters: [{ id: hostile, title: hostile }], language: 'en' })
  assert.doesNotMatch(html, /<img|<script/)
  assert.match(html, /data-id="&quot;&gt;&lt;img src=x onerror=alert\(1\)&gt;/)
  assert.match(html, /&lt;img/)
  assert.match(html, /graph-kind-record/)
  assert.match(html, /role="region"/)
  assert.match(html, /tabindex="0"/)
  assert.match(html, /type="button" class="research-graph-node-open"/)
  assert.match(html, /aria-label="Open record: Long molecular research/)
  assert.match(html, /data-child-id="child"/)
  assert.ok(html.includes('molecular research '.repeat(60)), 'Full titles remain in labels even when the visual card clamps them')
})

test('CSP-safe graph uses only SVG geometry, external CSS and native buttons with bounded scrolling', () => {
  const html = renderResearchGraph({ nodes: [node('a'), node('b', 'a')] })
  assert.doesNotMatch(html, /\sstyle=|<style|\sonclick=|javascript:/i)
  assert.match(html, /<foreignObject x="[\d.]+" y="[\d.]+" width="220" height="96"/)
  assert.match(html, /xmlns="http:\/\/www.w3.org\/1999\/xhtml"/)
  for (const mode of ['in', 'out', 'fit', 'reset']) assert.match(html, new RegExp(`data-action="graph-zoom" data-mode="${mode}"`))
  const css = readFileSync(new URL('../src/autoqsar/ui/research-graph.css', import.meta.url), 'utf8')
  assert.match(css, /research-graph-viewport\{[^}]*overflow:auto[^}]*height:clamp\(430px,61vh,620px\)/)
  assert.match(css, /research-graph-canvas\{[^}]*width:auto;height:auto/)
  assert.match(css, /research-graph-canvas\{[^}]*margin-inline:auto/)
  assert.doesNotMatch(html, /research-graph-summary|Observed details/)
  assert.match(html, /class="research-graph-node-child"[^>]*aria-label="添加子节点: Record a">\+<\/button>/)
  assert.match(css, /research-graph-node-child\{[^}]*width:28px;height:28px/)
  assert.match(css, /research-graph-viewport\.is-panning[^}]*cursor:grabbing/)
  assert.doesNotMatch(css, /touch-action:none/)
  const compact = layoutResearchGraph({ nodes: [node('a'), node('b', 'a')] })
  assert.equal(compact.nodes[1].y - compact.nodes[0].y, 128)
  assert.match(css, /focus-visible/)
  assert.match(css, /overflow-wrap:anywhere/)
  assert.match(css, /@media\(max-width:760px\)/)
})

test('zoom changes SVG attributes only, respects bounds and preserves center without moving node data', () => {
  const attributes = {}, canvas = { dataset: { baseWidth: '1000', baseHeight: '1800', scale: '1' }, setAttribute(key, value) { attributes[key] = value } }
  const viewport = { clientWidth: 600, clientHeight: 500, scrollLeft: 200, scrollTop: 400 }
  const root = { matches: selector => selector === '.research-graph', querySelector: selector => selector === '.research-graph-canvas' ? canvas : viewport }
  assert.equal(setResearchGraphZoom(root, 'in'), 1.2)
  assert.deepEqual(attributes, { width: '1200', height: '2160' })
  assert.equal(viewport.scrollLeft, 300)
  assert.equal(viewport.scrollTop, 530)
  assert.equal(setResearchGraphZoom(root, 'fit'), .596)
  assert.equal(viewport.scrollLeft, 0); assert.equal(viewport.scrollTop, 0)
  for (let i = 0; i < 20; i++) setResearchGraphZoom(root, 'out')
  assert.equal(canvas.dataset.scale, '0.35')
  for (let i = 0; i < 20; i++) setResearchGraphZoom(root, 'in')
  assert.equal(canvas.dataset.scale, '1.6')
  assert.equal(setResearchGraphZoom(root, 'reset'), 1)
  canvas.dataset.baseWidth = '10000'
  assert.equal(setResearchGraphZoom(root, 'fit'), .0596, 'Fit must actually fit a wide forest instead of clamping to a minimum manual scale')
  assert.equal(attributes.width, '596')
  assert.ok(Number(attributes.height) > 0)
  assert.equal(setResearchGraphZoom(root, 'unknown'), null)
  viewport.clientWidth = 0
  assert.equal(setResearchGraphZoom(root, 'fit'), null)
  assert.equal(setResearchGraphZoom(null, 'fit'), null)
  assert.deepEqual(Object.keys(attributes).sort(), ['height', 'width'])
})

test('view state restores zoom and pan after a redraw using the new graph dimensions only', () => {
  const attributes = {}, canvas = { dataset: { baseWidth: '1000', baseHeight: '1800', scale: '1.2' }, setAttribute(key, value) { attributes[key] = value } }
  const viewport = { scrollLeft: 321, scrollTop: 654 }
  const root = { matches: selector => selector === '.research-graph', querySelector: selector => selector === '.research-graph-canvas' ? canvas : viewport }
  const container = { querySelector: () => root }, control = { closest: () => root }
  const saved = researchGraphViewState(container)
  assert.deepEqual(saved, { scale: 1.2, scrollLeft: 321, scrollTop: 654 })
  // The redraw has fresh attributes and may have gained research nodes.
  Object.assign(canvas.dataset, { baseWidth: '1400', baseHeight: '2400', scale: '1' })
  Object.assign(viewport, { scrollLeft: 0, scrollTop: 0 })
  assert.ok(restoreResearchGraphView(container, saved))
  assert.deepEqual(attributes, { width: '1680', height: '2880' })
  assert.deepEqual(researchGraphViewState(control), saved)
  assert.deepEqual(saved, { scale: 1.2, scrollLeft: 321, scrollTop: 654 }, 'Restoring does not mutate a saved state')
  assert.deepEqual(Object.keys(canvas.dataset).sort(), ['baseHeight', 'baseWidth', 'scale'])
  assert.ok(restoreResearchGraphView(root, { scale: .0596, scrollLeft: 0, scrollTop: 15 }), 'Fit scales below the manual zoom floor are preserved')
  assert.deepEqual(attributes, { width: '83', height: '143' })
  assert.deepEqual(researchGraphViewState(root), { scale: .0596, scrollLeft: 0, scrollTop: 15 })
})

test('absent graphs and invalid view state cannot change geometry or scrolling', () => {
  const attributes = {}, canvas = { dataset: { baseWidth: '1000', baseHeight: '1800', scale: '1' }, setAttribute(key, value) { attributes[key] = value } }
  const viewport = { scrollLeft: 3, scrollTop: 9 }
  const root = { matches: () => true, querySelector: selector => selector === '.research-graph-canvas' ? canvas : viewport }
  for (const state of [null, {}, { scale: 0, scrollLeft: 1, scrollTop: 1 }, { scale: 2, scrollLeft: 1, scrollTop: 1 }, { scale: '1', scrollLeft: 1, scrollTop: 1 }, { scale: NaN, scrollLeft: 1, scrollTop: 1 }, { scale: 1, scrollLeft: Infinity, scrollTop: 1 }, { scale: 1, scrollLeft: 1, scrollTop: -1 }]) assert.equal(restoreResearchGraphView(root, state), false)
  assert.equal(researchGraphViewState(null), null)
  assert.equal(restoreResearchGraphView(null, { scale: 1, scrollLeft: 0, scrollTop: 0 }), false)
  canvas.dataset.baseWidth = 'invalid'
  assert.equal(restoreResearchGraphView(root, { scale: 1, scrollLeft: 0, scrollTop: 0 }), false)
  canvas.dataset.baseWidth = String(Number.MAX_VALUE)
  assert.equal(restoreResearchGraphView(root, { scale: 1.6, scrollLeft: 0, scrollTop: 0 }), false)
  canvas.dataset.scale = 'invalid'
  assert.equal(researchGraphViewState(root), null)
  assert.deepEqual(attributes, {})
  assert.deepEqual(viewport, { scrollLeft: 3, scrollTop: 9 })
})

class ElementTarget extends EventTarget {
  constructor({ parent = null, tag = 'div', classes = [], action } = {}) {
    super()
    this.parentElement = parent
    this.ownerDocument = parent?.ownerDocument
    this.tag = tag
    this.dataset = action ? { action } : {}
    this.isConnected = true
    const names = new Set(classes)
    this.classList = { add: name => names.add(name), remove: name => names.delete(name), contains: name => names.has(name) }
    this.scrollLeft = 120
    this.scrollTop = 240
    this.captured = new Set()
    this.setPointerCapture = id => this.captured.add(id)
    this.hasPointerCapture = id => this.captured.has(id)
    this.releasePointerCapture = id => this.captured.delete(id)
  }
  contains(element) {
    for (let current = element; current; current = current.parentElement) if (current === this) return true
    return false
  }
  closest(selector) {
    for (let current = this; current; current = current.parentElement) {
      if (selector === '.research-graph-viewport' ? current.classList?.contains('research-graph-viewport') : ['button', 'a', 'input', 'select', 'textarea'].includes(current.tag)) return current
    }
    return null
  }
}
const gestureFixture = () => {
  const doc = new EventTarget(), win = new EventTarget()
  doc.defaultView = win
  const container = new ElementTarget()
  container.ownerDocument = doc
  const viewport = new ElementTarget({ parent: container, classes: ['research-graph-viewport'] })
  const open = new ElementTarget({ parent: viewport, tag: 'button', action: 'node-open' })
  const title = new ElementTarget({ parent: open, tag: 'strong' })
  const child = new ElementTarget({ parent: viewport, tag: 'button', action: 'node-child' })
  const emit = (surface, type, target = viewport, values = {}) => {
    const event = new Event(type, { cancelable: true })
    const properties = { target, button: 0, buttons: 1, pointerType: 'mouse', isPrimary: true, pointerId: 7, clientX: 100, clientY: 200, detail: 1, ...values }
    for (const [key, value] of Object.entries(properties)) Object.defineProperty(event, key, { value, configurable: true })
    surface.dispatchEvent(event)
    return event
  }
  const dispose = bindResearchGraphPan(container)
  return { doc, win, container, viewport, open, title, child, emit, dispose }
}

test('mouse pan separates a click from a six-pixel drag and blocks only that drag activation', () => {
  const { doc, container, viewport, title, emit, dispose } = gestureFixture()
  let clicks = 0
  container.addEventListener('click', () => clicks++)
  assert.equal(emit(container, 'pointerdown', title).defaultPrevented, false)
  assert.equal(emit(doc, 'pointermove', title, { clientX: 103, clientY: 204 }).defaultPrevented, false)
  assert.deepEqual([viewport.scrollLeft, viewport.scrollTop], [120, 240])
  emit(doc, 'pointerup', title)
  assert.equal(emit(container, 'click', title).defaultPrevented, false)
  assert.equal(clicks, 1)

  emit(container, 'pointerdown', title)
  assert.equal(emit(doc, 'pointermove', title, { clientX: 106 }).defaultPrevented, true)
  assert.ok(viewport.classList.contains('is-panning'))
  assert.ok(viewport.captured.has(7))
  // Pointer movement outside the viewport still pans through document listeners.
  emit(doc, 'pointermove', new ElementTarget(), { clientX: 70, clientY: 150 })
  assert.deepEqual([viewport.scrollLeft, viewport.scrollTop], [150, 290])
  emit(doc, 'pointerup', viewport, { buttons: 0 })
  assert.ok(!viewport.classList.contains('is-panning'))
  assert.equal(viewport.captured.size, 0)
  assert.equal(emit(container, 'click', viewport).defaultPrevented, true)
  assert.equal(clicks, 1, 'The existing delegated node-open handler must not run after a pan')
  emit(container, 'pointerdown', title)
  emit(doc, 'pointerup', title)
  assert.equal(emit(container, 'click', title).defaultPrevented, false)
  assert.equal(clicks, 2)
  dispose()
})

test('child actions, other controls, non-left buttons and touch retain native interaction', () => {
  const { doc, container, viewport, title, child, emit, dispose } = gestureFixture()
  for (const [target, properties] of [
    [child, {}], [new ElementTarget({ parent: viewport, tag: 'input' }), {}],
    [title, { button: 1, buttons: 4 }], [title, { button: 2, buttons: 2 }],
    [title, { pointerType: 'touch' }], [title, { pointerType: 'pen' }], [title, { isPrimary: false }],
  ]) {
    emit(container, 'pointerdown', target, properties)
    assert.equal(emit(doc, 'pointermove', target, { ...properties, clientX: 40, clientY: 90 }).defaultPrevented, false)
    emit(doc, 'pointerup', target, properties)
    assert.equal(emit(container, 'click', target, properties).defaultPrevented, false)
    assert.deepEqual([viewport.scrollLeft, viewport.scrollTop], [120, 240])
  }
  assert.equal(emit(container, 'wheel', title).defaultPrevented, false)
  assert.equal(emit(container, 'keydown', title, { key: 'ArrowDown' }).defaultPrevented, false)
  dispose()
})

test('pointer cancellation, lost capture, lost button and window blur clean up an active pan', () => {
  for (const reason of ['pointercancel', 'lostpointercapture', 'lostbutton', 'blur']) {
    const { doc, win, container, viewport, title, emit, dispose } = gestureFixture()
    emit(container, 'pointerdown', title)
    emit(doc, 'pointermove', title, { clientX: 70, clientY: 150 })
    assert.ok(viewport.classList.contains('is-panning'))
    if (reason === 'blur') emit(win, 'blur')
    else if (reason === 'lostbutton') emit(doc, 'pointermove', title, { buttons: 0, clientX: 50 })
    else emit(doc, reason)
    const position = [viewport.scrollLeft, viewport.scrollTop]
    assert.ok(!viewport.classList.contains('is-panning'), reason)
    assert.equal(viewport.captured.size, 0, reason)
    emit(doc, 'pointermove', title, { clientX: 20, clientY: 30 })
    assert.deepEqual([viewport.scrollLeft, viewport.scrollTop], position, reason)
    // Fresh clicks and keyboard activation cannot inherit the cancelled gesture.
    assert.equal(emit(container, 'click', title, { detail: 0, pointerId: -1 }).defaultPrevented, false)
    emit(container, 'pointerdown', title)
    emit(doc, 'pointerup', title)
    assert.equal(emit(container, 'click', title).defaultPrevented, false)
    dispose()
  }
})

test('delegation survives rendering a new viewport, rejects foreign pointers and disposes idempotently', () => {
  const { doc, container, viewport, title, emit, dispose } = gestureFixture()
  assert.equal(bindResearchGraphPan(container), dispose)
  emit(container, 'pointerdown', title)
  emit(doc, 'pointermove', title, { pointerId: 8, clientX: 10 })
  assert.equal(viewport.scrollLeft, 120)
  viewport.isConnected = false
  emit(doc, 'pointermove', title, { clientX: 10 })
  assert.ok(!viewport.classList.contains('is-panning'))
  const replacement = new ElementTarget({ parent: container, classes: ['research-graph-viewport'] })
  replacement.setPointerCapture = () => { throw new Error('Capture unavailable') }
  const replacementNode = new ElementTarget({ parent: replacement, tag: 'button', action: 'node-open' })
  emit(container, 'pointerdown', replacementNode)
  emit(doc, 'pointermove', replacementNode, { clientX: 80, clientY: 160 })
  assert.deepEqual([replacement.scrollLeft, replacement.scrollTop], [140, 280])
  dispose(); dispose()
  assert.ok(!replacement.classList.contains('is-panning'))
  emit(doc, 'pointermove', replacementNode, { clientX: 20 })
  assert.deepEqual([replacement.scrollLeft, replacement.scrollTop], [140, 280])
  const nextDispose = bindResearchGraphPan(container)
  assert.notEqual(nextDispose, dispose)
  dispose()
  assert.equal(bindResearchGraphPan(container), nextDispose, 'A stale disposer cannot delete a newer binding')
  emit(container, 'pointerdown', replacementNode)
  emit(doc, 'pointermove', replacementNode, { clientX: 80, clientY: 160 })
  assert.deepEqual([replacement.scrollLeft, replacement.scrollTop], [160, 320])
  nextDispose()
  assert.doesNotThrow(() => bindResearchGraphPan(null)())
})

test('scrollbar presses keep native scrolling and capture loss cannot cause a delayed node click', () => {
  const { doc, container, viewport, title, emit, dispose } = gestureFixture()
  viewport.getBoundingClientRect = () => ({ left: 0, top: 0 })
  Object.assign(viewport, { clientLeft: 1, clientTop: 1, clientWidth: 300, clientHeight: 400 })
  for (const coordinates of [{ clientX: 305, clientY: 200 }, { clientX: 100, clientY: 405 }]) {
    emit(container, 'pointerdown', viewport, coordinates)
    emit(doc, 'pointermove', viewport, { clientX: 200, clientY: 300 })
    emit(doc, 'pointerup', viewport)
    assert.deepEqual([viewport.scrollLeft, viewport.scrollTop], [120, 240])
  }
  emit(container, 'pointerdown', title)
  emit(doc, 'pointermove', title, { clientX: 80, clientY: 160 })
  emit(doc, 'lostpointercapture')
  emit(doc, 'pointerup', title)
  assert.equal(emit(container, 'click', title).defaultPrevented, true)
  assert.deepEqual([viewport.scrollLeft, viewport.scrollTop], [140, 280])
  dispose()
})

test('file links are drawn side to side between unrelated records and never between a record and its own ancestor', () => {
  const chain = renderResearchGraph({
    nodes: [{ id: 'a', title: 'A', kind: 'finding', revision: 1, parent_id: null }, { id: 'b', title: 'B', kind: 'finding', revision: 1, parent_id: 'a' }, { id: 'c', title: 'C', kind: 'finding', revision: 1, parent_id: 'b' }],
    lineage: { edges: [{ artifact: 'x.csv', from: 'a', to: 'c' }, { artifact: 'y.csv', from: 'a', to: 'b' }, { artifact: 'z.csv', from: 'c', to: 'a' }] }, language: 'en',
  })
  assert.equal((chain.match(/research-graph-link-artifact/g) || []).length, 0, 'The parent line already connects a record with its ancestors, in either direction')
  const branched = renderResearchGraph({
    nodes: [{ id: 'r', title: 'R', kind: 'finding', revision: 1, parent_id: null }, { id: 'l', title: 'L', kind: 'finding', revision: 1, parent_id: 'r' }, { id: 'm', title: 'M', kind: 'finding', revision: 1, parent_id: 'r' }],
    lineage: { edges: [{ artifact: 'z.csv', from: 'l', to: 'm' }] }, language: 'en',
  })
  const across = branched.match(/research-graph-link-artifact"[^>]* d="([^"]+)"/)[1].match(/-?\d+(\.\d+)?/g).map(Number)
  assert.ok(across[0] < across.at(-2), 'Sibling columns connect from the facing sides, left to right')
})

const unrelated = [{ id: 'p', title: 'P', kind: 'finding', revision: 1, parent_id: null }, { id: 'q', title: 'Q', kind: 'finding', revision: 1, parent_id: null }]

test('several files between the same two records are one link whose tooltip lists them', () => {
  const edges = ['a.csv', 'b.csv', 'c.csv'].map(artifact => ({ artifact, from: 'p', to: 'q', content_match: true })).concat([{ artifact: 'a.csv', from: 'p', to: 'q', content_match: true }])
  const graph = layoutResearchGraph({ nodes: unrelated, lineage: { edges } })
  assert.equal(graph.artifactLinks.length, 1)
  assert.deepEqual(graph.artifactLinks[0].files, ['a.csv', 'b.csv', 'c.csv'], 'A file named twice is listed once')
  const html = renderResearchGraph({ nodes: unrelated, language: 'en', lineage: { edges } })
  assert.equal((html.match(/research-graph-link-artifact/g) || []).length, 1)
  assert.match(html, /<title>a\.csv\nb\.csv\nc\.csv<\/title>/)
  assert.match(html, /1 artifact links/)
})

test('a changed file marks its link, and a long list of files is cut in the tooltip', () => {
  const many = Array.from({ length: 12 }, (_value, index) => ({ artifact: `f${index}.csv`, from: 'p', to: 'q', content_match: index === 3 ? false : true }))
  const graph = layoutResearchGraph({ nodes: unrelated, lineage: { edges: many } })
  assert.equal(graph.artifactLinks[0].changed, true)
  const html = renderResearchGraph({ nodes: unrelated, language: 'en', lineage: { edges: many } })
  assert.match(html, /f7\.csv\n… \+4<\/title>/)
})

test('file links stay hidden until a record is hovered, unless all of them are switched on', () => {
  const edges = [{ artifact: 'a.csv', from: 'p', to: 'q' }]
  const quiet = renderResearchGraph({ nodes: unrelated, language: 'en', lineage: { edges } })
  assert.match(quiet, /data-artifacts="focus"/)
  assert.match(quiet, /class="research-graph-toggle" data-action="graph-artifacts" aria-pressed="false">All file links</)
  const all = renderResearchGraph({ nodes: unrelated, language: 'en', lineage: { edges }, showArtifacts: true })
  assert.match(all, /data-artifacts="all"/)
  assert.match(all, /aria-pressed="true"/)
  assert.doesNotMatch(renderResearchGraph({ nodes: unrelated, language: 'en' }), /graph-artifacts/, 'No toggle when the project has no file links')
})

test('hovering or focusing a record lights up only its own file links', () => {
  const handlers = new Map()
  const paths = [['p', 'q'], ['q', 'z'], ['x', 'y']].map(([from, to]) => { const classes = new Set(); return { getAttribute: name => name === 'data-artifact-from' ? from : to, classList: { toggle: (name, on) => { on ? classes.add(name) : classes.delete(name) } }, classes } })
  const container = { addEventListener: (type, handler) => handlers.set(type, handler), querySelectorAll: () => paths, ownerDocument: { addEventListener() {}, defaultView: null } }
  bindResearchGraphPan(container)
  const card = id => ({ target: { closest: () => ({ getAttribute: () => id }) } })
  handlers.get('mouseover')(card('q'))
  assert.deepEqual(paths.map(path => path.classes.has('is-focus')), [true, true, false])
  handlers.get('mouseover')(card('x'))
  assert.deepEqual(paths.map(path => path.classes.has('is-focus')), [false, false, true], 'Moving to another record switches the highlight')
  handlers.get('mouseleave')({ target: {} })
  assert.deepEqual(paths.map(path => path.classes.has('is-focus')), [false, false, false])
  handlers.get('focusin')(card('p')); assert.equal(paths[0].classes.has('is-focus'), true, 'Keyboard focus does the same')
  handlers.get('focusout')({ target: {} }); assert.equal(paths[0].classes.has('is-focus'), false)
})
