import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { normalizePreferences, normalizeResearch, migrateStoredPreferences, PREFERENCE_DEFAULTS, isAssistedMode } from './research-mode.js'
import { guidedDeliveryStatus } from './guided-delivery.js'

// A DSH-native migration of the Project / Chapter / Node and human-review
// contracts. It does not impersonate a running Research Trace server.
export const DECISION_CATEGORIES = ['generalization', 'licensing', 'marginal_benefit', 'irreversible']
export const NODE_KINDS = ['finding', 'hypothesis', 'decision', 'failure', 'procedure', 'closed_direction']

/** Automatic iteration of the research loop: off by default, always bounded. */
export const LOOP_DEFAULTS = Object.freeze({ enabled: false, max_rounds: 5, patience: 2, target: null, metric: null, started_at: null, max_minutes: 30, max_dispatches: 30 })
const wholeNumber = (value, low, high, label) => {
  const number = Number(value)
  if (!Number.isInteger(number) || number < low || number > high) throw Object.assign(new Error(`${label} must be a whole number from ${low} to ${high}.`), { status: 400 })
  return number
}
const promptHash = value => createHash('sha256').update(value.replace(/\r\n/g, '\n').trim()).digest('hex')
export function normalizeLoop(input = {}, previous = LOOP_DEFAULTS, metrics = [], clock = () => new Date().toISOString()) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Object.assign(new Error('Research loop settings must be an object.'), { status: 400 })
  const base = { ...LOOP_DEFAULTS, ...(previous ?? {}) }
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean') throw Object.assign(new Error('enabled must be true or false.'), { status: 400 })
  const enabled = input.enabled ?? Boolean(base.enabled)
  if (input.delivery_requested !== undefined && typeof input.delivery_requested !== 'boolean') throw Object.assign(new Error('delivery_requested must be true or false.'), { status: 400 })
  if (input.fixed_rounds !== undefined && typeof input.fixed_rounds !== 'boolean') throw Object.assign(new Error('fixed_rounds must be true or false.'), { status: 400 })
  const idea_interval = input.idea_interval === undefined ? undefined : wholeNumber(input.idea_interval, 0, 10, 'The IDEA proposal interval')
  const max_rounds = input.max_rounds === undefined ? base.max_rounds : wholeNumber(input.max_rounds, 1, 20, 'The maximum number of rounds')
  const patience = input.patience === undefined ? base.patience : wholeNumber(input.patience, 1, 10, 'The number of rounds without improvement')
  const max_minutes = input.max_minutes === undefined ? base.max_minutes : wholeNumber(input.max_minutes, 1, 1440, 'The time limit in minutes')
  const max_dispatches = input.max_dispatches === undefined ? base.max_dispatches : wholeNumber(input.max_dispatches, 1, 200, 'The specialist dispatch limit')
  let target = input.target === undefined ? base.target : (input.target === null || input.target === '' ? null : Number(input.target))
  if (target !== null && !Number.isFinite(target)) throw Object.assign(new Error('The target must be a number.'), { status: 400 })
  const metric = input.metric === undefined ? base.metric : (input.metric === null || input.metric === '' ? null : String(input.metric))
  if (metric !== null && !metrics.some(item => item.name === metric)) throw Object.assign(new Error('The primary metric must be one of the project metrics.'), { status: 400 })
  // Switching on, or asking for a restart, opens a new budget: rounds are counted from this moment.
  const started_at = enabled && (!base.enabled || input.restart === true || !base.started_at) ? clock() : base.started_at
  return { ...base, enabled, max_rounds, patience, target, metric, started_at, max_minutes, max_dispatches, ...(input.delivery_requested === undefined ? {} : { delivery_requested: input.delivery_requested }), ...(input.fixed_rounds === undefined ? {} : { fixed_rounds: input.fixed_rounds }), ...(idea_interval === undefined ? {} : { idea_interval }) }
}
/** A completed transport is not a scientific result. Recompute this view from
 * current evidence so retraction or missing source revisions cannot leave a
 * stale success flag in the loop, trace or activity view. */
export function classifyEvaluation(dispatch, points = [], { metric, definition, config_revision, group_id, dispatches = [] } = {}) {
  metric ??= dispatch?.evaluation_contract?.metric
  definition ??= dispatch?.evaluation_contract?.metric_definition
  group_id ??= dispatch?.evaluation_contract?.group_id
  const coverage = Array.isArray(dispatch?.evaluated_run_ids) ? 'explicit' : 'unknown'
  const requested = coverage === 'explicit' ? [...dispatch.evaluated_run_ids] : null
  const base = { requested_evaluated_run_ids: requested, evaluated_run_ids: [], coverage }
  if (dispatch?.role !== 'evaluate' || dispatch.status !== 'completed') return { ...base, outcome: 'failed', measured: false, point_ids: [] }
  const started = Date.parse(dispatch.started_at), ended = Date.parse(dispatch.ended_at)
  const related = points.filter(point => point.provenance?.session_id === dispatch.run_id)
  const revision = config_revision ?? dispatch.evaluation_contract?.config_revision
  if (dispatch.evaluation_mode === 'supplementary') {
    const references = dispatch.evaluation_contract?.supplementary_evidence
    const valid = !dispatch.delivery_token && !related.length && requested?.length > 0 &&
      Number.isFinite(started) && Number.isFinite(ended) && started <= ended &&
      Array.isArray(references) && references.length === requested.length &&
      new Set(references.map(ref => ref?.execution_run_id)).size === requested.length &&
      references.every(ref => {
        if (!ref || !requested.includes(ref.execution_run_id)) return false
        const execution = dispatches.find(item => item.run_id === ref.execution_run_id)
        const prior = dispatches.find(item => item.run_id === ref.evaluation_run_id)
        const point = points.find(item => item.id === ref.point_id)
        if (!execution || !prior || !point || prior.evaluation_mode === 'supplementary' || prior.delivery_token ||
          prior.project_id !== dispatch.project_id || Date.parse(prior.ended_at) > started ||
          execution.role !== 'execute' || execution.status !== 'completed' || execution.project_id !== dispatch.project_id ||
          !Number.isFinite(Date.parse(execution.ended_at)) || Date.parse(execution.ended_at) > Date.parse(prior.started_at)) return false
        const historical = Date.parse(execution.ended_at) < Date.parse(dispatch.evaluation_contract?.loop_started_at)
        if (dispatch.loop_run_id && !historical && (execution.loop_run_id !== dispatch.loop_run_id || !dispatch.parent_session_id || execution.parent_session_id !== dispatch.parent_session_id)) return false
        const priorHistorical = Date.parse(execution.ended_at) < Date.parse(prior.evaluation_contract?.loop_started_at)
        if (prior.loop_run_id && !priorHistorical && (execution.loop_run_id !== prior.loop_run_id || !prior.parent_session_id || execution.parent_session_id !== prior.parent_session_id)) return false
        const evidence = classifyEvaluation(prior, [point], { metric, definition, config_revision: revision, group_id })
        return evidence.measured && evidence.evaluated_run_ids.includes(ref.execution_run_id)
      })
    return { ...base, outcome: valid ? 'supplementary' : related.length ? 'provisional' : 'missing_result', measured: false, point_ids: [], ...(valid ? { referenced_point_ids: [...new Set(references.map(ref => ref.point_id))] } : {}) }
  }
  if (dispatch.evaluation_mode && dispatch.evaluation_mode !== 'measurement') return { ...base, outcome: 'missing_result', measured: false, point_ids: [] }
  const valid = related.filter(point => {
    const created = Date.parse(point.created_at)
    return Number.isFinite(started) && Number.isFinite(ended) && started <= ended && created >= started && created <= ended &&
      (!dispatch.project_id || point.project_id === dispatch.project_id) &&
      String(point.provenance?.role ?? '').toLowerCase() === 'evaluate' &&
      !point.retracted && Number.isFinite(point.value) && point.source?.valid === true &&
      (metric === undefined || metric === null || point.metric === metric) &&
      (revision === undefined || revision === null || point.project_config_revision === revision) &&
      (!group_id || point.group_id === group_id) &&
      (!definition || (point.direction === definition.direction && point.unit === (definition.unit ?? '') && (point.metric_definition?.description ?? '') === (definition.description ?? '')))
  })
  // ORCHESTRATOR assigns scope; EVALUATE confirms only the executions each actual
  // measurement checked. One score for A cannot close B in a batch assignment.
  // A one-run assignment is unambiguous for component/older point records.
  const confirmed = new Set(valid.flatMap(point => Array.isArray(point.evaluated_run_ids) ? point.evaluated_run_ids.filter(id => requested?.includes(id)) : requested?.length === 1 ? requested : []))
  return { ...base, evaluated_run_ids: [...confirmed], outcome: valid.length ? 'measured' : related.length ? 'provisional' : 'missing_result', measured: valid.length > 0, point_ids: valid.map(point => point.id).filter(Boolean) }
}

/**
 * An execution gets this many independent evaluations that may end without registering anything before automatic work stops: the first miss is
 * tolerated (ORCHESTRATOR can dispatch one fresh EVALUATE for the same execution, which a failed audit script or a refused registration often needs), a
 * second miss for the same executions stops the loop as evaluation_missing_result. A later measured evaluation that covers the same executions
 * settles the miss. An evaluation whose registered evidence is not valid (retracted, unverified, another group) is not a miss of this kind and
 * still stops the loop at once.
 */
export const EVALUATION_ATTEMPTS_PER_RUN = 2

/** A round requires a completed independent EVALUATE with valid measured evidence. */
// `retracted` are the points a researcher withdrew: they never count as evidence, but an evaluation whose point was withdrawn is registered-but-invalid, not a tolerated miss.
export function computeLoopStatus(loop, metrics = [], dispatches = [], points = [], clock = () => Date.now(), retracted = []) {
  const metric = loop.metric ?? metrics[0]?.name ?? null
  const definition = metrics.find(item => item.name === metric)
  const since = String(loop.started_at ?? '')
  const current = dispatches.filter(item => String(item.started_at ?? item.ended_at ?? '') >= since && (!loop.run_id || item.loop_run_id === loop.run_id))
  const evaluations = current.filter(item => !item.delivery_token && item.status === 'completed' && item.role === 'evaluate').sort((a, b) => String(a.ended_at).localeCompare(String(b.ended_at)))
  // A specialist can persist points before its dispatch finishes. Keep those
  // records for audit, but never let an unfinished or failed audit set the best
  // score, satisfy the target, or reset patience. Historical completed audits
  // may still supply the baseline for the same comparison group.
  const eligible = metric ? points.filter(point => dispatches.some(dispatch => !dispatch.delivery_token && classifyEvaluation(dispatch, [point], { metric, definition, config_revision: loop.config_revision }).measured)) : []
  // Never combine different splits/endpoints merely because they use the same metric name.
  // A fresh loop binds its comparison to its first current evaluation, not an arbitrary old best score.
  const firstMeasured = eligible.filter(point => String(point.created_at) >= since && evaluations.some(item => classifyEvaluation(item, [point], { metric, definition, config_revision: loop.config_revision }).measured)).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))[0]
  const group = loop.group_id ?? firstMeasured?.group_id ?? null
  const series = group ? eligible.filter(point => point.group_id === group).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))) : []
  const validEvaluation = evaluation => classifyEvaluation(evaluation, series, { metric, definition, config_revision: loop.config_revision, group_id: group }).measured
  const validSupplement = evaluation => classifyEvaluation(evaluation, points, { metric, definition, config_revision: loop.config_revision, group_id: group, dispatches }).outcome === 'supplementary'
  const measuredEvaluations = evaluations.filter(validEvaluation)
  // Evaluations that ended without a valid result are grouped by the executions they were asked to check. An evaluation that declares no executions is
  // never settled by a later one (it cannot be told what it covered) and counts against the shared group of undeclared evaluations.
  const runsOf = item => [...new Set(Array.isArray(item.evaluated_run_ids) ? item.evaluated_run_ids : [])].sort()
  const settledBy = (item, later) => { const runs = runsOf(item); const covered = classifyEvaluation(later, series, { metric, definition, config_revision: loop.config_revision, group_id: group }).evaluated_run_ids ?? []; return runs.length > 0 && runs.every(id => covered.includes(id)) }
  const misses = evaluations.filter(item => !validEvaluation(item) && !validSupplement(item))
  const registeredInvalid = misses.some(item => classifyEvaluation(item, [...points, ...retracted], { metric, definition, config_revision: loop.config_revision, group_id: group, dispatches }).outcome !== 'missing_result')
  const openMisses = misses.filter(item => !measuredEvaluations.some(later => String(later.ended_at) > String(item.ended_at) && settledBy(item, later)))
  const missGroups = new Map()
  for (const item of openMisses) { const key = runsOf(item).join(','); missGroups.set(key, (missGroups.get(key) ?? 0) + 1) }
  const unresolvedEvaluations = [...missGroups].map(([key, attempts]) => ({ run_ids: key ? key.split(',') : [], attempts, remaining: Math.max(0, EVALUATION_ATTEMPTS_PER_RUN - attempts) }))
  const evaluationsExhausted = registeredInvalid || unresolvedEvaluations.some(group => group.remaining === 0)
  const direction = definition?.direction ?? series[0]?.direction ?? null
  const better = (a, b) => direction === 'maximize' ? a > b : a < b
  const bestAt = time => series.reduce((best, point) => String(point.created_at) <= time && (!best || better(point.value, best.value)) ? point : best, null)
  let previous = bestAt(since)
  let withoutImprovement = 0
  for (const evaluation of measuredEvaluations) {
    const best = bestAt(String(evaluation.ended_at))
    if (!best) continue
    withoutImprovement = !previous || better(best.value, previous.value) ? 0 : withoutImprovement + 1
    previous = best
  }
  const best = bestAt('\uffff')
  const rounds = measuredEvaluations.length
  const reached = loop.target !== null && best && direction !== null && (direction === 'maximize' ? best.value >= loop.target : best.value <= loop.target)
  const elapsed = Number.isFinite(Date.parse(since)) ? Math.max(0, clock() - Date.parse(since)) : 0
  const dispatchesStarted = loop.dispatches_started ?? current.length
  const stop_reason = loop.halt_reason ?? (elapsed >= (loop.max_minutes ?? 30) * 60_000 ? 'time_limit' : dispatchesStarted >= (loop.max_dispatches ?? 30) ? 'dispatch_limit' : current.some(item => item.status === 'failed' || item.status === 'cancelled') ? 'dispatch_failed' : evaluationsExhausted ? 'evaluation_missing_result' : rounds >= loop.max_rounds ? 'max_rounds' : reached ? 'target_reached' : series.length && rounds && withoutImprovement >= loop.patience ? 'no_improvement' : null)
  // A run can require a fresh IDEA proposal at its start and after every idea_interval independently measured rounds (0 = not required).
  const ideaInterval = Number.isInteger(loop.idea_interval) && loop.idea_interval > 0 ? loop.idea_interval : 0
  const lastIdea = current.filter(item => item.role === 'idea' && item.status === 'completed' && !item.delivery_token).sort((a, b) => String(a.ended_at).localeCompare(String(b.ended_at))).at(-1)
  const roundsAtIdea = lastIdea ? measuredEvaluations.filter(item => String(item.ended_at) <= String(lastIdea.ended_at)).length : 0
  const roundsSinceIdea = rounds - roundsAtIdea
  return {
    enabled: true, metric, direction, max_rounds: loop.max_rounds, patience: loop.patience, target: loop.target, started_at: loop.started_at,
    max_minutes: loop.max_minutes ?? 30, max_dispatches: loop.max_dispatches ?? 30, dispatches_started: dispatchesStarted, elapsed_minutes: elapsed / 60_000, group_id: group, run_id: loop.run_id ?? null, owner_session_id: loop.owner_session_id ?? null,
    rounds_completed: rounds, rounds_remaining: Math.max(0, loop.max_rounds - rounds), rounds_without_improvement: withoutImprovement, measurable: series.length > 0,
    best: best ? { value: best.value, label: best.label ?? null, iteration: best.iteration ?? null } : null,
    awaiting_start: loop.awaiting_start === true, should_continue: stop_reason === null && !loop.awaiting_start, stop_reason,
    ...(unresolvedEvaluations.length ? { unresolved_evaluations: unresolvedEvaluations } : {}),
    fixed_rounds: loop.fixed_rounds === true, ...(loop.concluded_selection ? { concluded_selection: loop.concluded_selection } : {}),
    ...(ideaInterval > 0 ? { idea_interval: ideaInterval, rounds_since_idea: roundsSinceIdea, idea_due: stop_reason === null && (!lastIdea || roundsSinceIdea >= ideaInterval) } : {}),
  }
}
export const ARTIFACT_ROLES = ['input', 'output']
export const DISPATCH_ROLES = ['idea', 'execute', 'evaluate', 'reproduce', 'curator']
// Automatically organized or agent-saved nodes wait for a researcher; confirm/correct moves them out.
export const REVIEW_PENDING = 'pending_review'
const stores = new Map()
const now = () => new Date().toISOString()
const uid = prefix => `${prefix}_${randomUUID().replaceAll('-', '')}`
const clone = value => JSON.parse(JSON.stringify(value))

export function redact(value) {
  if (typeof value === 'string') return value
    .replace(/\b(?:github_pat_[A-Za-z0-9_]+|gh[pousr]_[A-Za-z0-9]+|sk-[A-Za-z0-9_-]{12,}|olp_[A-Za-z0-9_-]+)/g, '[REDACTED]')
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/g, '$1[REDACTED]@')
    .replace(/((?:authorization|api[_-]?key|access[_-]?token|password|secret)\s*[=:]\s*)(?:Bearer\s+)?[^\s,;"}]+/gi, '$1[REDACTED]')
  if (Array.isArray(value)) return value.map(redact)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key,
    /^(authorization|api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret|headers)$/i.test(key) ? '[REDACTED]' : redact(entry),
  ]))
  return value
}

function text(value, label, max = 24_000) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} must be non-empty text.`)
  if (value.length > max) throw new Error(`${label} exceeds ${max} characters.`)
  return redact(value.trim())
}

/**
 * A memory node reads like the card in the paper's Figure 2: the question it addresses, what was found, what was decided
 * and why. The four fields are optional individually; `details` holds anything that does not fit them. `body` is always
 * the plain text of all of it, so search, the Recorder and older nodes (which only have a body) keep working unchanged.
 */
export const NODE_FIELDS = ['question', 'finding', 'decision', 'rationale']
const INTERNAL_ID = /\b(node|decision|performance|project|dispatch|event|chapter)_[0-9a-f]{12,40}\b(?:\s*\(\s*(?:rev(?:ision)?\.?\s*\d+|v\d+)\s*\)|\s*[,;]?\s*(?:rev(?:ision)?\.?\s*\d+|v\d+))?/gi
const RUN_UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
const FULL_HASH = /\b[0-9a-f]{64}\b/gi
const shorten = (value, max = 60) => { const clean = String(value).replace(/\s+/g, ' ').trim(); return clean.length > max ? `${clean.slice(0, max)}…` : clean }
/**
 * What an agent or the Recorder writes is read by people, so internal identifiers are replaced by what they stand for:
 * another record by its title, other IDs by a plain phrase, a full file hash by its first eight characters. The parent link,
 * artifacts and source events keep the exact references; a researcher's own text is never changed.
 */
export function readableText(value, titleOf = () => undefined) {
  if (typeof value !== 'string') return value
  const plain = { decision: '(a pending decision)', performance: '(a performance point)', project: '(this project)', node: '(another record)' }
  return value
    .replace(INTERNAL_ID, (_match, kind) => {
      const id = _match.match(/[a-z]+_[0-9a-f]+/i)[0].toLowerCase()
      const title = kind.toLowerCase() === 'node' ? titleOf(id) : undefined
      if (title) return `“${shorten(title)}”`
      return plain[kind.toLowerCase()] ?? '(an internal ID)'
    })
    .replace(RUN_UUID, '(a run)')
    .replace(FULL_HASH, hash => `${hash.slice(0, 8)}…`)
}
const FIELD_LIMIT = 8_000
const FIELD_LABELS = { question: 'Question', finding: 'Finding', decision: 'Decision', rationale: 'Rationale', details: 'Details' }
export function composeNodeBody(fields = {}) {
  return [...NODE_FIELDS, 'details'].filter(name => fields[name]).map(name => `${FIELD_LABELS[name]}: ${fields[name]}`).join('\n\n')
}
function fieldText(value, label) {
  const result = redact(String(value ?? '')).trim()
  if (result.length > FIELD_LIMIT) throw new Error(`${label} exceeds ${FIELD_LIMIT} characters.`)
  return result
}
/** The content of a node after applying a save or a review: structured fields when any exist, else the plain body. */
// What an agent or the Recorder writes stays scannable: a field longer than its limit is cut at a paragraph, line or sentence
// boundary and the rest moves to the details, so nothing is lost. A researcher's own text is never cut.
export const FIELD_SCAN_LIMITS = Object.freeze({ question: 300, finding: 1_000, decision: 500, rationale: 800 })
const CONTINUED = { question: 'Question', finding: 'Finding', decision: 'Decision', rationale: 'Rationale' }
function fitField(name, value) {
  const limit = FIELD_SCAN_LIMITS[name]
  if (value.length <= limit) return { kept: value, rest: '' }
  const window = value.slice(0, limit), floor = Math.floor(limit * 0.5)
  const cut = [window.lastIndexOf('\n\n'), window.lastIndexOf('\n'), Math.max(window.lastIndexOf('\u3002'), window.lastIndexOf('. '), window.lastIndexOf('\uff1b'), window.lastIndexOf('; '))].find(index => index >= floor)
  const at = cut === undefined ? limit : cut + (/[\u3002\uff1b]/.test(window[cut]) ? 1 : window[cut] === '\n' ? 0 : 1)
  return { kept: `${value.slice(0, at).trimEnd()} …`, rest: value.slice(at).trim() }
}
function resolveContent(old, input, plain = value => value, scan = false) {
  const fields = {}
  for (const name of [...NODE_FIELDS, 'details']) fields[name] = input[name] === undefined ? old?.[name] ?? '' : name === 'details' ? fieldText(input[name], `memory ${name}`) : plain(fieldText(input[name], `memory ${name}`))
  if (NODE_FIELDS.some(name => fields[name])) {
    // A caller that only knows about `body` supplies the free-form details of a structured node.
    if (input.body !== undefined && input.details === undefined) fields.details = fieldText(input.body, 'memory details')
    if (scan) {
      const continued = []
      for (const name of NODE_FIELDS) {
        const { kept, rest } = fitField(name, fields[name])
        fields[name] = kept
        if (rest) continued.push(`${CONTINUED[name]} (continued):\n${rest}`)
      }
      if (continued.length) fields.details = [fields.details, ...continued].filter(Boolean).join('\n\n').slice(0, FIELD_LIMIT)
    }
    return { ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value)), body: composeNodeBody(fields) }
  }
  const details = typeof input.details === 'string' && input.details.trim() ? input.details : undefined
  return { body: plain(text(input.body !== undefined ? input.body : details ?? old?.body, 'memory body')) }
}

function metricDefinitions(value, { allowEmpty = false } = {}) {
  if (!Array.isArray(value) || value.length > 30 || (!allowEmpty && !value.length)) throw Object.assign(new Error('Define between 1 and 30 project metrics.'), { status: 400 })
  const names = new Set()
  return value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Each metric must be an object.')
    const name = text(item.name, 'metric name', 100)
    const key = name.toLocaleLowerCase()
    if (names.has(key)) throw new Error('Metric names must be unique within the project.')
    names.add(key)
    if (!['minimize', 'maximize'].includes(item.direction)) throw new Error('Each metric direction must be minimize or maximize.')
    const optional = (value, label, max) => value === undefined || value === '' ? '' : text(value, label, max)
    return { name, direction: item.direction, unit: optional(item.unit, 'metric unit', 100), description: optional(item.description, 'metric description', 2_000) }
  })
}

function within(directory, target) {
  const relative = path.relative(directory, target)
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

/** Stored review state is never rewritten (performance points hash exact revisions); the legacy value is only renamed in views. */
const publicNode = node => node?.review_state === 'unreviewed' ? { ...node, review_state: REVIEW_PENDING } : node

/** A workspace-relative, forward-slash path with no absolute root or parent traversal. */
export function cleanArtifactPath(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 1_024 || /[\0\r\n]/.test(value)) throw new Error('An artifact path must be a short workspace file path.')
  const slashed = value.trim().replaceAll('\\', '/')
  if (path.posix.isAbsolute(slashed) || path.win32.isAbsolute(value.trim()) || /^[a-zA-Z]:/.test(slashed)) throw new Error('An artifact path must be relative to the project workspace.')
  const normal = path.posix.normalize(slashed)
  if (normal === '.' || normal === '..' || normal.startsWith('../')) throw new Error('An artifact path must stay inside the project workspace.')
  // One file must have one spelling, or its creation and use could never be linked: no drive/stream colons,
  // Windows-invalid characters, trailing separators, or segments Windows silently strips (trailing dot/space).
  if (/[:<>"|?*]/.test(normal) || normal.endsWith('/') || normal.split('/').some(segment => /[. ]$/.test(segment))) throw new Error('An artifact path must name one regular file without stream suffixes, wildcards or trailing separators.')
  return normal
}
const artifactKey = relative => process.platform === 'win32' ? relative.toLowerCase() : relative

/** Existence is checked at registration time; a path that does not exist yet can only be declared. */
function fingerprintArtifact(workspace, relative, hash = true) {
  const absolute = path.join(workspace, ...relative.split('/'))
  let real
  try { real = fs.realpathSync.native(absolute) } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
    throw error
  }
  if (!within(workspace, real)) throw new Error('An artifact must stay inside the project workspace.')
  const stat = fs.statSync(real)
  if (!stat.isFile()) throw new Error('An artifact must be a regular file.')
  let sha256 = null
  if (hash) {
    const digest = createHash('sha256'), buffer = Buffer.allocUnsafe(1024 * 1024), fd = fs.openSync(real, 'r')
    try {
      let bytes
      while ((bytes = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) digest.update(buffer.subarray(0, bytes))
      const after = fs.fstatSync(fd)
      if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) throw new Error('Artifact changed while its fingerprint was being computed.')
      sha256 = digest.digest('hex')
    } finally { fs.closeSync(fd) }
  }
  return { bytes: stat.size, modified_at: stat.mtime.toISOString(), ...(sha256 ? { sha256 } : {}), verification: sha256 ? 'file-fingerprint' : 'file-metadata-only' }
}

/**
 * Creation-to-use links. When one node registers a file as an output and a
 * later node registers the same path as an input, the pair is linked. The link
 * is derived from registrations, so it never rewrites a node revision.
 */
export function buildLineage(nodes) {
  const entries = new Map()
  for (const node of nodes) for (const artifact of node.artifacts ?? []) {
    const key = artifactKey(artifact.path)
    if (!entries.has(key)) entries.set(key, { path: artifact.path, producers: [], consumers: [] })
    entries.get(key)[artifact.role === 'output' ? 'producers' : 'consumers'].push({ node_id: node.id, revision: node.revision, registered_at: artifact.registered_at ?? node.created_at, sha256: artifact.sha256 ?? null })
  }
  const edges = [], seen = new Set()
  const artifacts = [...entries.values()].map(entry => {
    for (const consumer of entry.consumers) {
      const producer = entry.producers.filter(item => item.node_id !== consumer.node_id && item.registered_at <= consumer.registered_at)
        .sort((a, b) => String(b.registered_at).localeCompare(String(a.registered_at)))[0]
      if (!producer) continue
      const id = `${producer.node_id}>${consumer.node_id}>${entry.path}`
      if (seen.has(id)) continue
      seen.add(id)
      edges.push({ artifact: entry.path, from: producer.node_id, to: consumer.node_id, content_match: producer.sha256 && consumer.sha256 ? producer.sha256 === consumer.sha256 : null })
    }
    return { path: entry.path, producers: entry.producers.map(item => item.node_id), consumers: entry.consumers.map(item => item.node_id) }
  }).sort((a, b) => a.path.localeCompare(b.path))
  return { artifacts, edges }
}

/** Dispatch history -> what the program knows about the research cycle (a record, not a gate). */
export function summarizeCycle(dispatches = [], points = []) {
  dispatches = dispatches.filter(item => !item.delivery_token)
  const completed = item => item.status === 'completed'
  const last = Object.fromEntries(DISPATCH_ROLES.map(role => [role, null]))
  let evaluations = 0
  const covered = new Set()
  const results = new Map()
  for (const item of dispatches.filter(item => item.role === 'evaluate')) {
    const result = classifyEvaluation(item, points, { dispatches })
    results.set(item.run_id, result)
    if (!result.measured) continue
    evaluations++
    for (const id of result.evaluated_run_ids ?? []) {
      const run = dispatches.find(candidate => candidate.run_id === id)
      const historical = Date.parse(run?.ended_at) < Date.parse(item.evaluation_contract?.loop_started_at)
      if (run?.role === 'execute' && completed(run) && run.project_id === item.project_id &&
        Date.parse(run.ended_at) <= Date.parse(item.started_at) &&
        (!item.loop_run_id || historical || (item.loop_run_id === run.loop_run_id && run.parent_session_id && run.parent_session_id === item.parent_session_id))) covered.add(id)
    }
  }
  const awaiting = []
  for (const item of dispatches) {
    if (!completed(item)) continue
    last[item.role] = { run_id: item.run_id, label: item.label, ended_at: item.ended_at }
    if (item.role === 'execute' && !covered.has(item.run_id)) awaiting.push({ run_id: item.run_id, label: item.label, ended_at: item.ended_at })
  }
  const latest = [...dispatches].reverse().find(completed)
  const next = awaiting.length ? 'EVALUATE (independent evaluation of the latest EXECUTE run is still outstanding)'
    : !latest ? 'IDEA, or EXECUTE when the user already fixed the experiment'
      : latest.role === 'idea' ? 'select a proposal (or file an Outbox decision), then EXECUTE'
        : latest.role === 'evaluate' ? 'IDEA for the next proposal; REPRODUCE or CURATOR only if needed'
          : latest.role === 'execute' ? 'EVALUATE' : 'IDEA for the next proposal, or EVALUATE if results are outstanding'
  return {
    completed_evaluations: evaluations,
    completed_evaluation_dispatches: dispatches.filter(item => item.role === 'evaluate' && completed(item)).length,
    evaluations_without_result: dispatches.filter(item => item.role === 'evaluate' && !results.get(item.run_id)?.measured && results.get(item.run_id)?.outcome !== 'supplementary').slice(-3).map(item => ({ run_id: item.run_id, outcome: results.get(item.run_id)?.outcome })),
    // Bounded so a long unevaluated streak can never crowd the project contract out of the per-step snapshot.
    executions_awaiting_evaluation: awaiting.slice(-5),
    awaiting_count: awaiting.length,
    awaiting_independent_evaluation: awaiting.length > 0,
    last_completed: last,
    recent_failures: dispatches.filter(item => !completed(item)).slice(-3).map(({ role, label, status, ended_at }) => ({ role, label, status, ended_at })),
    next_expected: next,
    recent: dispatches.slice(-8).map(({ role, run_id, label, status, ended_at }) => ({ role, run_id, label, status, ended_at, ...(role === 'evaluate' ? { evaluation: results.get(run_id) } : {}) })),
  }
}

function parentLink(state, nodeId, parentId) {
  if (parentId === null) return null
  if (typeof parentId !== 'string' || !parentId) throw new Error('parent_id must be an existing node ID or null.')
  const nodes = new Map(state.nodes.map(node => [node.id, node]))
  if (!nodes.has(parentId) || parentId === nodeId) throw new Error('parent_id must refer to an existing different node in this project.')
  const visited = new Set()
  for (let ancestor = parentId; ancestor !== null && ancestor !== undefined;) {
    if (ancestor === nodeId) throw new Error('Memory parent relation would create a cycle.')
    if (visited.has(ancestor)) throw new Error('Existing memory parent relation contains a cycle; repair the relation before linking to it.')
    visited.add(ancestor)
    const node = nodes.get(ancestor)
    if (!node) throw new Error('Existing memory parent relation refers to a missing node in this project.')
    ancestor = node.parent_id
  }
  return parentId
}

function atomicWrite(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${randomUUID()}.tmp`
  const fd = fs.openSync(temporary, 'wx', 0o600)
  try { fs.writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`, 'utf8'); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
  try { fs.renameSync(temporary, file) } catch (error) { fs.rmSync(temporary, { force: true }); throw error }
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch (error) {
    throw new Error(`Research storage cannot be read (${path.basename(file)}): ${error.code ?? 'invalid JSON'}.`, { cause: error })
  }
}

/** No process cwd or model-supplied project path is an acceptable fallback. */
export function scopeFromAgent(agent) {
  if (!agent?.id || !agent.session?.header?.cwd) throw new Error('Research memory requires an agent session with a selected workspace.')
  const cwd = agent.session.header.cwd
  if (!path.isAbsolute(cwd)) throw new Error('The session workspace must be absolute.')
  const workspace = fs.realpathSync.native(cwd)
  if (!fs.statSync(workspace).isDirectory()) throw new Error('The session workspace is not a directory.')
  return { workspace, session_id: agent.id, source: 'dsh-runtime' }
}

export class ResearchStore {
  constructor({ home = resolveDshHome() } = {}) {
    this.home = path.resolve(home)
    this.directory = path.join(this.home, 'autoqsar')
    this.projectsDirectory = path.join(this.directory, 'projects')
    this.decisionListeners = new Set()
  }

  _directory(projectId) {
    if (!/^project_[a-f0-9]{24}$/.test(projectId)) throw new Error('Unknown research project.')
    return path.join(this.projectsDirectory, projectId)
  }
  _state(projectId) {
    const state = readJson(path.join(this._directory(projectId), 'project.json'))
    if (state.schema !== 1 || state.project?.id !== projectId) throw new Error('Unsupported research storage schema.')
    if (state.performance !== undefined && !Array.isArray(state.performance)) throw new Error('Invalid performance storage; no points were discarded.')
    const revision = state.project.config_revision ?? 0
    if (!Number.isSafeInteger(revision) || revision < 0) throw new Error('Invalid project configuration revision.')
    metricDefinitions(state.project.metrics ?? [], { allowEmpty: revision === 0 || isAssistedMode(normalizeResearch(state.project.research, undefined, { stored: true }).mode) })
    if (state.project_configurations !== undefined && !Array.isArray(state.project_configurations)) throw new Error('Invalid project configuration history.')
    return state
  }
  _lock(projectId, callback) {
    return this._lockDirectory(this._directory(projectId), callback)
  }
  _lockDirectory(directory, callback) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
    const lock = path.join(directory, '.write-lock')
    let fd
    try { fd = fs.openSync(lock, 'wx', 0o600) } catch (error) {
      if (error.code !== 'EEXIST') throw error
      const recoveryLock = `${lock}.recovery`
      let guard
      try { guard = fs.openSync(recoveryLock, 'wx', 0o600) } catch (recoveryError) {
        if (recoveryError.code !== 'EEXIST') throw recoveryError
        throw new Error('Research lock recovery is busy or was interrupted; retry or inspect the recovery lock.')
      }
      try {
        fs.writeFileSync(guard, String(process.pid))
        // A competing process may have replaced a stale lock before the guard
        // was acquired. Always re-read and probe its current owner here.
        let owner
        try { owner = Number(fs.readFileSync(lock, 'utf8')) } catch (readError) { if (readError.code !== 'ENOENT') throw readError }
        if (owner !== undefined) {
          if (!Number.isSafeInteger(owner) || owner <= 0) throw new Error('Research storage has an invalid lock; inspect it before retrying.')
          try { process.kill(owner, 0); throw new Error('Research storage is busy; retry the operation.') } catch (probe) { if (probe.code !== 'ESRCH') throw probe }
          fs.unlinkSync(lock)
        }
        try { fd = fs.openSync(lock, 'wx', 0o600) } catch (openError) {
          if (openError.code !== 'EEXIST') throw openError
          throw new Error('Research storage is busy; retry the operation.')
        }
      } finally { fs.closeSync(guard); fs.unlinkSync(recoveryLock) }
    }
    try { fs.writeFileSync(fd, String(process.pid)); return callback() } finally { fs.closeSync(fd); fs.unlinkSync(lock) }
  }
  _mutate(projectId, callback) {
    return this._lock(projectId, () => {
      const state = this._state(projectId)
      const result = callback(state)
      atomicWrite(path.join(this._directory(projectId), 'project.json'), state)
      return clone(result)
    })
  }

  getPreferences() {
    const file = path.join(this.directory, 'preferences.json')
    return fs.existsSync(file) ? normalizePreferences(migrateStoredPreferences(readJson(file))) : clone(PREFERENCE_DEFAULTS)
  }
  setPreferences(input) {
    return this._lockDirectory(this.directory, () => {
      const value = normalizePreferences(input, this.getPreferences())
      atomicWrite(path.join(this.directory, 'preferences.json'), value)
      return value
    })
  }

  ensureProject(cwd) {
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw new Error('A real absolute workspace is required.')
    const workspace = fs.realpathSync.native(cwd)
    if (!fs.statSync(workspace).isDirectory()) throw Object.assign(new Error('Workspace is not a directory.'), { code: 'ENOTDIR' })
    const key = process.platform === 'win32' ? workspace.toLowerCase() : workspace
    const id = `project_${createHash('sha256').update(key).digest('hex').slice(0, 24)}`
    const file = path.join(this._directory(id), 'project.json')
    if (!fs.existsSync(file)) this._lock(id, () => {
      if (fs.existsSync(file)) return
      const created = now()
      atomicWrite(file, { schema: 1, project: { id, name: path.basename(workspace) || workspace, workspace, metrics: [], config_revision: 0, created_at: created, updated_at: created }, chapters: [], nodes: [], revisions: [], decisions: [] })
    })
    return this.getProject(id)
  }
  /**
   * A project saved under the removed component mode opens as a guided project (see migrateStoredResearch); its stored records stay in
   * the file untouched. A component run that was still enabled is shown as stopped and never resumes under guided rules by itself.
   */
  _projectView(project) {
    const loop = { ...LOOP_DEFAULTS, ...(project.loop ?? {}) }
    if (project.research?.mode === 'component' && loop.enabled && !loop.halt_reason) loop.halt_reason = 'component_mode_removed'
    return clone({ ...project, metrics: project.metrics ?? [], research: normalizeResearch(project.research, undefined, { stored: true }), config_revision: project.config_revision ?? 0, loop, updated_at: project.updated_at ?? project.created_at })
  }
  createProject({ name, workspace, metrics, research } = {}) {
    const projectName = text(name, 'project name', 200)
    const researchSettings = normalizeResearch(research)
    const definitions = metricDefinitions(metrics, { allowEmpty: isAssistedMode(researchSettings.mode) })
    if (workspace === undefined) {
      fs.mkdirSync(this.home, { recursive: true, mode: 0o700 })
      const home = fs.realpathSync.native(this.home)
      const appDirectory = path.join(home, 'autoqsar')
      fs.mkdirSync(appDirectory, { recursive: true, mode: 0o700 })
      const realAppDirectory = fs.realpathSync.native(appDirectory)
      if (!within(home, realAppDirectory)) throw new Error('Managed project workspaces must remain inside the application home.')
      const workspaceDirectory = path.join(realAppDirectory, 'workspaces')
      fs.mkdirSync(workspaceDirectory, { recursive: true, mode: 0o700 })
      const realWorkspaceDirectory = fs.realpathSync.native(workspaceDirectory)
      if (!within(realAppDirectory, realWorkspaceDirectory)) throw new Error('Managed project workspaces must remain inside the application home.')
      workspace = fs.mkdtempSync(path.join(realWorkspaceDirectory, 'project-'))
    }
    const project = this.ensureProject(workspace)
    if (project.config_revision !== 0 || project.metrics.length) throw Object.assign(new Error('This workspace already has project settings. Open the project and edit its settings instead.'), { status: 409 })
    return this.updateProject(project.id, { name: projectName, metrics: definitions, research: researchSettings, expect_revision: 0 })
  }
  updateProject(projectId, { name, metrics, research, expect_revision } = {}) {
    const projectName = name === undefined ? undefined : text(name, 'project name', 200)
    if (!Number.isSafeInteger(expect_revision) || expect_revision < 0) throw Object.assign(new Error('A project configuration revision is required.'), { status: 400 })
    return this._mutate(projectId, state => {
      const current = this._projectView(state.project)
      if (current.config_revision !== expect_revision) throw Object.assign(new Error('Project configuration changed; reload it before saving.'), { status: 409 })
      const researchSettings = normalizeResearch(research, current.research)
      const definitions = metricDefinitions(metrics === undefined ? current.metrics : metrics, { allowEmpty: isAssistedMode(researchSettings.mode) })
      const history = state.project_configurations ??= []
      const configuration = project => ({ config_revision: project.config_revision, name: project.name, metrics: clone(project.metrics), research: clone(project.research), updated_at: project.updated_at })
      if (!history.length) history.push(configuration(current))
      const loop = current.loop.enabled ? { ...current.loop, enabled: false, halt_reason: 'project_changed' } : current.config_revision === 0 && researchSettings.mode === 'guided' && !state.project.loop ? { ...current.loop, max_rounds: 3 } : current.loop
      state.project = { ...current, name: projectName ?? current.name, metrics: definitions, research: researchSettings, loop, config_revision: current.config_revision + 1, updated_at: now() }
      history.push(configuration(state.project))
      return state.project
    })
  }
  projectConfigurationHistory(projectId) {
    const state = this._state(projectId)
    return clone(state.project_configurations ?? [{ config_revision: 0, name: state.project.name, metrics: [], updated_at: state.project.updated_at ?? state.project.created_at }])
  }
  listProjects() {
    if (!fs.existsSync(this.projectsDirectory)) return []
    return fs.readdirSync(this.projectsDirectory).filter(id => /^project_[a-f0-9]{24}$/.test(id))
      .map(id => this.getProject(id)).sort((a, b) => b.created_at.localeCompare(a.created_at))
  }
  getProject(projectId) { return this._projectView(this._state(projectId).project) }
  /** Automatic iteration settings; separate from the metric contract, so changing them never touches a configuration revision. */
  setLoop(projectId, input = {}) {
    return this._mutate(projectId, state => {
      const current = this._projectView(state.project)
      if (input.expected_run_id !== undefined && input.expected_run_id !== (current.loop.run_id ?? null)) throw Object.assign(new Error('Automatic research changed; reload before modifying it.'), { status: 409 })
      if (input.expect_revision !== undefined && input.expect_revision !== current.config_revision) throw Object.assign(new Error('Project configuration changed; review the research scope before starting.'), { status: 409 })
      const loop = normalizeLoop(input, current.loop, current.metrics)
      if (loop.enabled && isAssistedMode(current.research.mode) && (!current.metrics.length || ['goal', 'data_location', 'endpoint', 'target_column', 'measurement_context', 'validation_goal', 'task_type'].some(key => !current.research.brief[key]))) throw Object.assign(new Error('Complete the biological research brief and confirm the project metric before starting automatic research.'), { status: 400 })
      const starting = loop.enabled && (!current.loop.enabled || input.restart === true || !loop.run_id)
      if (!starting && loop.enabled && input.delivery_requested !== undefined && input.delivery_requested !== current.loop.delivery_requested && current.loop.enabled) throw Object.assign(new Error('Confirm a new run to change final delivery authorization.'), { status: 409 })
      if (!starting && loop.enabled && input.fixed_rounds !== undefined && input.fixed_rounds !== (current.loop.fixed_rounds === true) && current.loop.enabled) throw Object.assign(new Error('Confirm a new run to change whether the number of rounds is fixed.'), { status: 409 })
      if (!starting && loop.enabled && input.idea_interval !== undefined && input.idea_interval !== (current.loop.idea_interval ?? 0) && current.loop.enabled) throw Object.assign(new Error('Confirm a new run to change how often an IDEA proposal is required.'), { status: 409 })
      if (starting) {
        if (typeof input.owner_session_id !== 'string' || !input.owner_session_id.trim() || input.owner_session_id.length > 200) throw Object.assign(new Error('Select a research conversation before starting automatic iteration.'), { status: 400 })
        if (input.initial_prompt !== undefined && (typeof input.initial_prompt !== 'string' || !input.initial_prompt.trim() || input.initial_prompt.length > 32_000)) throw Object.assign(new Error('The initial research request must be non-empty text of at most 32,000 characters.'), { status: 400 })
        Object.assign(loop, { run_id: uid('loop'), owner_session_id: input.owner_session_id, group_id: null, config_revision: current.config_revision, dispatches_started: 0, halt_reason: null, activation_hash: input.initial_prompt === undefined ? null : promptHash(input.initial_prompt), awaiting_start: input.initial_prompt !== undefined, activated_at: input.initial_prompt === undefined ? now() : null })
        delete loop.delivery
        // A run that ended selection early shortened its own limit; a new confirmation starts from the limit that was requested.
        if (current.loop.concluded_selection) { if (input.max_rounds === undefined) loop.max_rounds = current.loop.concluded_selection.requested_max_rounds; delete loop.concluded_selection }
        // Authorization belongs to this confirmation, never a historical run.
        loop.delivery_requested = input.delivery_requested === true
        loop.fixed_rounds = input.fixed_rounds === true
        loop.idea_interval = input.idea_interval === undefined ? 0 : Number(input.idea_interval)
      }
      if (!starting && input.owner_session_id !== undefined && input.owner_session_id !== current.loop.owner_session_id) throw Object.assign(new Error('Automatic research belongs to a different conversation.'), { status: 409 })
      state.project = { ...state.project, loop, updated_at: now() }
      return this._projectView(state.project)
    })
  }
  /** Only a genuine user message in the confirmed conversation activates an API-started run. */
  activateLoop(projectId, sessionId, message) {
    if (typeof message !== 'string') return false
    return this._mutate(projectId, state => {
      const loop = state.project.loop
      if (!loop?.awaiting_start || loop.owner_session_id !== sessionId || loop.activation_hash !== promptHash(message)) return false
      if (!loop.enabled || loop.halt_reason) return 'cancelled'
      if (!this.loopStatus(projectId).stop_reason) {
        state.project.loop = { ...loop, awaiting_start: false, activated_at: now() }
        return true
      }
      return 'cancelled'
    })
  }
  /**
   * ORCHESTRATOR ends model selection early, at a quiet boundary. The confirmed scope only shrinks: the round limit becomes the rounds already
   * measured, so the ordinary max_rounds stop applies and final delivery runs through its own runtime phase. The record keeps the
   * limit that was requested, the rounds actually used and any completed experiment that never got an independent measurement.
   */
  concludeSelection(projectId, sessionId, reason) {
    return this._mutate(projectId, state => {
      const project = this._projectView(state.project), loop = state.project.loop
      if (!project.loop.enabled) throw new Error('Automatic iteration is not running.')
      if (project.loop.owner_session_id !== sessionId) throw new Error('Automatic research belongs to a different conversation.')
      if (project.loop.fixed_rounds === true) throw new Error('This run uses a fixed number of rounds: keep selecting the next candidate until the runtime stops the loop.')
      const status = this.loopStatus(projectId)
      if (status.awaiting_start || status.stop_reason || !status.should_continue) throw new Error(`Automatic iteration is not active (${status.stop_reason ?? 'not started'}).`)
      if (status.delivery) throw new Error('Selection has already ended; final delivery is in progress.')
      if (!(status.rounds_completed >= 1)) throw new Error('At least one independently measured round is needed before selection can end.')
      const dispatches = state.dispatches ?? [], points = this.listPerformance(projectId)
      const current = dispatches.filter(item => item.loop_run_id === project.loop.run_id)
      if (status.dispatches_started !== current.length || current.some(item => !['completed', 'failed', 'cancelled'].includes(item.status))) throw new Error('A specialist is still running. End selection only when no specialist is active.')
      if (project.loop.delivery_requested && status.max_dispatches - status.dispatches_started < 2) throw new Error('Too few specialist calls remain for final delivery (execution and its independent audit).')
      const contractMetric = project.metrics.find(metric => metric.name === status.metric)
      const measured = new Set(current.filter(item => item.role === 'evaluate' && !item.delivery_token).flatMap(item => classifyEvaluation(item, points, { metric: status.metric, definition: contractMetric, config_revision: project.config_revision, group_id: status.group_id, dispatches }).evaluated_run_ids))
      const unevaluated = current.filter(item => item.role === 'execute' && !item.delivery_token && item.status === 'completed' && !measured.has(item.run_id)).map(item => item.run_id)
      const concluded_selection = { at: now(), reason: text(reason, 'conclusion reason', 500), requested_max_rounds: project.loop.max_rounds, rounds_completed: status.rounds_completed, unevaluated_execution_run_ids: unevaluated }
      state.project = { ...state.project, loop: { ...loop, max_rounds: status.rounds_completed, concluded_selection }, updated_at: now() }
      return clone(concluded_selection)
    })
  }
  /** Reserve a bounded specialist call before it starts; only runtime-selected sessions may claim ownership. */
  reserveLoopDispatch(projectId, sessionId, role) {
    return this._mutate(projectId, state => {
      const project = this._projectView(state.project)
      if (!project.loop.enabled) return null
      const status = this.loopStatus(projectId)
      if (!status.should_continue) throw new Error(`Automatic iteration has stopped: ${status.stop_reason}.`)
      if (project.loop.owner_session_id && project.loop.owner_session_id !== sessionId) throw new Error('Automatic iteration belongs to another research conversation. Stop it before starting in this conversation.')
      if (role !== undefined && !DISPATCH_ROLES.includes(role)) throw new Error('Unknown research role.')
      if (status.delivery && !status.allowed_roles?.includes(role)) throw new Error(`Delivery stage ${status.delivery.phase} does not allow ${role ?? 'an unspecified role'}.`)
      if (isAssistedMode(project.research.mode) && role) {
        const remaining = status.max_dispatches - status.dispatches_started
        const required = role === 'idea' ? 3 : role === 'execute' ? 2 : 1
        if (remaining < required) throw new Error('Insufficient remaining specialist calls for this task and independent evaluation. Preserve the reserved evaluation slot; inspect existing artifacts, evaluate them if appropriate, or summarize the limit. Do not start another experiment or raise the budget.')
        // The runtime, not ORCHESTRATOR's judgment, decides when a fresh proposal is needed; with too few calls left for IDEA, an experiment and its evaluation, the last experiment may still run.
        if (role === 'execute' && status.idea_due && !status.delivery && remaining >= 3) throw new Error(`An IDEA proposal is due before the next experiment: this run requires one at the start and after every ${status.idea_interval} independently measured round(s), and ${status.rounds_since_idea} have been measured since the last one. Dispatch qsar_idea with the measured evidence first, then run one of its proposals.`)
      }
      state.project.loop = { ...project.loop, owner_session_id: sessionId, dispatches_started: (project.loop.dispatches_started ?? 0) + 1 }
      if (status.delivery) state.project.loop.delivery = { ...status.delivery, token: uid('delivery'), phase: role === 'execute' ? 'executing' : 'evaluating' }
      return clone(state.project.loop)
    })
  }
  haltLoop(projectId, reason, runId) {
    return this._mutate(projectId, state => {
      const project = this._projectView(state.project)
      if (runId && project.loop.run_id !== runId) return project
      // Keep the cause that actually stopped this run. Later cancellation or
      // deadline callbacks must not replace it; a confirmed restart clears it.
      if (project.loop.halt_reason) return project
      state.project.loop = { ...project.loop, halt_reason: String(reason).slice(0, 100) }
      return this._projectView(state.project)
    })
  }
  /** Called once by application boot, never by a page refresh or agent mount. */
  pauseInterruptedLoops() {
    const paused = []
    for (const project of this.listProjects()) {
      if (!project.loop.enabled) continue
      const status = this.loopStatus(project.id)
      if (status.stop_reason || (!status.should_continue && !status.awaiting_start)) continue
      this.haltLoop(project.id, 'app_restarted', project.loop.run_id)
      paused.push(project.id)
    }
    return paused
  }
  loopStatus(projectId) {
    const state = this._state(projectId)
    const project = this._projectView(state.project)
    if (!project.loop.enabled) return { enabled: false, ...(project.loop.started_at ? { started_at: project.loop.started_at } : {}), ...(project.loop.halt_reason ? { stop_reason: project.loop.halt_reason } : {}) }
    const result = computeLoopStatus(project.loop, project.metrics, state.dispatches ?? [], this.listPerformance(projectId), undefined, this.listPerformance(projectId, { includeRetracted: true }).filter(point => point.retracted))
    const status = guidedDeliveryStatus(project, result, state.dispatches ?? [], this.listPerformance(projectId))
    if (status.stop_reason === 'delivery_completed') {
      try {
        const expected = status.delivery.audit?.artifacts
        if (!expected?.length) throw new Error('The saved delivery audit is missing.')
        const current = this._artifacts(project.workspace, expected, { strict: true })
        if (current.some(item => !expected.some(saved => saved.path === item.path && saved.sha256 === item.sha256 && item.sha256))) throw new Error('An audited delivery file has changed.')
      } catch (error) {
        return { ...status, stop_reason: 'delivery_invalidated', should_continue: false, delivery: { ...status.delivery, phase: 'invalidated', reason: error.message } }
      }
    }
    return status
  }
  snapshot(projectId) {
    const projects = this.listProjects()
    const preferences = this.getPreferences()
    if (!projectId) return { preferences, projects, chapters: [], nodes: [], decisions: [], events: [] }
    const state = this._state(projectId)
    return { preferences, projects, project: this._projectView(state.project), chapters: clone(state.chapters), nodes: clone(state.nodes).map(publicNode), lineage: buildLineage(state.nodes), decisions: clone(state.decisions), dispatches: clone((state.dispatches ?? []).slice(-30)), events: this.listEvents(projectId, { limit: 200 }) }
  }

  /** Check the actual journal under its writer lock before paid requests or
   * tool effects. No synthetic research observation is added by this probe. */
  assertTraceWritable(projectId) {
    this._state(projectId)
    this._lock(projectId, () => {
      this.listEvents(projectId, { limit: 0 })
      const fd = fs.openSync(path.join(this._directory(projectId), 'events.jsonl'), 'a', 0o600)
      try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    })
  }
  appendEvent(projectId, input) {
    this._state(projectId)
    const sourceId = input.payload?.source_event_id
    if (sourceId && (typeof sourceId !== 'string' || !/^dsh:[^\s]{1,200}:\d+$/.test(sourceId))) throw new Error('Invalid DSH source event ID.')
    const payload = input.payload === undefined ? undefined : redact(clone(input.payload))
    if (payload !== undefined && JSON.stringify(payload).length > 100_000) throw new Error('Research event payload is too large; capture a bounded excerpt and source pointer.')
    const data = { type: text(input.type, 'event type', 100), summary: text(input.summary || input.type, 'event summary', 6_000), session_id: input.session_id ?? null, call_id: input.call_id ?? null, role: input.role ?? null, ...(payload === undefined ? {} : { payload }) }
    return this._lock(projectId, () => {
      if (sourceId) {
        const old = this.listEvents(projectId, { limit: 0 }).find(event => event.id === sourceId)
        if (old) {
          const { id: _id, project_id: _project, created_at: _time, ...previous } = old
          if (JSON.stringify(previous) !== JSON.stringify(data)) throw new Error('A source event ID already exists with different content.')
          return old
        }
      }
      const event = { id: sourceId || uid('event'), project_id: projectId, created_at: now(), ...data }
      const fd = fs.openSync(path.join(this._directory(projectId), 'events.jsonl'), 'a', 0o600)
      try { fs.writeFileSync(fd, `${JSON.stringify(event)}\n`); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
      return clone(event)
    })
  }
  listEvents(projectId, { limit = 100, after } = {}) {
    this._state(projectId)
    const file = path.join(this._directory(projectId), 'events.jsonl')
    if (!fs.existsSync(file)) return []
    let events
    try { events = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) } catch (error) {
      throw new Error('Research event log is damaged; no events were silently discarded.', { cause: error })
    }
    if (after) {
      const index = events.findIndex(event => event.id === after)
      if (index < 0) throw new Error('The event cursor does not belong to this project.')
      events = events.slice(index + 1)
    }
    return limit > 0 ? events.slice(-limit) : events
  }
  _sources(projectId, ids = []) {
    if (!Array.isArray(ids) || ids.length > 100 || ids.some(id => typeof id !== 'string')) throw new Error('source_event_ids must be a list of at most 100 event IDs.')
    const known = new Set(this.listEvents(projectId, { limit: 0 }).map(event => event.id))
    for (const id of ids) if (!known.has(id)) throw new Error(`Unknown source event in this project: ${id}`)
    return [...new Set(ids)]
  }
  createChapter(projectId, { title, summary = '' }) {
    return this._mutate(projectId, state => {
      const chapter = { id: uid('chapter'), project_id: projectId, title: text(title, 'chapter title', 300), summary: redact(String(summary)).slice(0, 24_000), revision: 1, created_at: now() }
      state.chapters.push(chapter)
      return chapter
    })
  }
  listNodes(projectId) { return clone(this._state(projectId).nodes).map(publicNode) }
  readNode(projectId, id, { revision } = {}) {
    const state = this._state(projectId)
    const node = state.nodes.find(item => item.id === id)
    if (!node) throw new Error('Memory node was not found in this project.')
    if (revision !== undefined) {
      if (!Number.isSafeInteger(revision) || revision < 1) throw new Error('Node revision must be a positive integer.')
      const historical = state.revisions.find(item => item.id === id && item.revision === revision)
      if (!historical) throw new Error('Memory node revision was not found in this project.')
      return publicNode(clone(historical))
    }
    return publicNode(clone(node))
  }
  nodeHistory(projectId, id) { this.readNode(projectId, id); return clone(this._state(projectId).revisions.filter(item => item.id === id)).map(publicNode) }
  /** Creation-to-use links between nodes that registered the same file as an output and an input. */
  lineage(projectId) { return buildLineage(this._state(projectId).nodes) }
  /** Links touching one node, with the counterpart node's title for display. */
  artifactLinks(projectId, id) {
    const state = this._state(projectId)
    const title = nodeId => state.nodes.find(item => item.id === nodeId)?.title ?? null
    const edges = buildLineage(state.nodes).edges
    return {
      produced_for: edges.filter(edge => edge.from === id).map(edge => ({ ...edge, node_id: edge.to, title: title(edge.to) })),
      consumed_from: edges.filter(edge => edge.to === id).map(edge => ({ ...edge, node_id: edge.from, title: title(edge.from) })),
    }
  }
  _artifacts(workspace, items, { strict, attested = strict, declaredAt }) {
    if (!Array.isArray(items) || items.length > 20) throw new Error('Provide at most 20 artifact registrations.')
    const seen = new Set(), registered = []
    for (const item of items) {
      if (!item || typeof item !== 'object' || !ARTIFACT_ROLES.includes(item.role)) throw new Error('Each artifact needs a path and a role of input or output.')
      const relative = cleanArtifactPath(item.path)
      const key = `${item.role}:${artifactKey(relative)}`
      if (seen.has(key)) continue
      seen.add(key)
      let fingerprint = null
      try { fingerprint = fingerprintArtifact(workspace, relative, attested) } catch (error) {
        // A directory, a link out of the workspace or a locked file is no usable artifact: an agent is told, while
        // an optional Recorder file reference is dropped so it can never strand the rest of its record.
        if (strict) throw error
        continue
      }
      if (!fingerprint && strict) throw new Error(`Artifact ${relative} does not exist in the workspace; register a file that was actually produced or read.`)
      // The Recorder writes long after the events it read, so it cannot attest the file's content or when it was
      // written: its registrations are declarations dated at the earliest source event, never fingerprints.
      registered.push(attested ? { path: relative, role: item.role, ...(fingerprint ?? { verification: 'declared' }), registered_at: now() } : { path: relative, role: item.role, verification: 'declared', registered_at: declaredAt ?? now() })
    }
    return registered
  }
  searchNodes(projectId, { query = '', kind, limit = 20 } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Search limit must be 1–100.')
    const terms = String(query).toLocaleLowerCase().trim().split(/\s+/).filter(Boolean)
    return this.listNodes(projectId).filter(node => (!kind || node.kind === kind) && terms.every(term => `${node.title}\n${node.body}`.toLocaleLowerCase().includes(term)))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, limit)
  }
  saveNode(projectId, input, provenance = {}) {
    const sources = this._sources(projectId, input.source_event_ids)
    // Agents must register files that exist; the Recorder and the desktop user may declare them.
    const strict = !['independent-recorder', 'desktop-user'].includes(provenance.source ?? 'dsh-agent')
    // A Recorder registration is dated at the earliest event it cites, so a producer it records still precedes a
    // consumer an agent saved right after that event.
    const declaredAt = provenance.source === 'independent-recorder' && sources.length
      ? this.listEvents(projectId, { limit: 0 }).filter(event => sources.includes(event.id)).map(event => event.created_at).sort()[0] : undefined
    const registered = input.artifacts === undefined ? undefined : this._artifacts(this._projectView(this._state(projectId).project).workspace, input.artifacts, { strict, attested: strict, declaredAt })
    return this._mutate(projectId, state => {
      if (input.capture_key) {
        const existing = state.nodes.find(node => node.capture_key === input.capture_key)
        if (existing) return existing
      }
      const old = input.id ? state.nodes.find(node => node.id === input.id) : null
      if (input.id && !old) throw new Error('Memory node was not found in this project.')
      if (old?.human_protected) throw new Error('Human-reviewed memory is protected. Create a new linked node instead of overwriting it.')
      if (old && input.expect_revision !== old.revision) throw new Error('Memory revision changed; read it again before updating.')
      const parentId = parentLink(state, old?.id, input.parent_id === undefined ? old?.parent_id ?? null : input.parent_id)
      const chapterId = input.chapter_id ?? old?.chapter_id ?? null
      if (chapterId && !state.chapters.some(chapter => chapter.id === chapterId)) throw new Error('Chapter must already exist in this project.')
      const kind = input.kind ?? old?.kind ?? 'finding'
      if (!NODE_KINDS.includes(kind)) throw new Error('Unknown memory kind.')
      const captureKey = old?.capture_key ?? input.capture_key
      // Re-sending an unchanged registration keeps its original time, so editing a producer does not move it after
      // the consumers that already used its file.
      const kept = (registered ?? []).map(item => {
        const before = (old?.artifacts ?? []).find(prior => prior.role === item.role && artifactKey(prior.path) === artifactKey(item.path) && (prior.sha256 ?? null) === (item.sha256 ?? null))
        return before ? { ...item, registered_at: before.registered_at } : item
      })
      const plain = provenance.source === 'desktop-user' ? value => value : value => readableText(value, id => state.nodes.find(item => item.id === id)?.title)
      const node = { id: old?.id ?? uid('node'), project_id: projectId, title: plain(text(input.title, 'memory title', 500)), ...resolveContent(old, input, plain, provenance.source !== 'desktop-user'), kind, chapter_id: chapterId, parent_id: parentId, source_event_ids: sources, revision: (old?.revision ?? 0) + 1, review_state: REVIEW_PENDING, human_protected: false, artifacts: registered ? kept : old?.artifacts ?? [], provenance: redact({ source: provenance.source ?? 'dsh-agent', session_id: provenance.session_id ?? null, call_id: provenance.call_id ?? null, role: provenance.role ?? null }), created_at: old?.created_at ?? now(), updated_at: now(), ...(captureKey ? { capture_key: captureKey } : {}) }
      if (old) state.nodes[state.nodes.indexOf(old)] = node
      else state.nodes.push(node)
      state.revisions.push(clone(node))
      return node
    })
  }
  /** Trusted desktop UI only. No model-facing tool exposes this authority. */
  reviewNode(projectId, id, input) {
    return this._mutate(projectId, state => {
      const node = state.nodes.find(item => item.id === id)
      if (!node) throw new Error('Memory node was not found in this project.')
      if (!['confirm', 'correct'].includes(input.action)) throw new Error('Choose confirm or correct.')
      if (input.expect_revision !== undefined && input.expect_revision !== node.revision) throw new Error('Memory revision changed; reload before reviewing.')
      if (input.parent_id !== undefined) node.parent_id = parentLink(state, node.id, input.parent_id)
      if (input.title !== undefined) node.title = text(input.title, 'memory title', 500)
      if (['body', 'details', ...NODE_FIELDS].some(name => input[name] !== undefined)) {
        const content = resolveContent(node, input)
        for (const name of [...NODE_FIELDS, 'details']) delete node[name]
        Object.assign(node, content)
      }
      if (input.kind !== undefined) {
        if (!NODE_KINDS.includes(input.kind)) throw new Error('Unknown memory kind.')
        node.kind = input.kind
      }
      if (input.chapter_id !== undefined) {
        if (input.chapter_id && !state.chapters.some(chapter => chapter.id === input.chapter_id)) throw new Error('Unknown chapter.')
        node.chapter_id = input.chapter_id || null
      }
      Object.assign(node, { human_protected: true, review_state: input.action === 'confirm' ? 'confirmed' : 'corrected', human_note: redact(String(input.note ?? '')).slice(0, 12_000), reviewed_at: now(), updated_at: now(), revision: node.revision + 1 })
      state.revisions.push(clone(node))
      return node
    })
  }
  _performanceView(point, state, eventIds) {
    const node = state.nodes.find(item => item.id === point.node_id)
    const revision = state.revisions.find(item => item.id === point.node_id && item.revision === point.node_revision)
    const missing = point.source.source_event_ids.filter(id => !eventIds.has(id))
    const hashMatches = Boolean(revision) && createHash('sha256').update(JSON.stringify(revision)).digest('hex') === point.source.node_revision_hash
    const view = { ...clone(point), source: {
      ...clone(point.source), nodeExists: Boolean(node), revisionExists: Boolean(revision), hashMatches,
      evidenceExists: point.source.source_event_ids.length > 0 && missing.length === 0,
      missing_event_ids: missing,
      valid: Boolean(node) && Boolean(revision) && hashMatches && missing.length === 0,
    } }
    if (String(point.provenance?.role ?? '').toLowerCase() === 'evaluate') {
      const dispatch = (state.dispatches ?? []).find(item => item.role === 'evaluate' && item.run_id === point.provenance?.session_id)
      const measured = !dispatch?.delivery_token && classifyEvaluation(dispatch, [view], {
        metric: point.metric, definition: point.metric_definition, config_revision: point.project_config_revision, group_id: point.group_id,
      }).measured
      view.evaluation_status = measured ? 'completed' : dispatch?.status === 'completed' ? 'provisional' : dispatch?.status ?? 'pending'
      view.performance_eligible = measured
    }
    return view
  }
  listPerformance(projectId, { includeRetracted = false } = {}) {
    if (typeof includeRetracted !== 'boolean') throw new Error('includeRetracted must be a boolean.')
    const state = this._state(projectId)
    const eventIds = new Set(this.listEvents(projectId, { limit: 0 }).map(event => event.id))
    const points = state.performance ?? []
    for (const point of points) {
      if (typeof point?.value !== 'number' || !Number.isFinite(point.value) || !['minimize', 'maximize'].includes(point.direction) || !Number.isSafeInteger(point.node_revision) || point.node_revision < 1 || !Array.isArray(point.source?.source_event_ids) || point.source.source_event_ids.some(id => typeof id !== 'string')) throw new Error('Invalid stored performance point; no invalid values were plotted or silently discarded.')
    }
    return points.filter(point => includeRetracted || !point.retracted).map(point => this._performanceView(point, state, eventIds))
  }
  performanceGroups(projectId, options) {
    const groups = new Map()
    for (const point of this.listPerformance(projectId, options)) {
      if (!groups.has(point.group_id)) groups.set(point.group_id, { id: point.group_id, endpoint: point.endpoint, evaluation: point.evaluation, metric: point.metric, direction: point.direction, unit: point.unit, description: point.metric_definition?.description ?? '', count: 0 })
      groups.get(point.group_id).count++
    }
    return [...groups.values()]
  }
  appendPerformance(projectId, input, provenance = {}) {
    const activeLoop = this._state(projectId).project.loop
    if (activeLoop?.enabled && activeLoop.delivery && provenance.source !== 'desktop-user' && ['executing', 'evaluate_ready', 'evaluating'].includes(activeLoop.delivery.phase)) throw new Error('Delivery cannot create development performance points or additional selection rounds.')
    if (typeof input.value !== 'number' || !Number.isFinite(input.value)) throw new Error('Performance value must be a finite number, not an estimate or a formatted string.')
    if (!Number.isSafeInteger(input.node_revision) || input.node_revision < 1) throw new Error('Performance source requires an exact positive node revision.')
    if (!['minimize', 'maximize'].includes(input.direction)) throw new Error('Performance direction must explicitly be minimize or maximize.')
    if (input.evaluated_run_ids !== undefined && (!Array.isArray(input.evaluated_run_ids) || input.evaluated_run_ids.length > 100 || input.evaluated_run_ids.some(id => typeof id !== 'string' || !id.trim() || id.length > 200) || new Set(input.evaluated_run_ids).size !== input.evaluated_run_ids.length)) throw new Error('Performance evaluated_run_ids must be a unique list of execution run IDs.')
    const fields = {
      node_id: text(input.node_id, 'source node ID', 100), node_revision: input.node_revision,
      label: text(input.label, 'model or experiment label', 300), metric: text(input.metric, 'metric', 100), value: input.value, direction: input.direction,
      endpoint: text(input.endpoint, 'endpoint', 500), evaluation: text(input.evaluation, 'dataset / split / evaluation definition', 2_000),
      unit: input.unit === undefined || input.unit === '' ? '' : text(input.unit, 'metric unit or scale', 100),
      ...(input.evaluated_run_ids === undefined ? {} : { evaluated_run_ids: [...input.evaluated_run_ids] }),
    }
    const saved = this._mutate(projectId, state => {
      const project = this._projectView(state.project)
      if (project.config_revision > 0 && input.expect_config_revision === undefined) throw Object.assign(new Error('Read the current project metric configuration and provide expect_config_revision before recording performance.'), { status: 409 })
      if (input.expect_config_revision !== undefined && (!Number.isSafeInteger(input.expect_config_revision) || input.expect_config_revision !== project.config_revision)) throw Object.assign(new Error('Project metric configuration changed; read the current project before recording performance.'), { status: 409 })
      const metric = project.metrics.find(item => item.name === fields.metric)
      if (project.config_revision > 0 && (!metric || metric.direction !== fields.direction || metric.unit !== fields.unit)) throw new Error('Performance metric name, direction and unit must match the current project metric definitions.')
      // A changed definition is a different scientific comparison. Preserve the
      // original five-field identity for absent descriptions and legacy points.
      const comparison = [fields.endpoint, fields.evaluation, fields.metric, fields.direction, fields.unit]
      if (metric?.description) comparison.push(metric.description)
      const groupId = `performance_group_${createHash('sha256').update(JSON.stringify(comparison)).digest('hex').slice(0, 24)}`
      const node = state.nodes.find(item => item.id === fields.node_id)
      const revision = state.revisions.find(item => item.id === fields.node_id && item.revision === fields.node_revision)
      if (!node || !revision) throw new Error('Performance source node and revision must exist in this project.')
      const sourceIds = this._sources(projectId, revision.source_event_ids)
      if (provenance.source !== 'desktop-user' && sourceIds.length === 0) throw new Error('Model performance records require an existing node revision with source evidence; first save the measured result with actual tool or file evidence.')
      const points = state.performance ??= []
      const previous = points.find(point => !point.retracted && point.group_id === groupId && point.node_id === fields.node_id && point.node_revision === fields.node_revision && point.label === fields.label)
      if (previous) {
        if (previous.value !== fields.value) throw Object.assign(new Error('A different performance value already exists for this label and source revision. Retract the incorrect point before recording a correction.'), { status: 409 })
        if (JSON.stringify([...(previous.evaluated_run_ids ?? [])].sort()) !== JSON.stringify([...(fields.evaluated_run_ids ?? [])].sort())) throw Object.assign(new Error('This performance point already has different execution coverage. Retract it before recording a corrected scope.'), { status: 409 })
        return previous
      }
      const point = {
        id: uid('performance'), project_id: projectId, ...fields, group_id: groupId,
        project_config_revision: project.config_revision, ...(metric ? { metric_definition: clone(metric) } : {}),
        iteration: points.filter(point => point.group_id === groupId).length + 1,
        created_at: now(), retracted: false,
        provenance: redact({ source: provenance.source ?? 'dsh-agent', session_id: provenance.session_id ?? null, call_id: provenance.call_id ?? null, role: provenance.role ?? null }),
        source: {
          node_snapshot: { id: revision.id, revision: revision.revision, title: revision.title, kind: revision.kind, body_excerpt: revision.body.slice(0, 1_600) },
          node_revision_hash: createHash('sha256').update(JSON.stringify(revision)).digest('hex'), source_event_ids: sourceIds,
        },
      }
      points.push(point)
      return point
    })
    const state = this._state(projectId)
    return this._performanceView(saved, state, new Set(this.listEvents(projectId, { limit: 0 }).map(event => event.id)))
  }
  /** Only the desktop human endpoint exposes retraction; originals remain stored. */
  retractPerformance(projectId, id, { reason }, provenance = {}) {
    if (provenance.source !== 'desktop-user' || provenance.role !== 'HUMAN') throw new Error('Only the desktop user may retract performance points.')
    const explanation = text(reason, 'retraction reason', 2_000)
    const saved = this._mutate(projectId, state => {
      const point = (state.performance ?? []).find(item => item.id === id)
      if (!point) throw new Error('Performance point was not found in this project.')
      if (point.retracted) throw Object.assign(new Error('Performance point has already been retracted.'), { status: 409 })
      point.retracted = true
      point.retraction = { reason: explanation, created_at: now(), provenance: { source: 'desktop-user', role: 'HUMAN', session_id: provenance.session_id ?? 'desktop' } }
      return point
    })
    const state = this._state(projectId)
    return this._performanceView(saved, state, new Set(this.listEvents(projectId, { limit: 0 }).map(event => event.id)))
  }
  /** Runtime-only: ORCHESTRATOR's real specialist dispatches, kept so the research cycle is a record rather than a prompt habit. */
  /** Freeze evaluation scope before reserving resources or starting a child.
   * Omitted legacy coverage is unknown; [] explicitly evaluates supplied artifacts.
   * Neither case silently claims any of this project's executions. */
  prepareEvaluation(projectId, evaluatedRunIds, { session_id, started_at = now(), assignment = '', evaluation_mode = 'measurement' } = {}) {
    const state = this._state(projectId), project = this._projectView(state.project)
    if (!['measurement', 'supplementary'].includes(evaluation_mode)) throw new Error('evaluation_mode must be measurement or supplementary.')
    if (evaluatedRunIds !== undefined) {
      if (!Array.isArray(evaluatedRunIds) || evaluatedRunIds.length > 100 || evaluatedRunIds.some(id => typeof id !== 'string' || !id.trim() || id.length > 200) || new Set(evaluatedRunIds).size !== evaluatedRunIds.length) throw new Error('evaluated_run_ids must be a unique list of at most 100 execution run IDs; use [] for supplied artifacts.')
      for (const id of evaluatedRunIds) {
        const run = (state.dispatches ?? []).find(item => item.run_id === id)
        if (!run || run.project_id !== projectId || run.role !== 'execute' || run.status !== 'completed') throw new Error(`Evaluation run ${id} must identify a completed EXECUTE in this project.`)
        if (!Number.isFinite(Date.parse(run.ended_at)) || !Number.isFinite(Date.parse(started_at)) || Date.parse(run.ended_at) > Date.parse(started_at)) throw new Error(`Evaluation run ${id} has not finished before this evaluation starts.`)
        // Research memory is project-wise. Explicit older completed work can be
        // evaluated from a new chat; only work completed during this active run
        // must carry that run's exact owner and ID.
        if (project.loop.enabled && Date.parse(run.ended_at) >= Date.parse(project.loop.started_at) &&
          (!session_id || run.parent_session_id !== session_id || run.loop_run_id !== project.loop.run_id)) throw new Error(`Evaluation run ${id} belongs to a different or unknown current research conversation/run.`)
      }
    }
    const prepared = {
      ...(evaluatedRunIds === undefined ? {} : { evaluated_run_ids: [...evaluatedRunIds] }),
      evaluation_contract: { config_revision: project.config_revision, assignment_sha256: promptHash(String(assignment)), ...(project.loop.enabled ? { metric: project.loop.metric ?? project.metrics[0]?.name ?? null, metric_definition: project.metrics.find(item => item.name === (project.loop.metric ?? project.metrics[0]?.name)) ?? null, group_id: project.loop.group_id ?? null, loop_started_at: project.loop.started_at } : {}) },
    }
    if (evaluation_mode === 'supplementary') {
      if (!evaluatedRunIds?.length || (project.loop.enabled && project.loop.delivery)) throw new Error('Supplementary evaluation requires explicit, already measured EXECUTE run IDs and cannot replace a first evaluation or delivery audit.')
      const points = this.listPerformance(projectId, { includeRetracted: true })
      const dispatches = state.dispatches ?? []
      const contract = prepared.evaluation_contract
      contract.metric ??= project.metrics[0]?.name ?? null
      contract.metric_definition ??= project.metrics.find(item => item.name === contract.metric) ?? null
      if (!contract.metric) throw new Error('Supplementary evaluation requires an existing project metric comparison.')
      const references = evaluatedRunIds.map(execution_run_id => {
        for (const prior of dispatches) {
          if (prior.project_id !== projectId || prior.evaluation_mode === 'supplementary' || prior.delivery_token || Date.parse(prior.ended_at) > Date.parse(started_at)) continue
          for (const point of points) {
            const evidence = classifyEvaluation(prior, [point], { metric: contract.metric, definition: contract.metric_definition, config_revision: contract.config_revision, group_id: contract.group_id })
            if (evidence.measured && evidence.evaluated_run_ids.includes(execution_run_id)) {
              // Expert project history has no active group; bind it to the first
              // actual prior result rather than mixing unrelated comparisons.
              contract.group_id ??= point.group_id
              return { execution_run_id, evaluation_run_id: prior.run_id, point_id: point.id }
            }
          }
        }
        throw new Error(`Supplementary evaluation run ${execution_run_id} has no valid prior measured result in this comparison. Use ordinary evaluation for unmeasured work; discuss invalid attempts without inventing a score.`)
      })
      prepared.evaluation_mode = 'supplementary'
      contract.supplementary_evidence = references
      const candidate = { ...prepared, role: 'evaluate', status: 'completed', project_id: projectId, run_id: 'pending-supplementary', parent_session_id: session_id, started_at, ended_at: started_at, ...(project.loop.enabled ? { loop_run_id: project.loop.run_id } : {}) }
      if (classifyEvaluation(candidate, points, { dispatches }).outcome !== 'supplementary') throw new Error('Supplementary evaluation requires completed, independently measured execution coverage before this dispatch starts.')
    }
    return prepared
  }
  recordDispatch(projectId, input, provenance = {}) {
    if (!DISPATCH_ROLES.includes(input.role)) throw new Error('Unknown specialist role.')
    if (!['completed', 'failed', 'cancelled'].includes(input.status)) throw new Error('Unknown dispatch status.')
    if (input.evaluation_mode !== undefined && (input.role !== 'evaluate' || !['measurement', 'supplementary'].includes(input.evaluation_mode))) throw new Error('Only EVALUATE may declare a valid evaluation mode.')
    return this._mutate(projectId, state => {
      const dispatches = state.dispatches ??= []
      if (input.delivery_token) {
        const old = dispatches.find(item => item.delivery_token === input.delivery_token)
        if (old) {
          if (old.run_id !== input.run_id || old.role !== input.role || old.status !== input.status) throw new Error('Delivery reservation has already been consumed.')
          return old
        }
        const loop = state.project.loop
        if (loop.run_id !== input.loop_run_id || loop.owner_session_id !== provenance.session_id || loop.delivery?.token !== input.delivery_token || loop.delivery.phase !== (input.role === 'execute' ? 'executing' : 'evaluating')) throw new Error('Stale or foreign delivery reservation.')
      }
      const item = {
        id: uid('dispatch'), project_id: projectId, role: input.role, run_id: text(String(input.run_id ?? 'unstarted'), 'run ID', 200),
        label: redact(String(input.label ?? '')).slice(0, 300), status: input.status,
        started_at: input.started_at ?? now(), ended_at: input.ended_at ?? now(),
        ...(input.error ? { error: redact(String(input.error)).slice(0, 500) } : {}),
        parent_session_id: provenance.session_id ?? null,
        ...(input.loop_run_id ? { loop_run_id: input.loop_run_id } : {}),
        ...(input.delivery_token ? { delivery_token: input.delivery_token } : {}),
        ...(input.role === 'evaluate' && input.evaluated_run_ids !== undefined ? { evaluated_run_ids: clone(input.evaluated_run_ids) } : {}),
        ...(input.role === 'evaluate' && input.evaluation_contract ? { evaluation_contract: clone(input.evaluation_contract) } : {}),
        ...(input.role === 'evaluate' && input.evaluation_mode === 'supplementary' ? { evaluation_mode: 'supplementary' } : {}),
        // The ORCHESTRATOR tool call that started this dispatch; lets the multi-agent view tie ORCHESTRATOR's own step to the right round.
        ...(provenance.call_id ? { parent_call_id: String(provenance.call_id).slice(0, 200) } : {}),
      }
      dispatches.push(item)
      if (input.delivery_token) {
        const delivery = state.project.loop.delivery
        delivery.phase = input.status !== 'completed' ? 'blocked' : input.role === 'execute' ? 'evaluate_ready' : delivery.audit?.session_id === input.run_id ? 'completed' : 'blocked'
        if (input.role === 'execute' && input.status === 'completed') delivery.execute_run_id = input.run_id
        if (delivery.phase === 'blocked') state.project.loop.halt_reason ??= 'delivery_failed'
      }
      if (!input.delivery_token && input.role === 'evaluate' && input.status === 'completed' && state.project.loop?.run_id === input.loop_run_id && !state.project.loop.group_id) {
        const metric = state.project.loop.metric ?? state.project.metrics?.[0]?.name
        const definition = state.project.metrics?.find(item => item.name === metric)
        const candidate = this.listPerformance(projectId).filter(point => classifyEvaluation(item, [point], { metric, definition, config_revision: state.project.loop.config_revision }).measured).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))[0]
        if (candidate) state.project.loop.group_id = candidate.group_id
      }
      if (dispatches.length > 500) dispatches.splice(0, dispatches.length - 500)
      return item
    })
  }
  /** Called only by the live delivery EVALUATE capability, never by ORCHESTRATOR. */
  recordDelivery(projectId, input, provenance, capability) {
    return this._mutate(projectId, state => {
      const loop = state.project.loop, delivery = loop?.delivery
      if (!loop?.enabled || loop.halt_reason || Date.now() >= Date.parse(loop.started_at) + loop.max_minutes * 60_000 ||
          !capability || capability.token !== delivery?.token || capability.run_id !== loop.run_id || delivery.phase !== 'evaluating') throw new Error('Delivery audit is not active or its original budget has stopped.')
      if (input.verified !== true || input.selected_point_id !== delivery.selection.point_id) throw new Error('Delivery must independently verify the exact frozen selection.')
      if (!this.listPerformance(projectId).some(point => point.id === delivery.selection.point_id && point.source?.valid === true && point.project_config_revision === state.project.config_revision)) throw new Error('The independently selected result was retracted, changed or lost its evidence.')
      const node = state.revisions.find(item => item.id === input.node_id && item.revision === input.node_revision)
      if (!node || node.provenance?.session_id !== provenance.session_id || node.provenance?.role?.toLowerCase() !== 'evaluate' || !node.source_event_ids?.length) throw new Error('Save the independent delivery audit with evidence in this evaluator session first.')
      this._sources(projectId, node.source_event_ids)
      const artifacts = this._artifacts(state.project.workspace, input.artifacts, { strict: true })
      if (artifacts.length < 4 || artifacts.some(item => item.role !== 'input')) throw new Error('Register the saved model, predictions, entry point and final_manifest.json as audited input artifacts.')
      if (artifacts.some(item => !node.artifacts?.some(checked => checked.path === item.path && checked.role === 'input' && checked.sha256 === item.sha256 && checked.sha256))) throw new Error('Each delivery artifact must match an input fingerprint in the saved independent audit; changed files require a new audit node.')
      if (!artifacts.some(item => item.path === 'final_manifest.json')) throw new Error('The final_manifest.json at the workspace root must be independently audited.')
      const manifest = JSON.parse(fs.readFileSync(path.join(state.project.workspace, 'final_manifest.json'), 'utf8'))
      // The prompt names qsar-evo-delivery-v1; manifests written under the earlier name autoqsar-delivery-v1 stay valid.
      if (!['qsar-evo-delivery-v1', 'autoqsar-delivery-v1'].includes(manifest.schema_version) || manifest.selected_point_id !== delivery.selection.point_id || manifest.selection_node_id !== delivery.selection.node_id || manifest.selection_node_revision !== delivery.selection.node_revision) throw new Error('The delivery manifest must identify the exact frozen selection and schema qsar-evo-delivery-v1.')
      const files = ['model_path', 'predictions_path', 'prediction_entrypoint'].map(key => cleanArtifactPath(manifest[key]))
      if (new Set(['final_manifest.json', ...files]).size !== 4 || files.some(file => !artifacts.some(item => item.path === file))) throw new Error('The manifest must name distinct, existing, independently audited model, predictions and entry point files.')
      const audit = { session_id: provenance.session_id, node_id: node.id, node_revision: node.revision, artifacts, verified_at: now() }
      if (delivery.audit) throw new Error('The delivery audit has already been registered.')
      delivery.audit = audit
      return clone(audit)
    })
  }
  listDispatches(projectId) {
    const dispatches = clone(this._state(projectId).dispatches ?? [])
    const points = dispatches.some(item => item.role === 'evaluate') ? this.listPerformance(projectId, { includeRetracted: true }) : []
    return dispatches.map(item => item.role === 'evaluate' ? { ...item, evaluation: classifyEvaluation(item, points, { dispatches }) } : item)
  }
  cycle(projectId) { return summarizeCycle(this._state(projectId).dispatches ?? [], this.listPerformance(projectId, { includeRetracted: true })) }
  listDecisions(projectId) { return clone(this._state(projectId).decisions) }
  readDecision(projectId, id) {
    const decision = this.listDecisions(projectId).find(item => item.id === id)
    if (!decision) throw new Error('Decision was not found in this project.')
    return decision
  }
  onDecisionResolved(listener) {
    this.decisionListeners.add(listener)
    return () => this.decisionListeners.delete(listener)
  }
  createDecision(projectId, input, provenance = {}) {
    const sources = this._sources(projectId, input.source_event_ids)
    if (!DECISION_CATEGORIES.includes(input.category)) throw new Error('Unknown decision category.')
    const urgency = input.urgency ?? 'normal'
    if (!['normal', 'urgent'].includes(urgency)) throw new Error('Unknown decision urgency.')
    const options = (input.options ?? []).map(option => ({ label: text(option.label, 'option label', 200), ...(option.description ? { description: text(option.description, 'option description', 1_000) } : {}) }))
    if (options.length > 6 || new Set(options.map(option => option.label)).size !== options.length) throw new Error('Use at most six uniquely named decision options.')
    return this._mutate(projectId, state => {
      const decision = { id: uid('decision'), project_id: projectId, category: input.category, question: readableText(text(input.question, 'decision question', 2_000), id => state.nodes.find(item => item.id === id)?.title), detail: readableText(redact(String(input.detail ?? '')).slice(0, 12_000), id => state.nodes.find(item => item.id === id)?.title), options, urgency, status: 'pending', answer: null, source_event_ids: sources, provenance: redact({ source: provenance.source ?? 'dsh-agent', session_id: provenance.session_id ?? null, call_id: provenance.call_id ?? null, role: provenance.role ?? null }), created_at: now(), updated_at: now() }
      state.decisions.push(decision)
      return decision
    })
  }
  /** Only the human UI or an actual userQuestions result may call this method. */
  resolveDecision(projectId, id, input) {
    const resolved = this._mutate(projectId, state => {
      const decision = state.decisions.find(item => item.id === id)
      if (!decision) throw new Error('Decision was not found in this project.')
      if (decision.status !== 'pending') throw new Error('Decision has already been resolved.')
      const selected = Array.isArray(input.selected) ? input.selected : []
      if (selected.some(value => !decision.options.some(option => option.label === value))) throw new Error('The selected answer is not one of the offered options.')
      const custom = redact(String(input.custom ?? '')).trim().slice(0, 12_000)
      const requested = input.status ?? 'answered'
      if (!['answered', 'cancelled', 'failed'].includes(requested)) throw new Error('Unknown decision result.')
      const status = requested === 'answered' && !selected.length && !custom ? 'cancelled' : requested
      Object.assign(decision, { status, answer: status === 'answered' ? { selected: [...selected], custom } : null, updated_at: now(), ...(input.error_code ? { error_code: String(input.error_code).slice(0, 100) } : {}) })
      return decision
    })
    for (const listener of this.decisionListeners) {
      try { listener(clone(resolved)) } catch (error) { console.error('Research decision listener failed:', error.name) }
    }
    return resolved
  }
}

export function getResearchStore({ home = resolveDshHome() } = {}) {
  const key = path.resolve(home)
  if (!stores.has(key)) stores.set(key, new ResearchStore({ home: key }))
  return stores.get(key)
}

export { atomicWrite as writeResearchJson }
