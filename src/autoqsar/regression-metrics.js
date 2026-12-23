import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { cleanArtifactPath } from './research-store.js'

const MAX_BYTES = 32 * 1024 * 1024
const receipts = new WeakMap()
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
const metricKeys = new Map(['MAE', 'RAE', 'RMSE', 'R2', 'Spearman'].map(key => [key.toLowerCase(), key]))

/** This strict RFC-style reader follows the component CSV reader's quoting
 * rules, but retains headers and rejects empty records instead of dropping rows. */
export function parseRegressionCsv(text) {
  text = text.replace(/^\uFEFF/, '')
  const table = [], row = []; let cell = '', quoted = false, closed = false
  const push = () => { row.push(cell); cell = ''; closed = false }
  for (let index = 0; index < text.length; index++) {
    const c = text[index]
    if (quoted) {
      if (c === '"') { if (text[index + 1] === '"') { cell += '"'; index++ } else { quoted = false; closed = true } } else cell += c
      continue
    }
    if (c === '"') { if (cell || closed) throw new Error('Malformed quoted CSV field.'); quoted = true }
    else if (c === ',') push()
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[index + 1] === '\n') index++; push(); table.push(row.splice(0)) }
    else { if (closed) throw new Error('Unexpected content after a quoted CSV field.'); cell += c }
  }
  if (quoted) throw new Error('Unterminated quoted CSV field.')
  if (cell || row.length || closed) { push(); table.push(row) }
  const columns = table.shift()
  if (!columns?.length || columns.some(name => !name.trim()) || new Set(columns).size !== columns.length) throw new Error('CSV headers must be non-empty and unique.')
  if (table.length < 2 || table.length > 1_000_000) throw new Error('Metric inputs need 2 to 1,000,000 rows.')
  for (const values of table) if (values.length !== columns.length) throw new Error('CSV row length differs from its header; no rows were excluded.')
  return { columns, rows: table }
}

function containedFile(workspace, relative) {
  relative = cleanArtifactPath(relative)
  const root = fs.realpathSync.native(workspace)
  let current = root
  for (const segment of relative.split('/')) {
    current = path.join(current, segment)
    if (fs.lstatSync(current).isSymbolicLink()) throw new Error('Metric artifact paths cannot contain a symlink or junction.')
    if (!samePath(fs.realpathSync.native(current), current)) throw new Error('Metric artifact paths must remain inside the workspace without links.')
  }
  const stat = fs.statSync(current)
  if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error('Metric input must be a regular file no larger than 32 MiB.')
  return { relative, absolute: current, stat }
}

function readFile(workspace, relative) {
  const file = containedFile(workspace, relative)
  const fd = fs.openSync(file.absolute, 'r')
  try {
    const before = fs.fstatSync(fd)
    if (!before.isFile() || before.size > MAX_BYTES || before.ino !== file.stat.ino || before.dev !== file.stat.dev) throw new Error('Metric input changed while opening it.')
    const bytes = fs.readFileSync(fd), after = fs.fstatSync(fd)
    const checked = containedFile(workspace, relative)
    if (bytes.length > MAX_BYTES || before.size !== after.size || before.mtimeMs !== after.mtimeMs || after.ino !== checked.stat.ino || after.dev !== checked.stat.dev || after.mtimeMs !== checked.stat.mtimeMs) throw new Error('Metric input changed while reading it.')
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return { path: file.relative, sha256: hash(bytes), bytes: bytes.length, text }
  } finally { fs.closeSync(fd) }
}

function numeric(value, column) {
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim()) || !Number.isFinite(Number(value))) throw new Error(`Column ${column} contains a missing or non-finite decimal value.`)
  return Number(value)
}

function indexed(table, idColumn, valueColumn) {
  if (typeof idColumn !== 'string' || typeof valueColumn !== 'string' || idColumn === valueColumn) throw new Error('ID and value columns must be explicitly named and different.')
  const idIndex = table.columns.indexOf(idColumn), valueIndex = table.columns.indexOf(valueColumn)
  if (idIndex < 0 || valueIndex < 0) throw new Error('An explicitly requested ID, target or prediction column is missing.')
  const result = new Map()
  for (const row of table.rows) {
    const id = row[idIndex]
    if (!id.trim() || id !== id.trim() || result.has(id)) throw new Error('Every input requires unique, non-empty exact IDs with no surrounding whitespace.')
    result.set(id, numeric(row[valueIndex], valueColumn))
  }
  return result
}

function sum(values) {
  let result = 0, correction = 0
  for (const value of values) { const adjusted = value - correction, next = result + adjusted; correction = (next - result) - adjusted; result = next }
  if (!Number.isFinite(result)) throw new Error('Metric arithmetic overflowed; no finite score was fabricated.')
  return result
}

function ranks(values) {
  const sorted = values.map((value, index) => ({ value, index })).sort((a, b) => a.value - b.value), result = new Array(values.length)
  for (let start = 0; start < sorted.length;) {
    let end = start + 1
    while (end < sorted.length && sorted[end].value === sorted[start].value) end++
    const rank = (start + end + 1) / 2
    for (let index = start; index < end; index++) result[sorted[index].index] = rank
    start = end
  }
  return result
}

export function regressionMetrics(truth, predictions) {
  if (!Array.isArray(truth) || !Array.isArray(predictions) || truth.length !== predictions.length || truth.length < 2 || [...truth, ...predictions].some(value => !Number.isFinite(value))) throw new Error('Metrics require equal arrays of at least two finite numbers.')
  const n = truth.length, constantTruth = truth.every(value => value === truth[0]), mean = constantTruth ? truth[0] : sum(truth.map(value => value / n))
  const errors = truth.map((value, i) => value - predictions[i]), absoluteError = sum(errors.map(Math.abs)), squaredError = sum(errors.map(value => value * value))
  const centered = truth.map(value => value - mean), absoluteTruthDeviation = sum(centered.map(Math.abs)), squaredTruthDeviation = sum(centered.map(value => value * value))
  const x = ranks(truth), y = ranks(predictions), rankMean = (n + 1) / 2
  const xx = sum(x.map(value => (value - rankMean) ** 2)), yy = sum(y.map(value => (value - rankMean) ** 2))
  const xy = sum(x.map((value, index) => (value - rankMean) * (y[index] - rankMean)))
  const metrics = { MAE: absoluteError / n, RAE: absoluteTruthDeviation === 0 ? null : absoluteError / absoluteTruthDeviation, RMSE: Math.sqrt(squaredError / n), R2: squaredTruthDeviation === 0 ? null : 1 - squaredError / squaredTruthDeviation, Spearman: xx === 0 || yy === 0 ? null : Math.max(-1, Math.min(1, xy / Math.sqrt(xx) / Math.sqrt(yy))) }
  if (Object.values(metrics).some(value => value !== null && !Number.isFinite(value))) throw new Error('Metric arithmetic overflowed; no finite score was fabricated.')
  return { metrics, undefined_metrics: Object.fromEntries(Object.entries(metrics).filter(([, value]) => value === null).map(([key]) => [key, key === 'Spearman' ? 'At least one input has constant ranks.' : 'Authoritative targets are constant.'])), row_count: n, target_mean: mean }
}

export function calculateRegressionCsv(workspace, args) {
  const labels = readFile(workspace, args.labels_path), predictions = readFile(workspace, args.predictions_path)
  if (samePath(labels.path, predictions.path)) throw new Error('Authoritative labels must be read from a separate original data file, never copied prediction-file targets.')
  const actual = indexed(parseRegressionCsv(labels.text), args.labels_id_column, args.target_column)
  const predicted = indexed(parseRegressionCsv(predictions.text), args.predictions_id_column, args.prediction_column)
  if (actual.size !== predicted.size || [...actual.keys()].some(id => !predicted.has(id))) throw new Error('Prediction IDs must exactly cover authoritative label IDs; no row may be omitted or added.')
  // Sorting makes joined identities independent of either CSV row order.
  const ids = [...actual.keys()].sort(), truth = ids.map(id => actual.get(id)), values = ids.map(id => predicted.get(id))
  const input = ({ text: _text, ...rest }) => rest
  return { schema_version: 'autoqsar-regression-metrics-v1', ...regressionMetrics(truth, values), inputs: { labels: input(labels), predictions: input(predictions) }, columns: { labels_id_column: args.labels_id_column, predictions_id_column: args.predictions_id_column, target_column: args.target_column, prediction_column: args.prediction_column }, joined_ids_sha256: hash(JSON.stringify(ids)), joined_values_sha256: hash(JSON.stringify(ids.map((id, i) => [id, truth[i], values[i]]))), definitions: { MAE: 'mean(abs(y_true-y_pred))', RAE: 'sum(abs(y_true-y_pred))/sum(abs(y_true-mean(y_true)))', RMSE: 'sqrt(mean((y_true-y_pred)^2))', R2: '1-sum((y_true-y_pred)^2)/sum((y_true-mean(y_true))^2)', Spearman: 'Pearson correlation of average-tie ranks' }, limitations: 'Validates numerical scores and exact CSV joins only. The evaluator must establish authoritative labels, eligible partition, out-of-fold provenance and leakage-free preprocessing. No training or fitting is performed.' }
}

export function issueRegressionReceipt(workspace, args, binding) {
  const computed = calculateRegressionCsv(workspace, args), id = `regression_${randomUUID()}`
  const root = fs.realpathSync.native(workspace), directory = path.join(root, 'qsar-metric-audits')
  if (!fs.existsSync(directory)) fs.mkdirSync(directory)
  if (!fs.lstatSync(directory).isDirectory() || fs.lstatSync(directory).isSymbolicLink() || !samePath(fs.realpathSync.native(directory), directory)) throw new Error('Metric audit directory cannot be a link or junction.')
  const result = { ...computed, metric_receipt_id: id, project_id: binding.project_id, config_revision: binding.config_revision, session_id: binding.agent.id, evaluated_run_ids: binding.evaluated_run_ids ?? null, created_at: new Date().toISOString() }
  const auditPath = `qsar-metric-audits/${id}.json`, auditBytes = Buffer.from(JSON.stringify(result, null, 2) + '\n')
  fs.writeFileSync(path.join(root, auditPath), auditBytes, { flag: 'wx' })
  const record = { ...result, audit: { path: auditPath, sha256: hash(auditBytes), bytes: auditBytes.length } }
  const registry = receipts.get(binding.agent) ?? new Map()
  registry.set(id, structuredClone(record)); receipts.set(binding.agent, registry)
  return structuredClone(record)
}

/** Once a live evaluator uses this calculator, its standard metrics must come
 * from a matching receipt; custom names and legacy evaluators remain available. */
export function verifyRegressionReceipt({ agent, project, node, args, evaluated_run_ids }) {
  const registry = receipts.get(agent), key = metricKeys.get(String(args.metric).trim().toLowerCase())
  if (!key) { if (args.metric_receipt_id) throw new Error('Calculator receipts cover only MAE, RAE, RMSE, R2 and Spearman; register custom metrics separately.'); return }
  if (!registry?.size && !args.metric_receipt_id) return
  const receipt = registry?.get(args.metric_receipt_id)
  if (!receipt || receipt.project_id !== project.id || receipt.config_revision !== project.config_revision || receipt.session_id !== agent.id) throw new Error('Use a current metric_receipt_id returned to this evaluator for this project and metric contract.')
  if (JSON.stringify([...(receipt.evaluated_run_ids ?? [])].sort()) !== JSON.stringify([...(evaluated_run_ids ?? [])].sort())) throw new Error('The metric receipt covers different execution run IDs.')
  if (node.revision !== args.node_revision || node.provenance?.session_id !== agent.id) throw new Error('The metric receipt requires the exact audit node revision saved by this evaluator.')
  const expected = receipt.metrics[key]
  if (expected === null) throw new Error(`${key} is undefined for these inputs; do not record a finite substitute.`)
  if (!Number.isFinite(args.value) || Math.abs(args.value - expected) > 1e-12 * Math.max(1, Math.abs(expected))) throw new Error(`${key} must match the calculator receipt value ${expected}.`)
  for (const file of [receipt.inputs.labels, receipt.inputs.predictions, receipt.audit]) {
    if (!node.artifacts?.some(artifact => samePath(artifact.path, file.path) && artifact.sha256 === file.sha256)) throw new Error('The audit node must register the exact labels, predictions and calculator audit files returned by the receipt.')
    if (readFile(project.workspace, file.path).sha256 !== file.sha256) throw new Error('A calculator input or audit file changed; recompute metrics and save a new audit node.')
  }
}
