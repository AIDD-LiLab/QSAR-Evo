import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { ResearchStore } from '../src/autoqsar/research-store.js'
import { createMemoryTools } from '../src/autoqsar/memory-plugin.js'
import { calculateRegressionCsv, regressionMetrics, parseRegressionCsv } from '../src/autoqsar/regression-metrics.js'
import { researchAgent } from './helpers/research-agent.mjs'

const args = { labels_path: 'labels.csv', predictions_path: 'predictions.csv', labels_id_column: 'id', predictions_id_column: 'compound', target_column: 'observed', prediction_column: 'predicted' }
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} differs from ${expected}`)
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-metric-calculator-')), workspace = path.join(root, 'workspace')
  fs.mkdirSync(workspace)
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.writeFileSync(path.join(workspace, 'labels.csv'), 'id,observed\na,1\nb,2\nc,4\nd,8\n')
  // Deliberately wrong copied targets prove the calculator never consumes them.
  fs.writeFileSync(path.join(workspace, 'predictions.csv'), 'compound,predicted,observed\nd,6,800\nb,3,200\na,2,100\nc,3,400\n')
  return { root, workspace }
}

test('authoritative truth orientation, exact ID join, ties and ignored copied targets', t => {
  const f = fixture(t), result = calculateRegressionCsv(f.workspace, args)
  close(result.metrics.MAE, 1.25); close(result.metrics.RAE, 5 / 9)
  close(result.metrics.RMSE, Math.sqrt(7 / 4)); close(result.metrics.R2, 1 - 7 / 28.75)
  close(result.metrics.Spearman, Math.sqrt(0.9))
  assert.equal(result.row_count, 4); assert.deepEqual(result.undefined_metrics, {})
  const reversed = regressionMetrics([2, 3, 3, 6], [1, 2, 4, 8])
  close(reversed.metrics.RAE, 1); assert.notEqual(reversed.metrics.R2, result.metrics.R2)
  fs.writeFileSync(path.join(f.workspace, 'predictions.csv'), 'compound,predicted\na,2\nb,3\nc,3\nd,6\n')
  const reordered = calculateRegressionCsv(f.workspace, args)
  assert.deepEqual(reordered.metrics, result.metrics)
  assert.equal(reordered.joined_values_sha256, result.joined_values_sha256)
  assert.notEqual(reordered.inputs.predictions.sha256, result.inputs.predictions.sha256)
})

test('constant inputs explicitly expose undefined metrics and never fabricate perfect finite scores', () => {
  for (const value of [1, 0.1, -2.3]) {
    const result = regressionMetrics([value, value, value], [value, value, value])
    assert.deepEqual(result.metrics, { MAE: 0, RAE: null, RMSE: 0, R2: null, Spearman: null })
    assert.equal(Object.keys(result.undefined_metrics).length, 3)
  }
  assert.equal(regressionMetrics([1, 2, 3], [2, 2, 2]).metrics.Spearman, null)
  close(regressionMetrics([1, 2, 3], [3, 2, 1]).metrics.Spearman, -1)
  assert.throws(() => regressionMetrics([Number.MAX_VALUE, -Number.MAX_VALUE], [0, 0]), /overflow/)
})

test('small copied-target rounding cannot alter authoritative Spearman tie groups', t => {
  const f = fixture(t)
  fs.writeFileSync(path.join(f.workspace, 'labels.csv'), 'id,observed\na,1.00000000001\nb,1.00000000001\nc,1.00000000004\nd,2\n')
  fs.writeFileSync(path.join(f.workspace, 'predictions.csv'), 'compound,predicted,observed\na,1,1\nb,2,1\nc,3,1\nd,4,2\n')
  const result = calculateRegressionCsv(f.workspace, args)
  close(result.metrics.Spearman, Math.sqrt(0.9))
  assert.notEqual(result.metrics.Spearman, regressionMetrics([1, 1, 1, 2], [1, 2, 3, 4]).metrics.Spearman)
})

test('strict CSV parses BOM, quoted IDs, escaped quotes and rejects malformed records', () => {
  const parsed = parseRegressionCsv('\uFEFFid,y\r\n"a,b",1\r\n"c""d",2\r\n')
  assert.deepEqual(parsed.rows, [['a,b', '1'], ['c"d', '2']])
  for (const text of ['id,id\na,1\nb,2\n', 'id,y\n"a,1\nb,2', 'id,y\n"a"x,1\nb,2\n', 'id,y\na,1\n\nb,2\n', 'id,y\na,1,2\nb,2\n', 'id,y\na,1\n']) assert.throws(() => parseRegressionCsv(text))
})

test('missing, extra, duplicate, blank, whitespace and non-finite rows are rejected without exclusions', t => {
  const f = fixture(t)
  const invalid = [
    'a,2\nb,3\nc,3', 'a,2\nb,3\nc,3\ne,6', 'a,2\nb,3\nc,3\nd,6\ne,6',
    'a,2\nb,3\na,3\nd,6', ',2\nb,3\nc,3\nd,6', ' a,2\nb,3\nc,3\nd,6',
    'a,NaN\nb,3\nc,3\nd,6', 'a,Infinity\nb,3\nc,3\nd,6', 'a,\nb,3\nc,3\nd,6', 'a,0x10\nb,3\nc,3\nd,6',
  ]
  for (const rows of invalid) {
    fs.writeFileSync(path.join(f.workspace, 'predictions.csv'), `compound,predicted\n${rows}\n`)
    assert.throws(() => calculateRegressionCsv(f.workspace, args))
  }
  assert.throws(() => calculateRegressionCsv(f.workspace, { ...args, predictions_path: 'labels.csv' }), /separate original/)
  assert.throws(() => calculateRegressionCsv(f.workspace, { ...args, target_column: 'id' }), /different/)
})

test('workspace traversal, links and malformed UTF-8 cannot become metric inputs or audit outputs', t => {
  const f = fixture(t), other = path.join(f.root, 'other')
  fs.mkdirSync(other); fs.copyFileSync(path.join(f.workspace, 'labels.csv'), path.join(other, 'labels.csv'))
  fs.symlinkSync(other, path.join(f.workspace, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
  for (const labels_path of ['../other/labels.csv', path.join(other, 'labels.csv'), 'linked/labels.csv']) assert.throws(() => calculateRegressionCsv(f.workspace, { ...args, labels_path }))
  fs.symlinkSync(f.workspace, path.join(f.workspace, 'internal'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.throws(() => calculateRegressionCsv(f.workspace, { ...args, labels_path: 'internal/labels.csv' }), /link|junction/)
  fs.writeFileSync(path.join(f.workspace, 'bad.csv'), Buffer.from([0xff, 0xfe]))
  assert.throws(() => calculateRegressionCsv(f.workspace, { ...args, labels_path: 'bad.csv' }))
})

async function runtime(t, f) {
  const store = new ResearchStore({ home: path.join(f.root, 'home') }), project = store.ensureProject(f.workspace), ctx = new Context()
  await ctx.plugin(SystemPrompt); await ctx.plugin(ToolRuntime)
  await ctx.plugin({ inject: ['tools'], apply(ctx) { for (const tool of createMemoryTools({ userQuestions: {} }, { store })) ctx.tools.register(tool) } })
  t.after(() => ctx.fiber.dispose())
  const { agent, parent } = await researchAgent(t, ctx, { workspace: f.workspace, id: 'metric-evaluator', evaluationScope: ['execution-A', 'execution-B'] })
  let call = 0
  const invoke = (name, input, caller = agent) => ctx.tools.execute({ name, arguments: input, callId: `metric-call-${++call}`, agent: caller, signal: new AbortController().signal })
  return { store, project, ctx, agent, parent, invoke }
}

test('live receipt binds values, audited files, node, execution coverage and evaluator; custom metrics remain possible', async t => {
  const f = fixture(t), r = await runtime(t, f)
  assert.equal((await r.invoke('qsar_regression_metrics', args, r.parent)).isError, true)
  assert.equal((await r.invoke('qsar_regression_metrics', args)).isError, true, 'Ambiguous multiple execution coverage must fail')
  const calculated = await r.invoke('qsar_regression_metrics', { ...args, evaluated_run_ids: ['execution-A'] })
  assert.equal(calculated.isError, false, JSON.stringify(calculated.content))
  const receipt = calculated.value
  const artifacts = [receipt.inputs.labels, receipt.inputs.predictions, receipt.audit].map(file => ({ path: file.path, role: 'input' }))
  const saved = await r.invoke('qsar_memory_save', { title: 'Synthetic metric audit', finding: 'Offline fixture only.', artifacts })
  assert.equal(saved.isError, false, JSON.stringify(saved.content))
  const record = { node_id: saved.value.id, node_revision: saved.value.revision, label: 'Fixture', metric: 'RAE', value: receipt.metrics.RAE, direction: 'minimize', endpoint: 'synthetic', evaluation: 'fixed IDs', evaluated_run_ids: ['execution-A'], metric_receipt_id: receipt.metric_receipt_id }
  for (const changed of [{ value: 1 }, { metric_receipt_id: '' }, { evaluated_run_ids: ['execution-B'] }, { node_revision: saved.value.revision + 1 }]) assert.equal((await r.invoke('qsar_performance_record', { ...record, ...changed })).isError, true)
  const { metric_receipt_id: _id, ...withoutReceipt } = record
  assert.equal((await r.invoke('qsar_performance_record', withoutReceipt)).isError, true)
  assert.equal((await r.invoke('qsar_performance_record', { ...withoutReceipt, metric: ' RAE ', value: 1 })).isError, true, 'Store normalization cannot turn a purported custom metric into an unverified standard metric')
  const other = await researchAgent(t, r.ctx, { workspace: f.workspace, id: 'other-evaluator', evaluationScope: ['execution-A'] })
  assert.equal((await r.invoke('qsar_performance_record', record, other.agent)).isError, true)
  const good = await r.invoke('qsar_performance_record', record)
  assert.equal(good.isError, false, JSON.stringify(good.content)); close(good.value.value, 5 / 9)
  const custom = await r.invoke('qsar_performance_record', { ...withoutReceipt, metric: 'Custom penalty', value: 123 })
  assert.equal(custom.isError, false, JSON.stringify(custom.content))
  fs.appendFileSync(path.join(f.workspace, 'predictions.csv'), '\n')
  const changed = await r.invoke('qsar_performance_record', { ...record, metric: 'MAE', value: receipt.metrics.MAE })
  assert.equal(changed.isError, true); assert.match(changed.error.message, /changed/)
})

test('calculator denies delivery, spoofed scope, missing audit inputs and symlink audit directories', async t => {
  const f = fixture(t), r = await runtime(t, f)
  const delivery = await researchAgent(t, r.ctx, { workspace: f.workspace, id: 'delivery-evaluator', evaluationScope: [], delivery: { token: 'test' } })
  assert.equal((await r.invoke('qsar_regression_metrics', args, delivery.agent)).isError, true)
  assert.equal((await r.invoke('qsar_regression_metrics', { ...args, project_id: r.project.id })).isError, true)
  const calculated = await r.invoke('qsar_regression_metrics', { ...args, evaluated_run_ids: ['execution-A'] }), receipt = calculated.value
  const saved = await r.invoke('qsar_memory_save', { title: 'Missing original labels', finding: 'Fixture.', artifacts: [{ path: receipt.audit.path, role: 'input' }] })
  const rejected = await r.invoke('qsar_performance_record', { node_id: saved.value.id, node_revision: saved.value.revision, label: 'Fixture', metric: 'MAE', value: receipt.metrics.MAE, direction: 'minimize', endpoint: 'synthetic', evaluation: 'fixed IDs', evaluated_run_ids: ['execution-A'], metric_receipt_id: receipt.metric_receipt_id })
  assert.equal(rejected.isError, true); assert.match(rejected.error.message, /exact labels/)
  const f2 = fixture(t), r2 = await runtime(t, f2)
  const external = path.join(f2.root, 'external-audits'); fs.mkdirSync(external)
  fs.symlinkSync(external, path.join(f2.workspace, 'qsar-metric-audits'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.equal((await r2.invoke('qsar_regression_metrics', { ...args, evaluated_run_ids: ['execution-A'] })).isError, true)
  assert.deepEqual(fs.readdirSync(external), [])
})

test('undefined metrics remain unrecordable after a real calculator receipt', async t => {
  const f = fixture(t)
  fs.writeFileSync(path.join(f.workspace, 'labels.csv'), 'id,observed\na,0.1\nb,0.1\nc,0.1\nd,0.1\n')
  const r = await runtime(t, f), calculated = await r.invoke('qsar_regression_metrics', { ...args, evaluated_run_ids: ['execution-A'] })
  assert.equal(calculated.isError, false)
  const receipt = calculated.value
  const artifacts = [receipt.inputs.labels, receipt.inputs.predictions, receipt.audit].map(file => ({ path: file.path, role: 'input' }))
  const saved = await r.invoke('qsar_memory_save', { title: 'Constant-target fixture', finding: 'RAE and R2 are undefined.', artifacts })
  for (const metric of ['RAE', 'R2', 'Spearman']) {
    const result = await r.invoke('qsar_performance_record', { node_id: saved.value.id, node_revision: saved.value.revision, label: 'Fixture', metric, value: 0, direction: 'minimize', endpoint: 'synthetic', evaluation: 'fixed IDs', evaluated_run_ids: ['execution-A'], metric_receipt_id: receipt.metric_receipt_id })
    assert.equal(result.isError, true); assert.match(result.error.message, /undefined/)
  }
  assert.equal(r.store.listPerformance(r.project.id).length, 0)
})
