import * as researchModeUI from '../src/autoqsar/ui/research-mode.js'
import * as sourceEvents from '../src/autoqsar/ui/source-events.js'
import * as researchGraph from '../src/autoqsar/ui/research-graph.js'
import * as performanceUI from '../src/autoqsar/ui/performance.js'
import * as agentsUI from '../src/autoqsar/ui/agents.js'
import * as nodeViewUI from '../src/autoqsar/ui/node-view.js'
import * as markdownUI from '../src/autoqsar/ui/markdown-lite.js'
import * as accountUI from '../src/autoqsar/ui/account-connections.js'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { translate } from '../src/autoqsar/ui/i18n.js'

// Execute the shipped UI and its real event handlers. Only its DOM and HTTP
// boundary are replaced, so request-order regressions cannot hide behind a
// separately implemented copy of load().
const appSource = readFileSync(new URL('../src/autoqsar/ui/app.js', import.meta.url), 'utf8')
  .replace(/^import .* from '\.\/(?:i18n|performance|agents|node-view|markdown-lite|research-graph|source-events|research-mode|account-connections)\.js'\r?\n/gm, '')

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

function stateFor(project) {
  const projects = [{ id: 'A', name: 'Project A', workspace: 'C:/Research/ProjectA' }, { id: 'B', name: 'Project B', workspace: 'C:/Research/ProjectB' }]
  return {
    locale: 'en',
    projects, project: projects.find(item => item.id === project),
    chapters: [],
    nodes: project ? [{
      id: `node-${project}`, project_id: project, title: `Only in ${project}`,
      body: `Evidence belonging to project ${project}`, kind: 'finding',
      review_state: 'unreviewed', revision: 1, updated_at: '2026-10-01T00:00:00Z',
    }] : [],
    decisions: [], events: [], recorder: { settings: {}, status: {} },
  }
}

function performancePoint(project, suffix = '', overrides = {}) {
  return {
    id: `point-${project}${suffix}`, project_id: project, node_id: `node-${project}`, node_revision: 1,
    label: `Measured result ${project}${suffix}`, endpoint: `Endpoint ${project}`, evaluation: `Fixed split ${project}${suffix}`,
    metric: 'RMSE', value: 0.5, direction: 'minimize', unit: '', iteration: 1,
    source: { valid: true, node_snapshot: { title: `Only in ${project}` }, source_event_ids: [] },
    provenance: { source: 'desktop-user' }, ...overrides,
  }
}

const flush = () => new Promise(resolve => setImmediate(resolve))

async function launchUI({ points = { A: [], B: [] } } = {}) {
  const elements = new Map()
  const listeners = new Map()
  const windowListeners = new Map(), messages = []
  let bridgeRevision = 0
  const stateResponses = { A: [], B: [] }
  const nodeResponses = new Map()
  const reviewResponse = deferred()
  const performanceResponses = { A: [], B: [] }
  const heldPerformance = new Set()
  const performanceSaveResponse = deferred()
  let allowStateRefreshes = false
  const requests = []
  const mutations = []
  const contentWrites = []
  const selectedMetrics = new Set()
  const storage = new Map([['autoqsar.project', 'A'], ['autoqsar.language', 'en']])
  const element = selector => {
    if (selector === 'form[data-dirty]') return null
    if (!elements.has(selector)) {
      const attributes = new Map(), callbacks = new Map()
      elements.set(selector, {
        id: selector.startsWith('#') ? selector.slice(1) : '',
        value: '', hidden: false, open: false, disabled: false, textContent: '', dataset: {},
        get innerHTML() { return this.html ?? '' },
        set innerHTML(value) {
          this.html = value
          if (selector === '#content') contentWrites.push(value)
        },
        setAttribute(name, value) { attributes.set(name, value) },
        getAttribute(name) { return attributes.get(name) ?? null },
        set src(value) { attributes.set('src', value) }, get src() { return attributes.get('src') },
        contentWindow: { postMessage(data, origin) { messages.push({ data, origin }) } },
        addEventListener: (name, callback) => callbacks.set(name, callback),
        removeEventListener: (name, callback) => { if (callbacks.get(name) === callback) callbacks.delete(name) },
        classList: { toggle() {} },
        querySelectorAll() { return [] },
        querySelector() { return null },
        showModal() { this.open = true },
        close() { this.open = false },
        closest() { return null },
        matches() { return false },
        focus() {},
        scrollIntoView() {},
      })
    }
    return elements.get(selector)
  }
  const context = vm.createContext({
    ...researchModeUI, ...performanceUI, ...agentsUI, ...nodeViewUI, ...markdownUI, ...researchGraph, ...sourceEvents, ...accountUI, translate, Intl, Date, URL,
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    document: {
      querySelector: element, querySelectorAll: selector => selector === '[data-performance-metric]:checked' ? [...selectedMetrics].map(value => ({ value })) : [], documentElement: {}, hidden: false,
      activeElement: element('#focus'),
      contains: node => node.isConnected !== false,
      addEventListener: (name, callback) => listeners.set(name, callback),
    },
    location: { hash: '#records', origin: 'http://localhost' },
    window: { addEventListener(name, handler) { windowListeners.set(name, handler) } },
    FormData: class {
      constructor(form) { this.fields = form.fields }
      get(name) { return this.fields.get(name) ?? null }
      has(name) { return this.fields.has(name) }
      getAll(name) { return this.fields.has(name) ? [this.fields.get(name)] : [] }
    },
    setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1,
    fetch: async (url, options) => {
      requests.push(url)
      const parsed = new URL(url, 'http://localhost')
      let payload
      if (parsed.pathname === '/autoqsar/api/nodes/review') {
        mutations.push(JSON.parse(options.body))
        payload = await reviewResponse.promise
      } else if (parsed.pathname === '/autoqsar/api/state') {
        const id = parsed.searchParams.get('projectId')
        assert.ok(id === null || Object.hasOwn(stateResponses, id), `Unexpected project request: ${url}`)
        if (id === null || allowStateRefreshes) payload = stateFor(id)
        else {
          const response = deferred()
          stateResponses[id].push(response)
          payload = await response.promise
        }
      } else if (parsed.pathname === '/autoqsar/api/node') {
        const key = `${parsed.searchParams.get('id')}:${parsed.searchParams.get('revision') ?? 'current'}`
        if (!nodeResponses.has(key)) nodeResponses.set(key, deferred())
        payload = await nodeResponses.get(key).promise
      } else if (parsed.pathname === '/autoqsar/api/accounts') payload = { codex: { configured: false, enabled: false, state: 'idle' }, claude: { installed: false, enabled: false, authState: 'unknown', executable: '', model: 'sonnet', timeoutSeconds: 180 } }
      else if (parsed.pathname === '/autoqsar/api/knowledge') payload = { items: [] }
      else if (parsed.pathname === '/autoqsar/api/performance' && options.body !== undefined) {
        mutations.push(JSON.parse(options.body))
        payload = await performanceSaveResponse.promise
      } else if (parsed.pathname === '/autoqsar/api/performance') {
        const id = parsed.searchParams.get('projectId')
        if (heldPerformance.has(id)) {
          const response = deferred()
          performanceResponses[id].push(response)
          payload = await response.promise
        } else payload = { points: points[id] ?? [] }
      }
      else if (parsed.pathname === '/autoqsar/api/extensions') payload = { mcpServers: [], skills: [], plugins: [] }
      else if (parsed.pathname === '/autoqsar/api/projects') {
        const workspace = JSON.parse(options.body).workspace
        const result = stateFor(null).projects.find(item => item.workspace === workspace)
        assert.ok(result, `Unexpected canonical workspace request: ${workspace}`)
        payload = { result }
      }
      else if (parsed.pathname === '/autoqsar/api/locale') payload = { result: {} }
      else assert.fail(`Unexpected request: ${url}`)
      return { ok: true, status: 200, json: async () => payload }
    },
  })
  const initial = vm.runInContext(`(async () => {\n${appSource}\n})()`, context, { filename: 'autoqsar/ui/app.js' })
  const bridgeMessage = data => windowListeners.get('message')({ origin: 'http://localhost', source: element('#harness-frame').contentWindow, data: { channel: 'autoqsar.project.v1', bridgeId: 'race-bridge', ...data } })
  const nativeProject = (project, requestId) => bridgeMessage({ type: 'state', revision: ++bridgeRevision, workspace: project ? stateFor(project).project.workspace : null, sessionId: project ? `session-${project}` : null, ...(requestId ? { requestId } : {}) })
  await initial
  bridgeMessage({ type: 'ready' })
  const ready = nativeProject('A')
  await flush()
  return {
    ready, requests, mutations, contentWrites, messages,
    content: () => element('#content').innerHTML,
    notice: () => element('#notice').textContent,
    dialog: () => ({ open: element('#detail-dialog').open, title: element('#dialog-title').textContent, html: element('#dialog-body').innerHTML }),
    resolve: project => {
      assert.ok(stateResponses[project].length, `Expected an in-flight state request for ${project}`)
      stateResponses[project].shift().resolve(stateFor(project))
    },
    resolveNode: (id, node, { revision, sources = [], revisions = [] } = {}) => {
      const key = `${id}:${revision ?? 'current'}`
      assert.ok(nodeResponses.has(key), `Expected an in-flight node request for ${key}`)
      nodeResponses.get(key).resolve({ node, revisions, sources })
      nodeResponses.delete(key)
    },
    holdPerformance: project => heldPerformance.add(project),
    resolvePerformance: (project, values = points[project] ?? []) => {
      assert.ok(performanceResponses[project].length, `Expected an in-flight performance request for ${project}`)
      performanceResponses[project].shift().resolve({ points: values })
    },
    resolvePerformanceSave: point => performanceSaveResponse.resolve({ result: point }),
    resolveReview: () => reviewResponse.resolve({ result: { ...stateFor('A').nodes[0], revision: 2 } }),
    allowStateRefreshes: () => { allowStateRefreshes = true },
    reviewForm: () => {
      const submit = { disabled: false, textContent: 'Save' }
      const error = { textContent: '', focus() {} }
      return {
        dataset: { form: 'node', mode: 'edit', project: 'A' }, isConnected: true,
        fields: new Map([['title', 'Corrected A'], ['body', 'Human correction for A'], ['kind', 'finding']]),
        closest(selector) { return selector === 'dialog' ? element('#detail-dialog') : this },
        querySelector(selector) { return selector === '[type="submit"]' ? submit : error },
        querySelectorAll() { return [] },
        error: () => error.textContent,
      }
    },
    form(kind, fields = {}, dataset = {}) {
      const submit = { disabled: false, textContent: 'Save' }
      const error = { textContent: '', focus() {} }
      return {
        dataset: { form: kind, project: storage.get('autoqsar.project'), ...dataset }, isConnected: true,
        fields: new Map(Object.entries(fields)),
        closest(selector) { return selector === 'dialog' ? element('#detail-dialog') : this },
        querySelector(selector) { return selector === '[type="submit"]' ? submit : error },
        querySelectorAll() { return [] }, error: () => error.textContent,
      }
    },
    submit: form => listeners.get('submit')({ target: form, preventDefault() {} }),
    action: (action, id) => {
      const target = { disabled: false, dataset: { action, id }, closest() { return this } }
      return listeners.get('click')({ target })
    },
    select: project => {
      const target = element('#project-select')
      target.value = project
      const pending = listeners.get('change')({ target })
      const request = messages.findLast(item => item.data.channel === 'autoqsar.project.v1' && item.data.type === 'select').data
      void nativeProject(project, request.requestId)
      return pending
    },
    acknowledgeSelection: project => {
      const request = messages.findLast(item => item.data.channel === 'autoqsar.project.v1' && item.data.type === 'select').data
      return nativeProject(project, request.requestId)
    },
    change: (id, value) => listeners.get('change')({ target: { id, value, closest: () => null } }),
    metricSelection(names) { return listeners.get('change')({ target: { name: 'performance_metric_view', value: names[0] || '', closest: () => null } }) },
    key: (key, id) => {
      let prevented = false
      const target = { dataset: { action: 'performance-node', id }, closest: selector => selector === '.performance-point[data-action="performance-node"]' ? target : null }
      listeners.get('keydown')({ key, target, preventDefault() { prevented = true } })
      return prevented
    },
  }
}

test('a pending record detail cannot reopen project A after switching to B', async () => {
  const ui = await launchUI()
  ui.resolve('A')
  await ui.ready
  const opening = ui.action('node-open', 'node-A')
  assert.ok(ui.requests.includes('/autoqsar/api/node?projectId=A&id=node-A'))

  const switched = ui.select('B')
  await flush()
  ui.resolve('B')
  await switched
  ui.resolveNode('node-A', stateFor('A').nodes[0])
  await opening

  assert.match(ui.content(), /Only in B/)
  assert.equal(ui.dialog().open, false, 'An obsolete detail must not open a dialog in another project')
  assert.doesNotMatch(ui.dialog().title, /Only in A/)
})

test('a delayed A review preserves its target and cannot replace a newer B dialog', async () => {
  const ui = await launchUI()
  ui.resolve('A')
  await ui.ready
  const opening = ui.action('node-open', 'node-A')
  ui.resolveNode('node-A', stateFor('A').nodes[0])
  await opening
  await ui.action('node-edit')
  const form = ui.reviewForm()
  const saving = ui.submit(form)
  assert.equal(ui.mutations.length, 1)
  assert.equal(ui.mutations[0].projectId, 'A')
  assert.equal(ui.mutations[0].id, 'node-A')
  assert.equal(ui.mutations[0].expect_revision, 1)

  await ui.action('close-dialog')
  form.isConnected = false
  const switched = ui.select('B')
  await flush()
  ui.resolve('B')
  await switched
  await ui.action('project-new')
  const newerDialog = ui.dialog()
  ui.allowStateRefreshes()
  ui.resolveReview()
  await saving

  assert.equal(form.error(), '', 'A completed save must not dereference a cleared activeNode')
  assert.deepEqual(ui.dialog(), newerDialog, 'The old save must not close or replace a newer dialog')
  assert.ok(!ui.requests.includes('/autoqsar/api/node?projectId=B&id=node-A'), 'An A record must never be reopened with B as its project')
})

for (const responseOrder of [['A', 'B'], ['B', 'A']]) {
  test(`project switch requests B and rejects stale A when responses arrive ${responseOrder.join(' then ')}`, async () => {
    const ui = await launchUI()
    assert.deepEqual(ui.requests.filter(url => url.startsWith('/autoqsar/api/state?projectId=')), ['/autoqsar/api/state?projectId=A'])
    ui.resolve('A')
    await ui.ready
    assert.match(ui.content(), /Only in A/)
    // Both projects are now in the real selector. Hold an explicit A refresh
    // while the user switches to B, as can also happen during a poll.
    const refreshed = ui.action('refresh')
    const writesBeforeSwitch = ui.contentWrites.length
    const switched = ui.select('B')
    await flush()

    // A is deliberately still in flight: the new selection must not be dropped
    // by a shared "loading" flag.
    assert.ok(ui.requests.includes('/autoqsar/api/state?projectId=B'), 'Selecting B must issue its own state request while A is loading')

    for (const project of responseOrder) {
      ui.resolve(project)
      await (project === 'A' ? refreshed : switched)
      assert.ok(ui.contentWrites.slice(writesBeforeSwitch).every(html => !html.includes('Only in A')), 'An obsolete A response must never be rendered after selecting B')
      if (project === 'B') assert.match(ui.content(), /Only in B/)
    }

    assert.match(ui.content(), /Only in B/)
    assert.doesNotMatch(ui.content(), /Only in A/)
    assert.equal(ui.notice(), '', 'Successful project changes should not surface a UI error')
  })
}

test('a late performance response for A cannot overwrite B after its state and curve are loaded', async () => {
  const ui = await launchUI({ points: { A: [performancePoint('A')], B: [performancePoint('B')] } })
  ui.resolve('A')
  await ui.ready
  assert.match(ui.content(), /Measured result A/)
  ui.holdPerformance('A')
  const refresh = ui.action('refresh')
  ui.resolve('A')
  await flush()
  const afterSwitch = ui.contentWrites.length
  const switching = ui.select('B')
  await flush()
  ui.resolve('B')
  await switching
  assert.match(ui.content(), /Measured result B/)
  ui.resolvePerformance('A', [performancePoint('A', '-late')])
  await refresh
  assert.ok(ui.contentWrites.slice(afterSwitch).every(html => !html.includes('Measured result A')))
  assert.match(ui.content(), /Measured result B/)
  assert.doesNotMatch(ui.content(), /Measured result A|Only in A/)
})

test('curve clicks and Enter or Space open the exact historical revision and only its own evidence', async () => {
  for (const gesture of ['click', 'Enter', ' ']) {
    const ui = await launchUI({ points: { A: [performancePoint('A')], B: [] } })
    ui.resolve('A')
    await ui.ready
    const requestsBeforeTab = ui.requests.length
    assert.equal(ui.key('Tab', 'point-A'), false)
    assert.equal(ui.requests.length, requestsBeforeTab)
    const opening = gesture === 'click' ? ui.action('performance-node', 'point-A') : ui.key(gesture, 'point-A')
    if (gesture !== 'click') assert.equal(opening, true, 'Only activation keys should prevent their default behavior')
    assert.equal(ui.requests.at(-1), '/autoqsar/api/node?projectId=A&id=node-A&revision=1')
    const oldNode = { ...stateFor('A').nodes[0], title: 'Frozen node version one', source_event_ids: ['event-v1'] }
    const currentNode = { ...oldNode, revision: 2, title: 'Current node version two', source_event_ids: ['event-v2'] }
    const sources = [{ id: 'event-v1', summary: 'Original assay evidence' }, { id: 'event-v2', summary: 'Later replacement evidence' }]
    ui.resolveNode('node-A', oldNode, { revision: 1, sources, revisions: [oldNode, currentNode] })
    if (gesture === 'click') await opening
    else await flush()
    assert.equal(ui.dialog().title, oldNode.title)
    assert.match(ui.dialog().html, /Research record at that time/)
    const mainEvidence = html => html.split(`<h3>${translate('en', 'revisionHistory')}</h3>`)[0]
    assert.match(mainEvidence(ui.dialog().html), /Original assay evidence/)
    assert.match(ui.dialog().html, /data-action="node-current"/)
    assert.doesNotMatch(mainEvidence(ui.dialog().html), /Later replacement evidence/)
    assert.doesNotMatch(ui.dialog().html, /data-action="(?:node-edit|node-confirm|node-to-knowledge|performance-from-node)"/)
    const revisionHistory = ui.dialog().html.split(`<h3>${translate('en', 'revisionHistory')}</h3>`)[1]
    const secondRevision = revisionHistory.split('<summary>v2')[1].split('<summary>v1')[0]
    const firstRevision = revisionHistory.split('<summary>v1')[1]
    assert.match(secondRevision, /Later replacement evidence/)
    assert.doesNotMatch(secondRevision, /Original assay evidence/)
    assert.match(firstRevision, /Original assay evidence/)
    assert.doesNotMatch(firstRevision, /Later replacement evidence/)
    const frozen = ui.dialog()
    await ui.action('node-edit')
    await ui.action('node-confirm')
    assert.deepEqual(ui.dialog(), frozen)
    const current = ui.action('node-current', 'node-A')
    assert.equal(ui.requests.at(-1), '/autoqsar/api/node?projectId=A&id=node-A')
    ui.resolveNode('node-A', currentNode, { sources, revisions: [oldNode, currentNode] })
    await current
    assert.equal(ui.dialog().title, currentNode.title)
    assert.match(ui.dialog().html, /data-action="node-edit"/)
    assert.match(mainEvidence(ui.dialog().html), /Later replacement evidence/)
    assert.doesNotMatch(mainEvidence(ui.dialog().html), /Original assay evidence|Research record at that time/)
  }
})

test('a performance save keeps its old project and node revision without changing the new project selection or dialog', async () => {
  const a = performancePoint('A')
  const b = performancePoint('B')
  const bOther = performancePoint('B', '-other', { metric: 'Alternative objective' })
  const ui = await launchUI({ points: { A: [a], B: [b, bOther] } })
  ui.resolve('A')
  await ui.ready
  await ui.action('performance-new')
  assert.match(ui.dialog().html, /value="\[&quot;node-A&quot;,1\]"/)
  const form = ui.form('performance', { node_ref: JSON.stringify(['node-A', 1]), model: 'Saved A model', endpoint: a.endpoint, evaluation: a.evaluation, metric: 'RMSE', value: '0', direction: 'minimize', unit: '' })
  const saving = ui.submit(form)
  assert.deepEqual(ui.mutations[0], { projectId: 'A', node_id: 'node-A', node_revision: 1, label: 'Saved A model', metric: 'RMSE', value: 0, direction: 'minimize', endpoint: a.endpoint, evaluation: a.evaluation, unit: '', expect_config_revision: 0 })
  await ui.action('close-dialog')
  form.isConnected = false
  const switching = ui.select('B')
  await flush()
  ui.resolve('B')
  await switching
  await ui.metricSelection([bOther.metric])
  await ui.action('project-new')
  const newDialog = ui.dialog()
  ui.allowStateRefreshes()
  ui.resolvePerformanceSave({ ...a, value: 0, label: 'Saved A model' })
  await saving
  const selected = [...ui.content().matchAll(/<option value="([^"]+)" selected/g)].map(match => match[1])
  assert.deepEqual(selected, [bOther.metric], 'An old save cannot alter B’s selected metrics')
  assert.doesNotMatch(ui.content(), /aria-label="RMSE: Experiment/)
  assert.deepEqual(ui.dialog(), newDialog, 'An old save cannot close or replace B’s newer dialog')
  assert.match(ui.content(), /Measured result B/)
  assert.doesNotMatch(ui.content(), /Saved A model|Measured result A/)
  assert.equal(form.error(), '')
})

test('connecting another folder clears old records and curve values before a language render while loading', async () => {
  const ui = await launchUI({ points: { A: [performancePoint('A')], B: [performancePoint('B')] } })
  ui.resolve('A')
  await ui.ready
  assert.match(ui.content(), /Measured result A/)
  await ui.action('project-new')
  const form = ui.form('project', { workspace: 'C:/Research/ProjectB' })
  const connecting = ui.submit(form)
  const acknowledgement = ui.acknowledgeSelection('B')
  await flush()
  assert.ok(ui.requests.includes('/autoqsar/api/state?projectId=B'))
  await ui.change('language-select', 'zh')
  assert.doesNotMatch(ui.content(), /Measured result A|Only in A/)
  assert.doesNotMatch(ui.content(), /data-action="performance-node"/)
  ui.resolve('B')
  await connecting
  await acknowledgement
  assert.match(ui.content(), /Measured result B/)
  assert.equal(form.error(), '')
})
