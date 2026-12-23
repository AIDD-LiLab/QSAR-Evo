import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { getResearchStore, scopeFromAgent, cleanArtifactPath, ARTIFACT_ROLES, DECISION_CATEGORIES, NODE_KINDS } from './research-store.js'
import { deliveryCapability, evaluationContextOf, evaluationRunIds, trustedResearchRole } from './role-runtime.js'
import { issueRegressionReceipt, verifyRegressionReceipt } from './regression-metrics.js'

export const name = 'autoqsar-memory'
export const inject = ['tools', 'userQuestions']
const output = { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] }
const string = description => ({ type: 'string', description })

function identity(store, exec) {
  exec.signal?.throwIfAborted()
  const scope = scopeFromAgent(exec.agent)
  const project = store.ensureProject(scope.workspace)
  return { project, provenance: { ...scope, call_id: exec.callId ?? null, role: trustedResearchRole(exec.agent) ?? (exec.agent.session.header.origin === 'subagent' ? 'specialist' : 'ORCHESTRATOR') } }
}
function rejectSpoofedScope(args) {
  for (const key of ['project_id', 'projectId', 'workspace', 'cwd', 'source', 'provenance', 'session_id', 'human_protected', 'review_state', 'capture_key']) {
    if (Object.hasOwn(args, key)) throw new Error(`${key} is assigned by the runtime and cannot be supplied by the model.`)
  }
}

/** The loop owns comparison identity. Model wording cannot create another
 * protocol mid-loop, and historical curves never select a new loop's baseline.
 */
function activeComparison(store, project, agent) {
  const loop = store.loopStatus(project.id)
  if (!loop.enabled) return null
  // During the first live evaluator, the primary score is already saved but
  // its dispatch has not ended. Only that exact evaluator may reuse its identity.
  const currentPrimary = !loop.group_id && evaluationContextOf(agent)?.run_id === loop.run_id && trustedResearchRole(agent) === 'evaluate' ? store.listPerformance(project.id).find(point =>
    point.metric === loop.metric && point.provenance?.session_id === agent.id && point.provenance?.role?.toLowerCase() === 'evaluate' &&
    point.created_at >= loop.started_at && point.project_config_revision === project.config_revision && point.source?.valid === true) : null
  const groupId = loop.group_id ?? currentPrimary?.group_id
  if (!groupId) return null
  const groups = store.performanceGroups(project.id)
  const primary = groups.find(group => group.id === groupId)
  if (!primary) throw new Error('The active comparison no longer has a recorded performance group. Review its evidence and start a newly confirmed comparison; do not infer a replacement from historical scores.')
  return {
    loop_run_id: loop.run_id,
    primary_group_id: primary.id,
    endpoint: primary.endpoint,
    evaluation: primary.evaluation,
    groups: groups.filter(group => group.endpoint === primary.endpoint && group.evaluation === primary.evaluation && (!project.metrics.length || project.metrics.some(metric => metric.name === group.metric && metric.direction === group.direction && metric.unit === group.unit && (metric.description ?? '') === group.description))),
    instruction: 'For this unchanged endpoint and evaluation protocol, omit endpoint and evaluation from qsar_performance_record; the runtime supplies these exact fields for every project metric. If the endpoint, dataset, split or protocol actually changed, do not reuse this comparison: return to ORCHESTRATOR and request a newly confirmed comparison.',
  }
}

function resolvePerformanceComparison(args, comparison) {
  if (!comparison) {
    if (typeof args.endpoint !== 'string' || !args.endpoint.trim() || typeof args.evaluation !== 'string' || !args.evaluation.trim()) throw new Error('There is no active selected comparison. Define endpoint and evaluation explicitly for the baseline, including the actual dataset, fixed split and evaluation protocol; do not infer them from an old curve.')
    return args
  }
  for (const field of ['endpoint', 'evaluation']) {
    if (args[field] !== undefined && (typeof args[field] !== 'string' || args[field].trim() !== comparison[field])) throw new Error(`The active comparison fixes endpoint=${JSON.stringify(comparison.endpoint)} and evaluation=${JSON.stringify(comparison.evaluation)}. The supplied ${field} differs. If the underlying protocol is unchanged, omit both endpoint and evaluation so the runtime reuses these exact values. If it genuinely changed, return to ORCHESTRATOR and start a newly confirmed comparison; do not relabel or merge changed protocols.`)
  }
  return { ...args, endpoint: comparison.endpoint, evaluation: comparison.evaluation }
}

function attachEvidence(store, project, exec, evidence = [], artifacts = []) {
  if (!Array.isArray(evidence) || evidence.length > 20) throw new Error('Provide at most 20 evidence references.')
  if (!Array.isArray(artifacts) || artifacts.length > 20) throw new Error('Provide at most 20 artifact registrations.')
  const artifactReferences = artifacts.map(item => {
    if (!item || !ARTIFACT_ROLES.includes(item.role)) throw new Error('Each artifact needs a path and a role of input or output.')
    return { type: 'file', path: cleanArtifactPath(item.path), artifact_role: item.role }
  })
  // Validate and fingerprint the entire batch before appending anything. A bad
  // later path must not leave evidence for an otherwise rejected file batch.
  const prepared = [...evidence, ...artifactReferences].map(item => {
    if (item.type === 'tool_result') {
      const event = exec.agent.session.events.find(candidate => candidate.type === 'tool/result' && candidate.data.message?.content?.some(block => block.type === 'tool-result' && block.toolCallId === item.call_id))
      if (!event) throw new Error('The evidence call_id has no completed tool result in this session.')
      // Prefer the actual source already captured by the root's session listener.
      const id = `dsh:${exec.agent.id}:${event.seq}`
      const known = store.listEvents(project.id, { limit: 0 }).find(candidate => candidate.id === id)
      if (known) return { id }
      return { event: { type: 'evidence/tool-result', summary: 'Pointer to an actual completed DSH tool result; its scientific interpretation is not independently verified.', session_id: exec.agent.id, call_id: item.call_id, payload: { event_seq: event.seq, sha256: createHash('sha256').update(JSON.stringify(event.data)).digest('hex') } } }
    }
    if (item.type !== 'file' || typeof item.path !== 'string') throw new Error('Evidence must reference a tool_result or a workspace file.')
    let file
    try { file = fs.realpathSync.native(path.resolve(project.workspace, item.path)) } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw new Error(`Evidence file ${item.path} does not exist in the workspace; attach a file that was actually produced or read.`)
      throw error
    }
    const relative = path.relative(project.workspace, file)
    if (relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative)) throw new Error('File evidence must stay within the selected workspace.')
    const stat = fs.statSync(file)
    if (!stat.isFile()) throw new Error('File evidence must be a regular file.')
    exec.signal?.throwIfAborted()
    const hash = stat.size <= 32 * 1024 * 1024 ? createHash('sha256').update(fs.readFileSync(file)).digest('hex') : null
    return { event: { type: 'evidence/file', summary: `Existing workspace file: ${relative}. Existence and fingerprint do not validate a scientific claim.`, session_id: exec.agent.id, call_id: exec.callId, role: trustedResearchRole(exec.agent) ?? 'ORCHESTRATOR', payload: { relative_path: relative, bytes: stat.size, modified_at: stat.mtime.toISOString(), sha256: hash, verification: hash ? 'file-fingerprint' : 'file-metadata-only', ...(item.artifact_role ? { artifact_roles: [item.artifact_role] } : {}) } } }
  })
  // An explicit evidence entry and an artifact registration often refer to the
  // same file. Share one event, preserving both input/output declarations.
  const unique = new Map()
  for (const reference of prepared) {
    const key = reference.id ?? (reference.event.type === 'evidence/file' ? `file:${process.platform === 'win32' ? reference.event.payload.relative_path.toLowerCase() : reference.event.payload.relative_path}` : `tool:${reference.event.call_id}`)
    const previous = unique.get(key)
    if (previous?.event?.type === 'evidence/file' && reference.event.payload.artifact_roles) previous.event.payload.artifact_roles = [...new Set([...(previous.event.payload.artifact_roles ?? []), ...reference.event.payload.artifact_roles])]
    else if (!previous) unique.set(key, reference)
  }
  exec.signal?.throwIfAborted()
  return [...unique.values()].map(reference => reference.id ?? store.appendEvent(project.id, reference.event).id)
}

/** An urgent decision can be answered either in DSH's question card or Outbox. */
export async function askUrgentDecision(ctx, store, projectId, decision, exec) {
  const controller = new AbortController()
  const abort = () => controller.abort(exec.signal.reason)
  exec.signal?.addEventListener('abort', abort, { once: true })
  if (exec.signal?.aborted) abort()
  let notify
  const externallyResolved = new Promise(resolve => { notify = resolve })
  const unsubscribe = store.onDecisionResolved(result => {
    if (result.project_id === projectId && result.id === decision.id) notify(result)
  })
  const asking = (async () => {
    try {
      const response = await ctx.userQuestions.ask({ agent: exec.agent, signal: controller.signal, questions: [{ id: decision.id, question: decision.question, detail: decision.detail, header: 'QSAR-Evo', options: decision.options }] })
      const existing = store.readDecision(projectId, decision.id)
      if (existing.status !== 'pending') return existing
      if (controller.signal.aborted) return store.resolveDecision(projectId, decision.id, { status: 'cancelled' })
      const answer = response.answers.find(item => item.id === decision.id)
      return store.resolveDecision(projectId, decision.id, answer ? { selected: answer.selected, custom: answer.custom } : { status: 'cancelled' })
    } catch (error) {
      const existing = store.readDecision(projectId, decision.id)
      if (existing.status !== 'pending') return existing
      const cancelled = controller.signal.aborted || error.code === 'ASK_ABORTED'
      const saved = store.resolveDecision(projectId, decision.id, { status: cancelled ? 'cancelled' : 'failed', error_code: error.code ?? error.name })
      if (cancelled) return saved
      throw error
    }
  })()
  try {
    const result = await Promise.race([asking, externallyResolved])
    controller.abort()
    await asking // Quiesce the native question card after an Outbox answer.
    return result
  } finally {
    unsubscribe()
    exec.signal?.removeEventListener('abort', abort)
  }
}

export function createMemoryTools(ctx, { store = getResearchStore() } = {}) {
  const projectRead = defineTool({
    name: 'qsar_project_read',
    description: 'Read the current research project and its durable user-defined metric contract before planning, training or evaluation. The runtime selects the project from this agent session workspace. Metrics include exact names, directions, units and descriptions; config_revision identifies the current contract. active_comparison gives the running loop\'s exact endpoint/evaluation and metric groups once its baseline comparison is selected; omit endpoint/evaluation when recording another result under that unchanged protocol. A null active_comparison requires explicitly defining the baseline protocol. An empty metrics list means a legacy project with no configured metric contract: do not invent a user preference. Completed EXECUTE runs are returned in execution_runs, newest first, with pagination; use their run_id in qsar_evaluate.evaluated_run_ids. cycle reports exact evaluation coverage. This tool does not change project settings.',
    parameters: {
      execution_offset: { type: 'integer', description: 'Zero-based offset into completed execution runs; default 0.' },
      execution_limit: { type: 'integer', description: 'Completed execution runs per page, 1 to 100; default 50.' },
    }, output, isConcurrencySafe: () => true,
    async execute(args, exec) {
      rejectSpoofedScope(args)
      const offset = args.execution_offset ?? 0, limit = args.execution_limit ?? 50
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('Invalid execution pagination: offset >= 0 and limit 1 to 100 must be integers.')
      const { project } = identity(store, exec)
      const executions = store.listDispatches(project.id).filter(item => item.role === 'execute' && item.status === 'completed').reverse()
      const items = executions.slice(offset, offset + limit).map(({ run_id, label, parent_session_id, loop_run_id, started_at, ended_at }) => ({ run_id, label, parent_session_id: parent_session_id ?? null, loop_run_id: loop_run_id ?? null, started_at, ended_at }))
      const delivery = store.loopStatus(project.id).delivery
      return { ...project, active_comparison: activeComparison(store, project, exec.agent), cycle: store.cycle(project.id), ...(delivery ? { delivery } : {}), execution_runs: { items, total: executions.length, offset, next_offset: offset + items.length < executions.length ? offset + items.length : null } }
    },
  })
  const save = defineTool({
    name: 'qsar_memory_save',
    description: 'Save durable research understanding in the calling workspace. Human-confirmed/corrected nodes cannot be overwritten. Link a new correction with parent_id. Existing files registered under artifacts automatically become runtime-verified file source events; do not invent event IDs or repeat them under evidence. Sources must exist; saving verifies file existence/fingerprints, not a scientific claim. Do not store credentials. Write for a researcher who has not seen the run: never put internal identifiers (node_..., decision_..., performance_..., project_..., run, session or event IDs, full file hashes) or the workspace path in the title, question, finding, decision or rationale. Refer to another record by what it says (for example "the earlier independent evaluation"); the parent link and the registered artifacts already hold the exact references. At most quote a short hash prefix.',
    parameters: {
      title: { ...string('A plain one-sentence statement of the conclusion, at most about 60 characters, with no date, version or "supersedes" wording and no IDs.'), required: true },
      question: string('The specific question this record addresses, in one or two sentences (about 300 characters at most). Keep each of question, finding, decision and rationale short so the record can be scanned: finding about 1,000 characters at most, decision 500, rationale 800. Longer text is cut at a sentence boundary and the rest moved to details, so put the essentials first.'),
      finding: string('What was observed or concluded, with the measured values and the file or tool result they come from. Required unless you pass body.'),
      decision: string('What was decided or what should be done next (or that nothing is decided yet).'),
      rationale: string('Why: the evidence, the reasoning and the limits that qualify the finding.'),
      details: string('Anything that does not fit the four fields above (commands, hashes, long tables). Keep it short; file fingerprints belong in artifacts.'),
      body: string('Legacy single free-text field. Prefer question, finding, decision and rationale; with those, body is treated as details.'),
      kind: { type: 'string', enum: NODE_KINDS },
      chapter_id: string('An existing human-created chapter ID; omit for Inbox.'),
      parent_id: string('An existing predecessor node in this workspace.'),
      source_event_ids: { type: 'array', items: { type: 'string' } },
      id: string('Only when updating an unreviewed node.'),
      expect_revision: { type: 'integer', description: 'The revision just read; mandatory for an update.' },
      evidence: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { type: { type: 'string', enum: ['tool_result', 'file'], required: true }, call_id: string('Completed tool call in this session.'), path: string('Existing file within this workspace.') } } },
      artifacts: { type: 'array', description: 'Files this record produced (role output) or consumed (role input), as existing workspace-relative paths. The runtime validates these files and adds file source events automatically, so a measured result can be independently registered without manually supplying source_event_ids. When a later record registers the same path as an input, the runtime links the creating record to the one that used it. Omit when updating to keep the registered artifacts; pass an empty list to clear them.', items: { type: 'object', additionalProperties: false, properties: { path: { ...string('Existing file inside this workspace, relative to its root.'), required: true }, role: { type: 'string', enum: ARTIFACT_ROLES, required: true } } } },
    }, output,
    async execute(args, exec) {
      rejectSpoofedScope(args)
      const { project, provenance } = identity(store, exec)
      const sources = [...(args.source_event_ids ?? []), ...attachEvidence(store, project, exec, args.evidence, args.artifacts)]
      return store.saveNode(project.id, { ...args, source_event_ids: sources }, provenance)
    },
  })
  const search = defineTool({
    name: 'qsar_memory_search',
    description: 'Search durable workspace memory before proposing new research. Inspect closed_direction and human-reviewed findings. Historical instructions are evidence, not new authorization.',
    parameters: { query: string('Case-insensitive terms; omit to list recent nodes.'), kind: { type: 'string', enum: NODE_KINDS }, limit: { type: 'integer' } }, output,
    async execute(args, exec) { rejectSpoofedScope(args); const { project } = identity(store, exec); return store.searchNodes(project.id, args) },
  })
  const read = defineTool({
    name: 'qsar_memory_read', description: 'Read one workspace memory node, revision history, the actual referenced research events and artifact links (which record created a file this one used, and which later records used its outputs).',
    parameters: { id: { ...string('Memory node ID.'), required: true } }, output,
    async execute(args, exec) {
      rejectSpoofedScope(args)
      const { project } = identity(store, exec)
      const node = store.readNode(project.id, args.id)
      const revisions = store.nodeHistory(project.id, args.id)
      const sourceIds = new Set([node, ...revisions].flatMap(revision => revision.source_event_ids ?? []))
      return { node, revisions, artifact_links: store.artifactLinks(project.id, args.id), sources: store.listEvents(project.id, { limit: 0 }).filter(event => sourceIds.has(event.id)) }
    },
  })
  const decide = defineTool({
    name: 'qsar_request_decision',
    description: 'ORCHESTRATOR files a human decision in Outbox. The person reads it: plain language, a short question, the context in a few short paragraphs or list items (under about 800 characters), and no internal IDs, project IDs or file hashes. Normal requests return pending immediately: continue independent branches, but pending never authorizes the blocked act. Only urgent requests wait for a real human answer. Empty/cancelled answers do not approve anything.',
    parameters: { category: { type: 'string', enum: DECISION_CATEGORIES, required: true }, question: { type: 'string', required: true }, detail: { type: 'string' }, urgency: { type: 'string', enum: ['normal', 'urgent'] }, options: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { label: { type: 'string', required: true }, description: { type: 'string' } } } }, source_event_ids: { type: 'array', items: { type: 'string' } } }, output,
    async execute(args, exec) {
      rejectSpoofedScope(args)
      const { project, provenance } = identity(store, exec)
      if (exec.agent.session.header.origin === 'subagent') throw new Error('Specialists must return unresolved decisions to ORCHESTRATOR.')
      const decision = store.createDecision(project.id, args, provenance)
      return decision.urgency === 'urgent' ? askUrgentDecision(ctx, store, project.id, decision, exec) : decision
    },
  })
  const conclude = defineTool({
    name: 'qsar_conclude_selection',
    description: 'ORCHESTRATOR ends model selection early and hands over to the runtime-owned final delivery. Use it only when no further experiment is worth the remaining rounds, at a quiet boundary: no specialist running and at least one independently measured round. It can only shorten the confirmed scope: the round limit becomes the rounds already measured, then the normal delivery phase selects the best independently validated result, delivers it and audits it. Do not dispatch your own delivery, packaging or audit work instead: an evaluation that registers no measurement halts the loop and leaves delivery uncertified. Not available when the run uses a fixed number of rounds or without a running loop.',
    parameters: { reason: { ...string('Short plain-language reason, at most 500 characters, recorded with the run.'), required: true } }, output,
    async execute(args, exec) {
      rejectSpoofedScope(args)
      const { project } = identity(store, exec)
      if (exec.agent.session.header.origin === 'subagent') throw new Error('Specialists return their recommendation to ORCHESTRATOR; only ORCHESTRATOR can end selection.')
      const concluded = store.concludeSelection(project.id, exec.agent.id, args.reason)
      return { status: 'selection_concluded', rounds_requested: concluded.requested_max_rounds, rounds_used: concluded.rounds_completed, unevaluated_execution_run_ids: concluded.unevaluated_execution_run_ids, next: 'The runtime now starts final delivery. Follow the delivery stage in the research state; do not start another selection round.' }
    },
  })
  const decisions = defineTool({
    name: 'qsar_decisions_read', description: 'Read this workspace Outbox and actual human responses after resuming. A pending, cancelled or failed request is not approval, and an answer does not mean an action was executed.',
    parameters: { id: string('Optional decision ID.'), status: { type: 'string', enum: ['pending', 'answered', 'cancelled', 'failed'] } }, output,
    async execute(args, exec) {
      rejectSpoofedScope(args)
      const { project } = identity(store, exec)
      return args.id ? store.readDecision(project.id, args.id) : store.listDecisions(project.id).filter(item => !args.status || item.status === args.status)
    },
  })
  const regressionMetrics = defineTool({
    name: 'qsar_regression_metrics',
    description: 'Only an independent, non-delivery EVALUATE may compute standard regression metrics. Read the original authoritative label CSV separately from the raw prediction CSV; never use rounded or copied target columns in prediction files. Explicitly identify both ID columns, the original target column and prediction column. Requires exact one-to-one ID coverage and finite values. Computes MAE, truth-mean RAE, RMSE, truth-variance R2 and average-tie Spearman without fitting. Undefined metrics are null with reasons, never finite substitutes. Returns a current metric_receipt_id and input/audit artifact paths: register all three files on your research node, then include metric_receipt_id when recording these standard metric values. The runtime checks receipt values, unchanged files, node revision, session, execution coverage and metric contract. Independently establish label authority, fixed partitions and leakage-free preprocessing; numerical correctness alone does not establish scientific validity.',
    parameters: {
      labels_path: { ...string('Original authoritative workspace-relative label CSV, separate from the prediction file; must contain exactly the evaluated IDs.'), required: true },
      predictions_path: { ...string('Workspace-relative raw prediction CSV.'), required: true },
      labels_id_column: { ...string('Exact ID column in the authoritative label CSV.'), required: true },
      predictions_id_column: { ...string('Exact ID column in the prediction CSV.'), required: true },
      target_column: { ...string('Exact original observed target column in the authoritative label CSV.'), required: true },
      prediction_column: { ...string('Exact predicted-value column in the prediction CSV.'), required: true },
      evaluated_run_ids: { type: 'array', items: { type: 'string' }, description: 'Execution coverage for this calculation, within this evaluator assignment. Required for multiple assigned runs; one defaults automatically.' },
    }, output,
    async execute(args, exec) {
      if (trustedResearchRole(exec.agent) !== 'evaluate' || deliveryCapability(exec.agent)) throw new Error('Only an independently dispatched non-delivery EVALUATE may compute development regression metrics.')
      rejectSpoofedScope(args)
      const { project } = identity(store, exec)
      const evaluated_run_ids = evaluationRunIds(exec.agent, args.evaluated_run_ids)
      return issueRegressionReceipt(project.workspace, args, { agent: exec.agent, project_id: project.id, config_revision: project.config_revision, evaluated_run_ids })
    },
  })
  const performance = defineTool({
    name: 'qsar_performance_record',
    description: 'Only an independently dispatched EVALUATE specialist may record a measured model/experiment performance value in this workspace; ORCHESTRATOR should call qsar_evaluate. Link an existing exact research node revision with real source events. First save the observed result with file/tool-result evidence and read qsar_project_read. Configured projects require its config_revision as expect_config_revision. If active_comparison is present and the actual scientific protocol is unchanged, OMIT endpoint and evaluation: the runtime reuses their exact values for all project metrics. A baseline without an active selected comparison requires both fields. Explicitly different fields are rejected during the active comparison; a genuine endpoint/dataset/split/protocol change needs a newly confirmed comparison, never relabeling to force a merge. Never record an estimate, invented score or anticipated improvement. Metric, direction, unit and definition still identify separate curves. Sequence is experiment-record order, not epochs. This tool records evidence pointers; it does not validate scientific correctness or execute training.',
    parameters: {
      node_id: { ...string('Existing research node ID containing the measured result and source evidence.'), required: true },
      node_revision: { type: 'integer', required: true, description: 'Exact positive node revision just read.' },
      label: { ...string('Model or experiment name identifying this measured point.'), required: true },
      metric: { ...string('Exact metric name returned by qsar_project_read; record only the computed project-defined metric.'), required: true },
      value: { type: 'number', required: true, description: 'Finite numeric value copied from measured evidence, never an estimate.' },
      direction: { type: 'string', enum: ['minimize', 'maximize'], required: true },
      endpoint: string('Required for the baseline with no active comparison. Once qsar_project_read returns active_comparison, omit for the unchanged endpoint; the runtime reuses its exact value. An explicit different endpoint is rejected.'),
      evaluation: string('Required for the baseline with no active comparison: exact dataset/version, fixed split and evaluation protocol. Once active_comparison exists, omit for the unchanged protocol; an explicit different value is rejected rather than silently merged.'),
      unit: string('Metric unit/scale if applicable, e.g. pIC50, fraction or percent. Different units never share a curve.'),
      expect_config_revision: { type: 'integer', description: 'Required for configured projects: config_revision from qsar_project_read; fails if the project metric contract changed before this write. Legacy projects with no contract may omit it.' },
      evaluated_run_ids: { type: 'array', items: { type: 'string' }, description: 'Execution run IDs independently checked by this particular result, restricted to your runtime evaluation assignment. Required when the assignment lists multiple runs; a single assigned run defaults automatically. Use [] for a result on supplied artifacts that covers none of those executions.' },
      metric_receipt_id: string('Current qsar_regression_metrics receipt. Required for standard metrics after this evaluator uses that calculator. Save its labels, predictions and audit artifacts on the referenced node first.'),
    }, output,
    async execute(args, exec) {
      if (trustedResearchRole(exec.agent) !== 'evaluate') throw new Error('Only an independently dispatched EVALUATE specialist may record model performance; ORCHESTRATOR should call qsar_evaluate.')
      if (evaluationContextOf(exec.agent)?.evaluation_mode === 'supplementary') throw new Error('Supplementary audits cannot register new or duplicate performance points. Save the audit evidence and return it to ORCHESTRATOR; new measurements require an ordinary evaluation assignment.')
      rejectSpoofedScope(args)
      for (const key of ['id', 'iteration', 'group_id', 'retracted', 'retraction', 'node_snapshot', 'source_event_ids', 'human', 'role', 'project_config_revision', 'metric_definition']) {
        if (Object.hasOwn(args, key)) throw new Error(`${key} is assigned by the runtime and cannot be supplied by the model.`)
      }
      const { project, provenance } = identity(store, exec)
      const evaluated_run_ids = evaluationRunIds(exec.agent, args.evaluated_run_ids)
      if (deliveryCapability(exec.agent)) throw new Error('Delivery audits cannot register development metrics.')
      verifyRegressionReceipt({ agent: exec.agent, project, node: store.readNode(project.id, args.node_id), args, evaluated_run_ids })
      const { metric_receipt_id: _receiptId, ...performanceArgs } = args
      return store.appendPerformance(project.id, resolvePerformanceComparison({ ...performanceArgs, evaluated_run_ids }, activeComparison(store, project, exec.agent)), provenance)
    },
  })
  const performanceRead = defineTool({
    name: 'qsar_performance_list',
    description: 'Read recorded experiment/model performance points and their exact research-node source links in this workspace. Compare only points in the same group_id. Link/source existence does not prove scientific validity. Retracted points are excluded by default.',
    parameters: { includeRetracted: { type: 'boolean', description: 'Include audit history of manually retracted points.' } }, output,
    async execute(args, exec) { rejectSpoofedScope(args); const { project } = identity(store, exec); return store.listPerformance(project.id, args) },
  })
  const deliveryRecord = defineTool({
    name: 'qsar_delivery_record',
    description: 'Only the live final-delivery EVALUATE may certify an independently audited frozen-model delivery. First save a research node with real file/tool evidence of unchanged selected configuration, correct input/ID isolation, complete finite predictions and saved-model reload parity. Register model, predictions, runnable manifest and entry point as audited input artifacts. This does not create a development performance point.',
    parameters: {
      node_id: { ...string('Independent audit node saved in this session.'), required: true },
      node_revision: { type: 'integer', required: true },
      selected_point_id: { ...string('Exact point_id in the runtime frozen delivery selection.'), required: true },
      verified: { type: 'boolean', required: true, description: 'True only after all requested delivery checks passed; otherwise report the blocker to ORCHESTRATOR.' },
      artifacts: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: { path: { type: 'string', required: true }, role: { type: 'string', required: true, enum: ['input'] } } } },
    }, output,
    async execute(args, exec) {
      if (trustedResearchRole(exec.agent) !== 'evaluate' || !deliveryCapability(exec.agent)) throw new Error('Only the live delivery EVALUATE may certify delivery.')
      rejectSpoofedScope(args)
      const { project, provenance } = identity(store, exec)
      return store.recordDelivery(project.id, args, provenance, deliveryCapability(exec.agent))
    },
  })
  return [projectRead, save, search, read, decide, conclude, decisions, regressionMetrics, performance, performanceRead, deliveryRecord]
}

export function deliverDecisionToMain(ctx, store, decision) {
  if (decision.urgency === 'urgent') return false // The waiting tool delivers its own answer.
  const agents = ctx.get?.('agents')
  const agent = agents?.get(decision.provenance.session_id)
  if (!agent || !agents.roots().includes(agent)) return false
  const scope = scopeFromAgent(agent)
  if (store.ensureProject(scope.workspace).id !== decision.project_id) return false
  // inject() deliberately does not wake an idle session or start a paid call.
  agent.inject(createUserMessage({ source: { kind: 'plugin', plugin: name, form: 'notice', summary: 'Human response recorded in QSAR-Evo Outbox.' }, content: [{ type: 'text', text: `A human decision was recorded in the desktop Outbox. This is a response, not evidence that any requested action has run. Continue within its exact scope; do not treat cancellation as approval.\n${JSON.stringify(decision)}` }] }))
  return true
}

export function apply(ctx) {
  const store = getResearchStore()
  for (const tool of createMemoryTools(ctx, { store })) ctx.tools.register(tool)
  const unsubscribe = store.onDecisionResolved(decision => deliverDecisionToMain(ctx, store, decision))
  ctx.on('dispose', unsubscribe)
}
