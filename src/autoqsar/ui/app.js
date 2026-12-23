import { translate } from './i18n.js'
import { renderPerformancePanel, performanceFormMarkup, performanceRetractionForm, performanceGroupKey, performanceGroups, performanceText, updatePerformanceMetricFields } from './performance.js'
import { renderResearchGraph, setResearchGraphZoom, bindResearchGraphPan, researchGraphViewState, restoreResearchGraphView } from './research-graph.js'
import { sourceEventFeed, sourceEventDetails } from './source-events.js'
import { renderAgents, agentIsOpen, agentsText, loopButtonState, loopDialogMarkup, loopFieldsMarkup } from './agents.js'
import { researchMode, researchModeLabel, assistedResearch, readResearchForm, suggestedMetrics, researchReady, buildResearchPrompt, preferenceMarkup, researchFormMarkup, guidedLoopMarkup } from './research-mode.js'
import { nodeContentMarkup, versionStrip, isStructuredNode } from './node-view.js'
import { renderMarkdownLite } from './markdown-lite.js'
import { createAccountConnections, accountText } from './account-connections.js'

const $ = selector => document.querySelector(selector)
bindResearchGraphPan($('#content'))
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]))
const persisted = key => { try { return localStorage.getItem(key) } catch { return null } }
const persist = (key, value) => { try { localStorage.setItem(key, value) } catch {} }
// English unless the person chose Chinese in the language selector.
let language = persisted('autoqsar.language') === 'zh' ? 'zh' : 'en'
// The active conversation is the single source of project context. A saved
// research-view selection must never silently override its restored workspace.
let project = ''
let projectSessionId = null
let projectDisplayedSessionId = null
let projectSessionGeneration = 0
let projectBridgeId = null
let projectBridgeRevision = -1
const retiredProjectBridges = new Set()
let projectContextReady = false
let projectSyncError = ''
let projectUnavailable = false
let projectNativeKey = null
let projectCanonicalKey = null
let projectApplyingKey
let projectChangeGeneration = 0
let projectRequestCounter = 0
let projectPending
let projectReadyTimer
let snapshot = { projects: [], chapters: [], nodes: [], decisions: [], events: [], recorder: { settings: {}, status: {} } }
let catalog = { items: [] }
let extensions = { mcpServers: [], skills: [], plugins: [] }
let reviewFilter = 'all'
let page = 'chat'
let settingsSection = 'models'
let nativeSettingsSection = null
let settingsBridgeReady = false
let nativeSettingsRequest = null
let settingsRequestCounter = 0
let filter = 'all'
let search = ''
let knowledgeTopic = 'all'
let activeNode
let savedGraphView = null
let renderedGraphKey = ''
let activeNodeHistorical = false
let performancePoints = []
let performanceGroup = ''
let performanceSelection
let performanceError = ''
let graphArtifacts = persisted('autoqsar.graph.artifacts') === 'all'
let agentsData = null
let agentsError = ''
let agentsKey = ''
let agentsGeneration = 0
const agentsOpen = {}
let loaded = false
let loading = false
let loadGeneration = 0
const drafts = new Map()
let noticeTimer
let activeKnowledge
let detailGeneration = 0
let onboardingPrompted = false
let loopConfirmation = null
const t = (key, ...values) => translate(language, key, ...values)
// Library text does not follow the interface language: an entry that stores two variants shows its English one.
const local = (object, key) => object?.[`${key}_en`] ?? object?.[key] ?? ''
const paths = {
  overview: '<rect x="3" y="3" width="7" height="7" rx="1.3"/><rect x="14" y="3" width="7" height="7" rx="1.3"/><rect x="3" y="14" width="7" height="7" rx="1.3"/><rect x="14" y="14" width="7" height="7" rx="1.3"/>',
  harness: '<path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l-1 1v-8.5A8.5 8.5 0 0 1 11.5 4H13a8 8 0 0 1 8 7.5Z"/><path d="M8 10h8M8 14h5"/>',
  records: '<path d="M6 3h9l4 4v14H6V3Zm9 0v5h4M9 12h7M9 16h5"/>',
  outbox: '<path d="M4 4h16v15H4V4Zm0 9h5l2 3h2l2-3h5M9 8h6"/>',
  knowledge: '<path d="M12 5c-3-2-6-2-9-1v15c3-1 6-1 9 1 3-2 6-2 9-1V4c-3-1-6-1-9 1Zm0 0v15M6 8h3M15 8h3"/>',
  recorder: '<circle cx="12" cy="12" r="3"/><path d="m10 3-.8 3-2 .9-2.8-.8-2 3.5 2.2 2.1v2.5l-2.2 2 2 3.5 2.8-.8 2 .9.8 3h4l.8-3 2-.9 2.8.8 2-3.5-2.2-2v-2.5l2.2-2.1-2-3.5-2.8.8-2-.9L14 3Z"/>',
  extensions: '<path d="M3 8h6V4a3 3 0 0 1 6 0v4h6v6h-4a3 3 0 0 0 0 6h4v1H3V8Z"/>',
  agents: '<circle cx="12" cy="5" r="2.5"/><circle cx="5" cy="18" r="2.5"/><circle cx="19" cy="18" r="2.5"/><path d="M12 7.5v4M12 11.5 6.5 16M12 11.5l5.5 4.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  arrow: '<path d="M5 12h14m-5-5 5 5-5 5"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
}
const icon = key => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths[{ chat: 'harness', decisions: 'outbox', settings: 'recorder' }[key] || key] ?? paths.records}</svg>`
const button = (label, action, variant = '', attributes = '') => `<button type="button" class="button ${variant}" data-action="${action}" ${attributes}>${esc(label)}</button>`
const badge = (label, color = '') => `<span class="badge ${color}">${esc(label)}</span>`
const knowledgeOrigin = item => t(item.origin === 'user' ? 'personalEntry' : item.modified ? 'builtInModified' : 'builtIn')
const modelCandidateTag = 'model-candidate'
const isModelCandidate = item => (item.tags ?? []).includes(modelCandidateTag)
const date = value => value ? new Intl.DateTimeFormat(language === 'en' ? 'en-US' : 'zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(value)) : t('neverRun')
const header = (title, description, actions = '') => `<div class="page-header"><div><h1>${esc(t(title))}</h1><p>${esc(t(description))}</p></div>${actions ? `<div class="actions">${actions}</div>` : ''}</div>`
const empty = (title, description, action = '', compact = false, mark = 'records') => `<div class="empty ${compact ? 'compact' : ''}"><div class="empty-icon">${icon(mark)}</div><h3>${esc(t(title))}</h3><p>${esc(t(description))}</p>${action}</div>`
const panel = (title, content, action = '') => `<section class="panel"><div class="panel-heading"><h2>${esc(t(title))}</h2>${action}</div>${content}</section>`
const errorBox = () => '<div class="form-error" role="alert" tabindex="-1"></div>'
const footer = (label = 'save') => `<div class="dialog-footer">${button(t('cancel'), 'close-dialog', 'quiet')}<button class="button primary" type="submit">${esc(t(label))}</button></div>`
const field = (label, name, value = '', options = {}) => `<div class="field ${options.full ? 'full' : ''}"><label for="field-${name}">${esc(t(label))}</label>${options.textarea ? `<textarea id="field-${name}" name="${name}" ${options.required ? 'required' : ''} ${options.rows ? `rows="${options.rows}"` : ''} ${options.placeholder ? `placeholder="${esc(options.placeholder)}"` : ''}>${esc(value)}</textarea>` : `<input id="field-${name}" name="${name}" value="${esc(value)}" type="${options.type ?? 'text'}" ${options.required ? 'required' : ''} ${options.min ? `min="${options.min}"` : ''} ${options.max ? `max="${options.max}"` : ''} ${options.placeholder ? `placeholder="${esc(options.placeholder)}"` : ''} ${options.type === 'password' ? 'autocomplete="new-password"' : ''}>`}${options.hint ? `<small>${esc(t(options.hint))}</small>` : ''}</div>`
const selectField = (label, name, options, value = '') => `<div class="field"><label for="field-${name}">${esc(t(label))}</label><select id="field-${name}" name="${name}">${options.map(([id, title]) => `<option value="${esc(id)}" ${id === value ? 'selected' : ''}>${esc(title)}</option>`).join('')}</select></div>`
const chapterOptions = () => [['', t('uncategorized')], ...snapshot.chapters.map(item => [item.id, item.title])]
const kindOptions = () => ['finding', 'hypothesis', 'decision', 'failure', 'procedure', 'closed_direction'].map(key => [key, t(key)])

function formKey(form) {
  return `${form.dataset.form === 'recorder' ? 'global' : form.dataset.project || project}:${form.dataset.form}:${form.dataset.id || ''}`
}
function rememberDraft(form) {
  if (!form.dataset.form) return
  form.dataset.project ??= project
  form.dataset.dirty = 'true'
  drafts.set(formKey(form), [...form.querySelectorAll('input[name],textarea[name],select[name]')].map(input => ({ name: input.name, value: input.value, checked: input.checked, type: input.type })))
}
function restoreDrafts() {
  document.querySelectorAll('#content form[data-form]').forEach(form => {
    form.dataset.project = project
    const draft = drafts.get(formKey(form))
    if (!draft) return
    const inputs = [...form.querySelectorAll('input[name],textarea[name],select[name]')]
    for (const [index, input] of inputs.entries()) {
      const saved = draft[index]
      if (!saved || saved.name !== input.name) continue
      if (input.type === 'checkbox' || input.type === 'radio') input.checked = saved.checked
      else input.value = saved.value
    }
    form.dataset.dirty = 'true'
  })
}

async function api(path, data) {
  const response = await fetch(`/autoqsar/api/${path}`, {
    method: data === undefined ? 'GET' : 'POST',
    headers: { 'X-AutoQSAR-Request': '1', 'X-AutoQSAR-Language': language, ...(data === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    credentials: 'same-origin',
  })
  const payload = await response.json()
  if (!response.ok) throw Object.assign(new Error(payload.error || `${t('requestFailed')} (${response.status})`), { code: payload.code, reason: payload.reason, trace: payload.trace, recorderReadiness: payload.recorderReadiness })
  return payload
}

// A changed connection (mode, sign-in, enable) also changes what the Recorder uses, so reload the state that shows it.
const accountConnections = createAccountConnections({ api, getLanguage: () => language, onConnectionChanged: () => { void load({ silent: true }) }, openLink: url => { globalThis.open?.(url, '_blank', 'noopener,noreferrer') } })

function notify(message, isError = false) {
  clearTimeout(noticeTimer)
  const notice = $('#notice')
  notice.textContent = message
  notice.classList.toggle('error', isError)
  notice.hidden = false
  noticeTimer = setTimeout(() => { notice.hidden = true }, isError ? 10_000 : 4500)
}

function modelConnectionDialog(reason = 'check-unavailable') {
  if (reason.startsWith('account-') || reason === 'cli-unavailable') {
    showDialog(t('modelConnectionNeeded'), `<p>${esc(accountText(language, 'readiness'))}</p><div class="dialog-footer">${button(t('cancel'), 'close-dialog', 'quiet')}${button(t('modelConnectionOpenSettings'), 'account-connection-settings', 'primary')}</div>`, t('chat'))
    return
  }
  showDialog(t('modelConnectionNeeded'), `<p>${esc(t(reason === 'missing-credential' ? 'modelConnectionMissingKey' : 'modelConnectionUnavailable'))}</p><p class="section-note">${esc(t('modelConnectionHelp'))}</p><div class="dialog-footer">${button(t('cancel'), 'close-dialog', 'quiet')}${button(t('modelConnectionOpenSettings'), 'model-connection-settings', 'primary')}</div>`, t('chat'))
}

async function checkResearchModel(expectedProject, expectedSession, expectedGeneration) {
  const recorder = await api(`recorder/readiness?projectId=${encodeURIComponent(expectedProject)}`)
  if (project !== expectedProject || projectSessionId !== expectedSession || projectSessionGeneration !== expectedGeneration) throw new Error(t('researchProjectChanged'))
  if (!recorder.configured || !['ready', 'recording'].includes(recorder.state)) {
    showDialog(t('recorderRequired'), `<p>${esc(t(recorder.configured ? 'recorderFailureHint' : recorderConfigureKey(recorder)))}</p><div class="dialog-footer">${button(t('close'), 'close-dialog', 'quiet')}${button(t('configure'), recorderFixAction(recorder), 'primary')}</div>`, t('recorderTitle'))
    return false
  }
  const status = await api(`model-readiness?sessionId=${encodeURIComponent(expectedSession)}`)
  if (project !== expectedProject || projectSessionId !== expectedSession || projectSessionGeneration !== expectedGeneration) throw new Error(t('researchProjectChanged'))
  if (status.state !== 'configured') { modelConnectionDialog(status.reason); return false }
  return true
}

function applyLanguage() {
  document.documentElement.lang = language === 'en' ? 'en' : 'zh-CN'
  $('#language-select').value = language
  document.querySelectorAll('[data-i18n]').forEach(element => { element.textContent = t(element.dataset.i18n) })
  $('#refresh').setAttribute('aria-label', t('refresh'))
  $('[data-action="close-dialog"]').setAttribute('aria-label', t('close'))
  $('#project-select').setAttribute('aria-label', t('currentProject'))
  $('#language-select').setAttribute('aria-label', t('language'))
  $('#navigation').setAttribute('aria-label', t('workspace'))
}

function navigation() {
  const pending = snapshot.decisions.filter(item => item.status === 'pending').length
  $('#navigation').innerHTML = ['chat', 'records', 'agents', 'knowledge', 'decisions', 'overview', 'settings'].map(key => `<a class="nav-item" href="#${key}" ${page === key ? 'aria-current="page"' : ''}>${icon(key)}<span>${esc(t(key))}</span>${key === 'decisions' && pending ? `<span class="nav-count">${pending}</span>` : ''}</a>`).join('')
  const selected = projectPending?.projectId || project
  $('#project-select').innerHTML = `<option value="" ${!selected ? 'selected' : ''}>${esc(t(projectContextReady ? 'noProject' : 'projectSyncing'))}</option>${snapshot.projects.map(item => `<option value="${esc(item.id)}" ${item.id === selected ? 'selected' : ''} title="${esc(item.workspace)}">${esc(item.name)}</option>`).join('')}`
  const selectedProject = snapshot.projects.find(item => item.id === selected)
  const selectedWorkspace = projectPending ? projectPending.workspace : snapshot.project?.workspace
  $('#project-select').title = [selectedProject?.name, selectedWorkspace].filter(Boolean).join('\n') || t('sessionWorkspaceHint')
  $('#project-select').setAttribute('aria-busy', String(!projectContextReady && !projectSyncError))
  const status = $('#project-sync-status')
  status.textContent = t(projectSyncError ? 'projectSyncFailed' : !projectContextReady ? 'projectSyncing' : projectUnavailable ? 'projectUnavailable' : selected ? 'projectAligned' : 'noProject')
  status.dataset.state = projectSyncError ? 'error' : !projectContextReady ? 'syncing' : projectUnavailable ? 'unavailable' : selected ? 'aligned' : 'empty'
  status.hidden = projectContextReady && !projectSyncError && !projectUnavailable
  status.title = selectedWorkspace || ''
  $('#project-settings').hidden = !project || !projectContextReady
  $('#project-settings').textContent = t('researchProjectSettings')
  const mode = researchMode(snapshot.project)
  const loop = loopButtonState(snapshot.loop_status, language, mode)
  const hideAutomation = page !== 'chat' || !project || !projectContextReady || projectUnavailable
  $('#chat-automation').hidden = hideAutomation
  $('#auto-iterate').hidden = hideAutomation
  $('#auto-iterate').dataset.state = loop.state
  if ($('#auto-iterate-label').textContent !== loop.label) $('#auto-iterate-label').textContent = loop.label
  $('#chat-automation-title').textContent = t('chatAutomationTitle')
  $('#chat-automation-description').textContent = t('chatAutomationDescription')
}

const isPending = node => ['pending_review', 'unreviewed'].includes(node.review_state)
function nodeStatus(node, { quiet = false } = {}) { return ['confirmed', 'corrected', 'reviewed'].includes(node.review_state) ? badge(t(node.review_state), 'green') : isPending(node) && !quiet ? badge(t('pendingReviewState'), 'pending') : '' }
function literatureRow(title, badgeNode, detail, actions = '') {
  return `<div class="status-row"><div class="status-row-main"><h3>${esc(title)}</h3><p class="small-text muted">${detail}</p></div><div class="status-row-side">${badgeNode}${actions}</div></div>`
}
/** Zotero and web search as they really are right now (connected tools, local API, stored key), with the next step. */
function literaturePanel(literature, { compact = false } = {}) {
  const info = literature ?? {}
  const zotero = info.zotero ?? []
  const stored = (extensions.mcpServers ?? []).find(item => item.name === 'zotero')
  const preset = (extensions.presets ?? []).find(item => item.id === 'zotero')
  const readOnly = zotero.filter(name => !/(?:^|[_-])(?:add|create|update|delete|remove|merge|manage|batch|switch|import|upload|write)(?:[_-]|$)/i.test(name)).length
  const zoteroBadge = zotero.length ? badge(t('zoteroConnected', zotero.length), 'green') : stored ? badge(t('zoteroSavedRestart'), 'gold') : badge(t('zoteroNotConnected'), 'gold')
  const zoteroDetail = zotero.length ? esc(t('zoteroToolsDetail', zotero.length, zotero.length - readOnly)) : stored ? esc(info.zotero_local_api === 'unreachable' ? t('zoteroApiUnreachable') : t('zoteroHint')) : esc(t('zoteroSetup'))
  const apiNote = (zotero.length || stored) && info.zotero_local_api ? ` ${esc(t(info.zotero_local_api === 'reachable' ? 'zoteroApiReachable' : 'zoteroApiUnreachable'))}` : ''
  const install = extensions.zotero_install ?? null
  const managed = install?.managed ?? null
  const existing = install?.existing?.[0] ?? ''
  const zoteroAction = compact ? '' : [
    managed?.installed ? button(t('uninstallZotero'), 'zotero-uninstall', 'quiet small') : '',
    stored ? button(t('editServer'), 'mcp-edit', 'quiet small', `data-id="${esc(stored.id)}"`)
      : zotero.length ? ''
        : [install ? button(t('installZotero'), 'zotero-install', 'primary') : '',
          existing && preset ? button(t('useExistingZotero'), 'mcp-preset', '', `data-id="${esc(preset.id)}" data-command="${esc(existing)}"`) : '',
          preset ? button(t('manualZotero'), 'mcp-preset', 'quiet small', `data-id="${esc(preset.id)}"`) : ''].join(''),
  ].join('')
  const installNote = compact ? '' : [managed?.installed ? t('zManagedInstalled', managed.version ?? '?') : managed?.incomplete ? t('zIncomplete') : '', existing && !stored && !zotero.length ? t('zExistingFound', existing) : ''].filter(Boolean).map(text => ` ${esc(text)}`).join('')
  const web = info.web_search ?? {}
  const viaAccount = web.via === 'openai-account'
  const webBadge = web.ready === true ? badge(t('webSearchReady'), 'green') : web.ready === false ? badge(t(viaAccount ? 'webSearchNeedsAccount' : 'webSearchNeedsKey'), 'gold') : badge(t('webSearchUnknown'))
  const webDetail = esc(t(viaAccount ? (web.ready === true ? 'webSearchOpenAiDetail' : 'webSearchOpenAiLogin') : web.ready === false ? 'webSearchKeyDetail' : 'webSearchReadyDetail'))
  const fetchInfo = info.web_fetch ?? {}
  const fetchBadge = fetchInfo.ready === true ? badge(t('webFetchOn'), 'green') : fetchInfo.ready === false ? badge(t('webFetchOff'), 'gold') : badge(t('webSearchUnknown'))
  const rows = literatureRow(t('zoteroLibrary'), zoteroBadge, `${zoteroDetail}${apiNote}${installNote}`, zoteroAction) + literatureRow(t('webSearch'), webBadge, webDetail) + literatureRow(t('webFetch'), fetchBadge, esc(t('webFetchDetail')))
  return compact ? rows : `<section class="panel literature-panel"><div class="panel-heading"><h2>${esc(t('literatureTitle'))}</h2></div><div class="panel-body"><p class="small-text muted">${esc(t('literatureDescription'))}</p>${rows}</div></section>`
}
function recordRows(nodes) {
  return nodes.map(node => `<button class="list-row clickable-row" data-action="node-open" data-id="${esc(node.id)}"><span class="row-icon">${icon('records')}</span><span class="row-main"><h3>${esc(node.title)}</h3><span class="label-row">${nodeStatus(node, { quiet: true })}<span class="small-text muted">${esc(t(node.kind))}</span></span></span><span class="row-date">${esc(date(node.updated_at))}</span></button>`).join('')
}
function eventRows(events, limit = 6, { technical = false, query = '', artifacts = null } = {}) {
  return sourceEventFeed(events, language, query).filter(item => item.technical === technical && (artifacts === null || (item.event.type === 'evidence/file') === artifacts)).slice(0, limit).map(item => `<button class="list-row clickable-row event-row" data-action="event-open" data-id="${esc(item.event.id)}"><span class="timeline-dot ${item.error ? 'event-error' : ''}" aria-hidden="true"></span><span class="row-main"><h3>${esc(item.title)}</h3>${item.summary ? `<span class="event-summary">${esc(item.summary)}</span>` : ''}<span class="small-text muted">${esc(item.role)}</span></span><span class="row-date">${esc(date(item.event.created_at))}</span></button>`).join('')
}
function overviewView() {
  const nodes = [...snapshot.nodes].sort((a, b) => b.updated_at.localeCompare(a.updated_at))
  const pending = snapshot.decisions.filter(item => item.status === 'pending')
  const stats = [
    ['memoryCount', snapshot.nodes.length, 'memoryCountHint', 'records'],
    ['reviewedCount', snapshot.nodes.filter(item => item.human_protected).length, snapshot.nodes.filter(isPending).length ? t('pendingReviewCaption', snapshot.nodes.filter(isPending).length) : 'reviewedCountHint', 'check'],
    ['pendingCount', pending.length, 'pendingCountHint', 'outbox'],
    ['eventCount', snapshot.events.length, 'eventCountHint', 'harness'],
  ]
  return header('overviewTitle', 'overviewDescription', button(t('startResearch'), 'go-harness', 'primary')) +
    (!project ? `<div class="intro"><div><h2>${esc(t('projectNeeded'))}</h2><p>${esc(t('projectNeededDescription'))}</p></div>${button(t('connectProject'), 'project-new')}</div>` : '') +
    `<div class="stats" aria-label="${esc(t('statistics'))}">${stats.map(([label, value, hint, mark]) => `<div class="stat"><div class="stat-label">${esc(t(label))}${icon(mark)}</div><div class="stat-value">${value}</div><div class="stat-caption">${esc(t(hint))}</div></div>`).join('')}</div>` +
    `<div class="dashboard-grid"><div class="stack">${panel('recentMemory', nodes.length ? recordRows(nodes.slice(0, 5)) : empty('noMemory', 'noMemoryDescription', button(t('addRecord'), 'node-new'), false), button(t('viewAll'), 'go-records', 'quiet small'))}${panel('recentEvents', snapshot.events.length ? eventRows(snapshot.events) : empty('noEvents', 'noEventsDescription', '', true), button(t('viewAll'), 'go-events', 'quiet small'))}</div><div class="stack">${panel('pendingCount', pending.length ? pending.slice(0, 4).map(item => `<div class="list-row"><div class="row-main"><div class="label-row">${badge(t(item.urgency), item.urgency === 'urgent' ? 'red' : 'blue')}${badge(t(item.category))}</div><h3>${esc(item.question)}</h3>${button(t('outbox'), 'go-outbox', 'quiet small')}</div></div>`).join('') : empty('noPending', 'noPendingDescription', '', true, 'outbox'))}${panel('literatureTitle', `<div class="panel-body">${literaturePanel(snapshot.literature, { compact: true })}<div class="actions">${button(t('configure'), 'go-settings/tools', 'quiet small')}</div></div>`)}${panel('recorderStatus', `<div class="panel-body"><div class="label-row">${recorderStateBadge()}</div><p class="small-text muted">${esc(t('independent'))}</p><dl class="definition-list"><div><dt>${esc(t('model'))}</dt><dd>${esc(snapshot.recorder.settings.model || t('notConfigured'))}</dd></div><div><dt>${esc(t('lastRun'))}</dt><dd>${esc(date(snapshot.recorder.status.lastRun))}</dd></div></dl><div class="actions">${button(t('configure'), 'go-recorder', 'quiet small')}</div></div>`)}</div></div>`
}

function resetAgents() {
  agentsData = null; agentsError = ''; agentsKey = ''; agentsGeneration++
  for (const key of Object.keys(agentsOpen)) delete agentsOpen[key]
}
function agentsView() {
  const current = agentsKey === project
  return renderAgents({ data: current ? agentsData : null, language, open: agentsOpen, error: current && !agentsData ? agentsError : '', hasProject: Boolean(project), action: button(t('startResearch'), 'go-harness', 'primary') })
}
// A background refresh must not redraw while the person is choosing, typing in a form, reading a dialog or dragging the map.
function canRerenderSilently() {
  return !$('#detail-dialog').open && !['settings', 'chat'].includes(page) && !document.activeElement?.matches('input,textarea,select') && !document.querySelector('form[data-dirty]') && !document.querySelector('.research-graph-viewport.is-panning')
}
async function loadAgents({ silent = false } = {}) {
  if (!project) return
  const requested = project, generation = ++agentsGeneration
  try {
    const data = await api(`agents?projectId=${encodeURIComponent(requested)}`)
    if (generation !== agentsGeneration || project !== requested) return
    const changed = agentsKey !== requested || agentsError !== '' || JSON.stringify(data) !== JSON.stringify(agentsData)
    agentsData = data; agentsError = ''; agentsKey = requested
    if (changed && page === 'agents' && (!silent || (canRerenderSilently() && !document.activeElement?.closest?.('[data-action="agent-toggle"]')))) render()
  } catch (error) {
    if (generation !== agentsGeneration || project !== requested) return
    if (agentsKey === requested && agentsData) { notify(`${t('offlineData')} ${error.message}`, true); return }
    agentsData = null; agentsError = error.message; agentsKey = requested
    if (page === 'agents') render()
  }
}

function recordsView() {
  if (!project) return header('recordsTitle', 'recordsDescription') + empty('emptyNoProject', 'emptyNoProjectDescription', button(t('connectProject'), 'project-new', 'primary'))
  const filters = [['all', 'traceGraph'], ['list', 'recordList'], ['events', 'sourceEvents']]
  const toolbar = `<div class="toolbar"><div class="filters">${filters.map(([key, label]) => `<button class="filter-button" data-action="record-filter" data-filter="${key}" aria-pressed="${filter === key}">${esc(t(label))}</button>`).join('')}</div><input class="search" id="record-search" value="${esc(search)}" placeholder="${esc(t('searchRecords'))}" aria-label="${esc(t('searchRecords'))}"></div>`
  let contents
  if (filter === 'events') {
    const feed = sourceEventFeed(snapshot.events, language, search)
    const primary = feed.filter(item => !item.technical && item.event.type !== 'evidence/file'), technical = feed.filter(item => item.technical)
    const artifacts = feed.filter(item => item.event.type === 'evidence/file')
    contents = `<p class="small-text muted">${esc(t('eventLimit'))}</p>` + (primary.length ? `<div class="panel">${eventRows(snapshot.events, 200, { query: search, artifacts: false })}</div>` : !feed.length ? empty('noEvents', 'noEventsDescription') : '') + (artifacts.length ? `<details class="event-technical-group" ${primary.length ? '' : 'open'}><summary>${esc(t('researchArtifacts'))} · ${artifacts.length}</summary><div class="panel">${eventRows(snapshot.events, 200, { query: search, artifacts: true })}</div></details>` : '') + (technical.length ? `<details class="event-technical-group"><summary>${esc(t('technicalEvents'))} · ${technical.length}</summary><div class="panel">${eventRows(snapshot.events, 200, { technical: true, query: search })}</div></details>` : '')
  } else if (filter === 'list') {
    const pendingCount = snapshot.nodes.filter(isPending).length
    const matching = [...snapshot.nodes].filter(node => `${node.title} ${node.body}`.toLowerCase().includes(search.toLowerCase())).sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    const nodes = reviewFilter === 'pending' ? matching.filter(isPending) : reviewFilter === 'reviewed' ? matching.filter(node => !isPending(node)) : matching
    const chips = pendingCount ? `<div class="review-filters" role="group" aria-label="${esc(t('reviewFilterAll'))}">${[['all', t('reviewFilterAll')], ['pending', `${t('reviewFilterPending')} ${pendingCount}`], ['reviewed', t('reviewFilterReviewed')]].map(([key, label]) => `<button type="button" class="filter-button" data-action="review-filter" data-review="${key}" aria-pressed="${reviewFilter === key}">${esc(label)}</button>`).join('')}</div>` : ''
    contents = chips + (nodes.length ? `<div class="record-grid">${nodes.map(node => `<button class="record-card" data-action="node-open" data-id="${esc(node.id)}"><div class="label-row">${badge(t(node.kind), 'blue')}${nodeStatus(node)}</div><h3>${esc(node.title)}</h3><p>${esc(node.body)}</p><div class="card-footer"><span>${esc(snapshot.chapters.find(item => item.id === node.chapter_id)?.title || t('uncategorized'))} · v${node.revision}</span><span>${esc(date(node.updated_at))}</span></div></button>`).join('')}</div>` : empty(search || filter !== 'all' ? 'noMatches' : 'noMemory', search || filter !== 'all' ? 'noMatchesDescription' : 'noMemoryDescription', button(t('addRecord'), 'node-new')))
  } else contents = renderResearchGraph({ nodes: snapshot.nodes, chapters: snapshot.chapters, language, query: search, lineage: snapshot.lineage, showArtifacts: graphArtifacts })
  const performance = renderPerformancePanel({ points: performancePoints, metrics: snapshot.project?.metrics || [], selected: performanceSelection, selectedGroup: performanceGroup, language, hasNodes: snapshot.nodes.length > 0, error: performanceError, detailsOpen: Boolean($('.performance-details')?.open) })
  return header('recordsTitle', 'recordsDescription', button(t('newChapter'), 'chapter-new') + button(t('addRecord'), 'node-new', 'primary')) + `<div class="research-memory-layout"><section class="research-memory-main">${toolbar}${contents}</section><aside class="research-memory-performance" aria-label="${esc(performanceText(language, 'title'))}">${performance}</aside></div>`
}

function outboxView() {
  const pendingOnly = filter !== 'resolved'
  const decisions = [...snapshot.decisions].filter(item => pendingOnly ? item.status === 'pending' : item.status !== 'pending').sort((a, b) => Number(b.urgency === 'urgent') - Number(a.urgency === 'urgent') || b.created_at.localeCompare(a.created_at))
  return header('outboxTitle', 'outboxDescription') + `<p class="section-note">${esc(language === 'en' ? 'Answers are durable. A running session receives a notice; an idle session uses your answer when you continue it.' : '你的答复会持久保存。正在运行的会话会收到通知；空闲会话将在你继续研究时采用答复。')}</p>` + `<div class="toolbar"><div class="filters">${['pending', 'resolved'].map(key => `<button class="filter-button" data-action="outbox-filter" data-filter="${key}" aria-pressed="${pendingOnly === (key === 'pending')}">${esc(t(key))}</button>`).join('')}</div></div>` + (decisions.length ? decisions.map(item => `<article class="decision-card ${item.urgency === 'urgent' ? 'urgent' : ''}"><div class="label-row">${badge(t(item.urgency), item.urgency === 'urgent' ? 'red' : 'blue')}${badge(t(item.category))}${badge(t(item.status))}<span class="small-text muted">${esc(date(item.created_at))}</span></div><h3>${esc(item.question)}</h3>${item.detail ? renderMarkdownLite(item.detail) : ''}${item.status === 'pending' ? `<form data-form="decision" data-id="${esc(item.id)}">${errorBox()}<div class="decision-options">${item.options.map((option, index) => `<label class="option"><input type="checkbox" name="selected" value="${esc(option.label)}"><span>${esc(option.label)}${option.description ? `<span>${esc(option.description)}</span>` : ''}</span></label>`).join('')}</div>${field('customAnswer', `custom-${item.id}`, '', { textarea: true })}<div class="actions"><button class="button primary" type="submit">${esc(t('sendDecision'))}</button>${button(t('dismissDecision'), 'decision-cancel', 'quiet', `data-id="${esc(item.id)}"`)}</div></form>` : `<div class="section-note">${esc(item.answer ? [...item.answer.selected, item.answer.custom].filter(Boolean).join(' · ') : t(item.status))}</div>`}</article>`).join('') : empty('noPending', 'noPendingDescription', '', false, 'outbox'))
}

const knowledgeTopics = [
  { id: 'all', label: 'knowledgeTopicAll', description: 'knowledgeTopicAllDescription', tags: [] },
  { id: 'candidates', label: 'knowledgeTopicCandidates', description: 'knowledgeTopicCandidatesDescription', tags: [modelCandidateTag] },
  { id: 'data', label: 'knowledgeTopicData', description: 'knowledgeTopicDataDescription', tags: ['data', 'splits', 'alignment', 'leakage', 'labels', 'missingness', 'coverage', 'task-design', 'endpoint'] },
  { id: 'evaluation', label: 'knowledgeTopicEvaluation', description: 'knowledgeTopicEvaluationDescription', tags: ['evaluation', 'statistics', 'validation', 'distribution-shift', 'proxy', 'ensemble', 'ablation', 'causal-comparison', 'uncertainty', 'selection', 'generalization', 'interpretation'] },
  { id: 'modeling', label: 'knowledgeTopicModeling', description: 'knowledgeTopicModelingDescription', tags: ['augmentation', 'controlled-experiment', 'inference', 'calibration', 'deployment', 'modeling', 'representation', 'modality', 'training', 'learning-mechanism', 'fusion', 'supervision', 'planning'] },
  { id: 'reproducibility', label: 'knowledgeTopicReproducibility', description: 'knowledgeTopicReproducibilityDescription', tags: ['reproduction', 'provenance', 'environment', 'capability', 'memory', 'correction', 'failure', 'experiment-design', 'transfer', 'diagnostics', 'closed-direction', 'planning', 'cost'] },
]

function knowledgeView() {
  const archived = filter === 'archived'
  const query = search.trim().toLowerCase()
  const topic = knowledgeTopics.find(item => item.id === knowledgeTopic) ?? knowledgeTopics[0]
  const items = catalog.items.filter(item => Boolean(item.archived) === archived && (topic.id === 'all' || (item.tags ?? []).some(tag => topic.tags.includes(tag))) && [local(item, 'title'), local(item, 'summary'), local(item, 'body'), item.tags ?? [], local(item, 'whenToUse'), local(item, 'limitations'), ...Object.values(item.recipe ?? {})].flat().filter(value => typeof value === 'string').join(' ').toLowerCase().includes(query))
  const topicControls = `<section class="knowledge-topics" aria-label="${esc(t('knowledgeTopics'))}"><div class="knowledge-topic-options" role="group" aria-label="${esc(t('knowledgeTopics'))}">${knowledgeTopics.map(item => `<button type="button" class="knowledge-topic" data-action="knowledge-topic" data-topic="${item.id}" aria-pressed="${topic.id === item.id}">${esc(t(item.label))}</button>`).join('')}</div><p class="knowledge-topic-description">${esc(t(topic.description))}</p></section>`
  const cards = items.map(item => `<article class="knowledge-card${isModelCandidate(item) ? ' knowledge-candidate-card' : ''}"><h3>${esc(local(item, 'title'))}</h3><p>${esc(local(item, 'summary'))}</p><div class="knowledge-card-footer"><div class="label-row">${badge(knowledgeOrigin(item))}${isModelCandidate(item) ? badge(t('modelCandidate'), 'blue') : ''}${item.kind === 'recipe' ? badge(t('recipeEntry'), 'blue') : ''}</div>${button(t(local(item, 'body') ? 'readKnowledge' : 'openRecipe'), 'knowledge-open', 'quiet small', `data-id="${esc(item.id)}"`)}</div></article>`).join('')
  const narrowed = query || topic.id !== 'all'
  return header('knowledgeTitle', 'knowledgeDescription', button(t('addKnowledge'), 'knowledge-new', 'primary')) + `<div class="toolbar"><div class="filters">${[['all', 'activeEntries'], ['archived', 'archivedEntries']].map(([key, label]) => `<button class="filter-button" data-action="knowledge-filter" data-filter="${key}" aria-pressed="${archived === (key === 'archived')}">${esc(t(label))}</button>`).join('')}</div><input class="search" id="knowledge-search" value="${esc(search)}" placeholder="${esc(t('searchKnowledge'))}" aria-label="${esc(t('searchKnowledge'))}"></div>` + topicControls + (items.length ? `<div class="knowledge-grid">${cards}</div>` : empty(narrowed ? 'noMatches' : 'noKnowledge', narrowed ? 'noMatchesDescription' : 'noKnowledgeDescription', narrowed ? '' : button(t('addKnowledge'), 'knowledge-new'), false, 'knowledge'))
}

function recorderStateBadge() {
  const state = snapshot.recorder.readiness ?? { configured: snapshot.recorder.settings.configured, state: 'configuration-required' }
  return badge(t(!state.configured ? 'notConfigured' : state.state === 'blocked' ? 'failed' : snapshot.recorder.status.running ? 'running' : 'recorderRequired'), state.state === 'blocked' ? 'red' : state.configured ? 'green' : 'gold')
}
function recorderView() {
  const settings = snapshot.recorder.settings, status = snapshot.recorder.status
  const readiness = snapshot.recorder.readiness ?? { configured: settings.configured }
  const batches = [...(status.batches ?? [])].reverse().slice(0, 10)
  const authMode = settings.authMode ?? 'api-key'
  const auth = `<label><span>${esc(t('recorderAuthMode'))}</span><select name="authMode"><option value="api-key" ${authMode === 'api-key' ? 'selected' : ''}>${esc(t('recorderApiKeyAuth'))}</option><option value="none" ${authMode === 'none' ? 'selected' : ''}>${esc(t('recorderNoAuth'))}</option></select></label>`
  const viaAccount = settings.source === 'account'
  const batching = `<div class="form-grid">${field('batchMin', 'batchMinEvents', settings.batchMinEvents ?? 12, { type: 'number', min: 1, max: 500, required: true })}${field('interval', 'intervalMinutes', settings.intervalMinutes ?? 20, { type: 'number', min: 1, max: 1440, required: true })}</div><p class="small-text muted">${esc(t('recorderTriggerHint'))}</p><button class="button primary" type="submit">${esc(t('saveSettings'))}</button>`
  // The Models page decides the connection: with the OpenAI account the Recorder needs only a model, not an API address or key.
  const accountModels = [...new Set([settings.accountModel, 'gpt-5.6-luna', 'gpt-5.6-terra', 'gpt-5.6-sol', 'gpt-5.5', 'gpt-5.4', 'gpt-5.4-mini', 'gpt-5.3-codex-spark'].filter(Boolean))].map(id => [id, id])
  const controls = viaAccount
    ? `<form data-form="recorder" data-source="account">${errorBox()}<p class="section-note"><strong>${esc(t('recorderRequired'))}.</strong> ${esc(t('recorderRequiredHint'))}</p><p class="section-note"><strong>${esc(t(settings.accountReady ? 'recorderAccountOn' : 'recorderAccountOff'))}</strong></p>${selectField('recorderAccountModel', 'accountModel', accountModels, settings.accountModel ?? '')}${batching}</form>`
    : `<form data-form="recorder">${errorBox()}<p class="section-note"><strong>${esc(t('recorderRequired'))}.</strong> ${esc(t('recorderRequiredHint'))}</p>${field('apiBaseUrl', 'baseUrl', settings.baseUrl ?? '', { type: 'url', required: true })}${field('model', 'model', settings.model ?? '', { required: true })}${auth}${field('apiKey', 'apiKey', '', { type: 'password', hint: 'keyHint', placeholder: t(settings.hasApiKey ? 'keyStored' : 'keyMissing') })}${settings.hasApiKey ? `<label class="toggle-line"><input type="checkbox" name="clearApiKey"><span><strong>${esc(t('clearKey'))}</strong><small>${esc(t('clearKeyHint'))}</small></span></label>` : ''}${batching}</form>`
  const progress = `<div class="panel-body"><div class="label-row">${recorderStateBadge()}</div><dl class="definition-list"><div><dt>${esc(t('lastRun'))}</dt><dd>${esc(date(status.lastRun))}</dd></div><div><dt>${esc(t('pendingBatches'))}</dt><dd>${status.pendingBatches ?? 0}</dd></div></dl>${!readiness.configured ? `<p class="small-text">${esc(t(viaAccount ? 'recorderConfigureAccountHint' : 'recorderConfigureHint'))}</p>` : ''}${status.lastError ? `<div class="form-error">${esc(status.lastError)}</div>` : ''}${button(t('organizeNow'), 'recorder-run', '', !project || !readiness.configured || readiness.state === 'blocked' || status.running ? 'disabled' : '')}${readiness.state === 'blocked' ? button(t('retry'), 'recorder-retry', '', status.running ? 'disabled' : '') : ''}<p class="small-text muted">${esc(t('organizeHint'))}</p></div>`
  const history = batches.length ? batches.map(batch => `<div class="list-row"><div class="row-main"><div class="label-row">${badge(t(batch.status), batch.status === 'done' ? 'green' : batch.error ? 'red' : 'gold')}</div><p>${esc(date(batch.created_at))}</p>${batch.session_id ? `<p class="small-text muted">${esc(t('recorderSession'))}: ${esc(batch.session_id)} ${button(t('viewSession'), 'recorder-session', 'quiet small', `data-id="${esc(batch.session_id)}"`)}</p>` : ''}${batch.error ? `<p>${esc(batch.error)}</p>` : ''}${batch.status !== 'done' ? button(t('retry'), 'recorder-retry', 'quiet small', `data-id="${esc(batch.id)}"`) : ''}</div></div>`).join('') : empty('noBatches', 'noBatchesDescription', '', true, 'recorder')
  return `<div class="settings-section-intro"><h2>${esc(t('recorderTitle'))}</h2><p>${esc(t('recorderDescription'))}</p></div><div class="settings-layout"><section class="panel"><div class="panel-body">${controls}</div></section><div class="stack">${panel('recorderStatus', progress)}${panel('batches', history)}</div></div>`
}

function extensionsView() {
  const pluginTitle = language === 'en' ? 'Local compatible plugins' : '本地兼容插件'
  return `<div class="settings-section-intro"><h2>${esc(t('extensionsTitle'))}</h2><p>${esc(t('extensionsDescription'))}</p></div>` + `<div class="section-note">${esc(t('restartNotice'))}</div>${literaturePanel(extensions.literature)}<div class="extension-grid">${panel('mcpTitle', `<div class="panel-body"><p class="small-text muted">${esc(t('mcpDescription'))}</p>${button(t('addMcp'), 'mcp-new', 'primary')}</div>${extensions.mcpServers.length ? extensions.mcpServers.map(item => `<div class="list-row"><div class="row-main"><h3>${esc(item.name)}</h3><div class="label-row">${badge(item.transport.toUpperCase(), 'blue')}${badge(t(item.enabled ? 'enabledStatus' : 'disabledStatus'))}</div><p>${esc(item.url || item.command)}</p><div class="actions">${button(t('edit'), 'mcp-edit', 'quiet small', `data-id="${esc(item.id)}"`)}${button(t('remove'), 'mcp-remove', 'quiet small', `data-id="${esc(item.id)}"`)}</div></div></div>`).join('') : empty('noMcp', 'mcpDescription', '', true, 'extensions')}`)}${panel('skillsTitle', `<div class="panel-body"><p class="small-text muted">${esc(t('skillsDescription'))}</p>${button(t('addSkill'), 'skill-new')}</div>${extensions.skills.length ? extensions.skills.map(item => `<div class="list-row"><div class="row-main"><h3>${esc(item.name)}</h3></div>${button(t('edit'), 'skill-edit', 'quiet small', `data-id="${esc(item.name)}"`)}</div>`).join('') : empty('noSkills', 'skillsDescription', '', true, 'knowledge')}`)}</div><section class="panel extensions-local"><div class="panel-heading"><h2>${esc(pluginTitle)}</h2>${button(language === 'en' ? 'Add local plugin' : '添加本地插件', 'plugin-new', 'small')}</div><div class="panel-body"><p class="small-text muted">${esc(language === 'en' ? 'Use a compatible local .js or .mjs plugin. Plugins run as trusted local code. Save and restart the desktop app to apply.' : '使用兼容的本地 .js 或 .mjs 插件。插件以受信任的本地代码运行；保存后重启桌面应用生效。')}</p></div>${(extensions.plugins ?? []).map(item => `<div class="list-row"><div class="row-main"><h3>${esc(item.name)}</h3><p>${esc(item.modulePath)}</p><div class="label-row">${badge(t(item.enabled ? 'enabledStatus' : 'disabledStatus'))}${button(t('edit'), 'plugin-edit', 'quiet small', `data-id="${esc(item.id)}"`)}${button(t('remove'), 'plugin-remove', 'quiet small', `data-id="${esc(item.id)}"`)}</div></div></div>`).join('')}</section>`
}

function settingsView() {
  const tabs = [['models', 'modelsPreferences'], ['recorder', 'recordingSettings'], ['tools', 'toolsSettings']]
  const navigation = `<nav class="settings-tabs" aria-label="${esc(t('settings'))}">${tabs.map(([key, label]) => `<a href="#settings/${key}" ${settingsSection === key ? 'aria-current="page"' : ''}>${esc(t(label))}</a>`).join('')}</nav>`
  let content
  if (settingsSection === 'recorder') content = `<p class="section-note"><strong>${esc(t('traceRequired'))}.</strong> ${esc(t('traceRequiredHint'))}</p>` + recorderView()
  else if (settingsSection === 'tools') content = extensionsView()
  // One page decides how models are reached: the first choice is API or OpenAI account, and only that connection's controls follow.
  else content = nativeSettingsSection ? `<div class="native-settings-caption"><p>${esc(t(nativeSettingsSection === 'models' ? 'modelSettingsDescription' : 'preferenceSettingsDescription'))}</p>${button(t('backToSettings'), 'native-settings-close', 'quiet small')}</div>` : `<div id="account-connections">${accountConnections.markup()}</div><div class="settings-card-grid">${panel('preferenceSettings', `<div class="panel-body"><p>${esc(t('preferenceSettingsDescription'))}</p>${button(t('configurePreferences'), 'native-settings-general')}</div>`)}</div>`
  const researchPreference = settingsSection === 'models' && !nativeSettingsSection ? panel('researchMode', `<div class="panel-body"><p>${esc(t('researchPreferencesHint'))}</p><p><strong>${esc(t(researchModeLabel(snapshot.preferences?.default_mode)))}</strong></p>${button(t('researchChooseMode'), 'research-preferences', 'quiet')}</div>`) : ''
  return header('settingsTitle', 'settingsDescription') + navigation + content + researchPreference
}

function postSettings(type, values = {}) {
  $('#harness-frame').contentWindow?.postMessage({ channel: 'autoqsar.settings.v1', type, ...values }, location.origin)
}
function ensureFrame() {
  const frame = $('#harness-frame')
  if (!frame.getAttribute('src')) frame.src = '/'
}

const workspaceKey = value => {
  if (value === null) return null
  const windows = /^(?:[a-z]:[\\/]|\\\\|\/\/)/i.test(value)
  const normalized = windows ? value.replaceAll('\\', '/').toLowerCase() : value
  return normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized
}
function postProject(type, values = {}) {
  $('#harness-frame').contentWindow?.postMessage({ channel: 'autoqsar.project.v1', type, ...values }, location.origin)
}
function clearProjectView({ keepDialog = false } = {}) {
  // Invalidate in-flight detail/data requests before a new context can render.
  loadGeneration++; loading = false
  $('#refresh').disabled = false
  if (!keepDialog) {
    detailGeneration++
    const kind = $('#dialog-body').querySelector?.('form')?.dataset.form
    const globalDialog = kind && ['knowledge', 'knowledge-archive', 'mcp', 'plugin', 'skill', 'remove', 'recorder', 'research-preferences'].includes(kind)
    if (!globalDialog) $('#detail-dialog').close()
  }
  project = ''
  savedGraphView = null; renderedGraphKey = ''
  projectUnavailable = false
  snapshot = { ...snapshot, project: undefined, chapters: [], nodes: [], decisions: [], events: [] }
  activeNode = undefined; activeNodeHistorical = false
  performancePoints = []; performanceGroup = ''; performanceSelection = undefined; performanceError = ''
  resetAgents()
  filter = 'all'; search = ''
  projectApplyingKey = undefined
}
function completeProjectRequest(request, error) {
  if (!request || projectPending !== request) return
  clearTimeout(request.timer)
  projectPending = undefined
  if (error) request.reject(error)
  else request.resolve(snapshot.project || null)
}
function requestProjectWorkspace(workspace, { projectId = '', keepDialog = false } = {}) {
  if (workspace !== null && (typeof workspace !== 'string' || !/^(?:[a-z]:[\\/]|\\\\[^\\]+\\|\/)/i.test(workspace) || /[\0\r\n]/.test(workspace))) throw new Error(t('projectPathRequired'))
  const old = projectPending
  if (old) completeProjectRequest(old, Object.assign(new Error('Project selection superseded.'), { code: 'superseded' }))
  projectChangeGeneration++
  projectContextReady = false; projectSyncError = ''
  clearProjectView({ keepDialog })
  const requestId = `project-${++projectRequestCounter}`
  const promise = new Promise((resolve, reject) => {
    const request = { workspace, projectId, keepDialog, requestId, resolve, reject }
    projectPending = request
    request.timer = setTimeout(() => {
      if (projectPending !== request) return
      const error = new Error(t('projectSyncTimeout'))
      projectSyncError = error.message
      completeProjectRequest(request, error)
      render(); postProject('hello')
    }, 20_000)
  })
  ensureFrame(); render()
  if (projectBridgeId) postProject('select', { workspace, requestId })
  else postProject('hello')
  return promise
}
async function acceptProjectState(message) {
  if (!Number.isSafeInteger(message.revision) || message.revision <= projectBridgeRevision ||
      !(message.workspace === null || typeof message.workspace === 'string' && message.workspace.length > 0 && message.workspace.length <= 32_768)) return
  projectBridgeRevision = message.revision
  const request = projectPending
  // Initial ready/state messages can arrive while a selection is already in
  // flight. Only its acknowledgement may complete that intent.
  if (request && message.requestId !== request.requestId) return
  const sessionId = message.rootId ?? message.sessionId ?? null
  const displayedSessionId = message.sessionId === undefined ? sessionId : message.sessionId
  if (sessionId !== projectSessionId || displayedSessionId !== projectDisplayedSessionId) {
    projectSessionId = sessionId; projectDisplayedSessionId = displayedSessionId; projectSessionGeneration++
  }
  const key = workspaceKey(message.workspace)
  if (!request && (projectContextReady && (key === projectNativeKey || key === projectCanonicalKey) || projectApplyingKey === key)) return
  const generation = ++projectChangeGeneration
  projectContextReady = false; projectSyncError = ''
  clearProjectView({ keepDialog: Boolean(request?.keepDialog) })
  projectApplyingKey = key
  render()
  try {
    let result = null, unavailable = false
    if (message.workspace !== null) {
      try { result = (await api('projects', { workspace: message.workspace })).result }
      catch (error) {
        // Preserve existing history when its exact directory is unavailable.
        // Always try realpath first: a retargeted junction is a NEW project.
        if (!['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code)) throw error
        result = snapshot.projects.find(item => workspaceKey(item.workspace) === key)
        if (!result) {
          const registry = await api('state')
          if (generation !== projectChangeGeneration) return
          result = registry.projects.find(item => workspaceKey(item.workspace) === key)
          snapshot.projects = registry.projects
        }
        if (!result) throw error
        unavailable = true
      }
    }
    if (generation !== projectChangeGeneration) return
    if (message.workspace !== null && (!result?.id || typeof result.workspace !== 'string')) throw new Error(t('projectSyncFailed'))
    if (request) clearTimeout(request.timer)
    project = result?.id || ''
    projectUnavailable = unavailable
    projectNativeKey = key
    projectCanonicalKey = result ? workspaceKey(result.workspace) : null
    snapshot.project = result || undefined
    if (result && !snapshot.projects.some(item => item.id === result.id)) snapshot.projects = [...snapshot.projects, result]
    const recovered = Boolean(projectSyncError)
    projectContextReady = true; projectApplyingKey = undefined; projectSyncError = ''
    if (recovered) notify(t('projectAligned'))
    persist('autoqsar.project', project)
    await load({ strict: true })
    if (generation !== projectChangeGeneration) return
    completeProjectRequest(request)
    navigation()
  } catch (error) {
    if (generation !== projectChangeGeneration) return
    projectContextReady = false
    projectApplyingKey = undefined
    projectSyncError = error.message
    completeProjectRequest(request, error)
    render()
    if (!request) notify(`${t('projectSyncFailed')}: ${error.message}`, true)
  }
}
function openNativeSettings(section) {
  nativeSettingsSection = section
  nativeSettingsRequest = `settings-${++settingsRequestCounter}`
  ensureFrame()
  if (settingsBridgeReady) postSettings('open', { section, requestId: nativeSettingsRequest })
  else postSettings('hello')
  render()
}
function closeNativeSettings() {
  if (nativeSettingsRequest) postSettings('close', { requestId: nativeSettingsRequest })
  nativeSettingsSection = null
  nativeSettingsRequest = null
}

function renderTraceStatus() {
  $('#trace-status-banner').hidden = snapshot.trace?.state !== 'blocked'
  $('#trace-status-banner').textContent = t('traceBlocked')
  const recorder = snapshot.recorder?.readiness
  $('#recorder-status-banner').hidden = !recorder?.required || (recorder.configured && recorder.state !== 'blocked')
  $('#recorder-status-banner').innerHTML = `${esc(t(recorder?.configured ? 'recorderFailureHint' : recorderConfigureKey(recorder)))} ${button(t('configure'), recorderFixAction(recorder), 'quiet small')}`
}
// With the OpenAI account chosen, the missing piece is its sign-in on the Models page, not a Recorder API.
const recorderConfigureKey = readiness => readiness?.source === 'account' ? 'recorderConfigureAccountHint' : 'recorderConfigureHint'
const recorderFixAction = readiness => readiness?.source === 'account' && !readiness.configured ? 'account-connection-settings' : 'go-recorder'
function render() {
  if (page !== 'settings' || settingsSection !== 'models' || nativeSettingsSection) accountConnections.mount(null)
  const previousGraph = researchGraphViewState($('#content'))
  if (previousGraph && renderedGraphKey) savedGraphView = { key: renderedGraphKey, state: previousGraph }
  renderedGraphKey = ''
  applyLanguage()
  renderTraceStatus()
  navigation()
  $('#safe-mode-banner').hidden = !snapshot.safeMode
  $('#safe-mode-banner').textContent = language === 'en' ? 'Recovery mode: MCP servers and local plugins are temporarily paused. Skills remain available. Fix extension settings, then restart normally.' : '恢复模式：MCP 服务和本地插件临时暂停，Skills 仍可使用。修改扩展配置后，正常重启应用即可恢复。'
  const chat = page === 'chat'
  const nativeSettings = page === 'settings' && settingsSection === 'models' && Boolean(nativeSettingsSection)
  $('#harness-frame').setAttribute('title', t(nativeSettings ? 'settings' : 'chat'))
  const projectPage = ['chat', 'records', 'agents', 'decisions', 'overview'].includes(page) || (page === 'settings' && settingsSection === 'recorder')
  $('#workspace-topbar').hidden = !projectPage
  $('#main-content').classList.toggle('native-settings-visible', nativeSettings)
  const chatReady = chat && projectContextReady && Boolean(project) && !projectUnavailable
  $('#chat-panel').hidden = !chatReady && !nativeSettings
  $('#content').hidden = chatReady
  if (chat) {
    ensureFrame()
    if (!projectContextReady) $('#content').innerHTML = projectSyncError ? empty('projectSyncFailed', 'projectSyncRetryHint', button(t('reconnect'), 'project-retry', 'primary')) : `<div class="initial-loading" role="status">${esc(t('projectSyncing'))}</div>`
    else if (projectUnavailable) $('#content').innerHTML = empty('projectUnavailable', 'chatUnavailableHint', button(t('reconnect'), 'project-retry', 'primary'))
    else if (!project) $('#content').innerHTML = empty('chatChooseProject', 'chatChooseProjectHint', button(t('createProject'), 'project-new', 'primary'), false, 'harness')
    return
  }
  if (projectPage && !projectContextReady) {
    $('#content').innerHTML = projectSyncError ? empty('projectSyncFailed', 'projectSyncRetryHint', button(t('reconnect'), 'project-retry', 'primary')) : `<div class="initial-loading" role="status">${esc(t('projectSyncing'))}</div>`
    return
  }
  const views = { overview: overviewView, records: recordsView, agents: agentsView, decisions: outboxView, knowledge: knowledgeView, settings: settingsView }
  $('#content').innerHTML = (views[page] ?? overviewView)()
  if (page === 'records' && filter === 'all') {
    renderedGraphKey = JSON.stringify([project, search])
    if (savedGraphView?.key === renderedGraphKey) restoreResearchGraphView($('#content'), savedGraphView.state)
  }
  restoreDrafts()
  if (page === 'settings' && settingsSection === 'models' && !nativeSettingsSection) accountConnections.mount($('#account-connections'))
}

async function load({ silent = false, strict = false } = {}) {
  if (loading && silent) return
  const generation = ++loadGeneration
  const requestedProject = project
  loading = true
  $('#refresh').disabled = true
  try {
    let state
    try { state = await api(`state${requestedProject ? `?projectId=${encodeURIComponent(requestedProject)}` : ''}`) }
    catch (error) {
      if (!requestedProject) throw error
      const unscoped = await api('state')
      if (generation !== loadGeneration || project !== requestedProject) return
      if (strict || unscoped.projects.some(item => item.id === requestedProject)) throw error
      project = ''; persist('autoqsar.project', ''); state = unscoped
      performancePoints = []; performanceGroup = ''; performanceSelection = undefined; performanceError = ''; resetAgents()
    }
    if (generation !== loadGeneration || (project !== requestedProject && project !== '')) return
    if (!loaded && !persisted('autoqsar.language') && ['en', 'zh'].includes(state.locale)) language = state.locale
    snapshot = state
    renderTraceStatus()
    const extras = await Promise.allSettled([api('knowledge?includeArchived=true'), api('extensions'), project ? api(`performance?projectId=${encodeURIComponent(project)}&includeRetracted=true`) : Promise.resolve({ points: [] })])
    if (generation !== loadGeneration || (project !== requestedProject && project !== '')) return
    if (extras[0].status === 'fulfilled') catalog = extras[0].value
    if (extras[1].status === 'fulfilled') extensions = extras[1].value
    performancePoints = extras[2].status === 'fulfilled' ? extras[2].value.points : []
    performanceError = extras[2].status === 'rejected' ? extras[2].reason.message : ''
    for (const result of extras) if (result.status === 'rejected') notify(result.reason.message, true)
    loaded = true
    if (!silent || canRerenderSilently()) render()
    else navigation()
    if (page === 'agents') void loadAgents({ silent })
    if (snapshot.preferences?.onboarding_completed === false && !onboardingPrompted && !$('#detail-dialog').open) {
      onboardingPrompted = true
      showDialog(t('researchChooseMode'), preferenceMarkup(snapshot.preferences, language))
    }
  } catch (error) {
    if (generation !== loadGeneration) return
    if (error.trace) { snapshot.trace = error.trace; renderTraceStatus() }
    if (error.recorderReadiness) { snapshot.recorder.readiness = error.recorderReadiness; renderTraceStatus() }
    if (strict) throw error
    if (!loaded) $('#content').innerHTML = empty('disconnected', 'disconnectedHint', button(t('reconnect'), 'refresh', 'primary'))
    notify(`${t(loaded ? 'offlineData' : 'requestFailed')} ${error.message}`, true)
  } finally { if (generation === loadGeneration) { loading = false; $('#refresh').disabled = false } }
}

function showDialog(title, contents, kicker = '') {
  detailGeneration++
  $('#dialog-title').textContent = title
  $('#dialog-title').setAttribute('tabindex', '-1')
  $('#dialog-kicker').textContent = kicker
  $('#dialog-body').innerHTML = contents
  $('#dialog-body').querySelectorAll('form').forEach(form => { form.dataset.project = project })
  if (!$('#detail-dialog').open) $('#detail-dialog').showModal()
  // A new dialog view starts at its heading; in-place asynchronous updates do not call this helper.
  $('#dialog-body').scrollTop = 0
  $('#detail-dialog').scrollTop = 0
  $('#dialog-title').focus?.({ preventScroll: true })
}

function sourceMarkup(event) {
  return sourceEventDetails(event, snapshot.events, language, date)
}

function nodeRelations(node, historical = false) {
  const parent = snapshot.nodes.find(item => item.id === node.parent_id)
  const children = historical ? [] : snapshot.nodes.filter(item => item.parent_id === node.id)
  if (!node.parent_id && !children.length) return ''
  return `<div class="node-relations">${node.parent_id ? `<div><span>${esc(t('parentNode'))}</span>${parent ? `<div class="actions">${button(parent.title, 'node-open', 'quiet small', `data-id="${esc(parent.id)}"`)}</div>` : `<span class="small-text muted">${esc(t('unavailableParent'))}</span>`}</div>` : ''}${children.length ? `<div><span>${esc(t('childNodes'))}</span><div class="actions">${children.map(child => button(child.title, 'node-open', 'quiet small', `data-id="${esc(child.id)}"`)).join('')}</div></div>` : ''}</div>`
}

function nodeArtifacts(node, links, historical = false) {
  const artifacts = node.artifacts ?? []
  // Links describe current registrations, so a historical revision shows only the files it registered.
  const madeBy = historical ? [] : links?.consumed_from ?? [], usedBy = historical ? [] : links?.produced_for ?? []
  if (!artifacts.length && !madeBy.length && !usedBy.length) return ''
  const open = item => `${button(item.title || item.node_id, 'node-open', 'quiet small', `data-id="${esc(item.node_id)}" title="${esc(item.artifact)}"`)}${item.content_match === false ? badge(t('artifactChanged'), 'red') : ''}`
  const row = (label, items) => items.length ? `<div><span>${esc(t(label))}</span><div class="actions">${items.map(open).join('')}</div></div>` : ''
  return `<div class="detail-section"><h3>${esc(t('artifacts'))}</h3><p class="small-text muted">${esc(t('artifactsHint'))}</p>${artifacts.map(item => `<div class="source-card artifact-row"><div class="label-row">${badge(t(item.role === 'output' ? 'artifactOutput' : 'artifactInput'), item.role === 'output' ? 'green' : 'blue')}${badge(t(item.verification === 'declared' ? 'artifactDeclared' : 'artifactFingerprinted'))}${item.sha256 ? `<span class="small-text muted">SHA-256 ${esc(item.sha256.slice(0, 12))}…</span>` : ''}</div><code class="artifact-path">${esc(item.path)}</code></div>`).join('')}${madeBy.length || usedBy.length ? `<div class="node-relations">${row('artifactCreatedBy', madeBy)}${row('artifactUsedBy', usedBy)}</div>` : ''}</div>`
}

async function openNode(id, { revision } = {}) {
  const requestedProject = project
  const requestedPage = page
  const generation = ++detailGeneration
  const result = await api(`node?projectId=${encodeURIComponent(requestedProject)}&id=${encodeURIComponent(id)}${revision === undefined ? '' : `&revision=${encodeURIComponent(revision)}`}`)
  if (generation !== detailGeneration || project !== requestedProject || page !== requestedPage) return
  activeNode = result.node
  activeNodeHistorical = revision !== undefined
  const node = result.node
  const sources = (result.sources ?? []).filter(event => (node.source_event_ids ?? []).includes(event.id))
  const actions = activeNodeHistorical ? button(performanceText(language, 'current'), 'node-current', '', `data-id="${esc(node.id)}"`) : button(t('addChildNode'), 'node-child', 'primary', `data-id="${esc(node.id)}"`) + button(t('editRecord'), 'node-edit') + button(t('confirmRecord'), 'node-confirm', 'quiet') + button(t('addToKnowledge'), 'node-to-knowledge', 'quiet') + button(performanceText(language, 'add'), 'performance-from-node', 'quiet')
  showDialog(node.title, `<div class="label-row">${badge(t(node.kind), 'blue')}${nodeStatus(node)}${badge(`v${node.revision}`)}${activeNodeHistorical ? badge(performanceText(language, 'historical'), 'blue') : ''}</div>${nodeContentMarkup(node, language)}${node.human_protected ? `<p class="section-note">${esc(t('reviewedProtection'))}</p>` : ''}<div class="actions">${actions}</div>${nodeRelations(node, activeNodeHistorical)}${nodeArtifacts(node, result.artifact_links, activeNodeHistorical)}<div class="detail-section"><h3>${esc(t('evidence'))}</h3><p class="small-text muted">${esc(t('readOnlyEvidence'))}</p>${sources.length ? sources.map(sourceMarkup).join('') : `<p class="small-text muted">${esc(t('noSources'))}</p>`}${(node.source_event_ids ?? []).filter(id => !sources.some(event => event.id === id)).map(id => `<div class="source-card">${esc(id)}<p>${esc(t('sourceUnavailable'))}</p></div>`).join('')}<p class="small-text muted">${esc(t('source'))}: ${esc(node.provenance?.source || t('manualSource'))} · ${esc(node.provenance?.role || t('none'))}</p></div><div class="detail-section"><h3>${esc(t('revisionHistory'))}</h3>${versionStrip(result.revisions ?? [], language)}${[...(result.revisions ?? [])].reverse().map(revision => `<details class="source-card"><summary>v${revision.revision}${['confirmed', 'corrected', 'reviewed'].includes(revision.review_state) ? ` · ${esc(t(revision.review_state))}` : ''} · ${esc(date(revision.updated_at))}</summary><h4>${esc(revision.title)}</h4>${nodeContentMarkup(revision, language)}${revision.human_note ? `<p>${esc(revision.human_note)}</p>` : ''}<p class="small-text muted">${esc(t('sourceId'))}: ${esc((revision.source_event_ids ?? []).join(', ') || t('none'))}</p>${(result.sources ?? []).filter(event => (revision.source_event_ids ?? []).includes(event.id)).map(sourceMarkup).join('')}</details>`).join('')}</div>`, t('records'))
}

function performanceForm(node) {
  if (!project || (!node && !snapshot.nodes.length)) return
  const groups = performanceGroups(performancePoints)
  const metric = performanceSelection || snapshot.project?.metrics?.[0]?.name || groups[0]?.metric
  const group = groups.find(item => item.key === performanceGroup && item.metric === metric) || groups.find(item => item.metric === metric) || { metric }
  showDialog(performanceText(language, 'add'), performanceFormMarkup({ nodes: snapshot.nodes, node, group, metrics: snapshot.project?.metrics || [], language }), performanceText(language, 'title'))
  const form = $('#dialog-body').querySelector('form')
  if (form) form.dataset.configRevision = snapshot.project?.config_revision ?? 0
}
async function openPerformanceNode(id) {
  const point = performancePoints.find(item => item.id === id)
  if (point && point.source?.valid !== false) await openNode(point.node_id, { revision: point.node_revision })
}

document.addEventListener('keydown', event => {
  const point = event.target.closest('.performance-point[data-action="performance-node"]')
  if (!point || !['Enter', ' '].includes(event.key)) return
  event.preventDefault()
  void openPerformanceNode(point.dataset.id).catch(error => notify(error.message, true))
})

function parentOptions(node) {
  const excluded = new Set(node ? [node.id] : [])
  let changed = true
  while (changed) {
    changed = false
    for (const item of snapshot.nodes) if (excluded.has(item.parent_id) && !excluded.has(item.id)) { excluded.add(item.id); changed = true }
  }
  return [['', t('rootNode')], ...snapshot.nodes.filter(item => !excluded.has(item.id)).map(item => [item.id, item.title])]
}

function nodeForm(mode = 'new', parentId = '') {
  const node = mode === 'edit' ? activeNode : null
  const parent = snapshot.nodes.find(item => item.id === parentId)
  showDialog(t(node ? 'editRecord' : parent ? 'addChildNode' : 'addRecord'), `<form data-form="node" data-mode="${mode}" data-id="${esc(node?.id || '')}" data-revision="${node?.revision ?? ''}">${errorBox()}${field('title', 'title', node?.title ?? '', { required: true, placeholder: t('titlePlaceholder') })}${field('nodeQuestion', 'question', node?.question ?? '', { textarea: true, rows: 2, placeholder: t('nodeQuestionHint') })}${field('nodeFinding', 'finding', node?.finding ?? '', { textarea: true, rows: 4, placeholder: t('nodeFindingHint') })}${field('nodeDecision', 'decision', node?.decision ?? '', { textarea: true, rows: 2, placeholder: t('nodeDecisionHint') })}${field('nodeRationale', 'rationale', node?.rationale ?? '', { textarea: true, rows: 3, placeholder: t('nodeRationaleHint') })}${field('nodeDetails', 'details', node ? (isStructuredNode(node) ? node.details ?? '' : node.body ?? '') : '', { textarea: true, rows: 4, placeholder: t('nodeDetailsHint') })}${selectField('parentNode', 'parent_id', parentOptions(node), node?.parent_id ?? parent?.id ?? '')}<div class="form-grid">${selectField('chapter', 'chapter_id', chapterOptions(), node?.chapter_id ?? parent?.chapter_id ?? '')}${selectField('kind', 'kind', kindOptions(), node?.kind ?? 'finding')}</div>${node ? field('note', 'note', '', { textarea: true }) : ''}${footer()}</form>`, t('records'))
}

async function knowledgeDialog(id) {
  const generation = ++detailGeneration
  const requestedPage = page
  const { item, revisions = [] } = await api(`knowledge/item?id=${encodeURIComponent(id)}`)
  if (generation !== detailGeneration || requestedPage !== page) return
  activeKnowledge = item
  const list = values => `<ul class="plain-list">${(Array.isArray(values) ? values : []).map(value => `<li>${esc(value)}</li>`).join('')}</ul>`
  const section = (key, values) => Array.isArray(values) && values.length ? `<div class="detail-section"><h3>${esc(t(key))}</h3>${list(values)}</div>` : ''
  const article = String(local(item, 'body')).trim()
  const paragraphs = value => String(value ?? '').split(/\n\s*\n/).filter(part => part.trim()).map(part => `<p>${esc(part)}</p>`).join('')
  const recipe = item.recipe
  const recipeMarkup = recipe ? `<div class="detail-section"><h3>${esc(t(isModelCandidate(item) ? 'candidatePlan' : 'recipe'))}</h3>${recipe.path ? `<p class="small-text muted">${esc(t('recipeFile'))}: ${esc(recipe.path)}</p>` : ''}${local(recipe, 'purpose') ? `<p>${esc(local(recipe, 'purpose'))}</p>` : ''}${section(isModelCandidate(item) ? 'candidateOptions' : 'recipeInputs', local(recipe, 'inputs'))}${section('recipeSteps', local(recipe, 'steps'))}${section('recipeOutputs', local(recipe, 'outputs'))}${recipe.commandTemplate ? `<details class="knowledge-options"><summary>${esc(t('recipeAdvanced'))}</summary><p class="small-text muted">${esc(t('commandTemplateHint'))}</p><pre class="code-block">${esc(recipe.commandTemplate)}</pre>${button(t('copyCommand'), 'copy-recipe', 'small')}</details>` : ''}</div>` : ''
  showDialog(local(item, 'title'), `<div class="label-row">${badge(knowledgeOrigin(item))}${isModelCandidate(item) ? badge(t('modelCandidate'), 'blue') : ''}${Number.isInteger(item.revision) ? badge(`v${item.revision}`) : ''}</div><p class="prose">${esc(local(item, 'summary'))}</p>${!item.readOnly ? `<div class="actions">${button(t('editKnowledge'), 'knowledge-edit', 'primary')}${button(t(item.archived ? 'restoreEntry' : 'archiveEntry'), 'knowledge-archive')}</div>` : ''}${article ? `<article class="knowledge-article" aria-label="${esc(t('knowledgeBody'))}">${paragraphs(article)}</article>` : ''}${isModelCandidate(item) ? recipeMarkup : ''}${section('whenToUse', local(item, 'whenToUse'))}${section('limitations', local(item, 'limitations'))}${isModelCandidate(item) ? '' : article && recipeMarkup ? `<details class="knowledge-options"><summary>${esc(t('knowledgeExtraRecipe'))}</summary>${recipeMarkup}</details>` : recipeMarkup}${revisions.length > 1 ? `<details class="knowledge-options"><summary>${esc(t('revisionHistory'))}</summary>${[...revisions].reverse().map(revision => `<div class="source-card"><strong>v${revision.revision}${revision.revision === 0 && item.origin === 'builtin' ? ` · ${esc(t('builtInOriginal'))}` : ''} · ${esc(local(revision, 'title'))}</strong><p class="prose">${esc(local(revision, 'summary'))}</p>${local(revision, 'body') ? `<div class="knowledge-article">${paragraphs(local(revision, 'body'))}</div>` : ''}</div>`).join('')}</details>` : ''}`, t('knowledge'))
}

function knowledgeForm(item = {}) {
  const hasRecipe = Boolean(item.recipe)
  const bodyField = field('knowledgeBody', 'body', local(item, 'body'), { textarea: true, rows: 10, hint: 'knowledgeBodyHint' })
  showDialog(t(item.id ? 'editKnowledge' : 'addKnowledge'), `<form data-form="knowledge" data-id="${esc(item.id || '')}" data-revision="${item.revision ?? ''}" data-has-recipe="${hasRecipe}" data-edit-language="en">
    ${errorBox()}
    <p class="section-note">${esc(t('priorKnowledgeHint'))}</p>
    ${item.origin === 'builtin' ? `<p class="section-note">${esc(t('builtInEditHint'))}</p>` : ''}
    ${item.id ? `<p class="small-text muted">${esc(t('knowledgeLanguageHint'))}</p>` : ''}
    ${selectField('knowledgeKind', 'knowledgeKind', [['knowledge', t('knowledgeEntry')], ['recipe', t('recipeEntry')]], item.kind || 'knowledge')}
    ${field('title', 'title', local(item, 'title'), { required: true })}
    ${field('knowledgeSummary', 'summary', local(item, 'summary'), { required: true, textarea: true, rows: 2 })}
    ${isModelCandidate(item) && !local(item, 'body') ? `<details class="knowledge-options"><summary>${esc(t('knowledgeExtraNotes'))}</summary>${bodyField}</details>` : bodyField}
    <label class="toggle-line"><input type="checkbox" name="modelCandidate" ${isModelCandidate(item) ? 'checked' : ''}><span>${esc(t('includeModelCandidate'))}</span></label>
    <div id="recipe-fields" data-existing="${hasRecipe}" ${item.kind === 'recipe' || hasRecipe ? '' : 'hidden'}><div class="knowledge-section">
      <h3>${esc(t('recipeEntry'))}</h3>
      ${item.recipe?.path ? `<p class="small-text muted">${esc(t('recipeFile'))}: ${esc(item.recipe.path)}</p>` : ''}
      ${field('recipePurpose', 'purpose', local(item.recipe, 'purpose'), { textarea: true, rows: 2 })}
      ${field('recipeSteps', 'steps', (local(item.recipe, 'steps') || []).join('\n'), { textarea: true, rows: 5, hint: 'lineHint' })}
      <div class="form-grid">${field(isModelCandidate(item) ? 'candidateOptions' : 'recipeInputs', 'inputs', (local(item.recipe, 'inputs') || []).join('\n'), { textarea: true, hint: 'lineHint' })}${field('recipeOutputs', 'outputs', (local(item.recipe, 'outputs') || []).join('\n'), { textarea: true, hint: 'lineHint' })}</div>
      <details class="knowledge-options"><summary>${esc(t('recipeAdvanced'))}</summary>${field('commandTemplate', 'commandTemplate', item.recipe?.commandTemplate || '', { textarea: true, hint: 'commandTemplateHint' })}</details>
    </div></div>
    <details class="knowledge-options"><summary>${esc(t('knowledgeOptional'))}</summary>
      ${field('whenToUse', 'whenToUse', (local(item, 'whenToUse') || []).join('\n'), { textarea: true, hint: 'lineHint' })}
      ${field('limitations', 'limitations', (local(item, 'limitations') || []).join('\n'), { textarea: true, hint: 'lineHint' })}
      ${field('knowledgeTags', 'tags', (item.tags ?? []).filter(tag => tag !== modelCandidateTag).join('\n'), { textarea: true, hint: 'lineHint' })}
    </details>${footer()}</form>`, t('knowledge'))
}

const ZOTERO_STEPS = ['python', 'venv', 'download', 'verify', 'install', 'check', 'configure', 'done']
function zoteroLink(href, label) { return `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>` }
/** The informed-consent dialog: what, from where, under which license, where it goes, what it needs and what it can do. */
async function zoteroInstallDialog() {
  // Python probing can be slow and the page only had the quick facts, so ask again before showing what will happen.
  const latest = await api('zotero').catch(() => null)
  if (latest?.pinned) extensions = { ...extensions, zotero_install: latest }
  const install = extensions.zotero_install
  if (!install?.pinned) return
  const pin = install.pinned, python = install.python
  const row = (label, value) => `<div><dt>${esc(t(label))}</dt><dd>${value}</dd></div>`
  showDialog(t('zoteroInstallTitle'), `<div class="zotero-install"><p>${esc(t('zoteroInstallIntro'))}</p><dl class="definition-list">${[
    row('zProject', `${esc(pin.title)} · <code>${esc(pin.package)}</code>`),
    row('zVersion', esc(t('zVersionValue', pin.version))),
    row('zLicense', `${esc(pin.license)} · ${esc(pin.copyright)}<br>${zoteroLink(pin.licenseUrl, t('zLicenseLink'))} · ${zoteroLink(pin.homepage, t('zProjectLink'))}`),
    row('zWhere', esc(t('zWhereValue'))),
    row('zPython', python ? esc(t('zPythonFound', python.version)) : install.probing ? esc(t('zChecking')) : `<span class="form-error-text">${esc(t('zPythonMissing', pin.pythonMin.join('.')))}</span><br><label class="field-inline"><span class="small-text muted">${esc(t('zPythonPath'))}</span><input id="zotero-python" type="text" autocomplete="off" spellcheck="false" placeholder="C:\\Python312\\python.exe"></label><span class="small-text muted">${esc(t('zPythonPathHint'))}</span>`),
    row('zDownload', esc(t('zDownloadValue', Math.round(pin.size / 1024)))),
    row('zAccess', esc(t('zAccessValue'))),
  ].join('')}</dl><label class="toggle-line"><input type="checkbox" id="zotero-consent"><span>${esc(t('zConsent'))}</span></label><div class="form-error" id="zotero-consent-error" hidden>${esc(t('zConsentRequired'))}</div><div class="actions">${button(t('cancel'), 'close-dialog', 'quiet')}${button(t('zInstallButton'), 'zotero-install-run', 'primary')}</div><p class="small-text muted">${esc(t('zNotice'))}</p></div>`, t('extensions'))
}
function zoteroProgress(job) {
  const state = job?.state ?? 'running', current = Math.max(0, ZOTERO_STEPS.indexOf(job?.step ?? 'python'))
  const steps = `<ol class="install-steps">${ZOTERO_STEPS.map((step, index) => `<li data-state="${state === 'refused' ? 'todo' : state === 'done' || index < current ? 'done' : index === current && state === 'running' ? 'current' : index === current && state === 'failed' ? 'failed' : 'todo'}">${esc(t(`zStep_${step}`))}</li>`).join('')}</ol>`
  const log = job?.log?.length ? `<pre class="code-block install-log">${esc(job.log.join('\n'))}</pre>` : ''
  const outcome = state === 'done' ? `<div class="section-note">${esc(t('zDone'))}</div><div class="actions">${button(t('close'), 'close-dialog', 'primary')}</div>`
    : state === 'refused' ? `<div class="form-error">${esc(job.error ?? '')}</div><div class="actions">${button(t('close'), 'close-dialog', 'quiet')}${button(t('zRetry'), 'zotero-install', 'primary')}</div>`
    : state === 'failed' ? `<div class="form-error">${esc(t('zFailed'))} ${esc(job.error ?? '')}</div><div class="actions">${button(t('close'), 'close-dialog', 'quiet')}${button(t('zRetry'), 'zotero-install', 'primary')}</div>`
      : `<p class="small-text muted">${esc(t('zInstalling'))}</p>`
  return `<div class="zotero-install">${steps}${outcome}${log}</div>`
}
async function runZoteroInstall() {
  if (!$('#zotero-consent')?.checked) { const warning = $('#zotero-consent-error'); if (warning) warning.hidden = false; return }
  const generation = detailGeneration
  const python = ($('#zotero-python')?.value ?? '').trim()
  $('#dialog-body').innerHTML = zoteroProgress({ state: 'running', step: 'python', log: [] })
  try { await api('zotero/install', { accept: true, version: extensions.zotero_install.pinned.version, ...(python ? { python } : {}) }) } catch (error) {
    if (generation === detailGeneration) $('#dialog-body').innerHTML = zoteroProgress({ state: 'refused', step: 'python', log: [], error: error.message })
    return
  }
  pollZoteroInstall(generation)
}
function pollZoteroInstall(generation) {
  setTimeout(async () => {
    if (generation !== detailGeneration || !$('#detail-dialog').open) return
    let job
    try { job = (await api('zotero')).job } catch { pollZoteroInstall(generation); return }
    $('#dialog-body').innerHTML = zoteroProgress(job)
    if (job?.state === 'running') pollZoteroInstall(generation)
    else await load({ silent: true })
  }, 1500)
}
function zoteroUninstallDialog() {
  showDialog(t('zUninstallTitle'), `<div class="zotero-install"><p>${esc(t('zUninstallBody'))}</p><div class="actions">${button(t('cancel'), 'close-dialog', 'quiet')}${button(t('zUninstallConfirm'), 'zotero-uninstall-run', 'primary')}</div></div>`, t('extensions'))
}
async function runZoteroUninstall() {
  await api('zotero/uninstall', {})
  $('#detail-dialog').close()
  await load({ silent: true })
  notify(t('zUninstalled'))
}

function mcpForm(id, preset) {
  const item = extensions.mcpServers.find(value => value.id === id) ?? (preset ? { ...preset, enabled: true, headers: {} } : { transport: 'http', enabled: true, args: [], headers: {}, env: {} })
  showDialog(t(id ? 'edit' : 'addMcp'), `<form data-form="mcp" data-id="${esc(id || '')}">${errorBox()}${field('serverName', 'name', item.name ?? '', { required: true, hint: 'slugHint' })}${selectField('transport', 'transport', [['http', t('httpTransport')], ['stdio', t('stdioTransport')]], item.transport)}<div id="http-fields" ${item.transport !== 'http' ? 'hidden' : ''}>${field('serverUrl', 'url', item.url ?? '', { type: 'url' })}${field('headers', 'headers', JSON.stringify(item.headers ?? {}, null, 2), { textarea: true, hint: 'storedHint' })}</div><div id="stdio-fields" ${item.transport !== 'stdio' ? 'hidden' : ''}>${field('command', 'command', item.command ?? '')}${field('args', 'args', (item.args ?? []).join('\n'), { textarea: true })}${field('env', 'env', JSON.stringify(item.env ?? {}, null, 2), { textarea: true, hint: 'storedHint' })}</div><label class="toggle-line"><input type="checkbox" name="enabled" ${item.enabled ? 'checked' : ''}><span>${esc(t('enableServer'))}</span></label>${footer()}</form>`, t('extensions'))
  updateTransportFields(item.transport)
}

function updateTransportFields(transport) {
  for (const kind of ['http', 'stdio']) {
    const container = $(`#${kind}-fields`)
    if (!container) continue
    container.hidden = kind !== transport
    container.querySelectorAll('input,textarea,select').forEach(input => { input.disabled = kind !== transport })
  }
}

function pluginForm(id) {
  const item = (extensions.plugins ?? []).find(value => value.id === id) ?? { enabled: true, config: {} }
  const moduleLabel = language === 'en' ? 'Absolute local module path (.js / .mjs)' : '本地模块绝对路径（.js / .mjs）'
  showDialog(language === 'en' ? 'Local compatible plugin' : '本地兼容插件', `<form data-form="plugin" data-id="${esc(id || '')}">${errorBox()}${field('serverName', 'name', item.name ?? '', { required: true, hint: 'slugHint' })}<div class="field"><label for="field-modulePath">${esc(moduleLabel)}</label><input id="field-modulePath" name="modulePath" value="${esc(item.modulePath ?? '')}" required></div><div class="field"><label for="field-config">${esc(language === 'en' ? 'Configuration (JSON object)' : '配置（JSON 对象）')}</label><textarea id="field-config" name="config" rows="7">${esc(JSON.stringify(item.config ?? {}, null, 2))}</textarea><small>${esc(t('storedHint'))}</small></div><label class="toggle-line"><input type="checkbox" name="enabled" ${item.enabled ? 'checked' : ''}><span>${esc(t('enabled'))}</span></label><p class="section-note warning">${esc(language === 'en' ? 'This plugin executes trusted local code. Prefer environment variable references for credentials. Restart the app after saving.' : '插件以受信任本地代码执行。凭据优先使用环境变量引用；保存后重启桌面应用。')}</p>${footer()}</form>`, t('extensions'))
}

function objectJSON(value) {
  let parsed
  try { parsed = JSON.parse(value || '{}') } catch { throw new Error(t('jsonInvalid')) }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(t('jsonInvalid'))
  return parsed
}

let metricRowCounter = 0
function metricRow(metric = {}) {
  const prefix = `project-metric-${++metricRowCounter}`
  const input = (key, label, value, required = false) => `<div class="field"><label for="${prefix}-${key}">${esc(t(label))}</label><input id="${prefix}-${key}" name="${key}" value="${esc(value)}" maxlength="${key === 'metricDescription' ? 1000 : 100}" ${required ? 'required' : ''}></div>`
  return `<fieldset class="project-metric-row" data-metric-row><legend>${esc(t('projectMetric'))}</legend><div class="project-metric-fields">${input('metricName', 'metricName', metric.name || '', true)}<div class="field"><label for="${prefix}-direction">${esc(t('metricDirection'))}</label><select id="${prefix}-direction" name="metricDirection" required><option value="">${esc(t('metricChooseDirection'))}</option>${['minimize', 'maximize'].map(direction => `<option value="${direction}" ${metric.direction === direction ? 'selected' : ''}>${esc(performanceText(language, direction))}</option>`).join('')}</select></div>${input('metricUnit', 'metricUnit', metric.unit || '')}</div>${input('metricDescription', 'metricDefinition', metric.description || '')}${button(t('removeMetric'), 'project-metric-remove', 'quiet small')}</fieldset>`
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const loopGoalDefault = () => agentsText('en', 'loopGoalDefault', snapshot.project?.loop?.metric || snapshot.project?.metrics?.[0]?.name || 'metric')
function loopDialog() {
  if (!snapshot.project) return
  const current = snapshot.project
  loopConfirmation = JSON.parse(JSON.stringify(current))
  const metrics = (current.metrics ?? []).map(metric => metric.name)
  const mode = researchMode(current)
  const title = mode === 'guided' ? t('guidedConfirmTitle') : agentsText(language, 'loopTitle')
  if (assistedResearch(current) && (!snapshot.loop_status?.enabled || snapshot.loop_status?.stop_reason)) {
    const settings = { max_rounds: 3, patience: 2, max_minutes: 30, max_dispatches: 30, idea_interval: 2, ...current.loop }
    showDialog(title, guidedLoopMarkup(current, language, loopFieldsMarkup(settings, metrics, key => agentsText(language, key), mode)))
  } else showDialog(title, loopDialogMarkup({ settings: current.loop, status: snapshot.loop_status, metrics, goal: loopGoalDefault(), language, mode }))
  const dialog = $('#dialog-body').querySelector('[data-loop-dialog]')
  if (dialog) { dialog.dataset.project = project; dialog.dataset.session = projectSessionId ?? ''; dialog.dataset.generation = projectSessionGeneration }
  if (!projectSessionId || projectDisplayedSessionId !== projectSessionId) {
    $('#dialog-body').insertAdjacentHTML?.('afterbegin', `<p class="section-note">${esc(t(projectSessionId ? 'researchMainConversationRequired' : 'researchSessionRequired'))} ${button(t('researchOpenChat'), 'research-open-chat', 'quiet small')}</p>`)
    $('#dialog-body').querySelectorAll('[data-action="loop-dialog-start"],[data-action="guided-clarify"]').forEach(item => { item.disabled = true })
  }
}
const loopSettingsFromDialog = () => {
  const root = $('#dialog-body')
  const value = name => root.querySelector(`[name="${name}"]`)?.value ?? ''
  return { projectId: project, ...(root.querySelector('[name="delivery_requested"]') ? { delivery_requested: root.querySelector('[name="delivery_requested"]').checked } : {}), ...(root.querySelector('[name="fixed_rounds"]') ? { fixed_rounds: root.querySelector('[name="fixed_rounds"]').checked } : {}), max_rounds: Number(value('max_rounds')), ...(root.querySelector('[name="idea_interval"]') ? { idea_interval: Number(value('idea_interval')) } : {}), patience: Number(value('patience')), max_minutes: Number(value('max_minutes')), max_dispatches: Number(value('max_dispatches')), target: value('target').trim() === '' ? null : Number(value('target')), metric: value('metric') || null, expected_run_id: loopConfirmation?.loop?.run_id ?? null, expect_revision: loopConfirmation?.config_revision }
}
/** Types a request into the chat input of the embedded research chat and sends it; false when the page's chat is not ready. */
async function sendToChat(text, expectedProject = project, expectedSession = projectSessionId, expectedSessionGeneration = projectSessionGeneration) {
  if (projectDisplayedSessionId !== expectedSession) throw new Error(t('researchMainConversationRequired'))
  const generation = projectChangeGeneration
  const stillCurrent = () => project === expectedProject && projectSessionId === expectedSession && projectDisplayedSessionId === expectedSession && projectSessionGeneration === expectedSessionGeneration && projectChangeGeneration === generation && projectContextReady && !projectPending
  location.hash = '#chat'
  const frame = $('#harness-frame')
  let box
  for (let attempt = 0; attempt < 60 && !box; attempt++) {
    await wait(500)
    if (project !== expectedProject || projectSessionId !== expectedSession || projectSessionGeneration !== expectedSessionGeneration || projectChangeGeneration !== generation) throw new Error(t('researchProjectChanged'))
    try { box = page === 'chat' && projectContextReady && !$('#chat-panel').hidden ? frame.contentDocument?.querySelector('textarea') : undefined } catch { box = undefined }
  }
  if (!box) return false
  if (!stillCurrent()) throw new Error(t('researchProjectChanged'))
  if (box.value?.trim() && box.value !== text) throw new Error(t('researchChatDraftExists'))
  const view = frame.contentWindow
  Object.getOwnPropertyDescriptor(view.HTMLTextAreaElement.prototype, 'value').set.call(box, text)
  box.dispatchEvent(new view.Event('input', { bubbles: true }))
  await wait(500)
  if (!stillCurrent()) throw new Error(t('researchProjectChanged'))
  const send = [...frame.contentDocument.querySelectorAll('button')].find(item => /^(send|发送)/i.test((item.getAttribute('aria-label') || '').trim()) && !item.disabled)
  if (send) send.click()
  else box.dispatchEvent(new view.KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }))
  await wait(1500)
  if (!stillCurrent()) throw new Error(t('researchProjectChanged'))
  return box.value !== text
}

function projectForm(edit = false) {
  const current = edit ? snapshot.project : null
  if (edit && !current) return
  const research = current?.research ?? { mode: edit ? 'expert' : snapshot.preferences?.default_mode || 'expert', brief: {} }
  const assisted = assistedResearch({ research })
  const metrics = current?.metrics?.length ? current.metrics : assisted ? [] : [{}]
  showDialog(t(edit ? 'researchProjectSettings' : 'createProject'), `<form data-form="${edit ? 'project-settings' : 'project-create'}" data-existing-project="${edit}" ${edit ? `data-project="${esc(current.id)}" data-revision="${current.config_revision ?? 0}"` : ''}>${errorBox()}${field('projectName', 'name', current?.name || '', { required: true })}${researchFormMarkup(research, language)}${edit ? `<p class="section-note">${esc(t('researchModePause'))}</p>` : ''}<p class="section-note" data-metric-hint>${esc(t(assisted ? metrics.length ? 'researchMetricsSuggested' : 'researchMetricsUnknown' : 'projectMetricsHint'))}</p><details class="advanced-fields" data-project-metrics ${assisted ? '' : 'open'}><summary>${esc(t('researchMetricsAdvanced'))}</summary><div id="project-metric-rows">${metrics.map(metricRow).join('')}</div>${button(t('addMetric'), 'project-metric-add', 'quiet')}</details>${edit ? `<p class="small-text muted">${esc(t('metricChangeHint'))}</p>` : `<details class="advanced-fields"><summary>${esc(t('projectFolderOptional'))}</summary>${field('workspacePath', 'workspace', '', { hint: 'projectFolderHint' })}</details>`}${footer(edit ? 'save' : 'createProject')}</form>`, t('workspace'))
}

document.addEventListener('click', async event => {
  if (event.target.closest('a.skip-link')?.getAttribute?.('href') === '#main-content') { event.preventDefault(); $('#main-content').focus(); return }
  const target = event.target.closest('[data-action]')
  if (!target || target.disabled) return
  const action = target.dataset.action
  const id = target.dataset.id
  try {
    if (action === 'go-recorder') { $('#detail-dialog').close(); location.hash = '#settings/recorder'; route() }
    else if (action.startsWith('go-')) {
      if (action === 'go-events') location.hash = '#records/events'
      else location.hash = `#${action.slice(3)}`
    } else if (action === 'refresh') { if (projectContextReady && !projectUnavailable) await load(); else { projectSyncError = ''; projectContextReady = false; postProject('hello'); render() } }
    else if (action === 'project-retry') { projectSyncError = ''; postProject('hello'); render() }
    else if (action === 'close-dialog') {
      detailGeneration++
      $('#detail-dialog').querySelectorAll('form').forEach(form => drafts.delete(formKey(form)))
      $('#detail-dialog').close()
    }
    else if (action === 'native-settings-models' || action === 'native-settings-general') openNativeSettings(action.endsWith('models') ? 'models' : 'general')
    else if (action === 'native-settings-close') { closeNativeSettings(); render() }
    else if (action === 'research-preferences') { onboardingPrompted = true; showDialog(t('researchChooseMode'), preferenceMarkup(snapshot.preferences, language)) }
    else if (action === 'research-open-chat') { $('#detail-dialog').close(); location.hash = '#chat'; ensureFrame(); postProject('hello') }
    else if (action === 'project-new') projectForm()
    else if (action === 'project-settings') projectForm(true)
    else if (action === 'project-metric-add') $('#project-metric-rows').insertAdjacentHTML('beforeend', metricRow())
    else if (action === 'project-metric-remove') {
      if ($('#project-metric-rows').querySelectorAll('[data-metric-row]').length <= 1) throw new Error(t('oneMetricRequired'))
      target.closest('[data-metric-row]').remove()
    }
    else if (action === 'chapter-new') showDialog(t('newChapter'), `<form data-form="chapter">${errorBox()}${field('chapterName', 'title', '', { required: true })}${field('summary', 'summary', '', { textarea: true })}${footer()}</form>`, t('records'))
    else if (action === 'node-new') { if (!project) return $('[data-action="project-new"]').click(); nodeForm() }
    else if (action === 'node-open' || action === 'node-current') await openNode(id)
    else if (action === 'node-child' && snapshot.nodes.some(node => node.id === id)) nodeForm('new', id)
    else if (action === 'graph-zoom') setResearchGraphZoom(target, target.dataset.mode)
    else if (action === 'graph-artifacts') { graphArtifacts = !graphArtifacts; persist('autoqsar.graph.artifacts', graphArtifacts ? 'all' : 'focus'); render() }
    else if (action === 'node-edit' && !activeNodeHistorical) nodeForm('edit')
    else if (action === 'node-confirm' && !activeNodeHistorical) showDialog(t('confirmRecord'), `<form data-form="confirm">${errorBox()}<p class="section-note">${esc(t('confirmDescription'))}</p>${field('note', 'note', '', { textarea: true })}${footer('confirmRecord')}</form>`, activeNode.title)
    else if (action === 'performance-new') performanceForm()
    else if (action === 'performance-from-node' && !activeNodeHistorical) performanceForm(activeNode)
    else if (action === 'performance-node') await openPerformanceNode(id)
    else if (action === 'performance-retract') {
      const point = performancePoints.find(item => item.id === id)
      if (point && !point.retracted) showDialog(performanceText(language, 'retract'), performanceRetractionForm(point, language), performanceText(language, 'title'))
    }
    else if (action === 'record-filter' || action === 'outbox-filter' || action === 'knowledge-filter') { filter = target.dataset.filter; render() }
    else if (action === 'knowledge-topic' && knowledgeTopics.some(item => item.id === target.dataset.topic)) { knowledgeTopic = target.dataset.topic; render() }
    else if (action === 'agent-toggle') {
      const key = target.dataset.key
      agentsOpen[key] = !agentIsOpen(agentsData, agentsOpen, key)
      render()
      ;[...document.querySelectorAll('[data-action="agent-toggle"]')].find(item => item.dataset.key === key)?.focus()
    }
    else if (action === 'loop-open') loopDialog()
    else if (action === 'model-connection-settings') { $('#detail-dialog').close(); location.hash = '#settings/models'; openNativeSettings('models') }
    else if (action === 'account-connection-settings') { $('#detail-dialog').close(); closeNativeSettings(); location.hash = '#settings/models'; route(); $('#account-connections')?.scrollIntoView({ block: 'start' }) }
    else if (action === 'guided-clarify') {
      const expectedProject = project
      const expectedSession = projectSessionId, expectedSessionGeneration = projectSessionGeneration
      const dialog = $('#dialog-body').querySelector('[data-loop-dialog]')
      if (!expectedSession) throw new Error(t('researchSessionRequired'))
      if (projectDisplayedSessionId !== expectedSession) throw new Error(t('researchMainConversationRequired'))
      if (dialog?.dataset.project !== expectedProject || dialog?.dataset.session !== expectedSession || Number(dialog?.dataset.generation) !== expectedSessionGeneration) throw new Error(t('researchProjectChanged'))
      const prompt = buildResearchPrompt(loopConfirmation, 'en', { clarifyOnly: true })
      target.disabled = true
      if (!await checkResearchModel(expectedProject, expectedSession, expectedSessionGeneration)) return
      await api('project/loop', { projectId: expectedProject, enabled: false, expected_run_id: loopConfirmation?.loop?.run_id ?? null })
      $('#detail-dialog').close()
      notify(t((await sendToChat(prompt, expectedProject, expectedSession, expectedSessionGeneration)) ? 'guidedClarifySent' : 'guidedClarifyFallback'))
      await load({ silent: true })
    }
    else if (action === 'loop-dialog-start' || action === 'loop-dialog-save' || action === 'loop-dialog-stop') {
      const expectedProject = project
      const expectedSession = projectSessionId, expectedSessionGeneration = projectSessionGeneration
      const dialog = $('#dialog-body').querySelector('[data-loop-dialog]')
      if (action === 'loop-dialog-start' && expectedSession && projectDisplayedSessionId !== expectedSession) throw new Error(t('researchMainConversationRequired'))
      if (dialog?.dataset.project !== expectedProject || dialog?.dataset.session !== (expectedSession ?? '') || Number(dialog?.dataset.generation) !== expectedSessionGeneration) throw new Error(t('researchProjectChanged'))
      if (action === 'loop-dialog-start' && !expectedSession) throw new Error(t('researchSessionRequired'))
      const assisted = assistedResearch(loopConfirmation)
      if (assisted && action === 'loop-dialog-start' && !researchReady(loopConfirmation)) throw new Error(t('guidedClarifyFirst'))
      const goal = assisted ? buildResearchPrompt(loopConfirmation, 'en') : ($('#dialog-body').querySelector('[name="goal"]')?.value ?? '').trim()
      if (action === 'loop-dialog-start' && !goal) throw new Error(agentsText(language, 'loopGoalRequired'))
      target.disabled = true
      if (action === 'loop-dialog-start' && !await checkResearchModel(expectedProject, expectedSession, expectedSessionGeneration)) { target.disabled = false; return }
      const body = { ...loopSettingsFromDialog(), ...(action === 'loop-dialog-start' ? { enabled: true, restart: true, owner_session_id: expectedSession, initial_prompt: goal } : action === 'loop-dialog-stop' ? { enabled: false } : {}) }
      const saved = await api('project/loop', body)
      $('#detail-dialog').close()
      if (action === 'loop-dialog-stop') notify(agentsText(language, 'loopStoppedNotice'))
      else if (action === 'loop-dialog-save') notify(agentsText(language, 'loopSaved'))
      await load({ silent: true })
      if (action === 'loop-dialog-start') {
        try {
          const sent = await sendToChat(goal, expectedProject, expectedSession, expectedSessionGeneration)
          if (!sent) await api('project/loop', { projectId: expectedProject, enabled: false, expected_run_id: saved.result?.loop?.run_id })
          await load({ silent: true })
          const stopped = sent && snapshot.project?.id === expectedProject && snapshot.loop_status?.run_id === saved.result?.loop?.run_id && snapshot.loop_status?.stop_reason
          if (stopped) notify(agentsText(language, 'loopStopped', agentsText(language, `stop_${stopped}`)), true)
          else notify(agentsText(language, sent ? 'loopStarted' : 'loopStartFallback'), !sent)
        }
        catch (error) { await api('project/loop', { projectId: expectedProject, enabled: false, expected_run_id: saved.result?.loop?.run_id }); throw error }
      }
    }
    else if (action === 'event-open') {
      const item = snapshot.events.find(value => value.id === id)
      if (item) showDialog(t('eventDetails'), `<p class="section-note">${esc(t('eventsDescription'))}</p>${sourceMarkup(item)}`, t('sourceEvents'))
    } else if (action === 'decision-cancel') {
      target.disabled = true
      await api('decisions/resolve', { projectId: project, id, selected: [], status: 'cancelled' })
      await load(); notify(t('decisionSaved'))
    } else if (action === 'knowledge-open') await knowledgeDialog(id)
    else if (action === 'knowledge-new') knowledgeForm(knowledgeTopic === 'candidates' ? { tags: [modelCandidateTag] } : {})
    else if (action === 'knowledge-edit') knowledgeForm(activeKnowledge)
    else if (action === 'node-to-knowledge' && !activeNodeHistorical) knowledgeForm({ title: activeNode.title, summary: activeNode.body })
    else if (action === 'knowledge-archive') {
      const item = activeKnowledge
      showDialog(t(item.archived ? 'restoreEntry' : 'archiveEntry'), `<form data-form="knowledge-archive" data-id="${esc(item.id)}" data-revision="${item.revision}" data-archived="${!item.archived}">${errorBox()}<p>${esc(item.title)}</p>${footer(item.archived ? 'restoreEntry' : 'archiveEntry')}</form>`, t('knowledge'))
    }
    else if (action === 'copy-recipe') { try { await navigator.clipboard.writeText(activeKnowledge.recipe.commandTemplate); notify(t('copied')) } catch { notify(t('copyFailed'), true) } }
    else if (action === 'recorder-run') {
      target.disabled = true; target.textContent = t('running')
      const response = await api('recorder/run', { projectId: project })
      await load()
      if (response.result?.lastError) notify(`${t('lastError')}: ${response.result.lastError}`, true)
      else notify(t('runFinished'))
    } else if (action === 'recorder-retry') { target.disabled = true; await api('recorder/retry', { batchId: id, projectId: project }); await load(); notify(t('retrySaved')) }
    else if (action === 'review-filter') { reviewFilter = ['pending', 'reviewed'].includes(target.dataset.review) ? target.dataset.review : 'all'; render() }
    else if (action === 'mcp-new' || action === 'mcp-edit') mcpForm(id)
    else if (action === 'mcp-preset') {
      // A preset only pre-fills the form; an already stored server of that name is opened for editing instead.
      const preset = (extensions.presets ?? []).find(item => item.id === id)
      const stored = extensions.mcpServers.find(item => item.name === preset?.name)
      if (stored) mcpForm(stored.id)
      else if (preset) mcpForm('', { ...preset, ...(target.dataset.command ? { command: target.dataset.command } : {}) })
    } else if (action === 'zotero-install') await zoteroInstallDialog()
    else if (action === 'zotero-install-run') await runZoteroInstall()
    else if (action === 'zotero-uninstall') zoteroUninstallDialog()
    else if (action === 'zotero-uninstall-run') await runZoteroUninstall()
    else if (action === 'recorder-session') {
      const session = await api(`recorder/session?id=${encodeURIComponent(id)}`)
      showDialog(t('recorderSession'), `<pre class="prose">${esc(JSON.stringify(session, null, 2))}</pre>`, t('recorderTitle'))
    }
    else if (action === 'plugin-new' || action === 'plugin-edit') pluginForm(id)
    else if (action === 'mcp-remove' || action === 'plugin-remove') {
      showDialog(t(action === 'mcp-remove' ? 'removeTitle' : 'pluginRemoveTitle'), `<form data-form="remove" data-kind="${action === 'mcp-remove' ? 'mcp' : 'plugin'}" data-id="${esc(id)}">${errorBox()}<p>${esc(t('removeDescription'))}</p>${footer('remove')}</form>`, t('extensions'))
    } else if (action === 'skill-new' || action === 'skill-edit') {
      const skill = id ? await api(`skill?name=${encodeURIComponent(id)}`) : { name: '', content: t('skillContentPlaceholder') }
      showDialog(t(id ? 'edit' : 'addSkill'), `<form data-form="skill">${errorBox()}${field('skillName', 'name', skill.name, { required: true, hint: 'slugHint' })}${field('skillContent', 'content', skill.content, { textarea: true, rows: 10, required: true, hint: 'skillHint' })}${footer()}</form>`, t('skillsTitle'))
    }
  } catch (error) { if (error.code === 'MODEL_CONNECTION_REQUIRED') modelConnectionDialog(error.reason); else notify(error.message, true); target.disabled = false }
})

document.addEventListener('submit', async event => {
  const form = event.target.closest('form[data-form]')
  if (!form) return
  event.preventDefault()
  const submit = form.querySelector('[type="submit"]')
  if (submit.disabled) return
  const originalLabel = submit.textContent
  submit.disabled = true; submit.textContent = t('saving')
  const values = new FormData(form)
  const get = name => String(values.get(name) ?? '')
  const kind = form.dataset.form
  const requestProject = form.dataset.project || project
  const submittedNode = form.dataset.form === 'node' && form.dataset.id ? { id: form.dataset.id, revision: Number(form.dataset.revision) } : activeNode ? { id: activeNode.id, revision: activeNode.revision } : null
  const dialogAtSubmit = detailGeneration
  const projectGenerationAtSubmit = projectChangeGeneration
  const formDialog = form.closest('dialog')
  const dialogStillOwned = () => Boolean(formDialog && formDialog.open && detailGeneration === dialogAtSubmit)
  const savedDraftKey = formKey(form)
  let message = 'saved'
  let reopen
  form.querySelector('.form-error').textContent = ''
  try {
    if (kind === 'research-preferences') {
      await api('preferences', { onboarding_completed: true, experience: get('experience'), default_mode: get('default_mode') })
      message = 'researchPreferencesSaved'
    } else if (kind === 'project-create' || kind === 'project-settings') {
      const names = values.getAll('metricName'), directions = values.getAll('metricDirection'), units = values.getAll('metricUnit'), definitions = values.getAll('metricDescription')
      const metrics = names.map((name, index) => ({ name: String(name).trim(), direction: directions[index], unit: String(units[index] || '').trim(), description: String(definitions[index] || '').trim() }))
      const research = readResearchForm(values, kind === 'project-settings' && snapshot.project?.id === requestProject ? snapshot.project.research : undefined)
      if (!metrics.length && research.mode === 'expert' && !form.dataset.createdProject) throw new Error(t('oneMetricRequired'))
      if (kind === 'project-settings') {
        await api('project/settings', { projectId: requestProject, name: get('name'), metrics, research, expect_revision: Number(form.dataset.revision) })
      } else {
        // A completed create survives a later bridge timeout; retrying only
        // reconnects that same project rather than creating another directory.
        const created = form.dataset.createdProject ? JSON.parse(form.dataset.createdProject) : (await api('project/create', { name: get('name'), metrics, research, ...(get('workspace').trim() ? { workspace: get('workspace').trim() } : {}) })).result
        form.dataset.createdProject = JSON.stringify(created)
        if (!snapshot.projects.some(item => item.id === created.id)) snapshot.projects.push(created)
        if (!dialogStillOwned() || projectChangeGeneration !== projectGenerationAtSubmit) {
          await load({ silent: true }); notify(t('projectCreated')); return
        }
        form.querySelectorAll('input,select,[data-action="project-metric-add"],[data-action="project-metric-remove"]').forEach(input => { input.disabled = true })
        try { await requestProjectWorkspace(created.workspace, { projectId: created.id, keepDialog: true }) }
        catch (error) { if (error.code !== 'superseded') error.message = `${t('projectCreatedConnectFailed')} ${error.message}`; throw error }
      }
      message = kind === 'project-create' ? 'projectCreated' : 'projectSettingsSaved'
    } else if (kind === 'project') {
      await requestProjectWorkspace(get('workspace').trim(), { keepDialog: true })
      message = 'projectCreated'
    } else if (kind === 'chapter') { await api('chapters', { projectId: requestProject, title: get('title'), summary: get('summary') }); message = 'chapterCreated' }
    else if (kind === 'node') {
      if (form.dataset.mode === 'edit') {
        await api('nodes/review', { projectId: requestProject, id: submittedNode.id, action: 'correct', expect_revision: submittedNode.revision, title: get('title'), question: get('question'), finding: get('finding'), decision: get('decision'), rationale: get('rationale'), details: get('details'), kind: get('kind'), chapter_id: get('chapter_id') || null, parent_id: get('parent_id') || null, note: get('note') })
        reopen = submittedNode.id; message = 'reviewSaved'
      } else { await api('nodes', { projectId: requestProject, title: get('title'), question: get('question'), finding: get('finding'), decision: get('decision'), rationale: get('rationale'), details: get('details'), kind: get('kind'), chapter_id: get('chapter_id') || null, parent_id: get('parent_id') || null }); message = 'recordCreated' }
    } else if (kind === 'performance') {
      const [node_id, node_revision] = JSON.parse(get('node_ref'))
      const value = Number(get('value'))
      if (!get('value').trim() || !Number.isFinite(value)) throw new Error(language === 'en' ? 'Enter a finite measured value.' : '请填写有效的实测数值。')
      const response = await api('performance', { projectId: requestProject, node_id, node_revision, label: get('model'), metric: get('metric'), value, direction: get('direction'), endpoint: get('endpoint'), evaluation: get('evaluation'), unit: get('unit'), expect_config_revision: Number(form.dataset.configRevision ?? 0) })
      if (project === requestProject) {
        performanceGroup = performanceGroupKey(response.result)
        performanceSelection = response.result.metric
      }
    } else if (kind === 'performance-retract') {
      await api('performance/retract', { projectId: requestProject, id: form.dataset.id, reason: get('reason') })
    } else if (kind === 'confirm') {
      await api('nodes/review', { projectId: requestProject, id: submittedNode.id, action: 'confirm', expect_revision: submittedNode.revision, note: get('note') }); reopen = submittedNode.id; message = 'confirmSaved'
    } else if (kind === 'decision') {
      const selected = values.getAll('selected')
      const custom = get(`custom-${form.dataset.id}`)
      if (!selected.length && !custom.trim()) throw new Error(t('answerRequired'))
      await api('decisions/resolve', { projectId: requestProject, id: form.dataset.id, selected, custom }); message = 'decisionSaved'
    } else if (kind === 'recorder') {
      // With the OpenAI account selected the form has no API fields; only its model and the batching limits are saved.
      const payload = form.dataset.source === 'account'
        ? { accountModel: get('accountModel'), batchMinEvents: Number(get('batchMinEvents')), intervalMinutes: Number(get('intervalMinutes')) }
        : { baseUrl: get('baseUrl'), model: get('model'), authMode: get('authMode') || 'api-key', batchMinEvents: Number(get('batchMinEvents')), intervalMinutes: Number(get('intervalMinutes')), clearApiKey: values.has('clearApiKey') }
      if (form.dataset.source !== 'account' && get('apiKey').trim()) payload.apiKey = get('apiKey').trim()
      await api('recorder/settings', payload)
      const keyField = form.querySelector('[name="apiKey"]')
      if (keyField) keyField.value = ''
      message = 'recorderSettingsSaved'
    } else if (kind === 'knowledge') {
      const lines = name => get(name).split(/\r?\n/).map(line => line.trim()).filter(Boolean)
      const suffix = form.dataset.id && form.dataset.editLanguage === 'en' ? '_en' : ''
      // Candidate membership has one visible control; hand-written tags cannot
      // re-add it after the checkbox is cleared. Other tags remain editable.
      const tags = [...new Set(lines('tags').filter(tag => tag !== modelCandidateTag))]
      if (values.has('modelCandidate')) tags.push(modelCandidateTag)
      const payload = { ...(form.dataset.id ? { id: form.dataset.id, expect_revision: Number(form.dataset.revision) } : {}), kind: get('knowledgeKind'), [`title${suffix}`]: get('title'), [`summary${suffix}`]: get('summary'), [`whenToUse${suffix}`]: lines('whenToUse'), [`limitations${suffix}`]: lines('limitations'), tags }
      if (values.has('body')) payload[`body${suffix}`] = get('body')
      if (payload.kind === 'recipe' || form.dataset.hasRecipe === 'true') {
        payload.recipe = { [`steps${suffix}`]: lines('steps'), [`inputs${suffix}`]: lines('inputs'), [`outputs${suffix}`]: lines('outputs'), commandTemplate: get('commandTemplate') }
        if (values.has('purpose')) payload.recipe[`purpose${suffix}`] = get('purpose')
      }
      await api('knowledge/save', payload); message = 'knowledgeSaved'
    } else if (kind === 'knowledge-archive') {
      const archived = form.dataset.archived === 'true'
      await api('knowledge/archive', { id: form.dataset.id, expect_revision: Number(form.dataset.revision), archived }); message = archived ? 'knowledgeArchived' : 'knowledgeRestored'
    } else if (kind === 'mcp') {
      const payload = { ...(form.dataset.id ? { id: form.dataset.id } : {}), name: get('name'), transport: get('transport'), enabled: values.has('enabled') }
      if (payload.transport === 'http') Object.assign(payload, { url: get('url'), headers: objectJSON(get('headers')) })
      else Object.assign(payload, { command: get('command'), args: get('args').split(/\r?\n/).filter(Boolean), env: objectJSON(get('env')) })
      await api('extensions/mcp', payload); message = 'mcpSaved'
    } else if (kind === 'plugin') {
      await api('extensions/plugin', { ...(form.dataset.id ? { id: form.dataset.id } : {}), name: get('name'), modulePath: get('modulePath'), config: objectJSON(get('config')), enabled: values.has('enabled') }); message = 'pluginSaved'
    } else if (kind === 'remove') { await api(`extensions/${form.dataset.kind}/remove`, { id: form.dataset.id }); message = form.dataset.kind === 'mcp' ? 'mcpRemoved' : 'pluginRemoved' }
    else if (kind === 'skill') { await api('extensions/skill', { name: get('name'), content: get('content') }); message = 'skillSaved' }
    drafts.delete(savedDraftKey)
    const mayReopen = dialogStillOwned() && project === requestProject
    if (dialogStillOwned()) $('#detail-dialog').close()
    if (kind !== 'project') await load()
    notify(t(message))
    if (reopen && mayReopen && project === requestProject && !$('#detail-dialog').open) await openNode(reopen)
  } catch (error) {
    if (error.code === 'superseded') return
    const box = form.querySelector('.form-error')
    if (form.isConnected !== false && (!formDialog || dialogStillOwned())) { box.textContent = error.message; box.focus() }
    else notify(error.message, true)
  } finally { submit.disabled = false; submit.textContent = form.dataset.createdProject ? t('reconnect') : originalLabel }
})

document.addEventListener('change', async event => {
  const editedForm = event.target.closest('form')
  if (editedForm) rememberDraft(editedForm)
  if (editedForm && /^metric/.test(event.target.name ?? '')) editedForm.dataset.metricsEdited = 'true'
  if (event.target.name === 'default_mode' && editedForm?.dataset.form === 'research-preferences') {
    editedForm.dataset.modeSelected = 'true'
  } else if (event.target.name === 'experience' && editedForm?.dataset.form === 'research-preferences') {
    const mode = editedForm.querySelector('[name="default_mode"]')
    if (editedForm.dataset.modeSelected !== 'true') mode.value = event.target.value === 'experienced' ? 'expert' : 'guided'
  } else if (event.target.name === 'research_mode' || event.target.name === 'research_task_type') {
    if (!editedForm) return
    const mode = editedForm.querySelector('[name="research_mode"]').value
    const assisted = mode === 'guided'
    const task = editedForm.querySelector('[name="research_task_type"]').value
    editedForm.querySelector('[data-research-brief]').hidden = !assisted
    editedForm.querySelector('[data-project-metrics]').open = !assisted
    const rows = editedForm.querySelector('#project-metric-rows')
    const hasMetricDraft = [...rows.querySelectorAll('input,select')].some(input => input.value?.trim())
    const maySuggest = editedForm.dataset.metricsEdited !== 'true' && (editedForm.dataset.existingProject !== 'true' || !hasMetricDraft) && (event.target.name !== 'research_mode' || !hasMetricDraft)
    if (maySuggest) rows.innerHTML = (assisted ? suggestedMetrics(task, 'en') : [{}]).map(metricRow).join('')
    editedForm.querySelector('[data-metric-hint]').textContent = t(assisted ? task ? 'researchMetricsSuggested' : 'researchMetricsUnknown' : 'projectMetricsHint')
  } else if (event.target.id === 'language-select') {
    language = event.target.value === 'en' ? 'en' : 'zh'
    persist('autoqsar.language', language); render()
    try {
      await api('locale', { language })
      notify(t('languageSaved'))
    } catch (error) { notify(`${t('requestFailed')}: ${error.message}`, true) }
  } else if (event.target.id === 'project-select') {
    const id = event.target.value
    const selected = snapshot.projects.find(item => item.id === id)
    if (id && !selected) return
    try { await requestProjectWorkspace(selected?.workspace || null, { projectId: id }) }
    catch (error) { if (error.code !== 'superseded') notify(error.message, true) }
  }
  else if (event.target.name === 'performance_metric_view') {
    performanceSelection = event.target.value
    performanceGroup = ''
    render()
    $('[data-performance-metric-view]')?.focus()
  }
  else if (event.target.name === 'performance_group') {
    performanceGroup = event.target.value
    render()
    $('[data-performance-group-view]')?.focus()
  }
  else if (event.target.id === 'performance-metric' && event.target.tagName === 'SELECT') updatePerformanceMetricFields(event.target.closest('form'), snapshot.project?.metrics || [], language)
  else if (event.target.name === 'transport') updateTransportFields(event.target.value)
  else if (event.target.name === 'knowledgeKind') $('#recipe-fields').hidden = event.target.value !== 'recipe' && $('#recipe-fields').dataset.existing !== 'true'
})

let searchTimer
document.addEventListener('input', event => {
  const editedForm = event.target.closest('form')
  if (editedForm) rememberDraft(editedForm)
  if (editedForm && /^metric/.test(event.target.name ?? '')) editedForm.dataset.metricsEdited = 'true'
  if (!['record-search', 'knowledge-search'].includes(event.target.id)) return
  const id = event.target.id
  const caret = event.target.selectionStart
  search = event.target.value
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => { render(); const input = $(`#${id}`); input?.focus(); input?.setSelectionRange(caret, caret) }, 180)
})

function route() {
  detailGeneration++
  const [requested, requestedDetail] = location.hash.slice(1).split('/')
  const aliases = { harness: ['chat'], outbox: ['decisions'], recorder: ['settings', 'recorder'], extensions: ['settings', 'tools'] }
  const [next, detail] = aliases[requested] || [requested, requestedDetail]
  page = ['chat', 'records', 'agents', 'knowledge', 'decisions', 'overview', 'settings'].includes(next) ? next : 'chat'
  settingsSection = page === 'settings' && ['models', 'recorder', 'tools'].includes(detail) ? detail : 'models'
  if (aliases[requested]) globalThis.history?.replaceState(null, '', `#${next}${detail ? `/${detail}` : ''}`)
  if (page !== 'settings' || settingsSection !== 'models') closeNativeSettings()
  filter = next === 'records' && detail === 'events' ? 'events' : 'all'; search = ''
  render()
  if (page === 'agents' && projectContextReady) void loadAgents()
  $('#main-content').scrollTop = 0
}
window.addEventListener('hashchange', route)
$('#harness-frame').addEventListener?.('load', () => {
  settingsBridgeReady = false; postSettings('hello')
  // Effects may finish the handshake before the iframe's load event fires.
  // In that case its live same-origin bridge confirms this is the same document.
  let liveBridgeId
  try { liveBridgeId = $('#harness-frame').contentWindow?.__AUTOQSAR_PROJECT_BRIDGE__?.bridgeId } catch {}
  if (projectBridgeId && liveBridgeId === projectBridgeId) { postProject('hello'); return }
  if (projectBridgeId) retiredProjectBridges.add(projectBridgeId)
  projectBridgeId = null; projectBridgeRevision = -1
  projectContextReady = false; projectChangeGeneration++
  clearProjectView({ keepDialog: Boolean(projectPending?.keepDialog) })
  clearTimeout(projectReadyTimer)
  projectReadyTimer = setTimeout(() => {
    if (projectBridgeId || projectPending) return
    projectSyncError = t('projectSyncTimeout'); render()
  }, 20_000)
  render(); postProject('hello')
})
function handleProjectMessage(event) {
  if (event.origin !== location.origin || event.source !== $('#harness-frame').contentWindow || event.data?.channel !== 'autoqsar.project.v1') return
  const message = event.data
  if (typeof message.bridgeId !== 'string' || !message.bridgeId || message.bridgeId.length > 128) return
  if (retiredProjectBridges.has(message.bridgeId)) return
  if (message.type === 'ready') {
    clearTimeout(projectReadyTimer)
    const changed = projectBridgeId !== message.bridgeId
    if (changed) {
      if (projectBridgeId) retiredProjectBridges.add(projectBridgeId)
      projectBridgeId = message.bridgeId; projectBridgeRevision = -1
      projectChangeGeneration++; projectContextReady = false; projectSyncError = ''
      clearProjectView({ keepDialog: Boolean(projectPending?.keepDialog) }); render()
    }
    if (changed && projectPending) postProject('select', { workspace: projectPending.workspace, requestId: projectPending.requestId })
  } else if (message.bridgeId === projectBridgeId && message.type === 'state') return acceptProjectState(message)
  else if (message.bridgeId === projectBridgeId && message.type === 'error' && projectPending && projectPending.requestId === message.requestId) {
    const error = Object.assign(new Error(typeof message.message === 'string' ? message.message : t('projectSyncFailed')), { code: message.code })
    projectApplyingKey = undefined
    projectSyncError = error.code === 'superseded' ? '' : error.message
    completeProjectRequest(projectPending, error)
    render()
  } else if (message.bridgeId === projectBridgeId && message.type === 'error' && message.requestId === undefined) {
    notify(typeof message.message === 'string' ? message.message : t('projectSyncFailed'), true)
  }
}
window.addEventListener('message', event => {
  if (event.data?.channel === 'autoqsar.model.v1') {
    if (event.origin === location.origin && event.source === $('#harness-frame').contentWindow && event.data.sessionId === projectDisplayedSessionId) modelConnectionDialog(event.data.reason)
    return
  }
  if (event.data?.channel === 'autoqsar.project.v1') return handleProjectMessage(event)
  if (event.origin !== location.origin || event.source !== $('#harness-frame').contentWindow || event.data?.channel !== 'autoqsar.settings.v1') return
  if (event.data.type === 'ready') {
    const firstReady = !settingsBridgeReady
    settingsBridgeReady = true
    if (firstReady) postSettings('hello')
    if (nativeSettingsSection) postSettings('open', { section: nativeSettingsSection, requestId: nativeSettingsRequest })
  }
  else if (event.data.type === 'closed' && nativeSettingsRequest && event.data.requestId === nativeSettingsRequest) { nativeSettingsSection = null; nativeSettingsRequest = null; if (page === 'settings') render() }
  else if (event.data.type === 'locale' && ['en', 'zh'].includes(event.data.language) && event.data.language !== language) { language = event.data.language; persist('autoqsar.language', language); render() }
  else if (event.data.type === 'navigate') { location.hash = '#settings/models'; openNativeSettings('models') }
})
route()
ensureFrame()
await load()
setInterval(() => { if (!document.hidden && !$('#detail-dialog').open && !document.activeElement?.closest('form') && !document.querySelector('form[data-dirty]')) void load({ silent: true }) }, 15_000)
