import * as researchModeUI from '../src/autoqsar/ui/research-mode.js'
import * as sourceEvents from '../src/autoqsar/ui/source-events.js'
import * as researchGraph from '../src/autoqsar/ui/research-graph.js'
import * as performanceUI from '../src/autoqsar/ui/performance.js'
import * as agentsUI from '../src/autoqsar/ui/agents.js'
import * as nodeViewUI from '../src/autoqsar/ui/node-view.js'
import * as markdownUI from '../src/autoqsar/ui/markdown-lite.js'
import * as accountUI from '../src/autoqsar/ui/account-connections.js'
import { buildAgentActivity } from '../src/autoqsar/agent-activity.js'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { translate, strings } from '../src/autoqsar/ui/i18n.js'

const source = readFileSync(new URL('../src/autoqsar/ui/app.js', import.meta.url), 'utf8').replace(/^import .* from '\.\/(?:i18n|performance|agents|node-view|markdown-lite|research-graph|source-events|research-mode|account-connections)\.js'\r?\n/gm, '')
const html = readFileSync(new URL('../src/autoqsar/ui/index.html', import.meta.url), 'utf8')

async function launch(hash = '', language = 'en', { knowledgeItems = [], initialWorkspace = null, handshake = true, savedProject = 'stale-project', projectOverrides = {}, performancePoints = {}, eventFixtures = [], nodeFixtures = null, lineage = null, extensionsFixture = null, literatureFixture = null, preferencesFixture = null, traceFixture = null, recorderFixture = null } = {}) {
  const elements = new Map(), handlers = new Map(), windowHandlers = new Map(), calls = [], messages = []
  const storage = new Map([['autoqsar.language', language], ['autoqsar.project', savedProject]])
  if (language === null) storage.delete('autoqsar.language')
  const projects = [{ id: 'A', name: 'Project A', workspace: 'C:/Research/ProjectA', metrics: [], config_revision: 0 }, { id: 'B', name: 'Project B', workspace: 'C:/Research/ProjectB', metrics: [], config_revision: 0 }].map(project => ({ ...project, ...projectOverrides[project.id] }))
  const normalize = path => path.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
  const mappingWaits = new Map(), heldMappings = new Set(), mappingResults = new Map(), stateFailures = new Map(), heldStates = new Set(), stateWaits = new Map(), timers = new Map()
  let timerId = 0
  let srcWrites = 0
  const responses = new Map(), selectedMetrics = new Set()
  const element = selector => {
    if (['form[data-dirty]', '.research-graph-viewport.is-panning'].includes(selector)) return null
    if (!elements.has(selector)) {
      const attrs = new Map(), callbacks = new Map()
      elements.set(selector, {
        id: selector.slice(1), innerHTML: '', textContent: '', dataset: {}, hidden: false, open: false, disabled: false, value: '',
        classList: { toggle() {} }, querySelectorAll: () => [], querySelector: () => null, closest: () => null, matches: () => false,
        setAttribute: (key, value) => attrs.set(key, value), getAttribute: key => attrs.get(key) ?? null,
        set src(value) { attrs.set('src', value); srcWrites++ }, get src() { return attrs.get('src') },
        addEventListener: (key, value) => callbacks.set(key, value), removeEventListener: (key, value) => { if (callbacks.get(key) === value) callbacks.delete(key) }, callbacks,
        contentWindow: { postMessage: (data, origin) => messages.push({ data, origin }) },
        showModal() { this.open = true }, close() { this.open = false }, focus() { this.focused = true }, setSelectionRange() {}, scrollIntoView() { this.scrolledIntoView = true },
      })
    }
    return elements.get(selector)
  }
  const state = { locale: language, projects, chapters: [], nodes: [], decisions: [], events: eventFixtures, recorder: recorderFixture ?? { settings: {}, status: {}, readiness: { required: true, configured: true, state: 'ready' } }, ...(preferencesFixture ? { preferences: preferencesFixture } : {}), ...(traceFixture ? { trace: traceFixture } : {}) }
  const node = { id: 'node-A', title: 'Observed pattern', body: 'A recorded observation', revision: 3, kind: 'finding', source_event_ids: [], review_state: 'confirmed', updated_at: '2026-10-01T00:00:00Z' }
  const catalog = { items: [
    { id: 'builtin', title: '中文知识', title_en: 'Built-in lesson', summary: '中文摘要', summary_en: 'Context', tags: [], origin: 'builtin', modified: false, readOnly: false, archived: false, revision: 0, recipe: { path: 'recipes/example.mjs', purpose: '中文用途', purpose_en: 'Retain its purpose', steps: ['原有步骤'], steps_en: ['Existing step'] }, sources: [{ notePath: 'memory/example.md', sha256: 'test-hash', lineStart: 1, lineEnd: 3, evidenceLevel: 'archive-note' }] },
    { id: 'modified', title: 'Edited builtin', summary: 'Edited content', origin: 'builtin', modified: true, readOnly: false, archived: false, revision: 1, sources: [{ notePath: 'legacy/private-observation.md', sha256: 'legacy-source-hash' }] },
    { id: 'cleared-en', title: '中文标题', title_en: 'English title', summary: '中文摘要', summary_en: 'English summary', whenToUse: ['中文范围'], whenToUse_en: [], limitations: ['中文限制'], limitations_en: [], recipe: { purpose: '中文用途', purpose_en: '', steps: ['中文步骤'], steps_en: [] }, origin: 'builtin', modified: true, readOnly: false, archived: false, revision: 1 },
    { id: 'archived', title: 'Archived lesson', summary: 'Old context', tags: [], origin: 'user', readOnly: false, archived: true },
    ...knowledgeItems,
  ] }
  const location = { hash, origin: 'http://localhost:4321' }
  const context = vm.createContext({
    ...researchModeUI, ...performanceUI, ...agentsUI, ...nodeViewUI, ...markdownUI, ...researchGraph, ...sourceEvents, ...accountUI, translate, URL, Intl, Date, location,
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    history: { replaceState: (state, unused, hash) => { location.hash = hash } },
    document: { querySelector: element, querySelectorAll: selector => selector === '[data-performance-metric]:checked' ? [...selectedMetrics].map(value => ({ value })) : [], documentElement: {}, activeElement: null, hidden: false, addEventListener: (key, handler) => handlers.set(key, handler) },
    window: { addEventListener: (key, handler) => windowHandlers.set(key, handler) },
    FormData: class {
      constructor(form) {
        this.fields = form.fields
        if (form.controls) {
          this.fields = {}
          for (const control of form.controls.filter(control => !control.disabled)) (this.fields[control.name] ??= []).push(control.value)
        }
      }
      get(key) { const value = this.fields[key]; return Array.isArray(value) ? value[0] : value ?? null }
      getAll(key) { const value = this.fields[key]; return value === undefined ? [] : Array.isArray(value) ? value : [value] }
      has(key) { return this.fields[key] !== undefined }
    },
    setTimeout(fn, delay) { const id = ++timerId; timers.set(id, { fn, delay }); return id }, clearTimeout(id) { timers.delete(id) }, setInterval: () => 1,
    fetch: async (path, options) => {
      calls.push({ path, body: options.body ? JSON.parse(options.body) : undefined })
      const url = new URL(path, location.origin)
      let value
      if (responses.has(url.pathname)) {
        const response = responses.get(url.pathname)
        value = typeof response === 'function' ? await response(JSON.parse(options.body || '{}')) : response
        if (value.error) return { ok: false, status: value.status ?? 409, json: async () => value }
      } else if (url.pathname.endsWith('/accounts')) {
        value = { codex: { configured: false, enabled: false, state: 'idle' }, claude: { installed: false, enabled: false, authState: 'unknown', executable: '', model: 'sonnet', timeoutSeconds: 180 } }
      } else if (url.pathname.endsWith('/model-readiness')) {
        value = { state: 'configured', verification: 'not-tested' }
      } else if (url.pathname.endsWith('/recorder/readiness')) {
        value = state.recorder.readiness
      } else if (url.pathname.endsWith('/preferences')) {
        state.preferences = JSON.parse(options.body); value = { result: state.preferences }
      } else if (url.pathname.endsWith('/project/create')) {
        const body = JSON.parse(options.body)
        const result = { id: 'C', name: body.name, workspace: body.workspace || 'C:/AppHome/autoqsar/workspaces/project-created', metrics: body.metrics, research: body.research, config_revision: 1 }
        projects.push(result); value = { result }
      } else if (url.pathname.endsWith('/project/settings')) {
        const body = JSON.parse(options.body), item = projects.find(project => project.id === body.projectId)
        Object.assign(item, { name: body.name, metrics: body.metrics, research: body.research, config_revision: body.expect_revision + 1 }); value = { result: item }
      } else if (url.pathname.endsWith('/state')) {
        const project = projects.find(item => item.id === url.searchParams.get('projectId'))
        if (project && stateFailures.has(project.id)) return { ok: false, status: 500, json: async () => typeof stateFailures.get(project.id) === 'object' ? stateFailures.get(project.id) : ({ error: stateFailures.get(project.id) }) }
        if (project && heldStates.has(project.id)) await new Promise(resolve => stateWaits.set(project.id, resolve))
        value = { ...state, project, ...(project?.loop_status ? { loop_status: project.loop_status } : {}), nodes: project ? (nodeFixtures ?? [{ ...node, id: `node-${project.id}`, project_id: project.id }]) : [], ...(lineage ? { lineage } : {}), ...(literatureFixture ? { literature: literatureFixture } : {}) }
      }
      else if (url.pathname.endsWith('/projects')) {
        const workspace = JSON.parse(options.body).workspace
        const result = projects.find(item => normalize(item.workspace) === normalize(workspace))
        if (heldMappings.has(normalize(workspace))) {
          value = await new Promise(resolve => {
            const queue = mappingWaits.get(normalize(workspace)) ?? []
            queue.push(resolve); mappingWaits.set(normalize(workspace), queue)
          })
        } else value = mappingResults.get(normalize(workspace)) ?? (result ? { result } : { error: 'Folder does not exist', code: 'ENOENT' })
        if (value.error) return { ok: false, status: 400, json: async () => value }
      }
      else if (url.pathname.endsWith('/knowledge')) value = catalog
      else if (url.pathname.endsWith('/knowledge/item')) {
        const item = catalog.items.find(item => item.id === url.searchParams.get('id'))
        value = { item, revisions: item.modified ? [{ ...item, revision: 0, summary: 'Original summary' }, item] : [] }
      }
      else if (url.pathname.endsWith('/extensions')) value = extensionsFixture ?? { mcpServers: [], skills: [], plugins: [] }
      else if (url.pathname.endsWith('/node')) value = { node, sources: [], revisions: [] }
      else if (url.pathname.endsWith('/performance')) value = { points: performancePoints[url.searchParams.get('projectId')] ?? [] }
      else value = { result: {} }
      return { ok: true, status: 200, json: async () => value }
    },
  })
  await vm.runInContext(`(async () => {\n${source}\n})()`, context)
  const projectMessage = (data, overrides = {}) => windowHandlers.get('message')({ origin: location.origin, source: element('#harness-frame').contentWindow, data: { channel: 'autoqsar.project.v1', bridgeId: 'fixture-bridge', ...data }, ...overrides })
  if (handshake) {
    projectMessage({ type: 'ready' })
    await projectMessage({ type: 'state', revision: 1, workspace: initialWorkspace, sessionId: initialWorkspace ? 'session-A' : null })
  }
  const form = (kind, fields = {}, dataset = {}) => {
    const submit = { disabled: false, textContent: 'Save' }, error = { textContent: '', focus() {} }
    const controls = Object.entries(fields).flatMap(([name, value]) => (Array.isArray(value) ? value : [value]).map(value => ({ name, value, disabled: false })))
    const item = {
      dataset: { form: kind, ...dataset }, fields, controls, submit, error, isConnected: true,
      closest: selector => selector === 'dialog' ? element('#detail-dialog') : item,
      querySelector: selector => selector === '[type="submit"]' ? submit : error,
      querySelectorAll: selector => selector.startsWith('input,select') ? controls : [],
    }
    return item
  }
  return {
    element, calls, messages, storage, location, srcWrites: () => srcWrites, form,
    patchProject(id, patch) { Object.assign(projects.find(item => item.id === id), patch) },
    submitForm: form => handlers.get('submit')({ target: form, preventDefault() {} }),
    respond(path, response) { responses.set(`/autoqsar/api/${path}`, response) },
    metricSelection(names) { return handlers.get('change')({ target: { name: 'performance_metric_view', value: names[0] || '', closest: () => null } }) },
    route(hash) { location.hash = hash; windowHandlers.get('hashchange')() },
    message(data, overrides = {}) { return windowHandlers.get('message')({ origin: location.origin, source: element('#harness-frame').contentWindow, data: { channel: 'autoqsar.settings.v1', ...data }, ...overrides }) },
    projectMessage,
    mappingResult(workspace, value) { mappingResults.set(normalize(workspace), value) },
    holdState(project) { heldStates.add(project) },
    resolveState(project) { assert.ok(stateWaits.has(project)); heldStates.delete(project); stateWaits.get(project)() },
    pendingTimers(delay) { return [...timers.values()].filter(timer => timer.delay === delay).length },
    fireTimers(delay) { for (const [id, timer] of [...timers]) if (timer.delay === delay) { timers.delete(id); timer.fn() } },
    failState(project, message = 'Research records could not be loaded.') { stateFailures.set(project, message) },
    recoverState(project) { stateFailures.delete(project) },
    holdMapping(workspace) { heldMappings.add(normalize(workspace)) },
    resolveMapping(workspace, payload = { result: projects.find(item => normalize(item.workspace) === normalize(workspace)) }) {
      const queue = mappingWaits.get(normalize(workspace))
      assert.ok(queue?.length, 'Expected an in-flight project mapping')
      queue.shift()(payload)
    },
    frameLoad() { return element('#harness-frame').callbacks.get('load')() },
    action(action, id, dataset = {}) { const target = { disabled: false, dataset: { action, id, ...dataset }, closest: selector => selector === '[data-action]' ? target : null }; return handlers.get('click')({ target }) },
    input(id, value) { return handlers.get('input')({ target: { id, value, selectionStart: value.length, closest: () => null } }) },
    change(id, value, name) { return handlers.get('change')({ target: { id, value, name, closest: () => null } }) },
    changeForm(form, name, value) { return handlers.get('change')({ target: { name, value, closest: () => form } }) },
    async submit(kind, fields, dataset = {}) {
      const submit = { disabled: false, textContent: 'Save' }, error = { textContent: '', focus() {} }
      const form = { dataset: { form: kind, ...dataset }, fields, isConnected: true, closest: selector => selector === 'dialog' ? element('#detail-dialog') : form, querySelector: selector => selector === '[type="submit"]' ? submit : error, querySelectorAll: () => [] }
      await handlers.get('submit')({ target: form, preventDefault() {} })
      assert.equal(error.textContent, '')
    },
  }
}

test('first-run experience selection saves preferences without starting a loop or sending a chat request', async () => {
  const preferences = { onboarding_completed: false, experience: null, default_mode: 'guided' }
  const ui = await launch('#settings/models', 'en', { preferencesFixture: preferences, handshake: false })
  assert.equal(ui.element('#detail-dialog').open, true)
  assert.match(ui.element('#dialog-body').innerHTML, /Do you have experience/)
  await ui.submit('research-preferences', { experience: 'new', default_mode: 'expert' })
  assert.deepEqual(ui.calls.find(item => item.path.endsWith('/preferences')).body, { onboarding_completed: true, experience: 'new', default_mode: 'expert' })
  assert.equal(ui.element('#detail-dialog').open, false)
  assert.equal(ui.calls.filter(item => item.path.endsWith('/project/loop')).length, 0)
  assert.equal(ui.messages.filter(item => item.data.type === 'select').length, 0)
  assert.match(ui.element('#content').innerHTML, /Expert research/)
})

test('dismissing the first-run question does not persist a choice or reopen it during the same launch', async () => {
  const ui = await launch('#settings/models', 'en', { preferencesFixture: { onboarding_completed: false, experience: null, default_mode: 'guided' }, handshake: false })
  await ui.action('close-dialog')
  await ui.projectMessage({ type: 'ready' })
  await ui.projectMessage({ type: 'state', revision: 1, workspace: null })
  assert.equal(ui.element('#detail-dialog').open, false)
  assert.equal(ui.calls.filter(item => /\/(preferences|project\/loop)$/.test(item.path)).length, 0)
})

test('changing the default mode does not rewrite an existing project or its metric contract', async () => {
  const research = { mode: 'expert', brief: { goal: 'Retain my original study' } }
  const metrics = [{ name: 'Custom error', direction: 'minimize', unit: 'nM', description: 'Fixed existing definition' }]
  const ui = await launch('#settings/models', 'en', { initialWorkspace: 'C:/Research/ProjectA', projectOverrides: { A: { research, metrics } }, preferencesFixture: { onboarding_completed: true, experience: 'experienced', default_mode: 'expert' } })
  await ui.action('research-preferences')
  await ui.submit('research-preferences', { experience: 'new', default_mode: 'guided' })
  await ui.action('project-settings')
  const html = ui.element('#dialog-body').innerHTML
  assert.match(html, /option value="expert" selected/)
  assert.match(html, /Retain my original study/)
  assert.match(html, /name="metricName" value="Custom error"/)
  assert.equal(ui.calls.filter(item => item.path.endsWith('/project/settings')).length, 0)
  assert.equal(ui.calls.filter(item => item.path.endsWith('/project/loop')).length, 0)
})

test('a loop confirmation cannot be used after switching conversations within the same project', async () => {
  const ui = await launch('#chat', 'en', { initialWorkspace: 'C:/Research/ProjectA', projectOverrides: { A: { loop: { enabled: false, max_rounds: 3, patience: 2 }, metrics: [{ name: 'RMSE', direction: 'minimize' }] } } })
  const dialog = { dataset: {} }
  ui.element('#dialog-body').querySelector = selector => selector === '[data-loop-dialog]' ? dialog : null
  await ui.action('loop-open')
  assert.equal(dialog.dataset.session, 'session-A')
  await ui.projectMessage({ type: 'state', revision: 2, workspace: 'C:/Research/ProjectA', sessionId: 'new-main', rootId: 'new-main' })
  await ui.action('loop-dialog-start')
  assert.match(ui.element('#notice').textContent, /project changed/i)
  assert.equal(ui.calls.filter(item => item.path.endsWith('/project/loop')).length, 0)
})

test('a guided confirmation starts at its heading after a long project form was scrolled', async () => {
  const ui = await launch('#chat', 'en', { initialWorkspace: 'C:/Research/ProjectA', projectOverrides: { A: { research: { mode: 'guided', brief: {} }, metrics: [] } } })
  await ui.action('project-settings')
  ui.element('#dialog-body').scrollTop = 600
  ui.element('#detail-dialog').scrollTop = 120
  ui.element('#dialog-title').focused = false
  await ui.action('loop-open')
  assert.equal(ui.element('#dialog-body').scrollTop, 0)
  assert.equal(ui.element('#detail-dialog').scrollTop, 0)
  assert.equal(ui.element('#dialog-title').focused, true)
  assert.equal(ui.element('#dialog-title').getAttribute('tabindex'), '-1')
  assert.equal(ui.element('#dialog-title').textContent, 'Confirm study scope')
})

test('viewing a child conversation blocks both start and clarification and invalidates an earlier main confirmation', async () => {
  const ui = await launch('#chat', 'en', { initialWorkspace: 'C:/Research/ProjectA', projectOverrides: { A: { loop: { enabled: false, max_rounds: 3, patience: 2 }, metrics: [{ name: 'RMSE', direction: 'minimize' }] } } })
  const dialog = { dataset: {} }
  ui.element('#dialog-body').querySelector = selector => selector === '[data-loop-dialog]' ? dialog : null
  await ui.action('loop-open')
  const confirmedGeneration = dialog.dataset.generation
  await ui.projectMessage({ type: 'state', revision: 2, workspace: 'C:/Research/ProjectA', sessionId: 'specialist-A', rootId: 'session-A' })
  await ui.action('loop-dialog-start')
  assert.match(ui.element('#notice').textContent, /main conversation/)
  await ui.action('guided-clarify')
  assert.match(ui.element('#notice').textContent, /main conversation/)
  assert.equal(ui.calls.filter(item => item.path.endsWith('/project/loop')).length, 0)
  await ui.projectMessage({ type: 'state', revision: 3, workspace: 'C:/Research/ProjectA', sessionId: 'session-A', rootId: 'session-A' })
  await ui.action('loop-dialog-start')
  assert.match(ui.element('#notice').textContent, /project changed/i)
  await ui.action('loop-open')
  assert.ok(dialog.dataset.generation > confirmedGeneration)
  assert.equal(dialog.dataset.session, 'session-A')
})

test('an existing unknown-readout project gains suggested metrics when clarified, while existing metric drafts survive', async () => {
  const ui = await launch('#chat', 'en', { initialWorkspace: 'C:/Research/ProjectA', projectOverrides: { A: { research: { mode: 'guided', brief: { task_type: '' } }, metrics: [] } } })
  await ui.action('project-settings')
  let metricInputs = []
  const rows = { innerHTML: '', querySelectorAll: () => metricInputs }, note = {}, brief = {}, disclosure = {}
  const form = { dataset: { form: 'project-settings', existingProject: 'true' }, querySelectorAll: () => [], querySelector: selector => ({ '[name="research_mode"]': { value: 'guided' }, '[name="research_task_type"]': { value: 'regression' }, '[data-research-brief]': brief, '[data-project-metrics]': disclosure, '#project-metric-rows': rows, '[data-metric-hint]': note })[selector] }
  await ui.changeForm(form, 'research_task_type', 'regression')
  assert.match(rows.innerHTML, /name="metricName" value="RMSE"/)
  assert.match(rows.innerHTML, /name="metricName" value="MAE"/)
  rows.innerHTML = 'existing custom metric draft'
  metricInputs = [{ value: 'My assay error' }, { value: 'minimize' }]
  await ui.changeForm(form, 'research_task_type', 'regression')
  assert.equal(rows.innerHTML, 'existing custom metric draft')
  assert.equal(ui.calls.filter(item => item.path.endsWith('/project/loop')).length, 0)
})

test('a failed chat handoff disarms only the new run and retains the confirmed owner and revision', async () => {
  const ui = await launch('#chat', 'en', { initialWorkspace: 'C:/Research/ProjectA', projectOverrides: { A: { config_revision: 7, loop: { enabled: false, run_id: 'old-run', max_rounds: 3, patience: 2 }, metrics: [{ name: 'RMSE', direction: 'minimize' }] } } })
  const dialog = { dataset: {} }, fields = { goal: 'Improve the assay baseline', max_rounds: '3', patience: '2', max_minutes: '30', max_dispatches: '30', metric: 'RMSE', target: '' }
  ui.element('#dialog-body').querySelector = selector => selector === '[data-loop-dialog]' ? dialog : { value: fields[selector.match(/name="([^"]+)"/)?.[1]] ?? '' }
  await ui.action('loop-open')
  ui.respond('project/loop', body => ({ result: { loop: { run_id: body.enabled ? 'new-run' : 'new-run', enabled: body.enabled } } }))
  const starting = ui.action('loop-dialog-start')
  await settle()
  for (let attempt = 0; attempt < 60; attempt++) { ui.fireTimers(500); await settle() }
  await starting
  const writes = ui.calls.filter(item => item.path.endsWith('/project/loop')).map(item => item.body)
  assert.equal(writes.length, 2)
  assert.equal(writes[0].owner_session_id, 'session-A')
  assert.equal(writes[0].initial_prompt, fields.goal)
  assert.equal(writes[0].expect_revision, 7)
  assert.equal(writes[0].expected_run_id, 'old-run')
  assert.equal(writes[1].enabled, false)
  assert.equal(writes[1].expected_run_id, 'new-run')
  assert.match(ui.element('#notice').textContent, /automatic iteration was paused/)
})

test('refreshing state cannot substitute another run or study revision into an already open confirmation', async () => {
  const ui = await launch('#chat', 'en', { initialWorkspace: 'C:/Research/ProjectA', projectOverrides: { A: { config_revision: 2, loop: { enabled: false, run_id: 'confirmed-run', max_rounds: 3, patience: 2 }, metrics: [{ name: 'RMSE', direction: 'minimize' }] } } })
  const dialog = { dataset: {} }, fields = { goal: 'Improve this study', max_rounds: '3', patience: '2', max_minutes: '30', max_dispatches: '30', metric: 'RMSE', target: '' }
  ui.element('#dialog-body').querySelector = selector => selector === '[data-loop-dialog]' ? dialog : { value: fields[selector.match(/name="([^"]+)"/)?.[1]] ?? '' }
  await ui.action('loop-open')
  ui.patchProject('A', { config_revision: 3, loop: { enabled: true, run_id: 'someone-elses-run' } })
  await ui.action('refresh')
  ui.respond('project/loop', { error: 'Research changed; confirm again.', status: 409 })
  await ui.action('loop-dialog-start')
  const write = ui.calls.find(item => item.path.endsWith('/project/loop')).body
  assert.equal(write.expect_revision, 2)
  assert.equal(write.expected_run_id, 'confirmed-run')
  assert.equal(ui.element('#detail-dialog').open, true)
  assert.match(ui.element('#notice').textContent, /confirm again/)
})

test('a successful chat handoff immediately refreshes the run state rather than leaving a pending badge', async () => {
  const ui = await launch('#chat', 'en', { initialWorkspace: 'C:/Research/ProjectA', projectOverrides: { A: { config_revision: 1, loop: { enabled: false, max_rounds: 3, patience: 2 }, loop_status: { enabled: false }, metrics: [{ name: 'RMSE', direction: 'minimize' }] } } })
  const dialog = { dataset: {} }, fields = { goal: 'Improve the confirmed study', max_rounds: '3', patience: '2', max_minutes: '30', max_dispatches: '30', metric: 'RMSE', target: '' }
  ui.element('#dialog-body').querySelector = selector => selector === '[data-loop-dialog]' ? dialog : { value: fields[selector.match(/name="([^"]+)"/)?.[1]] ?? '' }
  class Textarea {
    get value() { return this.current ?? '' }
    set value(value) { this.current = value }
    dispatchEvent() {}
  }
  const box = new Textarea(), frame = ui.element('#harness-frame')
  frame.contentWindow.HTMLTextAreaElement = Textarea
  frame.contentWindow.Event = class { constructor(type) { this.type = type } }
  frame.contentDocument = {
    querySelector: selector => selector === 'textarea' ? box : null,
    querySelectorAll: () => [{ disabled: false, getAttribute: () => 'Send', click() {
      assert.equal(box.value, fields.goal)
      box.value = ''
      ui.patchProject('A', { loop_status: { enabled: true, run_id: 'started-run', awaiting_start: false, stop_reason: 'main_failed' } })
    } }],
  }
  await ui.action('loop-open')
  ui.respond('project/loop', () => {
    const loop = { enabled: true, run_id: 'started-run' }
    ui.patchProject('A', { loop, loop_status: { enabled: true, awaiting_start: true, stop_reason: null } })
    return { result: { loop } }
  })
  const starting = ui.action('loop-dialog-start')
  await settle()
  assert.equal(ui.element('#auto-iterate').dataset.state, 'pending')
  const statesBeforeSend = ui.calls.filter(item => item.path.includes('/api/state')).length
  ui.fireTimers(500); await settle()
  ui.fireTimers(500); await settle()
  ui.fireTimers(1500); await settle()
  await starting
  assert.equal(ui.calls.filter(item => item.path.includes('/api/state')).length, statesBeforeSend + 1)
  assert.equal(ui.element('#auto-iterate').dataset.state, 'stopped')
  assert.equal(ui.element('#auto-iterate-label').textContent, 'Auto-iterate stopped')
  assert.match(ui.element('#notice').textContent, /stopped/i)
  assert.doesNotMatch(ui.element('#notice').textContent, /starting up|iteration started/i)
  assert.equal(ui.calls.filter(item => item.path.endsWith('/project/loop')).length, 1, 'Successful submission does not cancel the run')
})

test('missing credentials block guided clarification and open unified model settings without starting work', async () => {
  const ui = await launch('#chat', 'en', { initialWorkspace: 'C:/Research/ProjectA', projectOverrides: { A: { research: { mode: 'guided', brief: {} }, metrics: [] } } })
  const dialog = { dataset: {} }
  ui.element('#dialog-body').querySelector = selector => selector === '[data-loop-dialog]' ? dialog : null
  await ui.action('loop-open')
  ui.respond('model-readiness', { state: 'missing-credential', reason: 'missing-credential' })
  await ui.action('guided-clarify')
  assert.match(ui.element('#dialog-title').textContent, /model connection/i)
  assert.match(ui.element('#dialog-body').innerHTML, /administrator|provider/)
  assert.match(ui.element('#dialog-body').innerHTML, /model-connection-settings/)
  assert.equal(ui.calls.filter(item => item.path.endsWith('/project/loop')).length, 0)
  assert.ok(ui.calls.some(item => item.path.endsWith('model-readiness?sessionId=session-A')))
  await ui.action('model-connection-settings')
  assert.equal(ui.location.hash, '#settings/models')
  assert.equal(ui.element('#detail-dialog').open, false)
})

test('server start rejection opens connection help without claiming that research started', async () => {
  const ui = await launch('#chat', 'zh', { initialWorkspace: 'C:/Research/ProjectA', projectOverrides: { A: { loop: { enabled: false }, metrics: [{ name: 'RMSE', direction: 'minimize' }] } } })
  const dialog = { dataset: {} }, fields = { goal: 'Study', max_rounds: '3', patience: '2', max_minutes: '30', max_dispatches: '30', metric: 'RMSE' }
  ui.element('#dialog-body').querySelector = selector => selector === '[data-loop-dialog]' ? dialog : { value: fields[selector.match(/name="([^"]+)"/)?.[1]] ?? '' }
  await ui.action('loop-open')
  ui.respond('project/loop', { error: 'The selected model has no API key', code: 'MODEL_CONNECTION_REQUIRED', reason: 'missing-credential' })
  await ui.action('loop-dialog-start')
  assert.match(ui.element('#dialog-body').innerHTML, /API Key/)
  assert.match(ui.element('#dialog-body').innerHTML, /model-connection-settings/)
  assert.doesNotMatch(ui.element('#notice').textContent, /已开始|已发送/)
  assert.equal(ui.calls.filter(item => item.path.endsWith('/project/loop')).length, 1)
})

test('connection setup messages only accept the aligned embedded conversation and same origin', async () => {
  const ui = await launch('#chat', 'en', { initialWorkspace: 'C:/Research/ProjectA' })
  await ui.action('close-dialog')
  const data = { channel: 'autoqsar.model.v1', sessionId: 'session-A', reason: 'missing-credential' }
  await ui.message(data, { origin: 'https://untrusted.test' })
  assert.equal(ui.element('#detail-dialog').open, false)
  await ui.message({ ...data, sessionId: 'other-session' })
  assert.equal(ui.element('#detail-dialog').open, false)
  await ui.message(data)
  assert.equal(ui.element('#detail-dialog').open, true)
})

test('chat is the default primary view and requires an aligned project before showing the preserved chat frame', async () => {
  const ui = await launch()
  assert.equal(ui.element('#chat-panel').hidden, true)
  assert.equal(ui.element('#workspace-topbar').hidden, false)
  assert.equal(ui.element('#content').hidden, false)
  assert.equal(ui.element('#project-sync-status').hidden, true, 'An empty aligned view does not claim that a project is selected')
  assert.equal(ui.element('#project-sync-status').textContent, translate('en', 'noProject'))
  assert.equal(ui.element('#project-select').getAttribute('aria-busy'), 'false')
  assert.ok(ui.element('#content').innerHTML.includes(translate('en', 'chatChooseProject')))
  await ui.projectMessage({ type: 'state', revision: 2, workspace: 'C:/Research/ProjectA' })
  assert.equal(ui.element('#chat-panel').hidden, false)
  assert.equal(ui.element('#content').hidden, true)
  assert.equal(ui.srcWrites(), 1)
  assert.match(html, /class="brand" href="#chat"/)
  assert.doesNotMatch(html, /chat-toolbar|chat-reload/)
  assert.deepEqual([...ui.element('#navigation').innerHTML.matchAll(/href="#([^"]+)"/g)].map(match => match[1]), ['chat', 'records', 'agents', 'knowledge', 'decisions', 'overview', 'settings'])
})

test('the automatic-research banner belongs only to aligned chat, including when settings reuse its iframe', async () => {
  const ui = await launch('#chat', 'en', { initialWorkspace: 'C:/Research/ProjectA' })
  assert.equal(ui.element('#chat-automation').hidden, false)
  assert.equal(ui.element('#auto-iterate').hidden, false)
  ui.route('#settings/models')
  assert.equal(ui.element('#chat-automation').hidden, true)
  await ui.action('native-settings-models')
  assert.equal(ui.element('#chat-panel').hidden, false, 'The native model settings reuse the chat iframe')
  assert.equal(ui.element('#chat-automation').hidden, true, 'The automation banner must not appear above model settings')
  assert.equal(ui.element('#auto-iterate').hidden, true)
  ui.respond('agents', activityFixture())
  ui.route('#agents'); await settle()
  assert.equal(ui.element('#chat-automation').hidden, true)
  assert.equal(ui.element('#auto-iterate').hidden, true)
  assert.match(ui.element('#content').innerHTML, /class="agent-stats"/)
  assert.doesNotMatch(ui.element('#content').innerHTML, /data-loop-panel|data-action="loop-/)
  ui.route('#chat')
  assert.equal(ui.element('#chat-automation').hidden, false)
  ui.holdMapping('C:/Research/ProjectB')
  const switching = ui.projectMessage({ type: 'state', revision: 2, workspace: 'C:/Research/ProjectB', sessionId: 'session-B' })
  assert.equal(ui.element('#chat-automation').hidden, true, 'Switching projects hides automation before the workspace is ready')
  assert.equal(ui.element('#auto-iterate').hidden, true)
  ui.resolveMapping('C:/Research/ProjectB')
  await switching
  assert.equal(ui.element('#chat-automation').hidden, false)
  assert.equal(ui.element('#auto-iterate').hidden, false)
  await ui.projectMessage({ type: 'state', revision: 3, workspace: null, sessionId: null })
  assert.equal(ui.element('#chat-automation').hidden, true, 'No project means no actionable automation entry')
  assert.equal(ui.element('#auto-iterate').hidden, true)
})

test('legacy navigation maps into one settings area and leaves a single chat frame intact', async () => {
  const ui = await launch()
  for (const [old, current, form] of [['#recorder', '#settings/recorder', 'recorder'], ['#extensions', '#settings/tools', null], ['#harness', '#chat', null]]) {
    ui.route(old)
    assert.equal(ui.location.hash, current)
    if (form) assert.match(ui.element('#content').innerHTML, /data-form="recorder"/)
  }
  assert.equal(ui.srcWrites(), 1)
})

test('shared knowledge and global settings do not imply a project scope, while recording keeps its target selector', async () => {
  const ui = await launch()
  for (const page of ['#knowledge', '#settings/models', '#settings/tools']) {
    ui.route(page)
    assert.equal(ui.element('#workspace-topbar').hidden, true, page)
  }
  for (const page of ['#records', '#decisions', '#overview', '#settings/recorder']) {
    ui.route(page)
    assert.equal(ui.element('#workspace-topbar').hidden, false, page)
  }
  assert.equal(ui.srcWrites(), 1)
})

test('late bridge readiness handshakes once, verifies the sender, and rejects stale close messages', async () => {
  const ui = await launch()
  ui.route('#settings/models')
  ui.message({ type: 'ready' }, { origin: 'https://other.example' })
  assert.equal(ui.messages.length, 0)
  ui.message({ type: 'ready' }, { source: {} })
  assert.equal(ui.messages.length, 0)
  ui.message({ type: 'ready' })
  ui.message({ type: 'ready' })
  assert.equal(ui.messages.filter(item => item.data.type === 'hello').length, 1)
  await ui.action('native-settings-models')
  assert.equal(ui.element('#harness-frame').getAttribute('title'), 'Settings')
  const first = ui.messages.findLast(item => item.data.type === 'open').data.requestId
  await ui.action('native-settings-close')
  await ui.action('native-settings-general')
  const second = ui.messages.findLast(item => item.data.type === 'open').data.requestId
  assert.notEqual(first, second)
  ui.message({ type: 'closed', requestId: first })
  assert.equal(ui.element('#chat-panel').hidden, false)
  ui.message({ type: 'closed', requestId: second })
  assert.equal(ui.element('#chat-panel').hidden, true)
  assert.equal(ui.element('#harness-frame').getAttribute('title'), 'Research chat')
  assert.ok(ui.messages.every(item => item.origin === ui.location.origin))
  assert.equal(ui.srcWrites(), 1)
})

test('both locale directions preserve the chat browsing context and native locale never loops into a write', async () => {
  const ui = await launch()
  ui.message({ type: 'locale', language: 'zh' })
  assert.equal(ui.storage.get('autoqsar.language'), 'zh')
  assert.match(ui.element('#navigation').innerHTML, /研究对话/)
  assert.equal(ui.calls.filter(item => item.path.endsWith('/locale')).length, 0)
  await ui.change('language-select', 'en')
  assert.equal(ui.calls.filter(item => item.path.endsWith('/locale')).length, 1)
  assert.equal(ui.srcWrites(), 1)
  for (const [key, pair] of Object.entries(strings)) assert.doesNotMatch(pair[1], /研究对话/, key)
})

test('knowledge uses active and archived views without validation badges or execution controls', async () => {
  const ui = await launch('#knowledge')
  assert.match(ui.element('#content').innerHTML, /Built-in lesson/)
  assert.doesNotMatch(ui.element('#content').innerHTML, /Archived lesson|reproduction needed|待复现/)
  await ui.action('knowledge-new')
  assert.match(ui.element('#dialog-body').innerHTML, /data-form="knowledge"/)
  assert.match(ui.element('#dialog-body').innerHTML, /knowledge-options/)
  await ui.change('', 'recipe', 'knowledgeKind')
  assert.equal(ui.element('#recipe-fields').hidden, false)
})

test('prior knowledge names and forms describe content-only sharing in both languages', async () => {
  for (const language of ['zh', 'en']) {
    const ui = await launch('#knowledge', language)
    assert.match(ui.element('#content').innerHTML, new RegExp(`<h1>${translate(language, 'knowledgeTitle')}</h1>`))
    assert.ok(ui.element('#navigation').innerHTML.includes(translate(language, 'knowledge')))
    assert.ok(ui.element('#content').innerHTML.includes(translate(language, 'knowledgeDescription')))
    assert.equal(translate(language, 'knowledgeTitle'), language === 'zh' ? '先验知识库' : 'Prior knowledge')
    await ui.action('knowledge-topic', undefined, { topic: 'candidates' })
    assert.doesNotMatch(ui.element('#content').innerHTML, /positive evidence|历史研究的正向证据/)
    await ui.action('knowledge-new')
    assert.ok(ui.element('#dialog-body').innerHTML.includes(translate(language, 'priorKnowledgeHint')))
    assert.doesNotMatch(ui.element('#dialog-body').innerHTML, /data-sources|keepSource|name="sources"/)
  }
})

test('knowledge topics intersect search and archive state without hiding unclassified entries from All', async () => {
  const knowledgeItems = [
    { id: 'own-note', title: 'My assay context', summary: 'An unclassified personal note', tags: [], origin: 'user' },
    { id: 'data-current', title: 'Keep identity aligned', summary: 'Keep rows aligned', tags: ['alignment'], origin: 'user' },
    { id: 'data-archived', title: 'Archived alignment method', summary: 'Old sample matching', tags: ['alignment'], origin: 'user', archived: true },
    { id: 'evaluation-current', title: 'Paired uncertainty', summary: 'Keep uncertainty visible', tags: ['statistics'], origin: 'user' },
  ]
  const ui = await launch('#knowledge', 'en', { knowledgeItems })
  const visibleIds = () => [...ui.element('#content').innerHTML.matchAll(/data-action="knowledge-open" data-id="([^"]+)"/g)].map(match => match[1])
  assert.ok(visibleIds().includes('own-note'))
  await ui.action('knowledge-topic', undefined, { topic: 'data' })
  assert.deepEqual(visibleIds(), ['data-current'])
  ui.input('knowledge-search', 'unmatched')
  await ui.action('knowledge-topic', undefined, { topic: 'data' })
  assert.deepEqual(visibleIds(), [])
  assert.ok(ui.element('#content').innerHTML.includes(translate('en', 'noMatches')))
  ui.input('knowledge-search', 'alignment')
  await ui.action('knowledge-filter', undefined, { filter: 'archived' })
  assert.deepEqual(visibleIds(), ['data-archived'])
  await ui.action('knowledge-topic', undefined, { topic: 'evaluation' })
  assert.deepEqual(visibleIds(), [])
  ui.input('knowledge-search', '')
  await ui.action('knowledge-filter', undefined, { filter: 'all' })
  await ui.action('knowledge-topic', undefined, { topic: 'all' })
  assert.ok(visibleIds().includes('own-note'))
  assert.ok(!visibleIds().includes('data-archived'))
})

test('modeling directions and research decisions remain discoverable across relevant themes without fixed pairings', async () => {
  const knowledgeItems = [
    { id: 'modality', title: '输入表征', title_en: 'Input representation', summary: 'Input choices', tags: ['model-candidate', 'modality', 'representation'] },
    { id: 'fusion', title: '融合策略', title_en: 'Fusion strategy', summary: 'Training choices', tags: ['model-candidate', 'training', 'fusion'] },
    { id: 'bottleneck', title: 'Error bottleneck', summary: 'A controlled change', tags: ['modeling', 'ablation'] },
    { id: 'labels', title: 'Label uncertainty', summary: 'Observation quality', tags: ['labels', 'uncertainty'] },
    { id: 'failure', title: 'Failure diagnosis', summary: 'Conditions for reopening', tags: ['diagnostics', 'closed-direction'] },
    { id: 'budget', title: 'Research budget', summary: 'Choose useful checks', tags: ['planning', 'cost'] },
  ]
  const before = JSON.stringify(knowledgeItems)
  const ui = await launch('#knowledge', 'en', { knowledgeItems })
  const visibleIds = () => [...ui.element('#content').innerHTML.matchAll(/data-action="knowledge-open" data-id="([^"]+)"/g)].map(match => match[1])
  for (const [topic, ids] of [
    ['candidates', ['modality', 'fusion']],
    ['data', ['labels']],
    ['evaluation', ['bottleneck', 'labels']],
    ['modeling', ['modality', 'fusion', 'bottleneck', 'budget']],
    ['reproducibility', ['failure', 'budget']],
  ]) {
    await ui.action('knowledge-topic', undefined, { topic })
    assert.deepEqual(visibleIds(), ids, topic)
  }
  await ui.action('knowledge-topic', undefined, { topic: 'modeling' })
  ui.input('knowledge-search', 'fusion'); ui.fireTimers(180)
  assert.deepEqual(visibleIds(), ['fusion'])
  await ui.action('knowledge-topic', undefined, { topic: 'candidates' })
  await ui.change('language-select', 'zh')
  assert.deepEqual(visibleIds(), ['fusion'])
  assert.match(ui.element('#content').innerHTML, /Fusion strategy/, 'Library text does not follow the interface language')
  assert.doesNotMatch(ui.element('#content').innerHTML, /融合策略/)
  assert.equal(JSON.stringify(knowledgeItems), before)
  assert.equal(ui.calls.filter(call => call.body !== undefined && call.path.includes('/knowledge/')).length, 0)
})

test('knowledge topic selection survives language changes: labels switch and entry text stays English', async () => {
  const ui = await launch('#knowledge', 'en', { knowledgeItems: [{ id: 'identity', title: '对齐样本', title_en: 'Align samples', summary: '中文摘要', summary_en: 'Sample identity', tags: ['alignment'], origin: 'user' }] })
  await ui.action('knowledge-topic', undefined, { topic: 'data' })
  assert.match(ui.element('#content').innerHTML, /data-topic="data" aria-pressed="true"/)
  assert.match(ui.element('#content').innerHTML, /Align samples/)
  await ui.change('language-select', 'zh')
  assert.match(ui.element('#content').innerHTML, /data-topic="data" aria-pressed="true"/)
  assert.match(ui.element('#content').innerHTML, /Align samples/)
  assert.match(ui.element('#content').innerHTML, /Sample identity/)
  assert.doesNotMatch(ui.element('#content').innerHTML, /对齐样本/, 'The stored plain variant of the entry is not shown in either language')
  assert.ok(ui.element('#content').innerHTML.includes(translate('zh', 'knowledgeTopicDataDescription')))
  assert.doesNotMatch(ui.element('#content').innerHTML, /Data &amp; splits/)
  await ui.change('language-select', 'en')
  assert.match(ui.element('#content').innerHTML, /data-topic="data" aria-pressed="true"/)
  assert.match(html, /class="brand-sub" data-i18n="brandDescriptor"/)
  assert.match(translate('en', 'brandDescriptor'), /research/i)
  assert.match(translate('zh', 'workspacePathHint'), /C:\/Research\/MyProject/)
})

test('research themes cover the real built-in catalog without changing source entries', async () => {
  const builtinCatalog = JSON.parse(readFileSync(new URL('../src/autoqsar/knowledge/catalog.json', import.meta.url), 'utf8'))
  const knowledgeItems = builtinCatalog.items
  const before = JSON.stringify(knowledgeItems)
  const ui = await launch('#knowledge', 'en', { knowledgeItems })
  const seen = new Set()
  for (const topic of ['candidates', 'data', 'evaluation', 'modeling', 'reproducibility']) {
    await ui.action('knowledge-topic', undefined, { topic })
    const ids = [...ui.element('#content').innerHTML.matchAll(/data-action="knowledge-open" data-id="([^"]+)"/g)].map(match => match[1])
    if (topic !== 'candidates' || knowledgeItems.some(item => item.tags?.includes('model-candidate'))) assert.ok(ids.length > 0, topic)
    ids.forEach(id => seen.add(id))
  }
  assert.deepEqual([...seen].sort(), knowledgeItems.map(item => item.id).sort())
  assert.equal(JSON.stringify(knowledgeItems), before)
  assert.equal(ui.calls.filter(call => call.body !== undefined).length, 0)
})

test('knowledge articles search their body, render safe paragraphs and edit the English text in either interface language', async () => {
  const article = { id: 'article', title: '分布偏移', title_en: 'Distribution shift', summary: '摘要', summary_en: 'A brief summary', body: '中文正文。\n\n适用范围。', body_en: 'Body-only searchable phrase.\n\n<img src=x onerror=alert(1)>', tags: ['hidden-search-tag'], origin: 'builtin', revision: 0, kind: 'knowledge' }
  const ui = await launch('#knowledge', 'en', { knowledgeItems: [article] })
  ui.input('knowledge-search', 'Body-only'); ui.fireTimers(180)
  assert.match(ui.element('#content').innerHTML, /Distribution shift/)
  assert.match(ui.element('#content').innerHTML, /Read article/)
  assert.doesNotMatch(ui.element('#content').innerHTML, /hidden-search-tag/)
  await ui.action('knowledge-open', 'article')
  const detail = ui.element('#dialog-body').innerHTML
  assert.match(detail, /<article class="knowledge-article" aria-label="Article"><p>Body-only searchable phrase\.<\/p><p>&lt;img src=x onerror=alert\(1\)&gt;<\/p><\/article>/)
  assert.doesNotMatch(detail, /<img|Inputs|Outputs|Steps/)
  await ui.action('knowledge-edit')
  assert.match(ui.element('#dialog-body').innerHTML, /name="body"[^>]*>Body-only searchable phrase\./)
  assert.match(ui.element('#dialog-body').innerHTML, /data-edit-language="en"/)
  await ui.submit('knowledge', { title: article.title_en, summary: article.summary_en, body: 'Revised article.\n\nSecond paragraph.', knowledgeKind: 'knowledge' }, { id: article.id, revision: '0', editLanguage: 'en' })
  const saved = ui.calls.findLast(call => call.path.endsWith('/knowledge/save')).body
  assert.equal(saved.body_en, 'Revised article.\n\nSecond paragraph.')
  assert.equal(Object.hasOwn(saved, 'body'), false)
  assert.equal(Object.hasOwn(saved, 'recipe'), false)
  await ui.change('language-select', 'zh')
  await ui.action('knowledge-open', 'article')
  assert.match(ui.element('#dialog-body').innerHTML, /<p>Body-only searchable phrase\.<\/p>/, 'The article reads the same after the interface switches')
  assert.doesNotMatch(ui.element('#dialog-body').innerHTML, /中文正文。/)
  await ui.action('knowledge-edit')
  assert.match(ui.element('#dialog-body').innerHTML, /data-edit-language="en"/, 'An edit in the Chinese interface still changes the English text')
})

test('an article can clear its body and retains a user-added recipe behind a disclosure', async () => {
  const article = { id: 'article-recipe', title: 'User article', summary: 'Summary', body: 'Concept explanation.', origin: 'user', revision: 2, kind: 'knowledge', recipe: { steps: ['Retained instruction'] } }
  const ui = await launch('#knowledge', 'en', { knowledgeItems: [article] })
  await ui.action('knowledge-open', article.id)
  assert.match(ui.element('#dialog-body').innerHTML, /<details class="knowledge-options"><summary>Additional recipe<\/summary>[^]*Retained instruction/)
  await ui.action('knowledge-edit')
  await ui.submit('knowledge', { title: article.title, summary: article.summary, body: '', steps: 'Retained instruction', knowledgeKind: 'knowledge' }, { id: article.id, revision: '2', editLanguage: 'en', hasRecipe: 'true' })
  const saved = ui.calls.findLast(call => call.path.endsWith('/knowledge/save')).body
  assert.equal(saved.body_en, '')
  assert.deepEqual(saved.recipe.steps_en, ['Retained instruction'])
})

test('manual recipes save only content, structured steps and inert command text', async () => {
  const ui = await launch('#knowledge')
  await ui.action('knowledge-new')
  await ui.submit('knowledge', { title: 'A recipe', summary: 'What it does', knowledgeKind: 'recipe', steps: 'First\nSecond', inputs: 'Data', outputs: 'Report', commandTemplate: 'echo example', sources: '' })
  const call = ui.calls.find(item => item.path.endsWith('/knowledge/save'))
  assert.equal(Object.hasOwn(call.body, 'sources'), false)
  assert.deepEqual(call.body.recipe, { steps: ['First', 'Second'], inputs: ['Data'], outputs: ['Report'], commandTemplate: 'echo example' })
  assert.equal(ui.calls.filter(item => item.body !== undefined).length, 1)
})

test('model candidates intersect search and archival state and retain their topic across languages', async () => {
  const ui = await launch('#knowledge', 'en', { knowledgeItems: [
    { id: 'candidate-tree', title: '树模型组件', title_en: 'Tree model component', summary: '候选摘要', summary_en: 'A component to compare', tags: ['model-candidate', 'trees'], origin: 'user' },
    { id: 'candidate-graph', title: 'Graph component', summary: 'Another candidate', tags: ['model-candidate', 'graphs'], origin: 'user' },
    { id: 'candidate-archived', title: '旧树模型组件', title_en: 'Archived tree component', summary: 'Older idea', tags: ['model-candidate', 'trees'], archived: true, origin: 'user' },
    { id: 'ordinary-trees', title: 'General tree method', summary: 'Not in the candidate pool', tags: ['trees', 'ensemble'], origin: 'user' },
  ] })
  const visibleIds = () => [...ui.element('#content').innerHTML.matchAll(/data-action="knowledge-open" data-id="([^"]+)"/g)].map(match => match[1])
  assert.match(ui.element('#content').innerHTML, /data-topic="all"[^]*data-topic="candidates"[^]*data-topic="data"/)
  await ui.action('knowledge-topic', undefined, { topic: 'candidates' })
  assert.deepEqual(visibleIds(), ['candidate-tree', 'candidate-graph'])
  assert.match(ui.element('#content').innerHTML, /<span class="badge blue">Modeling option<\/span>/)
  assert.doesNotMatch(ui.element('#content').innerHTML, /<span class="tag">model-candidate<\/span>/)
  ui.input('knowledge-search', 'trees'); ui.fireTimers(180)
  assert.deepEqual(visibleIds(), ['candidate-tree'])
  await ui.change('language-select', 'zh')
  assert.match(ui.element('#content').innerHTML, /data-topic="candidates" aria-pressed="true"/)
  assert.ok(ui.element('#content').innerHTML.includes(translate('zh', 'knowledgeTopicCandidatesDescription')))
  assert.match(ui.element('#content').innerHTML, /<span class="badge blue">建模候选<\/span>/)
  assert.deepEqual(visibleIds(), ['candidate-tree'])
  await ui.action('knowledge-filter', undefined, { filter: 'archived' })
  assert.deepEqual(visibleIds(), ['candidate-archived'])
  await ui.change('language-select', 'en')
  assert.deepEqual(visibleIds(), ['candidate-archived'])
  await ui.action('knowledge-filter', undefined, { filter: 'all' })
  await ui.action('knowledge-topic', undefined, { topic: 'all' })
  assert.deepEqual(visibleIds(), ['candidate-tree', 'ordinary-trees'])
})

test('manual candidate membership uses the checkbox and preserves deduplicated ordinary tags', async () => {
  const ui = await launch('#knowledge', 'en')
  await ui.action('knowledge-new')
  assert.match(ui.element('#dialog-body').innerHTML, /name="modelCandidate" >[^]*Include in modeling options/)
  await ui.submit('knowledge', { title: 'My candidate', summary: 'A component worth comparing', knowledgeKind: 'knowledge', modelCandidate: 'on', tags: 'fingerprints\n model-candidate\nfingerprints\ncalibration\nmodel-candidate' })
  const added = ui.calls.findLast(call => call.path.endsWith('/knowledge/save')).body
  assert.equal(added.kind, 'knowledge')
  assert.deepEqual(added.tags, ['fingerprints', 'calibration', 'model-candidate'])
  assert.equal(Object.hasOwn(added, 'sources'), false)
  await ui.submit('knowledge', { title: 'My candidate', summary: 'Now outside the pool', knowledgeKind: 'knowledge', tags: 'fingerprints\nmodel-candidate\nfingerprints\ncalibration' }, { id: 'my-candidate', revision: '2' })
  const removed = ui.calls.findLast(call => call.path.endsWith('/knowledge/save')).body
  assert.deepEqual(removed.tags, ['fingerprints', 'calibration'])
  assert.equal(removed.expect_revision, 2)
  assert.equal(removed.kind, 'knowledge')
  await ui.action('knowledge-topic', undefined, { topic: 'candidates' })
  await ui.action('knowledge-new')
  assert.match(ui.element('#dialog-body').innerHTML, /name="modelCandidate" checked/)
})

test('candidate content remains editable without showing or resubmitting legacy source metadata', async () => {
  const source = { notePath: 'memory/candidate.md', sha256: 'archive-hash', lineStart: 10, lineEnd: 20, title: 'Historical observation', note: '中文结果与局限', note_en: 'Earlier gain < current-endpoint validation' }
  const candidate = { id: 'editable-candidate', title: '中文组件', title_en: 'Editable component', summary: '中文摘要', summary_en: 'A composable candidate', origin: 'builtin', revision: 0, modified: false, kind: 'knowledge', tags: ['model-candidate', 'fingerprints'], whenToUse: ['适用条件'], whenToUse_en: ['Applicable conditions'], recipe: { inputs: ['可选模型：SVR'], inputs_en: ['Optional model: SVR'], steps: ['中文步骤'], steps_en: ['Compare against the baseline'] }, sources: [source] }
  const ui = await launch('#knowledge', 'en', { knowledgeItems: [candidate] })
  await ui.action('knowledge-open', candidate.id)
  const details = ui.element('#dialog-body').innerHTML
  assert.match(details, /<span class="badge blue">Modeling option<\/span>/)
  assert.match(details, /Compare against the baseline/)
  assert.match(details, /Options and comparison plan/)
  assert.match(details, /Options and input requirements/)
  assert.ok(details.indexOf('Optional model: SVR') < details.indexOf('Applicable conditions'), 'Concrete candidate options appear before applicability details')
  assert.doesNotMatch(details, /中文结果与局限|Earlier gain|Historical observation|archive-hash|memory\/candidate|L10–20|Sources/)
  assert.doesNotMatch(details, /Recipe file:/)
  await ui.action('knowledge-edit')
  const form = ui.element('#dialog-body').innerHTML
  assert.match(form, /name="modelCandidate" checked/)
  assert.match(form, /name="tags"[^>]*>fingerprints<\/textarea>/)
  assert.match(form, /name="steps"[^>]*>Compare against the baseline<\/textarea>/)
  assert.match(form, /Options and input requirements/)
  assert.match(form, /name="inputs"[^>]*>Optional model: SVR<\/textarea>/)
  assert.doesNotMatch(form, /name="sources"|keepSource|data-sources|archive-hash|memory\/candidate/)
  await ui.submit('knowledge', { title: 'Edited English component', summary: 'Edited English summary', knowledgeKind: 'knowledge', tags: 'fingerprints', steps: 'Compare against the baseline', keepSource: ['0'] }, { id: candidate.id, revision: '0', hasRecipe: 'true', editLanguage: 'en', sources: JSON.stringify(candidate.sources) })
  const saved = ui.calls.findLast(call => call.path.endsWith('/knowledge/save')).body
  assert.deepEqual(saved.tags, ['fingerprints'])
  assert.equal(saved.title_en, 'Edited English component')
  assert.equal(Object.hasOwn(saved, 'title'), false)
  assert.deepEqual(saved.recipe.steps_en, ['Compare against the baseline'])
  assert.equal(Object.hasOwn(saved.recipe, 'steps'), false)
  assert.equal(Object.hasOwn(saved, 'sources'), false, 'Even a stale form carrying legacy source fields cannot send provenance')
  await ui.change('language-select', 'zh')
  await ui.action('knowledge-open', candidate.id)
  assert.doesNotMatch(ui.element('#dialog-body').innerHTML, /中文结果与局限|Earlier gain|archive-hash|memory\/candidate/)
})

test('refining memory copies editable content but never its project, node or source linkage into the shared library', async () => {
  const ui = await launch('#records', 'en', { initialWorkspace: 'C:/Research/ProjectA' })
  await ui.action('node-open', 'node-A')
  await ui.action('node-to-knowledge')
  const form = ui.element('#dialog-body').innerHTML
  assert.match(form, /Observed pattern/)
  assert.match(form, /A recorded observation/)
  assert.doesNotMatch(form, /node-A|projectId|nodeId|data-sources|keepSource|name="sources"/)
  assert.ok(form.includes(translate('en', 'priorKnowledgeHint')))
  assert.equal(ui.calls.filter(item => item.path.endsWith('/knowledge/save')).length, 0)
  const source = { projectId: 'project-A', nodeId: 'node-A', revision: 3 }
  await ui.submit('knowledge', { title: 'A lesson', summary: 'A recorded observation', knowledgeKind: 'knowledge', keepSource: ['0'] }, { sources: JSON.stringify([source]) })
  const saved = ui.calls.find(item => item.path.endsWith('/knowledge/save')).body
  assert.equal(saved.title, 'A lesson')
  assert.equal(saved.summary, 'A recorded observation')
  for (const key of ['sources', 'projectId', 'nodeId', 'revision']) assert.equal(Object.hasOwn(saved, key), false)
})

test('knowledge editing and archival preserve explicit revision targets', async () => {
  const ui = await launch('#knowledge')
  await ui.submit('knowledge', { title: 'Updated', summary: 'Context', knowledgeKind: 'knowledge' }, { id: 'user-item', revision: '4' })
  assert.equal(ui.calls.find(item => item.path.endsWith('/knowledge/save')).body.expect_revision, 4)
  await ui.submit('knowledge-archive', {}, { id: 'user-item', revision: '5', archived: 'true' })
  assert.deepEqual(ui.calls.find(item => item.path.endsWith('/knowledge/archive')).body, { id: 'user-item', expect_revision: 5, archived: true })
})

test('built-in editing retains recipes and revision zero without copying legacy source metadata', async () => {
  const ui = await launch('#knowledge')
  await ui.action('knowledge-open', 'builtin')
  assert.match(ui.element('#dialog-body').innerHTML, /data-action="knowledge-edit"/)
  assert.match(ui.element('#dialog-body').innerHTML, /data-action="knowledge-archive"/)
  assert.doesNotMatch(ui.element('#dialog-body').innerHTML, /read-only|Added by you/)
  await ui.action('knowledge-edit')
  const markup = ui.element('#dialog-body').innerHTML
  assert.match(markup, /data-revision="0"/)
  assert.match(markup, /id="recipe-fields" data-existing="true" >/) // Attached recipe stays editable on a knowledge entry.
  assert.match(markup, /recipes\/example\.mjs|Retain its purpose/)
  assert.doesNotMatch(markup, /memory\/example\.md|test-hash|data-sources|keepSource|name="sources"/)
  ui.element('#recipe-fields').dataset.existing = 'true'
  await ui.change('', 'knowledge', 'knowledgeKind')
  assert.equal(ui.element('#recipe-fields').hidden, false)
  const archiveSource = { notePath: 'memory/example.md', sha256: 'test-hash', lineStart: 1, lineEnd: 3, evidenceLevel: 'archive-note' }
  await ui.submit('knowledge', { title: 'Revised lesson', summary: 'Context', knowledgeKind: 'knowledge', purpose: 'Updated purpose', steps: 'Existing step', keepSource: ['0'], sources: 'Additional reference' }, { id: 'builtin', revision: '0', hasRecipe: 'true', sources: JSON.stringify([archiveSource]) })
  const saved = ui.calls.find(item => item.path.endsWith('/knowledge/save')).body
  assert.equal(saved.id, 'builtin')
  assert.equal(saved.expect_revision, 0)
  assert.equal(saved.recipe.purpose, 'Updated purpose')
  assert.deepEqual(saved.recipe.steps, ['Existing step'])
  assert.equal(Object.hasOwn(saved, 'sources'), false)
})

test('modified built-in labels and original revision history appear in both languages', async () => {
  for (const language of ['en', 'zh']) {
    const ui = await launch('#knowledge', language)
    assert.ok(ui.element('#content').innerHTML.includes(translate(language, 'builtInModified')))
    await ui.action('knowledge-open', 'modified')
    const markup = ui.element('#dialog-body').innerHTML
    assert.ok(markup.includes(translate(language, 'builtInModified')))
    assert.ok(markup.includes(translate(language, 'builtInOriginal')))
    assert.match(markup, /Original summary/)
    assert.doesNotMatch(markup, /Added by you|自己添加/)
    assert.doesNotMatch(markup, /private-observation|legacy-source-hash/)
  }
})

test('English editing matches the displayed content and submits only the English text fields', async () => {
  const ui = await launch('#knowledge', 'en')
  await ui.action('knowledge-open', 'builtin')
  await ui.action('knowledge-edit')
  const markup = ui.element('#dialog-body').innerHTML
  assert.match(markup, /data-edit-language="en"/)
  assert.match(markup, /value="Built-in lesson"/)
  assert.match(markup, /Retain its purpose|Existing step/)
  assert.doesNotMatch(markup, /中文知识|中文摘要|中文用途|原有步骤/)
  await ui.submit('knowledge', { title: 'Edited English title', summary: 'Edited English summary', knowledgeKind: 'knowledge', purpose: 'English purpose', steps: 'English step', whenToUse: 'English scope', limitations: 'English limit' }, { id: 'builtin', revision: '0', editLanguage: 'en', hasRecipe: 'true' })
  const payload = ui.calls.find(item => item.path.endsWith('/knowledge/save')).body
  assert.equal(payload.title_en, 'Edited English title')
  assert.equal(payload.summary_en, 'Edited English summary')
  assert.deepEqual(payload.whenToUse_en, ['English scope'])
  assert.deepEqual(payload.limitations_en, ['English limit'])
  assert.equal(payload.recipe.purpose_en, 'English purpose')
  assert.deepEqual(payload.recipe.steps_en, ['English step'])
  for (const key of ['title', 'summary', 'whenToUse', 'limitations']) assert.equal(Object.hasOwn(payload, key), false)
  for (const key of ['purpose', 'steps', 'inputs', 'outputs']) assert.equal(Object.hasOwn(payload.recipe, key), false)
})

test('cleared optional English fields stay empty in details and edit forms', async () => {
  const ui = await launch('#knowledge', 'en')
  await ui.action('knowledge-open', 'cleared-en')
  assert.doesNotMatch(ui.element('#dialog-body').innerHTML, /中文范围|中文限制|中文用途|中文步骤/)
  await ui.action('knowledge-edit')
  assert.doesNotMatch(ui.element('#dialog-body').innerHTML, /中文范围|中文限制|中文用途|中文步骤/)
  assert.match(ui.element('#dialog-body').innerHTML, /name="purpose"[^>]*><\/textarea>/)
})

test('deep-linked records wait for the native workspace and never restore a stale independent project', async () => {
  const ui = await launch('#records', 'en', { handshake: false, savedProject: 'A' })
  assert.equal(ui.srcWrites(), 1)
  assert.match(ui.element('#content').innerHTML, /Aligning your research project/)
  assert.ok(ui.calls.every(call => !call.path.includes('projectId=')))
  assert.equal(ui.storage.get('autoqsar.project'), 'A', 'Pending startup must not erase the last known project')
  ui.projectMessage({ type: 'ready' }, { origin: 'https://unrelated.example' })
  ui.projectMessage({ type: 'ready' }, { source: {} })
  await ui.projectMessage({ type: 'state', revision: 1, workspace: 'C:/Research/ProjectA' })
  assert.equal(ui.calls.filter(call => call.path.endsWith('/projects')).length, 0)
  ui.projectMessage({ type: 'ready' })
  await ui.projectMessage({ type: 'state', revision: 1, workspace: 'C:/Research/ProjectB', sessionId: 'B-session' }, { origin: 'https://unrelated.example' })
  await ui.projectMessage({ type: 'state', revision: 1, workspace: 'C:/Research/ProjectB', sessionId: 'B-session' }, { source: {} })
  assert.equal(ui.calls.filter(call => call.path.endsWith('/projects')).length, 0)
  await ui.projectMessage({ type: 'state', revision: 1, workspace: 'C:/Research/ProjectB', sessionId: 'B-session' })
  assert.equal(ui.storage.get('autoqsar.project'), 'B')
  assert.match(ui.element('#project-select').innerHTML, /value="B" selected/)
  assert.equal(ui.location.hash, '#records')
  assert.ok(ui.calls.some(call => call.path === '/autoqsar/api/state?projectId=B'))
  assert.ok(!ui.calls.some(call => call.path.includes('projectId=A')))
  assert.equal(ui.messages.filter(item => item.data.channel === 'autoqsar.project.v1' && item.data.type === 'select').length, 0)
})

test('same-project native session and path spelling changes preserve the records view without an echo', async () => {
  const ui = await launch('#records', 'en', { initialWorkspace: 'C:/Research/ProjectA' })
  await ui.action('record-filter', undefined, { filter: 'events' })
  const before = ui.element('#content').innerHTML, requests = ui.calls.length
  await ui.projectMessage({ type: 'state', revision: 2, workspace: 'c:\\research\\projecta\\', sessionId: 'another-A-session' })
  assert.equal(ui.calls.length, requests)
  assert.equal(ui.element('#content').innerHTML, before)
  assert.equal(ui.storage.get('autoqsar.project'), 'A')
  await ui.projectMessage({ type: 'state', revision: 1, workspace: 'C:/Research/ProjectB', sessionId: 'obsolete' })
  assert.equal(ui.calls.length, requests)
  assert.equal(ui.srcWrites(), 1)
  assert.equal(ui.messages.filter(item => item.data.type === 'select').length, 0)
})

test('a late canonical project mapping cannot replace a newer native workspace', async () => {
  const ui = await launch('#records', 'en', { handshake: false })
  ui.projectMessage({ type: 'ready' })
  ui.holdMapping('C:/Research/ProjectA')
  const a = ui.projectMessage({ type: 'state', revision: 1, workspace: 'C:/Research/ProjectA', sessionId: 'A' })
  await ui.projectMessage({ type: 'state', revision: 2, workspace: 'C:/Research/ProjectB', sessionId: 'B' })
  ui.resolveMapping('C:/Research/ProjectA')
  await a
  assert.equal(ui.storage.get('autoqsar.project'), 'B')
  assert.match(ui.element('#project-select').innerHTML, /value="B" selected/)
  assert.ok(!ui.calls.some(call => call.path === '/autoqsar/api/state?projectId=A'))
})

test('an outer project selection is committed only after its matching native acknowledgement', async () => {
  const ui = await launch('#records', 'en', { initialWorkspace: 'C:/Research/ProjectA' })
  assert.equal(ui.element('#project-sync-status').hidden, true, 'Normal alignment does not occupy an extra header line')
  assert.equal(ui.element('#project-select').title, 'Project A\nC:/Research/ProjectA')
  const mappings = ui.calls.filter(call => call.path.endsWith('/projects')).length
  const selecting = ui.change('project-select', 'B')
  const request = ui.messages.findLast(item => item.data.type === 'select')
  assert.equal(request.data.workspace, 'C:/Research/ProjectB')
  assert.equal(ui.element('#project-sync-status').hidden, false)
  assert.equal(ui.element('#project-sync-status').dataset.state, 'syncing')
  assert.equal(ui.element('#project-select').getAttribute('aria-busy'), 'true')
  assert.equal(ui.element('#project-select').title, 'Project B\nC:/Research/ProjectB', 'The target name must not expose the previous workspace as its tooltip')
  assert.equal(ui.element('#project-sync-status').title, 'C:/Research/ProjectB')
  assert.equal(request.origin, ui.location.origin)
  assert.equal(ui.storage.get('autoqsar.project'), 'A')
  assert.match(ui.element('#content').innerHTML, /Aligning your research project/)
  assert.equal(ui.calls.filter(call => call.path.endsWith('/projects')).length, mappings)
  await ui.projectMessage({ type: 'state', revision: 2, workspace: 'C:/Research/ProjectA', sessionId: 'old-native' })
  assert.equal(ui.calls.filter(call => call.path.endsWith('/projects')).length, mappings)
  await ui.projectMessage({ type: 'state', revision: 3, workspace: request.data.workspace, sessionId: 'restored-B', requestId: request.data.requestId })
  await selecting
  assert.equal(ui.storage.get('autoqsar.project'), 'B')
  assert.equal(ui.element('#project-sync-status').hidden, true)
  assert.equal(ui.element('#project-select').getAttribute('aria-busy'), 'false')
  assert.equal(ui.messages.filter(item => item.data.type === 'select').length, 1)
  assert.equal(ui.srcWrites(), 1)
})

test('rapid outer selections ignore the superseded acknowledgement and error', async () => {
  const ui = await launch('#records', 'en', { initialWorkspace: 'C:/Research/ProjectA' })
  const first = ui.change('project-select', 'B')
  const obsolete = ui.messages.findLast(item => item.data.type === 'select').data
  const second = ui.change('project-select', 'A')
  const current = ui.messages.findLast(item => item.data.type === 'select').data
  assert.notEqual(current.requestId, obsolete.requestId)
  ui.projectMessage({ type: 'error', requestId: obsolete.requestId, message: 'Late B failure' })
  await ui.projectMessage({ type: 'state', revision: 2, workspace: obsolete.workspace, requestId: obsolete.requestId })
  assert.match(ui.element('#content').innerHTML, /Aligning your research project/)
  await ui.projectMessage({ type: 'state', revision: 3, workspace: current.workspace, requestId: current.requestId })
  await Promise.all([first, second])
  assert.equal(ui.storage.get('autoqsar.project'), 'A')
  assert.ok(!ui.calls.some(call => call.path.endsWith('/projects') && call.body.workspace === obsolete.workspace))
  assert.doesNotMatch(ui.element('#notice').textContent, /Late B failure|superseded/)
})

test('explicit native and outer clears produce an empty project without creating a replacement session', async () => {
  for (const fromOuter of [false, true]) {
    const ui = await launch('#records', 'en', { initialWorkspace: 'C:/Research/ProjectA' })
    const selecting = fromOuter ? ui.change('project-select', '') : undefined
    const requestId = fromOuter ? ui.messages.findLast(item => item.data.type === 'select').data.requestId : undefined
    if (fromOuter) assert.equal(ui.messages.findLast(item => item.data.type === 'select').data.workspace, null)
    await ui.projectMessage({ type: 'state', revision: 2, workspace: null, sessionId: null, ...(requestId ? { requestId } : {}) })
    await selecting
    assert.equal(ui.storage.get('autoqsar.project'), '')
    assert.ok(ui.element('#content').innerHTML.includes(translate('en', 'emptyNoProject')))
    assert.equal(ui.calls.filter(call => call.path.endsWith('/projects')).length, 1, 'Clearing must not map a fake directory')
    assert.equal(ui.messages.filter(item => item.data.type === 'select').length, fromOuter ? 1 : 0)
  }
})

test('a failed selection returns to the reported native workspace and leaves no phantom target records', async () => {
  const ui = await launch('#records', 'en', { initialWorkspace: 'C:/Research/ProjectA' })
  const selecting = ui.change('project-select', 'B')
  const request = ui.messages.findLast(item => item.data.type === 'select').data
  ui.projectMessage({ type: 'error', requestId: request.requestId, message: 'The target folder is unavailable.' })
  await selecting
  assert.match(ui.element('#notice').textContent, /target folder is unavailable/)
  await ui.projectMessage({ type: 'state', revision: 2, workspace: 'C:/Research/ProjectA', sessionId: 'actual-A' })
  assert.equal(ui.storage.get('autoqsar.project'), 'A')
  assert.match(ui.element('#project-select').innerHTML, /value="A" selected/)
  assert.equal(ui.element('#project-sync-status').textContent, translate('en', 'projectAligned'))
  assert.ok(!ui.calls.some(call => call.path.includes('projectId=B')))
})

test('a retired iframe bridge cannot reclaim project authority after a reload', async () => {
  const ui = await launch('#records', 'en', { initialWorkspace: 'C:/Research/ProjectA' })
  ui.frameLoad()
  assert.match(ui.element('#content').innerHTML, /Aligning your research project/)
  ui.projectMessage({ type: 'ready', bridgeId: 'replacement-bridge' })
  await ui.projectMessage({ type: 'state', bridgeId: 'replacement-bridge', revision: 1, workspace: 'C:/Research/ProjectB' })
  await ui.projectMessage({ type: 'state', revision: 99, workspace: 'C:/Research/ProjectA' })
  ui.projectMessage({ type: 'ready' })
  await ui.projectMessage({ type: 'state', revision: 100, workspace: 'C:/Research/ProjectA' })
  assert.equal(ui.storage.get('autoqsar.project'), 'B')
  assert.match(ui.element('#project-select').innerHTML, /value="B" selected/)
})

test('failed records loading after a native switch leaves a visible retry state instead of a completed spinner', async () => {
  const ui = await launch('#records', 'en', { initialWorkspace: 'C:/Research/ProjectA' })
  ui.failState('B')
  const selecting = ui.change('project-select', 'B')
  const request = ui.messages.findLast(item => item.data.type === 'select').data
  await ui.projectMessage({ type: 'state', revision: 2, workspace: request.workspace, requestId: request.requestId })
  await selecting
  const content = ui.element('#content').innerHTML
  assert.doesNotMatch(content, /Aligning your research project/)
  assert.match(content, /data-action="(?:project-retry|refresh)"/)
  assert.doesNotMatch(content, /data-id="node-A"/)
  assert.match(ui.element('#notice').textContent, /Research records could not be loaded/)
  assert.notEqual(ui.element('#project-sync-status').textContent, translate('en', 'projectAligned'))
  assert.equal(ui.element('#project-sync-status').hidden, false, 'A failed alignment remains visible after header simplification')
  assert.equal(ui.element('#project-sync-status').dataset.state, 'error')
  ui.recoverState('B')
  await ui.projectMessage({ type: 'state', revision: 3, workspace: request.workspace })
  assert.equal(ui.storage.get('autoqsar.project'), 'B')
  assert.match(ui.element('#content').innerHTML, /data-id="node-B"/)
})

test('a live native bridge which handshakes before iframe load keeps its project authority', async () => {
  const ui = await launch('#records', 'en', { initialWorkspace: 'C:/Research/ProjectA' })
  ui.element('#harness-frame').contentWindow.__AUTOQSAR_PROJECT_BRIDGE__ = { bridgeId: 'fixture-bridge' }
  const before = ui.element('#content').innerHTML
  ui.frameLoad()
  assert.equal(ui.element('#content').innerHTML, before)
  assert.equal(ui.storage.get('autoqsar.project'), 'A')
  assert.equal(ui.pendingTimers(20_000), 0)
  ui.projectMessage({ type: 'ready' })
  await ui.projectMessage({ type: 'state', revision: 2, workspace: 'C:/Research/ProjectB' })
  assert.equal(ui.storage.get('autoqsar.project'), 'B')
  assert.match(ui.element('#content').innerHTML, /data-id="node-B"/)
  assert.equal(ui.srcWrites(), 1)
})

test('unavailable exact folders retain clearly labelled history, while other paths and realpath retargets do not borrow it', async () => {
  for (const code of ['ENOENT', 'ENOTDIR', 'EACCES']) {
    const ui = await launch('#records', 'en', { handshake: false })
    const workspace = 'c:\\research\\projecta\\'
    ui.mappingResult(workspace, { error: 'Directory unavailable', code })
    ui.projectMessage({ type: 'ready' })
    await ui.projectMessage({ type: 'state', revision: 1, workspace })
    assert.equal(ui.calls.filter(call => call.path.endsWith('/projects')).length, 1, 'Real filesystem mapping must precede historical fallback')
    assert.equal(ui.storage.get('autoqsar.project'), 'A')
    assert.equal(ui.element('#project-sync-status').textContent, translate('en', 'projectUnavailable'))
    assert.equal(ui.element('#project-sync-status').hidden, false)
    assert.equal(ui.element('#project-sync-status').dataset.state, 'unavailable')
    assert.match(ui.element('#content').innerHTML, /data-id="node-A"/)
  }
  for (const [workspace, code] of [['C:/Other/ProjectA', 'ENOENT'], ['C:/Research/ProjectA', 'EIO']]) {
    const ui = await launch('#records', 'en', { handshake: false })
    ui.mappingResult(workspace, { error: 'Unavailable mapping', code })
    ui.projectMessage({ type: 'ready' })
    await ui.projectMessage({ type: 'state', revision: 1, workspace })
    assert.equal(ui.element('#project-sync-status').textContent, translate('en', 'projectSyncFailed'))
    assert.doesNotMatch(ui.element('#content').innerHTML, /data-id="node-A"/)
    assert.ok(!ui.calls.some(call => call.path.includes('projectId=')))
  }
  const retargeted = await launch('#records', 'en', { handshake: false })
  retargeted.mappingResult('C:/Research/ProjectA', { result: { id: 'B', name: 'Project B', workspace: 'C:/Research/ProjectB' } })
  retargeted.projectMessage({ type: 'ready' })
  await retargeted.projectMessage({ type: 'state', revision: 1, workspace: 'C:/Research/ProjectA' })
  assert.equal(retargeted.storage.get('autoqsar.project'), 'B')
  assert.equal(retargeted.element('#project-sync-status').textContent, translate('en', 'projectAligned'))
  assert.match(retargeted.element('#content').innerHTML, /data-id="node-B"/)
  assert.ok(!retargeted.calls.some(call => call.path.includes('projectId=A')))
})

test('slow mapping recovers after its timeout and acknowledged mapping does not time out during records loading', async () => {
  for (const hold of ['mapping', 'records']) {
    const ui = await launch('#records', 'en', { initialWorkspace: 'C:/Research/ProjectA' })
    if (hold === 'mapping') ui.holdMapping('C:/Research/ProjectB')
    else ui.holdState('B')
    const selecting = ui.change('project-select', 'B')
    const request = ui.messages.findLast(item => item.data.type === 'select').data
    const acknowledgement = ui.projectMessage({ type: 'state', revision: 2, workspace: request.workspace, requestId: request.requestId })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(ui.pendingTimers(20_000), hold === 'mapping' ? 1 : 0)
    ui.fireTimers(20_000)
    if (hold === 'mapping') {
      await selecting
      assert.equal(ui.element('#project-sync-status').textContent, translate('en', 'projectSyncFailed'))
      ui.resolveMapping('C:/Research/ProjectB')
    } else {
      assert.doesNotMatch(ui.element('#notice').textContent, /Project switching has not completed/)
      ui.resolveState('B')
    }
    await Promise.all([acknowledgement, selecting])
    assert.equal(ui.storage.get('autoqsar.project'), 'B')
    assert.equal(ui.element('#project-sync-status').textContent, translate('en', 'projectAligned'))
    assert.match(ui.element('#content').innerHTML, /data-id="node-B"/)
  }
})

test('chat hides the old workspace while switching and restores the same frame only after the new project is acknowledged', async () => {
  const ui = await launch('#chat', 'en', { initialWorkspace: 'C:/Research/ProjectA' })
  assert.equal(ui.element('#chat-panel').hidden, false)
  const selecting = ui.change('project-select', 'B')
  const request = ui.messages.findLast(item => item.data.type === 'select').data
  assert.equal(ui.element('#chat-panel').hidden, true)
  assert.equal(ui.element('#content').hidden, false)
  assert.ok(ui.element('#content').innerHTML.includes(translate('en', 'projectSyncing')))
  await ui.projectMessage({ type: 'state', revision: 2, workspace: 'C:/Research/ProjectA' })
  assert.equal(ui.element('#chat-panel').hidden, true, 'Unacknowledged old chat must remain inaccessible')
  await ui.projectMessage({ type: 'state', revision: 3, workspace: request.workspace, requestId: request.requestId })
  await selecting
  assert.equal(ui.element('#chat-panel').hidden, false)
  assert.equal(ui.storage.get('autoqsar.project'), 'B')
  assert.equal(ui.srcWrites(), 1, 'Project switching must not reload and erase native chat drafts')
  await ui.projectMessage({ type: 'state', revision: 4, workspace: null })
  assert.equal(ui.element('#chat-panel').hidden, true)
  assert.ok(ui.element('#content').innerHTML.includes(translate('en', 'chatChooseProject')))
})

test('creating a project sends only user metric definitions and waits for the same workspace acknowledgement', async () => {
  const ui = await launch('#chat')
  await ui.action('project-new')
  const markup = ui.element('#dialog-body').innerHTML
  assert.match(markup, /data-form="project-create"/)
  assert.match(markup, /name="metricName" value=""/)
  assert.doesNotMatch(markup, /value="(?:RMSE|R2|MAE|ROC-AUC)"/)
  const form = ui.form('project-create', { name: 'Assay study', metricName: ['Custom error', 'Custom utility'], metricDirection: ['minimize', 'maximize'], metricUnit: ['nM', ''], metricDescription: ['Fixed paired test', 'Defined utility'] })
  const saving = ui.submitForm(form)
  await new Promise(resolve => setImmediate(resolve))
  const create = ui.calls.find(item => item.path.endsWith('/project/create'))
  assert.deepEqual(create.body, { name: 'Assay study', research: researchModeUI.readResearchForm(new Map()), metrics: [{ name: 'Custom error', direction: 'minimize', unit: 'nM', description: 'Fixed paired test' }, { name: 'Custom utility', direction: 'maximize', unit: '', description: 'Defined utility' }] })
  const request = ui.messages.findLast(item => item.data.type === 'select').data
  assert.equal(request.workspace, 'C:/AppHome/autoqsar/workspaces/project-created')
  assert.equal(ui.element('#chat-panel').hidden, true)
  assert.equal(ui.element('#detail-dialog').open, true)
  await ui.projectMessage({ type: 'state', revision: 2, workspace: request.workspace, requestId: request.requestId })
  await saving
  assert.equal(form.error.textContent, '')
  assert.equal(ui.storage.get('autoqsar.project'), 'C')
  assert.equal(ui.element('#detail-dialog').open, false)
  assert.equal(ui.element('#chat-panel').hidden, false)
})

test('a created project survives failed chat attachment and retry cannot create or edit another project', async () => {
  const ui = await launch('#chat')
  await ui.action('project-new')
  const form = ui.form('project-create', { name: 'Existing directory study', workspace: 'C:/Research/BoundStudy', metricName: ['Objective'], metricDirection: ['maximize'], metricUnit: [''], metricDescription: [''] })
  const first = ui.submitForm(form)
  await new Promise(resolve => setImmediate(resolve))
  const failed = ui.messages.findLast(item => item.data.type === 'select').data
  ui.projectMessage({ type: 'error', requestId: failed.requestId, message: 'Workspace connection failed' })
  await first
  assert.match(form.error.textContent, /Workspace connection failed/)
  assert.ok(form.dataset.createdProject)
  assert.ok(form.controls.every(control => control.disabled), 'Creation fields must lock after the project already exists')
  assert.equal(form.submit.textContent, translate('en', 'reconnect'))
  const retry = ui.submitForm(form)
  await new Promise(resolve => setImmediate(resolve))
  const resumed = ui.messages.findLast(item => item.data.type === 'select').data
  assert.notEqual(resumed.requestId, failed.requestId)
  assert.equal(resumed.workspace, 'C:/Research/BoundStudy')
  assert.equal(ui.calls.filter(item => item.path.endsWith('/project/create')).length, 1)
  await ui.projectMessage({ type: 'state', revision: 2, workspace: resumed.workspace, requestId: resumed.requestId })
  await retry
  assert.equal(form.error.textContent, '')
  assert.equal(ui.element('#chat-panel').hidden, false)
  assert.equal(ui.storage.get('autoqsar.project'), 'C')
})

test('a delayed project creation cannot take over another project selected after its dialog was closed', async () => {
  const ui = await launch('#chat', 'en', { initialWorkspace: 'C:/Research/ProjectA' })
  let finishCreation
  ui.respond('project/create', () => new Promise(resolve => { finishCreation = resolve }))
  await ui.action('project-new')
  const form = ui.form('project-create', { name: 'Created in background', metricName: ['Objective'], metricDirection: ['minimize'] }, { project: 'A' })
  const saving = ui.submitForm(form)
  await ui.action('close-dialog')
  form.isConnected = false
  const selecting = ui.change('project-select', 'B')
  const request = ui.messages.findLast(item => item.data.type === 'select').data
  await ui.projectMessage({ type: 'state', revision: 2, workspace: request.workspace, requestId: request.requestId })
  await selecting
  const selectionsBeforeResult = ui.messages.filter(item => item.data.type === 'select').length
  finishCreation({ result: { id: 'C', name: 'Created in background', workspace: 'C:/AppHome/new-project', metrics: [{ name: 'Objective', direction: 'minimize', unit: '', description: '' }], config_revision: 1 } })
  await new Promise(resolve => setImmediate(resolve))
  const selectionsAfterResult = ui.messages.filter(item => item.data.type === 'select')
  if (selectionsAfterResult.length > selectionsBeforeResult) ui.projectMessage({ type: 'error', requestId: selectionsAfterResult.at(-1).data.requestId, message: 'Clean up unwanted stale selection' })
  await saving
  assert.equal(selectionsAfterResult.length, selectionsBeforeResult, 'A completed background create must not undo a newer user project choice')
  assert.equal(ui.storage.get('autoqsar.project'), 'B')
  assert.equal(ui.element('#chat-panel').hidden, false)
})

test('legacy metric settings remain editable and conflicts keep the original form and revision for review', async () => {
  const ui = await launch('#records', 'en', { initialWorkspace: 'C:/Research/ProjectA' })
  assert.equal(ui.element('#project-settings').hidden, false)
  await ui.action('project-settings')
  assert.match(ui.element('#dialog-body').innerHTML, /data-form="project-settings" data-existing-project="true" data-project="A" data-revision="0"/)
  assert.match(ui.element('#dialog-body').innerHTML, /name="metricName" value=""/)
  ui.respond('project/settings', { error: 'Project settings changed in another view.', status: 409 })
  const form = ui.form('project-settings', { name: 'Renamed A', metricName: ['User score'], metricDirection: ['maximize'], metricUnit: ['score'], metricDescription: ['Use held-out evaluation'] }, { project: 'A', revision: '0' })
  await ui.submitForm(form)
  assert.deepEqual(ui.calls.find(item => item.path.endsWith('/project/settings')).body, { projectId: 'A', name: 'Renamed A', research: researchModeUI.readResearchForm(new Map()), metrics: [{ name: 'User score', direction: 'maximize', unit: 'score', description: 'Use held-out evaluation' }], expect_revision: 0 })
  assert.match(form.error.textContent, /changed in another view/)
  assert.equal(ui.element('#detail-dialog').open, true)
  assert.equal(form.dataset.revision, '0')
  assert.equal(form.controls.find(input => input.name === 'metricName').value, 'User score')
  assert.equal(form.submit.disabled, false)
  const empty = ui.form('project-create', { name: 'Missing metric' })
  await ui.submitForm(empty)
  assert.equal(empty.error.textContent, translate('en', 'oneMetricRequired'))
  assert.equal(ui.calls.filter(item => item.path.endsWith('/project/create')).length, 0)
})

test('single metric dropdown survives language and refresh while project changes reset to that project’s definitions', async () => {
  const metrics = [{ name: 'Custom loss', direction: 'minimize', unit: '' }, { name: 'Custom benefit', direction: 'maximize', unit: 'score' }]
  const points = metrics.map((metric, index) => ({ id: `point-${index}`, metric: metric.name, direction: metric.direction, unit: metric.unit, endpoint: 'Assay', evaluation: 'Held-out split', iteration: 1, value: index, label: `Observed ${index}`, node_id: 'node-A', node_revision: 3 }))
  const ui = await launch('#records', 'en', { initialWorkspace: 'C:/Research/ProjectA', projectOverrides: { A: { metrics, config_revision: 2 }, B: { metrics: [{ name: 'B objective', direction: 'maximize', unit: '' }], config_revision: 1 } }, performancePoints: { A: points } })
  assert.equal([...ui.element('#content').innerHTML.matchAll(/<svg class="performance-chart"/g)].length, 1)
  await ui.metricSelection([])
  assert.doesNotMatch(ui.element('#content').innerHTML, /<svg class="performance-chart"/)
  await ui.change('language-select', 'zh')
  await ui.action('refresh')
  assert.doesNotMatch(ui.element('#content').innerHTML, /data-performance-metric value="[^"]+" checked|<svg class="performance-chart"/)
  await ui.metricSelection(['Custom benefit'])
  assert.match(ui.element('#content').innerHTML, /option value="Custom benefit" selected/)
  assert.equal([...ui.element('#content').innerHTML.matchAll(/<svg class="performance-chart"/g)].length, 1)
  const selecting = ui.change('project-select', 'B')
  const request = ui.messages.findLast(item => item.data.type === 'select').data
  await ui.projectMessage({ type: 'state', revision: 2, workspace: request.workspace, requestId: request.requestId })
  await selecting
  assert.match(ui.element('#content').innerHTML, /option value="B objective" selected/)
  assert.doesNotMatch(ui.element('#content').innerHTML, /Custom loss|Custom benefit|Observed 0|Observed 1/)
})

test('a stale metric configuration rejects result saving without clearing the measured draft or claiming success', async () => {
  const ui = await launch('#records', 'en', { initialWorkspace: 'C:/Research/ProjectA', projectOverrides: { A: { metrics: [{ name: 'Objective', direction: 'minimize', unit: 'u' }], config_revision: 3 } } })
  const form = ui.form('performance', { node_ref: '["node-A",3]', model: 'Measured experiment', endpoint: 'Endpoint', evaluation: 'Evaluation', metric: 'Objective', value: '0', direction: 'minimize', unit: 'u' }, { project: 'A' })
  ui.element('#dialog-body').querySelector = selector => selector === 'form' ? form : null
  await ui.action('performance-new')
  assert.equal(Number(form.dataset.configRevision), 3, 'The actual form-opening handler must pin the loaded project configuration')
  ui.respond('performance', { error: 'Project metric configuration changed; read the current project before recording performance.', status: 409 })
  await ui.submitForm(form)
  const submitted = ui.calls.find(item => item.path.endsWith('/performance') && item.body)
  assert.equal(submitted.body.expect_config_revision, 3)
  assert.equal(submitted.body.value, 0)
  assert.equal(submitted.body.node_revision, 3)
  assert.match(form.error.textContent, /metric configuration changed/)
  assert.equal(ui.element('#detail-dialog').open, true)
  assert.equal(form.controls.find(input => input.name === 'value').value, '0')
  assert.equal(form.submit.disabled, false)
  assert.doesNotMatch(ui.element('#notice').textContent, /Saved/)
})

test('research graph is primary and uncluttered by review labels, a pending record says so in its detail, and child creation persists the selected parent', async () => {
  const ui = await launch('#records', 'en', { initialWorkspace: 'C:/Research/ProjectA' })
  assert.match(ui.element('#content').innerHTML, /research-memory-main[\s\S]*research-graph[\s\S]*research-memory-performance/)
  assert.doesNotMatch(ui.element('#content').innerHTML, /Unreviewed|Needs review|Pending review|data-filter="unreviewed"/)
  await ui.action('node-child', 'node-A')
  assert.match(ui.element('#dialog-body').innerHTML, /name="parent_id"[\s\S]*value="node-A" selected/)
  await ui.submit('node', { title: 'Derived observation', body: 'A related result', parent_id: 'node-A', chapter_id: '', kind: 'finding' }, { mode: 'new', project: 'A' })
  assert.equal(ui.calls.find(item => item.path.endsWith('/nodes') && item.body).body.parent_id, 'node-A')
  const unreviewed = { id: 'node-A', title: 'Existing record', body: 'Saved finding', kind: 'finding', review_state: 'unreviewed', revision: 1, source_event_ids: [], updated_at: '2026-10-01T00:00:00Z' }
  ui.respond('node', { node: unreviewed, revisions: [unreviewed], sources: [] })
  await ui.action('node-open', 'node-A')
  // The legacy stored value and the current pending_review value both read as the paper's pending-review state.
  assert.match(ui.element('#dialog-body').innerHTML, /Pending review/)
  assert.doesNotMatch(ui.element('#dialog-body').innerHTML, /Unreviewed|Needs review/)
  assert.match(ui.element('#dialog-body').innerHTML, /data-action="node-child"/)
  await ui.action('node-edit')
  const parentSelect = ui.element('#dialog-body').innerHTML.match(/<select id="field-parent_id"[\s\S]*?<\/select>/)?.[0]
  assert.ok(parentSelect)
  assert.doesNotMatch(parentSelect, /value="node-A"/, 'A node cannot choose itself as parent')
  await ui.submit('node', { title: 'Updated record', body: 'Saved finding', parent_id: '', chapter_id: '', kind: 'finding' }, { mode: 'edit', id: 'node-A', revision: '1', project: 'A' })
  assert.equal(ui.calls.find(item => item.path.endsWith('/nodes/review') && item.body).body.parent_id, null)
})

test('recording after dropdown selection uses the visible metric and safely selects the newly saved result', async () => {
  const metrics = [{ name: 'Custom loss', direction: 'minimize', unit: '' }, { name: 'Custom benefit', direction: 'maximize', unit: '' }]
  const points = metrics.map((metric, index) => ({ id: `p-${index}`, metric: metric.name, direction: metric.direction, unit: '', endpoint: 'Assay', evaluation: 'Fixed split', iteration: 1, value: index, label: `Model ${index}`, node_id: 'node-A', node_revision: 3 }))
  const ui = await launch('#records', 'en', { initialWorkspace: 'C:/Research/ProjectA', projectOverrides: { A: { metrics, config_revision: 1 } }, performancePoints: { A: points } })
  await ui.metricSelection(['Custom loss'])
  await ui.action('performance-new')
  assert.match(ui.element('#dialog-body').innerHTML, /value="Custom loss"[^>]* selected/)
  ui.respond('performance', body => body.node_id ? { result: points[1] } : { points })
  await ui.submit('performance', { node_ref: '["node-A",3]', model: 'Measured new model', endpoint: 'Assay', evaluation: 'Fixed split', metric: 'Custom benefit', value: '1', direction: 'maximize', unit: '' }, { project: 'A', configRevision: '1' })
  assert.match(ui.element('#content').innerHTML, /option value="Custom benefit" selected/)
  assert.equal([...ui.element('#content').innerHTML.matchAll(/<svg class="performance-chart"/g)].length, 1)
})


test('source activity shows paired readable summaries and folds raw runtime details', async () => {
  const call = { id: 'call', type: 'tool/call', session_id: 's', role: 'ORCHESTRATOR', created_at: '2026-10-01T00:00:00Z', payload: { data: { callId: 'c', name: 'qsar_knowledge_search' } } }
  const result = { id: 'result', type: 'tool/result', session_id: 's', role: 'ORCHESTRATOR', created_at: '2026-10-01T00:00:01Z', summary: '[{"title":"A prior"}]', payload: { data: { message: { source: { callId: 'c' }, content: [{ type: 'tool-result', isError: false, content: [{ type: 'text', text: '[{"title":"A prior"}]' }] }] } } } }
  const technical = { id: 'context', type: 'user/message', created_at: '2026-10-01T00:00:00Z', summary: 'Current runtime context. UNREADABLE_PAYLOAD', payload: { message_source: 'plugin' } }
  const ui = await launch('#records/events', 'en', { initialWorkspace: 'C:/Research/ProjectA', eventFixtures: [call, result, technical] })
  await ui.action('record-filter', null, { filter: 'events' })
  const html = ui.element('#content').innerHTML
  assert.match(html, /Search prior knowledge/)
  assert.match(html, /1 results/)
  assert.doesNotMatch(html, /UNREADABLE_PAYLOAD|data-id="call"/)
  assert.match(html, /<details class="event-technical-group">/)
  await ui.action('event-open', 'result')
  const detail = ui.element('#dialog-body').innerHTML
  assert.match(detail, /Technical details/)
  assert.match(detail, /qsar_knowledge_search/)
  assert.match(detail, /A prior/)
})

test('artifact links are drawn in the research map and listed in a record, with the pending-review state in its detail', async () => {
  const records = [
    { id: 'n-run', title: 'EXECUTE run', body: 'Wrote predictions.', kind: 'procedure', revision: 1, review_state: 'pending_review', source_event_ids: [], updated_at: '2026-10-01T00:00:00Z', parent_id: null },
    { id: 'n-eval', title: 'EVALUATE recompute', body: 'Recomputed MAE.', kind: 'finding', revision: 1, review_state: 'confirmed', source_event_ids: [], updated_at: '2026-10-01T00:00:01Z', parent_id: null },
  ]
  const lineage = { artifacts: [], edges: [{ artifact: 'out/pred.csv', from: 'n-run', to: 'n-eval', content_match: false }] }
  const ui = await launch('#records', 'en', { initialWorkspace: 'C:/Research/ProjectA', nodeFixtures: records, lineage })
  const graph = ui.element('#content').innerHTML
  assert.equal((graph.match(/research-graph-link-artifact/g) || []).length, 1)
  assert.match(graph, /1 artifact links/)
  assert.doesNotMatch(graph, /Pending review/, 'The map stays free of review labels')
  const artifacts = [{ path: 'out/pred.csv', role: 'output', verification: 'file-fingerprint', sha256: 'a'.repeat(64) }]
  ui.respond('node', { node: { ...records[0], artifacts }, revisions: [records[0]], sources: [], artifact_links: { produced_for: [{ node_id: 'n-eval', title: 'EVALUATE recompute', artifact: 'out/pred.csv', content_match: false }], consumed_from: [] } })
  await ui.action('node-open', 'n-run')
  const detail = ui.element('#dialog-body').innerHTML
  assert.match(detail, /Pending review/)
  assert.match(detail, /Artifacts and files/)
  assert.match(detail, /<code class="artifact-path">out\/pred\.csv<\/code>/)
  assert.match(detail, /SHA-256 aaaaaaaaaaaa…/)
  assert.match(detail, /Files created here were used by[\s\S]*data-id="n-eval"[\s\S]*File content changed/)
  ui.respond('node', { node: records[1], revisions: [records[1]], sources: [] })
  await ui.action('node-open', 'n-eval')
  assert.doesNotMatch(ui.element('#dialog-body').innerHTML, /Artifacts and files/, 'A record without artifacts shows no empty section')
})

test('settings offer a Zotero preset that only pre-fills the form, with a live connection status', async () => {
  const preset = { id: 'zotero', name: 'zotero', transport: 'stdio', command: 'zotero-mcp', args: ['serve'], env: { ZOTERO_LOCAL: 'true' } }
  const notConnected = await launch('#settings/tools', 'en', { initialWorkspace: 'C:/Research/ProjectA', extensionsFixture: { mcpServers: [], skills: [], plugins: [], presets: [preset], literature: { zotero: [] } } })
  assert.match(notConnected.element('#content').innerHTML, /data-action="mcp-preset" data-id="zotero"/)
  assert.match(notConnected.element('#content').innerHTML, /Zotero not connected/)
  assert.match(notConnected.element('#content').innerHTML, /Literature access/)
  await notConnected.action('mcp-preset', 'zotero')
  const form = notConnected.element('#dialog-body').innerHTML
  assert.match(form, /value="zotero"/)
  assert.match(form, /zotero-mcp/)
  assert.match(form, /ZOTERO_LOCAL/)
  assert.equal(notConnected.calls.some(call => call.path.includes('/extensions/mcp')), false, 'Opening the preset saves nothing')
  const connected = await launch('#settings/tools', 'en', { initialWorkspace: 'C:/Research/ProjectA', extensionsFixture: { mcpServers: [], skills: [], plugins: [], presets: [preset], literature: { zotero: ['mcp__zotero__a', 'mcp__zotero__b'] } } })
  assert.match(connected.element('#content').innerHTML, /Zotero connected \(2 tools\)/)
  // An already stored server of that name is opened for editing instead of a duplicate.
  const stored = { id: 'stored-id', name: 'zotero', transport: 'stdio', command: 'zotero-mcp', args: ['serve'], env: { ZOTERO_LOCAL: '[stored]' }, enabled: true }
  const editing = await launch('#settings/tools', 'en', { initialWorkspace: 'C:/Research/ProjectA', extensionsFixture: { mcpServers: [stored], skills: [], plugins: [], presets: [preset], literature: { zotero: [] } } })
  await editing.action('mcp-preset', 'zotero')
  assert.match(editing.element('#dialog-body').innerHTML, /data-id="stored-id"/)
})

test('literature access shows what is really connected, what is missing and the next step, on the tools page and the overview', async () => {
  const preset = { id: 'zotero', name: 'zotero', transport: 'stdio', command: 'zotero-mcp', args: ['serve'], env: { ZOTERO_LOCAL: 'true' } }
  const tools = (extensions, literature) => launch('#settings/tools', 'en', { initialWorkspace: 'C:/Research/ProjectA', extensionsFixture: { mcpServers: [], skills: [], plugins: [], presets: [preset], ...extensions, literature } })
  const nothing = (await tools({}, { zotero: [], zotero_local_api: 'unreachable', web_search: { ready: false } })).element('#content').innerHTML
  assert.match(nothing, /Not connected\. You can install it with one click \(optional\)/)
  assert.match(nothing, /data-action="mcp-preset"/)
  assert.match(nothing, /Key missing/)
  assert.match(nothing, /Web search needs a search API key entered under Settings/)
  assert.doesNotMatch(nothing, /deepseek/i, 'the tools page names no vendor')
  // Saved but not running yet: says to restart, and explains an unreachable local API.
  const stored = { id: 'stored-id', name: 'zotero', transport: 'stdio', command: 'zotero-mcp', args: ['serve'], env: { ZOTERO_LOCAL: '[stored]' }, enabled: true }
  const saved = (await tools({ mcpServers: [stored] }, { zotero: [], zotero_local_api: 'unreachable', web_search: { ready: true }, web_fetch: { ready: true } })).element('#content').innerHTML
  assert.match(saved, /Saved; connects after a restart/)
  assert.match(saved, /Zotero local API is not responding: open Zotero/)
  assert.match(saved, /data-action="mcp-edit" data-id="stored-id"/)
  assert.doesNotMatch(saved, /data-action="mcp-preset"/)
  assert.match(saved, />Ready</)
  assert.match(saved, /Uses your search API and returns snippets and links\. Each search is a model call billed in tokens to your search service account/)
  assert.match(saved, /Web page fetch<\/h3>[\s\S]*?free and without a key\. Local, private and internal addresses are refused[\s\S]*?badge green">On</)
  // Connected: counts the tools and says the writers are withheld from the research assistant.
  const names = ['mcp__zotero__zotero_search_items', 'mcp__zotero__zotero_get_notes', 'mcp__zotero__zotero_update_item', 'mcp__zotero__zotero_delete_note']
  const connected = (await tools({ mcpServers: [stored] }, { zotero: names, zotero_local_api: 'reachable', web_search: { ready: null } })).element('#content').innerHTML
  assert.match(connected, /Zotero connected \(4 tools\)/)
  assert.match(connected, /4 tools; the 2 that change your library are never given to the research assistant/)
  assert.match(connected, /Zotero local API is reachable/)
  assert.match(connected, />Unknown</)
  assert.match(connected, /Web page fetch<\/h3>[\s\S]*?<span class="badge ">Unknown</)
  const fetchOff = (await tools({}, { zotero: [], zotero_local_api: 'unreachable', web_search: { ready: true }, web_fetch: { ready: false } })).element('#content').innerHTML
  assert.match(fetchOff, /Web page fetch<\/h3>[\s\S]*?badge gold">Off</)
  // The overview carries the same status in a compact card without the page-level add button.
  const overview = await launch('#overview', 'en', { initialWorkspace: 'C:/Research/ProjectA', literatureFixture: { zotero: [], zotero_local_api: 'unreachable', web_search: { ready: false } } })
  assert.match(overview.element('#content').innerHTML, /Literature access[\s\S]*Zotero library[\s\S]*Web search[\s\S]*Key missing/)
})

test('review state is useful without being noisy: counted on the overview, filterable in the list, quiet in overview rows', async () => {
  const records = [
    { id: 'p-1', title: 'Agent finding', body: 'Pending.', kind: 'finding', revision: 1, review_state: 'pending_review', source_event_ids: [], updated_at: '2026-10-01T00:00:03Z' },
    { id: 'p-2', title: 'Legacy finding', body: 'Legacy value.', kind: 'finding', revision: 1, review_state: 'unreviewed', source_event_ids: [], updated_at: '2026-10-01T00:00:02Z' },
    { id: 'c-1', title: 'Confirmed finding', body: 'Reviewed.', kind: 'finding', revision: 2, review_state: 'confirmed', human_protected: true, source_event_ids: [], updated_at: '2026-10-01T00:00:01Z' },
  ]
  const overview = await launch('#overview', 'en', { initialWorkspace: 'C:/Research/ProjectA', nodeFixtures: records })
  const html = overview.element('#content').innerHTML
  assert.match(html, /2 pending review/)
  assert.doesNotMatch(html, /Pending review<\/span>/, 'Overview rows do not repeat a badge on every pending record')
  assert.match(html, /badge green">Confirmed/)
  const list = await launch('#records', 'en', { initialWorkspace: 'C:/Research/ProjectA', nodeFixtures: records })
  await list.action('record-filter', null, { filter: 'list' })
  let content = list.element('#content').innerHTML
  assert.match(content, /data-review="pending"[^>]*>Pending review 2</)
  assert.equal((content.match(/class="record-card"/g) || []).length, 3)
  assert.equal((content.match(/badge pending/g) || []).length, 2, 'The state is a quiet outline badge')
  await list.action('review-filter', null, { review: 'pending' })
  content = list.element('#content').innerHTML
  assert.deepEqual([...content.matchAll(/class="record-card" data-action="node-open" data-id="([^"]+)"/g)].map(match => match[1]), ['p-1', 'p-2'])
  assert.match(content, /data-review="pending"[^>]*aria-pressed="true"/)
  await list.action('review-filter', null, { review: 'reviewed' })
  assert.deepEqual([...list.element('#content').innerHTML.matchAll(/class="record-card" data-action="node-open" data-id="([^"]+)"/g)].map(match => match[1]), ['c-1'])
  // With nothing pending there is nothing to filter, so no chips appear.
  const reviewed = await launch('#records', 'en', { initialWorkspace: 'C:/Research/ProjectA', nodeFixtures: [records[2]] })
  await reviewed.action('record-filter', null, { filter: 'list' })
  assert.doesNotMatch(reviewed.element('#content').innerHTML, /review-filters/)
})

const zoteroPin = { title: 'Zotero MCP', package: 'zotero-mcp-server', version: '0.13.2', size: 547690, license: 'MIT', copyright: 'Copyright (c) 2025 Zotero MCP Contributors', homepage: 'https://github.com/54yyyu/zotero-mcp', licenseUrl: 'https://github.com/54yyyu/zotero-mcp/blob/main/LICENSE', pythonMin: [3, 10] }
const zoteroState = (extra = {}) => ({ pinned: zoteroPin, python: { command: 'C:/Python312/python.exe', version: '3.12.3' }, existing: [], managed: { installed: false, version: null, executable: null, incomplete: false }, job: null, ...extra })
const zoteroPreset = { id: 'zotero', name: 'zotero', transport: 'stdio', command: 'zotero-mcp', args: ['serve'], env: { ZOTERO_LOCAL: 'true' } }
const zoteroTools = (install, extra = {}) => launch('#settings/tools', 'en', { initialWorkspace: 'C:/Research/ProjectA', extensionsFixture: { mcpServers: [], skills: [], plugins: [], presets: [zoteroPreset], literature: { zotero: [], zotero_local_api: 'unreachable', web_search: { ready: true } }, zotero_install: install, ...extra } })
const settle = async () => { for (let turn = 0; turn < 8; turn++) await new Promise(resolve => setImmediate(resolve)) }

test('the literature panel offers the right Zotero choice for what is on this computer', async () => {
  const fresh = (await zoteroTools(zoteroState())).element('#content').innerHTML
  assert.match(fresh, /data-action="zotero-install"[^>]*>Install Zotero MCP \(optional\)</)
  assert.match(fresh, /data-action="mcp-preset" data-id="zotero"[^>]*>Configure manually</)
  assert.doesNotMatch(fresh, /data-command=/)
  assert.doesNotMatch(fresh, /data-action="zotero-uninstall"/)
  const existing = (await zoteroTools(zoteroState({ existing: ['C:\\Tools\\zotero-mcp.exe'] }))).element('#content').innerHTML
  assert.match(existing, /Found zotero-mcp on this computer: C:\\Tools\\zotero-mcp\.exe\./)
  assert.match(existing, /data-action="mcp-preset" data-id="zotero" data-command="C:\\Tools\\zotero-mcp\.exe"[^>]*>Use the zotero-mcp already on this computer</)
  const stored = { id: 'stored-id', name: 'zotero', transport: 'stdio', command: 'C:/app/tools/zotero-mcp.exe', args: ['serve'], env: {}, enabled: true }
  const managed = (await zoteroTools(zoteroState({ managed: { installed: true, version: '0.13.2', executable: 'C:/app/tools/zotero-mcp.exe', incomplete: false } }), { mcpServers: [stored] })).element('#content').innerHTML
  assert.match(managed, /Installed v0\.13\.2 \(managed by QSAR-Evo\)/)
  assert.match(managed, /data-action="zotero-uninstall"[^>]*>Remove</)
  assert.doesNotMatch(managed, /data-action="zotero-install"/, 'Nothing to install once it is installed and saved')
  const unfinished = (await zoteroTools(zoteroState({ managed: { installed: false, version: null, executable: null, incomplete: true } }))).element('#content').innerHTML
  assert.match(unfinished, /The last installation did not finish; you can install again\./)
  assert.doesNotMatch((await zoteroTools(null)).element('#content').innerHTML, /data-action="zotero-install"/, 'Without installer facts there is no install button')
})

test('the install dialog is an informed consent: what, from where, license, location, needs, access, and an explicit tick', async () => {
  const ui = await zoteroTools(zoteroState())
  ui.respond('zotero', zoteroState())
  await ui.action('zotero-install')
  const dialog = ui.element('#dialog-body').innerHTML
  assert.equal(ui.element('#dialog-title').textContent, 'Install Zotero MCP')
  for (const fact of [/third-party open-source project/, /does not bundle or distribute it/, /downloads it from PyPI/, /zotero-mcp-server/, /0\.13\.2 \(fixed release; this package&#39;s SHA-256 is checked before installing\)/, /MIT · Copyright \(c\) 2025 Zotero MCP Contributors/, /private virtual environment/, /your system Python is not changed/, /Python 3\.12\.3 found/, /About 535 KB/, /prebuilt packages only/, /resolved by pip at install time and are not hash-pinned one by one/, /own licenses/, /\(such as scite\) send DOIs to a third-party service/, /Tools that change your library are not given to the research assistant/, /reads your library through Zotero&#39;s local interface/, /not affiliated with QSAR-Evo/, /trademark of the Corporation for Digital Scholarship/]) assert.match(dialog, fact)
  assert.match(dialog, /<a href="https:\/\/github\.com\/54yyyu\/zotero-mcp\/blob\/main\/LICENSE" target="_blank" rel="noopener noreferrer">View license<\/a>/)
  assert.match(dialog, /<a href="https:\/\/github\.com\/54yyyu\/zotero-mcp" target="_blank" rel="noopener noreferrer">Project page<\/a>/)
  assert.match(dialog, /id="zotero-consent"/)
  assert.doesNotMatch(dialog, /id="zotero-python"/, 'No Python path field when Python was found')
  // Without ticking the box nothing is sent.
  await ui.action('zotero-install-run')
  assert.equal(ui.calls.some(call => call.path.includes('/zotero/install')), false)
  assert.equal(ui.element('#zotero-consent-error').hidden, false)
  assert.match(ui.element('#dialog-body').innerHTML, /id="zotero-consent"/, 'The dialog stays open')
})

test('when Python is missing the dialog says so and lets the user name one', async () => {
  const ui = await zoteroTools(zoteroState({ python: null }))
  ui.respond('zotero', zoteroState({ python: null }))
  await ui.action('zotero-install')
  const dialog = ui.element('#dialog-body').innerHTML
  assert.match(dialog, /Python 3\.10 or newer was not found\. Install Python first, then come back\./)
  assert.match(dialog, /id="zotero-python"/)
  assert.match(dialog, /Python path \(optional\)/)
  ui.respond('zotero/install', { result: { state: 'running', step: 'python', log: [] } })
  ui.element('#zotero-consent').checked = true
  ui.element('#zotero-python').value = '  C:\\Python312\\python.exe '
  await ui.action('zotero-install-run')
  assert.deepEqual(ui.calls.find(call => call.path.includes('/zotero/install')).body, { accept: true, version: '0.13.2', python: 'C:\\Python312\\python.exe' })
})

test('installing shows live progress, ends with the restart instruction, and a failure offers a retry', async () => {
  const ui = await zoteroTools(zoteroState())
  ui.respond('zotero', zoteroState())
  await ui.action('zotero-install')
  ui.element('#zotero-consent').checked = true
  ui.respond('zotero/install', { result: { state: 'running', step: 'python', log: [] } })
  await ui.action('zotero-install-run')
  assert.deepEqual(ui.calls.find(call => call.path.includes('/zotero/install')).body, { accept: true, version: '0.13.2' }, 'Only the acceptance and the version are sent')
  let body = ui.element('#dialog-body').innerHTML
  assert.match(body, /Installing\. Keep this window open\./)
  assert.match(body, /data-state="current">Find Python</)
  // The next poll: download in progress, the earlier steps are done and the log tail is shown.
  ui.respond('zotero', zoteroState({ job: { state: 'running', step: 'download', log: ['== Downloading zotero-mcp-server 0.13.2 from the package index'] } }))
  ui.fireTimers(1500); await settle()
  body = ui.element('#dialog-body').innerHTML
  assert.match(body, /data-state="done">Find Python</)
  assert.match(body, /data-state="done">Create a private environment</)
  assert.match(body, /data-state="current">Download the package</)
  assert.match(body, /data-state="todo">Verify the SHA-256</)
  assert.match(body, /== Downloading zotero-mcp-server 0\.13\.2/)
  assert.equal(ui.pendingTimers(1500), 1, 'It keeps polling while the install runs')
  // Done: every step is marked, the restart instruction is shown, the page data is reloaded, polling stops.
  const extensionLoads = ui.calls.filter(call => call.path.endsWith('/extensions')).length
  ui.respond('zotero', zoteroState({ job: { state: 'done', step: 'done', log: ['== Installed. Restart the application to connect.'] } }))
  ui.fireTimers(1500); await settle()
  body = ui.element('#dialog-body').innerHTML
  assert.equal((body.match(/data-state="done"/g) || []).length, 8)
  assert.match(body, /It takes effect after a restart; open Zotero and allow other applications/)
  assert.match(body, /data-action="close-dialog"[^>]*>Close</)
  assert.equal(ui.pendingTimers(1500), 0)
  assert.ok(ui.calls.filter(call => call.path.endsWith('/extensions')).length > extensionLoads, 'The tools page is refreshed')
  // A failed run shows its own message, marks the failing step, and offers to try again.
  await ui.action('zotero-install')
  ui.element('#zotero-consent').checked = true
  await ui.action('zotero-install-run')
  ui.respond('zotero', zoteroState({ job: { state: 'failed', step: 'verify', error: 'The downloaded package does not match the pinned SHA-256; nothing was installed.', log: ['!! The downloaded package does not match the pinned SHA-256; nothing was installed.'] } }))
  ui.fireTimers(1500); await settle()
  body = ui.element('#dialog-body').innerHTML
  assert.match(body, /The installation failed and nothing half-installed was left behind\. The downloaded package does not match the pinned SHA-256/)
  assert.match(body, /data-state="failed">Verify the SHA-256</)
  assert.match(body, /data-action="zotero-install"[^>]*>Retry</)
})

test('a refused or failed start is reported in the dialog instead of being lost', async () => {
  const ui = await zoteroTools(zoteroState())
  ui.respond('zotero', zoteroState())
  await ui.action('zotero-install')
  ui.element('#zotero-consent').checked = true
  ui.respond('zotero/install', { error: 'An installation is already running.', status: 409 })
  await ui.action('zotero-install-run')
  const body = ui.element('#dialog-body').innerHTML
  assert.match(body, /An installation is already running\./)
  assert.doesNotMatch(body, /nothing half-installed/, 'A refused start is not an install that failed')
  assert.equal((body.match(/data-state="todo"/g) || []).length, 8)
  assert.match(body, /data-action="zotero-install"[^>]*>Retry</)
  assert.equal(ui.pendingTimers(1500), 0, 'A refused start is not polled')
})

test('removing the managed copy asks first and then reports the restart', async () => {
  const stored = { id: 'stored-id', name: 'zotero', transport: 'stdio', command: 'C:/app/tools/zotero-mcp.exe', args: ['serve'], env: {}, enabled: true }
  const ui = await zoteroTools(zoteroState({ managed: { installed: true, version: '0.13.2', executable: 'C:/app/tools/zotero-mcp.exe', incomplete: false } }), { mcpServers: [stored] })
  await ui.action('zotero-uninstall')
  assert.equal(ui.element('#dialog-title').textContent, 'Remove Zotero MCP')
  assert.match(ui.element('#dialog-body').innerHTML, /A zotero-mcp you installed yourself is not affected/)
  assert.equal(ui.calls.some(call => call.path.includes('/zotero/uninstall')), false, 'Asking does not remove anything')
  ui.respond('zotero/uninstall', { result: { removed: true, server_removed: true, server_kept: false, requiresRestart: true } })
  await ui.action('zotero-uninstall-run')
  assert.equal(ui.calls.filter(call => call.path.includes('/zotero/uninstall')).length, 1)
  assert.equal(ui.element('#detail-dialog').open, false)
  assert.match(ui.element('#notice').textContent, /Removed; takes effect after a restart/)
})

test('while Python is still being looked for the dialog says so instead of claiming it is missing', async () => {
  const ui = await zoteroTools(zoteroState({ python: null, probing: true }))
  ui.respond('zotero', zoteroState({ python: null, probing: true }))
  await ui.action('zotero-install')
  const dialog = ui.element('#dialog-body').innerHTML
  assert.match(dialog, /Checking for Python…/)
  assert.doesNotMatch(dialog, /was not found/)
  assert.doesNotMatch(dialog, /id="zotero-python"/)
})

const activityFixture = () => {
  const at = minute => new Date(Date.UTC(2026, 9, 4, 12, minute, 0)).toISOString()
  const dispatch = (role, run, start, end) => ({ id: `dispatch_${run}`, role, run_id: run, label: `${role} job`, status: 'completed', started_at: at(start), ended_at: at(end) })
  const message = (type, session, text, minute) => ({ id: `${session}-${type}`, created_at: at(minute), type, session_id: session, role: 'specialist', payload: { data: { message: { content: [{ type: 'text', text }] } }, message_source: type === 'user/message' ? 'user' : null } })
  return buildAgentActivity({
    dispatches: [dispatch('idea', 'i1', 1, 2), dispatch('execute', 'e1', 3, 4), dispatch('evaluate', 'v1', 5, 6), dispatch('idea', 'i2', 8, 9)],
    events: ['i1', 'e1', 'v1', 'i2'].flatMap((run, index) => [message('user/message', run, `TASK-${run}`, index), message('assistant/message', run, `RESULT-${run}`, index + 1)]),
  })
}

test('the multi-agent page is in the navigation, loads the project summary and shows the newest round open', async () => {
  const ui = await launch('', 'en', { initialWorkspace: 'C:/Research/ProjectA' })
  ui.respond('agents', activityFixture())
  assert.match(ui.element('#navigation').innerHTML, /href="#agents"[^>]*>.*?<span>Agents<\/span>/s)
  ui.route('#agents'); await settle()
  assert.ok(ui.calls.some(call => call.path === '/autoqsar/api/agents?projectId=A'))
  const page = ui.element('#content').innerHTML
  assert.match(page, /Multi-agent collaboration/)
  assert.match(page, /TASK-i2/)
  assert.match(page, /RESULT-i2/)
  assert.doesNotMatch(page, /TASK-i1/, 'The finished round starts folded')
  assert.equal(ui.element('#workspace-topbar').hidden, false, 'The project selector stays available on this page')
})

test('rounds and steps expand and fold on click, and the choice survives a refresh of the same data', async () => {
  const ui = await launch('', 'en', { initialWorkspace: 'C:/Research/ProjectA' })
  ui.respond('agents', activityFixture())
  ui.route('#agents'); await settle()
  await ui.action('agent-toggle', undefined, { key: 'r:1' })
  assert.match(ui.element('#content').innerHTML, /TASK-i1/)
  await ui.action('agent-toggle', undefined, { key: 's:dispatch_i1' })
  assert.match(ui.element('#content').innerHTML, /<div class="agent-text">TASK-i1<\/div>/)
  await ui.action('agent-toggle', undefined, { key: 'r:2' })
  assert.doesNotMatch(ui.element('#content').innerHTML, /TASK-i2/, 'The newest round can be folded too')
  await ui.action('refresh'); await settle()
  assert.match(ui.element('#content').innerHTML, /TASK-i1/)
  assert.doesNotMatch(ui.element('#content').innerHTML, /TASK-i2/)
})

test('the multi-agent page reports a load failure and does not show another project rounds', async () => {
  const ui = await launch('', 'en', { initialWorkspace: 'C:/Research/ProjectA' })
  ui.respond('agents', { error: 'The collaboration records are unavailable.', status: 500 })
  ui.route('#agents'); await settle()
  assert.match(ui.element('#content').innerHTML, /Could not load collaboration records[\s\S]*The collaboration records are unavailable\./)
  ui.respond('agents', activityFixture())
  await ui.action('refresh'); await settle()
  assert.match(ui.element('#content').innerHTML, /TASK-i2/)
  ui.respond('agents', () => new Promise(() => {}))
  await ui.projectMessage({ type: 'state', revision: 3, workspace: 'C:/Research/ProjectB' })
  await settle()
  assert.ok(ui.calls.some(call => call.path === '/autoqsar/api/agents?projectId=B'), 'The new project is requested')
  assert.doesNotMatch(ui.element('#content').innerHTML, /TASK-i2/, 'Switching project drops the previous project rounds while the new ones load')
  assert.match(ui.element('#content').innerHTML, /Loading collaboration records/)
})

test('the multi-agent page is named in Chinese and asks for a project before it can show anything', async () => {
  const ui = await launch('#agents', 'zh')
  assert.match(ui.element('#navigation').innerHTML, />多 Agent</)
  assert.match(ui.element('#content').innerHTML, /正在同步项目|先选择一个研究项目|projectSyncing/)
})

const structuredNode = { id: 'node-S', title: 'Ridge beats the baselines', kind: 'finding', review_state: 'corrected', human_protected: true, revision: 2, source_event_ids: [], updated_at: '2026-10-01T00:00:00Z',
  question: 'Which model predicts better?', finding: '**Ridge** has MAE 0.957.\n\n| model | MAE |\n|---|---|\n| ridge | 0.957 |', decision: 'Do not tune alpha yet.', rationale: '- Only 24 test molecules.\n- Single split.', details: 'Command: `node compute.mjs`',
  body: 'Question: Which model predicts better?' }

test('a record opens as a card of question, finding, decision and rationale with its versions, and an older record as laid-out text', async () => {
  const ui = await launch('#records', 'en', { initialWorkspace: 'C:/Research/ProjectA', nodeFixtures: [structuredNode] })
  ui.respond('node', { node: structuredNode, revisions: [{ ...structuredNode, revision: 1, review_state: 'pending_review' }, structuredNode], sources: [] })
  await ui.action('node-open', 'node-S')
  const dialog = ui.element('#dialog-body').innerHTML
  for (const label of ['Question', 'Finding', 'Decision', 'Rationale', 'Details']) assert.match(dialog, new RegExp(`<h4>${label}</h4>`))
  assert.match(dialog, /<strong>Ridge<\/strong> has MAE 0\.957\./)
  assert.match(dialog, /<table><thead><tr><th>model<\/th><th>MAE<\/th>/)
  assert.match(dialog, /<li>Only 24 test molecules\.<\/li>/)
  assert.match(dialog, /class="version-strip"[\s\S]*v1[\s\S]*v2 · Corrected/)
  const legacy = { id: 'node-L', title: 'Older record', kind: 'finding', review_state: 'pending_review', revision: 1, source_event_ids: [], updated_at: '2026-10-01T00:00:00Z', body: 'Intro\n\n- first\n- second\n\n<script>alert(1)</script>' }
  ui.respond('node', { node: legacy, revisions: [legacy], sources: [] })
  await ui.action('node-open', 'node-L')
  const old = ui.element('#dialog-body').innerHTML
  assert.match(old, /class="node-card legacy"/)
  assert.match(old, /<ul><li>first<\/li><li>second<\/li><\/ul>/)
  assert.doesNotMatch(old, /<script>/)
})

test('editing a record offers the four fields and details, and saves them as typed', async () => {
  const ui = await launch('#records', 'en', { initialWorkspace: 'C:/Research/ProjectA', nodeFixtures: [structuredNode] })
  ui.respond('node', { node: structuredNode, revisions: [structuredNode], sources: [] })
  await ui.action('node-open', 'node-S')
  await ui.action('node-edit')
  const form = ui.element('#dialog-body').innerHTML
  for (const name of ['question', 'finding', 'decision', 'rationale', 'details']) assert.match(form, new RegExp(`name="${name}"`))
  assert.doesNotMatch(form, /name="body"/)
  assert.match(form, /Which model predicts better\?/)
  assert.match(form, /Do not tune alpha yet\./)
  await ui.submit('node', { title: 'Ridge beats the baselines', question: 'Q2?', finding: 'F2.', decision: 'D2.', rationale: 'R2.', details: '', parent_id: '', chapter_id: '', kind: 'finding' }, { mode: 'edit', id: 'node-S', revision: '2', project: 'A' })
  const sent = ui.calls.find(item => item.path.endsWith('/nodes/review') && item.body).body
  assert.deepEqual([sent.question, sent.finding, sent.decision, sent.rationale, sent.details], ['Q2?', 'F2.', 'D2.', 'R2.', ''])
  assert.equal(Object.hasOwn(sent, 'body'), false)
})

test('an older record opens for editing with its text in the details so nothing is lost', async () => {
  const legacy = { id: 'node-L', title: 'Older record', kind: 'finding', review_state: 'pending_review', revision: 1, source_event_ids: [], updated_at: '2026-10-01T00:00:00Z', body: 'The whole old text.' }
  const ui = await launch('#records', 'en', { initialWorkspace: 'C:/Research/ProjectA', nodeFixtures: [legacy] })
  ui.respond('node', { node: legacy, revisions: [legacy], sources: [] })
  await ui.action('node-open', 'node-L')
  await ui.action('node-edit')
  assert.match(ui.element('#dialog-body').innerHTML, /<textarea[^>]*name="details"[^>]*>The whole old text\.<\/textarea>/)
})

test('with nothing chosen yet the application is in English, and a saved Chinese choice is kept', async () => {
  const first = await launch('', null, { initialWorkspace: 'C:/Research/ProjectA' })
  assert.match(first.element('#navigation').innerHTML, />Research chat</)
  assert.match(first.element('#navigation').innerHTML, />Research memory</)
  assert.doesNotMatch(first.element('#navigation').innerHTML, /研究对话/)
  const chosen = await launch('', 'zh', { initialWorkspace: 'C:/Research/ProjectA' })
  assert.match(chosen.element('#navigation').innerHTML, /研究对话/)
  const html = readFileSync(new URL('../src/autoqsar/ui/index.html', import.meta.url), 'utf8')
  assert.match(html, /<html lang="en">/)
  assert.doesNotMatch(html.replace(/<option value="zh">中文<\/option>/, ''), /[\u3400-\u9fff]/, 'The page shell carries no Chinese except the name of the language')
})

test('required capture and Recorder settings carry a persistent bilingual storage-blocked alert', async () => {
  for (const language of ['en', 'zh']) {
    const ui = await launch('#settings/recorder', language, { traceFixture: { required: true, enabled: true, state: 'blocked' } })
    assert.ok(ui.element('#content').innerHTML.includes(translate(language, 'traceRequired')))
    assert.ok(ui.element('#content').innerHTML.includes(translate(language, 'traceRequiredHint')))
    assert.equal(ui.element('#trace-status-banner').hidden, false)
    assert.equal(ui.element('#trace-status-banner').textContent, translate(language, 'traceBlocked'))
  }
})

test('mandatory Recorder has no disable toggle and exposes configuration and failure alerts in both languages', async () => {
  for (const language of ['en', 'zh']) for (const configured of [false, true]) {
    const ui = await launch('#settings/recorder', language, { initialWorkspace: 'C:/Research/ProjectA', recorderFixture: { settings: { configured }, status: {}, readiness: { required: true, configured, state: configured ? 'blocked' : 'configuration-required' } } })
    const form = ui.element('#content').innerHTML
    assert.doesNotMatch(form, /name="enabled"/)
    assert.match(form, /name="authMode"/)
    assert.ok(form.includes(translate(language, 'recorderRequiredHint')))
    assert.equal(ui.element('#recorder-status-banner').hidden, false)
    assert.ok(ui.element('#recorder-status-banner').innerHTML.includes(translate(language, configured ? 'recorderFailureHint' : 'recorderConfigureHint')))
    if (configured) assert.match(form, /data-action="recorder-retry"/, 'Storage failures without a queued batch still have a recovery action')
  }
})

test('with the OpenAI account chosen the Recorder form has no API fields and saves only its model and limits', async () => {
  for (const language of ['en', 'zh']) {
    const ui = await launch('#settings/recorder', language, { initialWorkspace: 'C:/Research/ProjectA', recorderFixture: { settings: { configured: true, source: 'account', accountReady: true, accountModel: 'gpt-5.4-mini', batchMinEvents: 12, intervalMinutes: 20 }, status: {}, readiness: { required: true, configured: true, source: 'account', state: 'ready' } } })
    const form = ui.element('#content').innerHTML
    assert.match(form, /data-source="account"/)
    assert.match(form, /name="accountModel"/)
    assert.doesNotMatch(form, /name="(baseUrl|apiKey|authMode|model|clearApiKey|enabled)"/)
    assert.ok(form.includes(translate(language, 'recorderAccountOn')))
    assert.ok(form.includes(translate(language, 'recorderAccountModel')))
    assert.equal(ui.element('#recorder-status-banner').hidden, true)
    await ui.submit('recorder', { accountModel: 'gpt-5.5', batchMinEvents: '8', intervalMinutes: '15' }, { source: 'account' })
    const saved = ui.calls.filter(item => item.path.endsWith('/recorder/settings')).at(-1)
    assert.deepEqual(saved.body, { accountModel: 'gpt-5.5', batchMinEvents: 8, intervalMinutes: 15 })
  }
})

test('an account-chosen Recorder that is not signed in points to the sign-in on the Models page, not to an API form', async () => {
  const ui = await launch('#settings/recorder', 'en', { initialWorkspace: 'C:/Research/ProjectA', recorderFixture: { settings: { configured: false, source: 'account', accountReady: false, accountModel: 'gpt-5.4-mini' }, status: {}, readiness: { required: true, configured: false, source: 'account', reason: 'account-login-required', state: 'configuration-required' } } })
  const banner = ui.element('#recorder-status-banner')
  assert.equal(banner.hidden, false)
  const escaped = key => translate('en', key).replaceAll('&', '&amp;')
  assert.ok(banner.innerHTML.includes(escaped('recorderConfigureAccountHint')))
  assert.match(banner.innerHTML, /data-action="account-connection-settings"/)
  assert.doesNotMatch(banner.innerHTML, /data-action="go-recorder"/)
  assert.ok(ui.element('#content').innerHTML.includes(escaped('recorderAccountOff')))
  const api = await launch('#settings/recorder', 'en', { initialWorkspace: 'C:/Research/ProjectA', recorderFixture: { settings: { configured: false }, status: {}, readiness: { required: true, configured: false, state: 'configuration-required' } } })
  assert.match(api.element('#recorder-status-banner').innerHTML, /data-action="go-recorder"/)
  assert.match(api.element('#content').innerHTML, /name="baseUrl"/)
})

test('automatic research cannot start with an unconfigured Recorder and its dialog opens the unified settings', async () => {
  const ui = await launch('#chat', 'en', { initialWorkspace: 'C:/Research/ProjectA', recorderFixture: { settings: {}, status: {}, readiness: { required: true, configured: false, state: 'configuration-required' } } })
  const dialog = { dataset: {} }
  ui.element('#dialog-body').querySelector = selector => selector === '[data-loop-dialog]' ? dialog : { value: 'Local fixture goal' }
  await ui.action('loop-open')
  await ui.action('loop-dialog-start')
  assert.equal(ui.calls.filter(item => item.path.endsWith('/project/loop')).length, 0)
  assert.ok(ui.element('#dialog-body').innerHTML.includes(translate('en', 'recorderConfigureHint')))
  await ui.action('go-recorder')
  assert.equal(ui.element('#detail-dialog').open, false)
  assert.equal(ui.location.hash, '#settings/recorder')
})

test('a failed state refresh still exposes the required-trace block without hiding the current research conversation', async () => {
  const ui = await launch('#chat', 'en', { initialWorkspace: 'C:/Research/ProjectA', traceFixture: { required: true, enabled: true, state: 'ready' } })
  assert.equal(ui.element('#trace-status-banner').hidden, true)
  ui.failState('A', { error: 'Storage cannot be read', trace: { required: true, enabled: true, state: 'blocked' } })
  await ui.action('refresh')
  assert.equal(ui.element('#trace-status-banner').hidden, false)
  assert.equal(ui.element('#trace-status-banner').textContent, translate('en', 'traceBlocked'))
  assert.equal(ui.element('#chat-panel').hidden, false)
})
