import { readFileSync } from 'node:fs'
import { getResearchStore, redact, scopeFromAgent } from './research-store.js'
import { getRecorder } from './recorder.js'
import { buildAgentActivity } from './agent-activity.js'
import { getKnowledgeStore, KnowledgeStore } from './knowledge-store.js'
import * as localExtensions from './extensions.js'
import * as zoteroInstaller from './zotero-installer.js'
import { literatureStatus, probeZoteroLocalApi, visibleToolNames } from './literature.js'
import { webSearchStatus } from './web-search-openai.js'
import { modelReadiness as readModelReadiness, requireModelConnection } from './model-readiness.js'
import { AccountConnections } from './account-connections.js'

export const name = 'autoqsar-desktop'
export const inject = ['webServer', 'settings', 'tools', 'llm', 'authorization', 'credentials']

const UI = new URL('./ui/', import.meta.url)
const ASSETS = new Map([
  ['/autoqsar', ['index.html', 'text/html; charset=utf-8']],
  ['/autoqsar/', ['index.html', 'text/html; charset=utf-8']],
  ['/autoqsar/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/autoqsar/source-events.js', ['source-events.js', 'text/javascript; charset=utf-8']],
  ['/autoqsar/i18n.js', ['i18n.js', 'text/javascript; charset=utf-8']],
  ['/autoqsar/performance.js', ['performance.js', 'text/javascript; charset=utf-8']],
  ['/autoqsar/agents.js', ['agents.js', 'text/javascript; charset=utf-8']],
  ['/autoqsar/research-mode.js', ['research-mode.js', 'text/javascript; charset=utf-8']],
  ['/autoqsar/account-connections.js', ['account-connections.js', 'text/javascript; charset=utf-8']],
  ['/autoqsar/node-view.js', ['node-view.js', 'text/javascript; charset=utf-8']],
  ['/autoqsar/markdown-lite.js', ['markdown-lite.js', 'text/javascript; charset=utf-8']],
  ['/autoqsar/agents.css', ['agents.css', 'text/css; charset=utf-8']],
  ['/autoqsar/performance.css', ['performance.css', 'text/css; charset=utf-8']],
  ['/autoqsar/research-graph.js', ['research-graph.js', 'text/javascript; charset=utf-8']],
  ['/autoqsar/research-graph.css', ['research-graph.css', 'text/css; charset=utf-8']],
  ['/autoqsar/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/autoqsar/icon.png', ['../../assets/icon.png', 'image/png']],
])
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'"

function fail(message, status = 400) {
  return Object.assign(new Error(message), { status })
}

function json(res, status, value) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(JSON.stringify(value))
}

function trustedRequest(req) {
  const host = req.headers.host
  if (typeof host !== 'string') throw fail('Invalid request address.', 403)
  let origin
  try {
    const url = new URL(`http://${host}`)
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Error()
    if (req.socket?.localPort && Number(url.port || 80) !== req.socket.localPort) throw new Error()
    origin = url.origin
  } catch { throw fail('The workbench only accepts same-origin requests from this computer.', 403) }
  if (req.headers.origin && req.headers.origin !== origin) throw fail('Requests from other pages are not accepted.', 403)
  if (req.headers['sec-fetch-site'] === 'cross-site') throw fail('Cross-site requests are not accepted.', 403)
  return origin
}

async function body(req) {
  if (req.headers['x-autoqsar-request'] !== '1') throw fail('The request is missing the workbench marker. Refresh the page and try again.', 403)
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) throw fail('Submit the data as JSON.', 415)
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size <= 1_048_576) chunks.push(chunk)
  }
  if (size > 1_048_576) throw fail('The content is over 1 MB. Shorten it and try again.', 413)
  let value
  try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw fail('The content could not be parsed. Refresh the page and try again.') }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw fail('The submitted content must be an object.')
  return value
}

function text(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw fail(`${label} is required.`)
  return value.trim()
}

function projectId(value) { return text(value, 'Research project') }

/** The content fields of a record exactly as submitted; the store validates them. */
function nodeContent(submitted) {
  return Object.fromEntries(['body', 'question', 'finding', 'decision', 'rationale', 'details'].filter(name => submitted[name] !== undefined).map(name => [name, submitted[name]]))
}

function publicRecorderSettings(recorder) {
  const settings = recorder.getSettings()
  // Whitelist fields even if a future recorder accidentally returns its secret.
  return {
    required: true,
    enabled: settings.enabled === true,
    configured: settings.configured === true,
    authMode: settings.authMode ?? 'api-key',
    source: settings.source === 'account' ? 'account' : 'api',
    accountReady: settings.accountReady === true,
    accountModel: settings.accountModel ?? '',
    baseUrl: settings.baseUrl ?? '',
    model: settings.model ?? '',
    hasApiKey: settings.hasApiKey === true,
    apiKey: settings.hasApiKey ? '********' : '',
    batchMinEvents: settings.batchMinEvents,
    intervalMinutes: settings.intervalMinutes,
  }
}

function readCatalog() {
  try { return JSON.parse(readFileSync(new URL('./knowledge/catalog.json', import.meta.url), 'utf8')) }
  catch (error) {
    if (error.code !== 'ENOENT') throw error
    return { title: 'Built-in research knowledge', items: [] }
  }
}

/** Runs inside the existing Harness host. It never opens another server. */
export function createDesktopHandler({ store, recorder, catalog = readCatalog(), knowledgeStore, extensions = localExtensions, settings, literature, validateOwner, modelReadiness, traceStatus, accounts, refreshConnection, zotero = zoteroInstaller }) {
  const knowledge = knowledgeStore ?? new KnowledgeStore({ home: store.home, researchStore: store, catalog })
  return async (req, res) => {
    let submitted
    let selectedProject
    try {
      const origin = trustedRequest(req)
      const url = new URL(req.url ?? '/autoqsar', origin)
      const route = url.pathname
      const method = req.method ?? 'GET'
      const asset = ASSETS.get(route)
      if (asset && (method === 'GET' || method === 'HEAD')) {
        const content = readFileSync(route === '/autoqsar/icon.png' ? new URL('../../assets/icon.png', import.meta.url) : new URL(asset[0], UI))
        res.writeHead(200, {
          'Content-Type': asset[1], 'Content-Length': content.length,
          'Content-Security-Policy': CSP, 'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
        })
        res.end(method === 'HEAD' ? undefined : content)
        return
      }
      if (!route.startsWith('/autoqsar/api/')) throw fail('Page not found.', 404)
      if (method === 'GET') {
        const selected = url.searchParams.get('projectId') || undefined
        selectedProject = selected
        if (route === '/autoqsar/api/accounts') {
          if (!accounts) throw fail('Account connections are unavailable in this runtime.', 503)
          json(res, 200, await accounts.status()); return
        }
        if (route === '/autoqsar/api/model-readiness') {
          const sessionId = text(url.searchParams.get('sessionId'), 'Research conversation')
          json(res, 200, modelReadiness ? await modelReadiness(sessionId) : { state: 'unavailable', reason: 'check-unavailable' })
          return
        }
        if (route === '/autoqsar/api/recorder/readiness') {
          await refreshConnection?.()
          json(res, 200, recorder.readiness(selected)); return
        }
        if (route === '/autoqsar/api/state') {
          await refreshConnection?.()
          json(res, 200, { ...store.snapshot(selected), ...(selected ? { loop_status: store.loopStatus(projectId(selected)) } : {}), ...(traceStatus ? { trace: traceStatus(selected) } : {}), locale: settings?.get('locale')?.preference, safeMode: process.env.AUTOQSAR_SAFE_MODE === '1', recorder: { settings: publicRecorderSettings(recorder), status: recorder.status(), readiness: recorder.readiness(selected) }, ...(literature ? { literature: await literature() } : {}) })
          return
        }
        if (route === '/autoqsar/api/knowledge') {
          const includeArchived = url.searchParams.get('includeArchived')
          if (includeArchived !== null && !['true', 'false'].includes(includeArchived)) throw fail('includeArchived must be true or false.')
          json(res, 200, knowledge.catalog({ includeArchived: includeArchived === 'true', query: url.searchParams.get('query') ?? '', kind: url.searchParams.get('kind') || undefined, collection: url.searchParams.get('collection') ?? 'all' }))
          return
        }
        if (route === '/autoqsar/api/knowledge/item') {
          const id = text(url.searchParams.get('id'), 'Knowledge entry')
          json(res, 200, { item: knowledge.read(id), revisions: knowledge.history(id) })
          return
        }
        if (route === '/autoqsar/api/performance') {
          const include = url.searchParams.get('includeRetracted')
          if (include !== null && !['true', 'false'].includes(include)) throw fail('includeRetracted must be true or false.')
          const points = store.listPerformance(projectId(selected), { includeRetracted: include === 'true' })
          const groups = new Map()
          for (const point of points) {
            if (!groups.has(point.group_id)) groups.set(point.group_id, { id: point.group_id, endpoint: point.endpoint, evaluation: point.evaluation, metric: point.metric, direction: point.direction, unit: point.unit, count: 0 })
            groups.get(point.group_id).count++
          }
          json(res, 200, { points, groups: [...groups.values()] })
          return
        }
        if (route === '/autoqsar/api/agents') {
          const id = projectId(selected)
          const project = store.getProject(id), status = store.loopStatus(id)
          json(res, 200, { ...buildAgentActivity({ dispatches: store.listDispatches(id), events: store.listEvents(id, { limit: 0 }), points: store.listPerformance(id, { includeRetracted: true }), loop: { ...project.loop, ...status }, metrics: project.metrics }), loop: { settings: project.loop, status, metrics: project.metrics.map(metric => metric.name) } })
          return
        }
        if (route === '/autoqsar/api/extensions') {
          // The interface page must not wait on slow Python probing; it asks again when the install dialog opens.
          json(res, 200, { ...extensions.getExtensions(), ...(literature ? { literature: await literature() } : {}), zotero_install: await zotero.status({ waitMs: 1200 }).catch(() => null) })
          return
        }
        if (route === '/autoqsar/api/skill') {
          json(res, 200, extensions.readSkill(text(url.searchParams.get('name'), 'Skill name')))
          return
        }
        if (route === '/autoqsar/api/node') {
          const id = text(url.searchParams.get('id'), 'Record ID')
          const project = projectId(selected)
          const requestedRevision = url.searchParams.get('revision')
          if (requestedRevision !== null && (!/^[1-9]\d*$/.test(requestedRevision) || !Number.isSafeInteger(Number(requestedRevision)))) throw fail('Node revision must be a positive integer.')
          const current = store.readNode(project, id)
          const node = requestedRevision === null ? current : store.readNode(project, id, { revision: Number(requestedRevision) })
          const revisions = store.nodeHistory(project, id)
          const sources = new Set([node, ...revisions].flatMap(value => value.source_event_ids ?? []))
          json(res, 200, {
            node,
            historical: requestedRevision !== null,
            selected_revision: node.revision,
            current_revision: current.revision,
            revisions,
            artifact_links: store.artifactLinks(project, id),
            sources: store.listEvents(project, { limit: 0 }).filter(event => sources.has(event.id)),
          })
          return
        }
        if (route === '/autoqsar/api/zotero') {
          json(res, 200, await zotero.status({ fresh: url.searchParams.get('fresh') === '1' }))
          return
        }
        if (route === '/autoqsar/api/recorder/session') {
          json(res, 200, recorder.readSession(text(url.searchParams.get('id'), 'Recorder session')))
          return
        }
        if (route === '/autoqsar/api/events') {
          const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 100))
          json(res, 200, { events: store.listEvents(projectId(selected), { limit, after: url.searchParams.get('after') || undefined }) })
          return
        }
        throw fail('Endpoint not found.', 404)
      }
      if (method !== 'POST') throw fail('This operation does not support that request method.', 405)
      submitted = await body(req)
      if (route.startsWith('/autoqsar/api/accounts/')) {
        if (!accounts) throw fail('Account connections are unavailable in this runtime.', 503)
        json(res, 200, await accounts.action(route.slice('/autoqsar/api/accounts/'.length), submitted)); return
      }
      const provenance = { source: 'desktop-user', session_id: 'desktop', role: 'HUMAN' }
      let result
      switch (route) {
        case '/autoqsar/api/performance':
          result = store.appendPerformance(projectId(submitted.projectId), submitted, provenance)
          break
        case '/autoqsar/api/performance/retract':
          result = store.retractPerformance(projectId(submitted.projectId), text(submitted.id, 'Performance record'), { reason: submitted.reason }, provenance)
          break
        case '/autoqsar/api/knowledge/save':
          result = knowledge.save(submitted)
          break
        case '/autoqsar/api/knowledge/archive':
          result = knowledge.archive(submitted)
          break
        case '/autoqsar/api/locale':
          if (!['zh', 'en'].includes(submitted.language)) throw fail('Invalid language setting.')
          if (!settings) throw fail('The language setting is not available right now.', 503)
          await settings.update('locale', { preference: submitted.language })
          result = { language: submitted.language }
          break
        case '/autoqsar/api/projects':
          result = store.ensureProject(text(submitted.workspace, 'Research folder'))
          break
        case '/autoqsar/api/project/create':
          result = store.createProject({ name: submitted.name, workspace: submitted.workspace, metrics: submitted.metrics, research: submitted.research })
          break
        case '/autoqsar/api/preferences':
          result = store.setPreferences(submitted)
          break
        case '/autoqsar/api/project/loop': {
          const selected = store.getProject(projectId(submitted.projectId))
          const starting = (submitted.enabled ?? selected.loop.enabled) && (!selected.loop.enabled || submitted.restart === true || !selected.loop.run_id)
          if (starting) {
            if (!Number.isSafeInteger(submitted.expect_revision)) throw fail('Review and confirm the current project configuration before starting.')
            if (typeof submitted.initial_prompt !== 'string' || !submitted.initial_prompt.trim()) throw fail('Confirm the initial research request before starting.')
            if (!validateOwner) throw fail('The research conversation validator is unavailable. Reopen the desktop application before starting.', 503)
            if (!await validateOwner(submitted.owner_session_id, selected)) throw fail('Select an idle root research conversation in this project before starting automatic iteration. Wait for current work to finish first.', 409)
            requireModelConnection(modelReadiness ? await modelReadiness(submitted.owner_session_id) : null)
            await refreshConnection?.()
            recorder.assertReady(selected.id)
            if (!await validateOwner(submitted.owner_session_id, selected)) throw fail('The research conversation changed while checking its connection. Wait for current work to finish and confirm again.', 409)
          }
          result = store.setLoop(selected.id, { enabled: submitted.enabled, delivery_requested: submitted.delivery_requested, fixed_rounds: submitted.fixed_rounds, idea_interval: submitted.idea_interval, max_rounds: submitted.max_rounds, patience: submitted.patience, target: submitted.target, metric: submitted.metric, restart: submitted.restart, max_minutes: submitted.max_minutes, max_dispatches: submitted.max_dispatches, owner_session_id: submitted.owner_session_id, expected_run_id: submitted.expected_run_id, expect_revision: submitted.expect_revision, initial_prompt: submitted.initial_prompt })
          break
        }
        case '/autoqsar/api/project/settings':
          result = store.updateProject(projectId(submitted.projectId), { name: submitted.name, metrics: submitted.metrics, expect_revision: submitted.expect_revision, research: submitted.research })
          break
        case '/autoqsar/api/chapters':
          result = store.createChapter(projectId(submitted.projectId), { title: text(submitted.title, 'Chapter name'), summary: submitted.summary ?? '' })
          break
        case '/autoqsar/api/nodes':
          result = store.saveNode(projectId(submitted.projectId), {
            title: text(submitted.title, 'Record title'), ...nodeContent(submitted),
            kind: submitted.kind ?? 'finding', chapter_id: submitted.chapter_id ?? null, parent_id: submitted.parent_id ?? null,
            source_event_ids: [],
          }, provenance)
          break
        case '/autoqsar/api/nodes/review':
          if (!['confirm', 'correct'].includes(submitted.action)) throw fail('Choose confirm or correct.')
          result = store.reviewNode(projectId(submitted.projectId), text(submitted.id, 'Record ID'), {
            action: submitted.action, title: submitted.title, ...nodeContent(submitted),
            kind: submitted.kind, parent_id: submitted.parent_id,
            chapter_id: submitted.chapter_id, note: submitted.note, expect_revision: submitted.expect_revision,
          })
          break
        case '/autoqsar/api/decisions/resolve':
          if (!Array.isArray(submitted.selected) || submitted.selected.some(value => typeof value !== 'string')) throw fail('Choose a valid decision option.')
          if (submitted.status && !['answered', 'cancelled'].includes(submitted.status)) throw fail('Invalid decision status.')
          result = store.resolveDecision(projectId(submitted.projectId), text(submitted.id, 'Decision ID'), {
            selected: submitted.selected, custom: submitted.custom ?? '', status: submitted.status ?? 'answered',
          })
          break
        case '/autoqsar/api/recorder/settings': {
          const next = {}
          for (const key of ['enabled', 'baseUrl', 'model', 'authMode', 'accountModel', 'apiKey', 'clearApiKey', 'batchMinEvents', 'intervalMinutes']) {
            if (Object.hasOwn(submitted, key)) next[key] = submitted[key]
          }
          recorder.configure(next)
          result = publicRecorderSettings(recorder)
          break
        }
        case '/autoqsar/api/recorder/run':
          result = await recorder.checkpoint(projectId(submitted.projectId), { force: true })
          break
        case '/autoqsar/api/recorder/retry': {
          const batchId = submitted.batchId ? text(submitted.batchId, 'Batch ID') : undefined
          const selected = submitted.projectId ? projectId(submitted.projectId) : undefined
          if (!batchId && !selected) throw fail('Select the project or batch to retry.')
          result = recorder.retry({ batchId, projectId: selected })
          break
        }
        case '/autoqsar/api/zotero/install':
          // Only a fixed, hash-checked release is installable, and only after an explicit acceptance from this request.
          result = zotero.startInstall({ accept: submitted.accept, version: submitted.version, python: submitted.python })
          break
        case '/autoqsar/api/zotero/uninstall':
          result = zotero.uninstall()
          break
        case '/autoqsar/api/extensions/mcp':
          result = extensions.saveMcpServer(submitted)
          break
        case '/autoqsar/api/extensions/mcp/remove':
          result = extensions.removeMcpServer(text(submitted.id, 'MCP server ID'))
          break
        case '/autoqsar/api/extensions/plugin':
          result = extensions.saveLocalPlugin(submitted)
          break
        case '/autoqsar/api/extensions/plugin/remove':
          result = extensions.removeLocalPlugin(text(submitted.id, 'Plugin ID'))
          break
        case '/autoqsar/api/extensions/skill':
          result = extensions.saveSkill({ name: submitted.name, content: submitted.content })
          break
        default: throw fail('Endpoint not found.', 404)
      }
      json(res, 200, { result })
    } catch (error) {
      let message = redact(error instanceof Error ? error.message : 'The operation did not finish. Try again.')
      if (typeof submitted?.apiKey === 'string' && submitted.apiKey) message = message.replaceAll(submitted.apiKey, '[hidden]')
      if (req.url?.startsWith('/autoqsar/api/accounts/') && typeof submitted?.value === 'string' && submitted.value) message = message.replaceAll(submitted.value, '[hidden]')
      for (const secret of [...Object.values(submitted?.env ?? {}), ...Object.values(submitted?.headers ?? {})]) {
        if (typeof secret === 'string' && secret) message = message.replaceAll(secret, '[hidden]')
      }
      const hideConfig = value => {
        if (typeof value === 'string' && value) message = message.replaceAll(value, '[hidden]')
        else if (value && typeof value === 'object') Object.values(value).forEach(hideConfig)
      }
      hideConfig(submitted?.config)
      const status = error.status ?? (/revision|conflict|memory changed/i.test(message) ? 409 : 400)
      const code = ['ENOENT', 'ENOTDIR', 'EACCES', 'MODEL_CONNECTION_REQUIRED', 'RECORDER_REQUIRED'].includes(error?.code) ? error.code : undefined
      if (!res.headersSent) json(res, status, { error: message, ...(code ? { code } : {}), ...(['MODEL_CONNECTION_REQUIRED', 'RECORDER_REQUIRED'].includes(code) ? { reason: error.reason } : {}), recorderReadiness: recorder.readiness(selectedProject ?? submitted?.projectId), ...(traceStatus ? { trace: traceStatus(selectedProject ?? submitted?.projectId) } : {}) })
      else res.end()
    }
  }
}

export function apply(ctx) {
  const store = getResearchStore()
  const recorder = getRecorder({ store })
  const knowledgeStore = getKnowledgeStore({ home: store.home, researchStore: store })
  const accounts = new AccountConnections(ctx)
  ctx.provide('autoqsarAccounts', accounts)
  ctx.on('dispose', () => accounts.dispose())
  // The Recorder follows the Settings choice: with the OpenAI account selected and signed in it uses that account directly.
  recorder.useAccount({ complete: request => accounts.complete(request) })
  const refreshConnection = async () => {
    try { const access = await accounts.openaiAccess(); recorder.setConnection(access) }
    catch { recorder.setConnection({ mode: accounts.mode(), ready: false }) }
  }
  accounts.onChange(refreshConnection)
  void refreshConnection()
  const dispose = ctx.webServer.register({
    kind: 'prefix', path: '/autoqsar',
    // What is really connected: the user's MCP servers are globally registered tools, Zotero's local API is probed,
    // and web search is the signed-in OpenAI account when that is the chosen connection, else a stored search API key (only its presence is read).
    handler: createDesktopHandler({
      store, recorder, knowledgeStore, settings: ctx.settings, accounts, refreshConnection,
      modelReadiness: id => readModelReadiness(ctx, id),
      traceStatus: id => ctx.get('autoqsarTrace')?.status(id) ?? { required: true, enabled: false, state: 'blocked' },
      validateOwner: (id, project) => {
        if (typeof id !== 'string' || !id) return false
        const agent = ctx.get('agents')?.get(id)
        if (agent && (agent.status !== 'idle' || agent.inbox?.hasPending)) return false
        const session = agent?.session ?? ctx.get('sessions')?.get(id)
        if (!session || session.header.parentSession || session.header.origin === 'subagent' || (session.header.delegationDepth ?? 0) > 0) return false
        try { const key = value => process.platform === 'win32' ? value.toLowerCase() : value; return key(scopeFromAgent({ id, session }).workspace) === key(project.workspace) } catch { return false }
      },
      literature: async () => ({
        zotero: literatureStatus(visibleToolNames(ctx.tools)).zotero,
        zotero_local_api: await probeZoteroLocalApi(),
        web_search: await webSearchStatus(accounts, ctx.get('credentials'), ctx.get('settings')),
        // Page fetch needs no key: it is ready whenever the guarded fetch provider is mounted.
        web_fetch: { ready: ctx.get('web')?.fetchProviders ? ctx.get('web').fetchProviders.size > 0 : null },
      }),
    }),
  })
  ctx.on('dispose', dispose)
}
