import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ResearchStore } from '../src/autoqsar/research-store.js'
import { DEMO_METRICS, runDemo } from '../scripts/demo-solubility.mjs'
import { FEATURES, fitModel, predict, metrics, runExperiments, selectPublicSubset } from '../recipes/demo/solubility/compute.mjs'

const appRoot = fileURLToPath(new URL('../', import.meta.url))
const dataFile = path.join(appRoot, 'recipes/demo/solubility/esol-96.json')
const rows = JSON.parse(fs.readFileSync(dataFile, 'utf8'))
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-10, `${a} differs from ${b}`)
const hash = bytes => createHash('sha256').update(bytes).digest('hex')

test('regression and metric arithmetic agree with hand-computable examples, retaining negative R2', () => {
  const train = [0, 1, 2].map(x => ({ target: 2 + 3 * x, features: { x } }))
  const linear = fitModel(train, { features: ['x'], alpha: 0 })
  close(predict(linear, { features: { x: 3 } }), 11)
  const ridge = fitModel(train, { features: ['x'], alpha: 1 })
  close(predict(ridge, { features: { x: 3 } }), 9.5)
  const observed = metrics([1, 2, 3], [2, 2, 2])
  close(observed.MAE, 2 / 3); close(observed.RMSE, Math.sqrt(2 / 3)); close(observed.R2, 0)
  assert.ok(metrics([1, 2, 3], [10, 10, 10]).R2 < 0)
  assert.throws(() => metrics([1, 2], [1, Infinity]), /finite/)
  assert.throws(() => metrics([1, 1], [1, 1]), /undefined/)
})

test('public subset selection is independent of target values and duplicate SMILES cannot cross the split', () => {
  const sourceRows = Array.from({ length: 105 }, (_, i) => ({ smiles: `synthetic-${i}`, 'Compound ID': `row-${i}`,
    'measured log solubility in mols per litre': i, 'Molecular Weight': i + 10, 'Number of H-Bond Donors': 1,
    'Number of Rings': 1, 'Number of Rotatable Bonds': 1, 'Polar Surface Area': 1 }))
  sourceRows.push({ ...sourceRows[0], 'measured log solubility in mols per litre': -999 })
  const a = selectPublicSubset(sourceRows), b = selectPublicSubset(sourceRows.map((row, i) => ({ ...row, 'measured log solubility in mols per litre': 300 - i })))
  assert.deepEqual(a.map(({ id, split, source_row }) => ({ id, split, source_row })), b.map(({ id, split, source_row }) => ({ id, split, source_row })))
  assert.equal(new Set(a.map(row => row.smiles)).size, 96)
  assert.equal(a.filter(row => row.split === 'train').length, 72)
  assert.equal(a.filter(row => row.split === 'test').length, 24)
})

test('bundled public inputs have pinned bytes and held-out targets cannot affect fitted models or predictions', () => {
  const source = JSON.parse(fs.readFileSync(path.join(path.dirname(dataFile), 'source.json'), 'utf8'))
  assert.equal(hash(fs.readFileSync(dataFile)), source.subset_sha256)
  assert.equal(rows.length, 96)
  const actual = runExperiments(rows)
  const changed = runExperiments(rows.map(row => row.split === 'test' ? { ...row, target: 100 + 3 * row.target } : row))
  assert.equal(actual.length, 3)
  actual.forEach((result, i) => {
    assert.deepEqual(result.model, changed[i].model)
    assert.deepEqual(result.predictions.map(row => row.predicted), changed[i].predictions.map(row => row.predicted))
    assert.notDeepEqual(result.metrics, changed[i].metrics)
    assert.equal(result.test_count, 24)
    assert.equal(result.train_count, 72)
  })
  assert.deepEqual(actual[2].model.features, FEATURES)
  const modified = structuredClone(rows); modified[0].features.molecular_weight = NaN
  assert.throws(() => runExperiments(modified), /Nonfinite/)
})

test('two independent CLI processes preserve trace IDs, exact metrics, human edits and retractions; copied program replays offline', t => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-esol-demo-'))
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }))
  const home = path.join(temporary, 'home'), workspace = path.join(temporary, 'workspace')
  const invoke = () => {
    const result = spawnSync(process.execPath, [path.join(appRoot, 'scripts/demo-solubility.mjs'), '--home', home, '--workspace', workspace], { encoding: 'utf8', timeout: 30_000 })
    assert.equal(result.status, 0, result.error?.message || result.stderr)
    return JSON.parse(result.stdout)
  }
  const first = invoke(), store = new ResearchStore({ home })
  const initial = store.snapshot(first.project_id), points = store.listPerformance(first.project_id)
  assert.equal(initial.chapters.length, 3); assert.equal(initial.nodes.length, 9); assert.equal(points.length, 9)
  assert.equal(store.getProject(first.project_id).metrics.length, 3)
  const ids = points.map(point => point.id)
  for (const point of points) {
    assert.equal(point.source.valid, true)
    assert.equal(point.provenance.source, 'local-demo-script')
    assert.equal(point.provenance.session_id, null)
    assert.equal(point.node_revision, 1)
    assert.equal(point.value, first.results.find(row => row.label === point.label)[point.metric])
  }
  const eventCount = store.listEvents(first.project_id, { limit: 0 }).length
  const edited = points[0].node_id
  store.reviewNode(first.project_id, edited, { action: 'correct', body: 'Human annotation must survive re-import.', expect_revision: 1 })
  store.retractPerformance(first.project_id, points[0].id, { reason: 'Demonstration of an intentional user retraction.' }, { source: 'desktop-user', role: 'HUMAN' })
  const second = invoke(), reopened = new ResearchStore({ home })
  assert.equal(second.run_id, first.run_id)
  assert.deepEqual(second.results, first.results)
  assert.deepEqual(reopened.listPerformance(first.project_id, { includeRetracted: true }).map(point => point.id), ids)
  assert.equal(reopened.listPerformance(first.project_id).length, 8)
  assert.equal(reopened.readNode(first.project_id, edited).body, 'Human annotation must survive re-import.')
  assert.equal(reopened.snapshot(first.project_id).nodes.length, 9)
  assert.equal(reopened.snapshot(first.project_id).chapters.length, 3)
  assert.equal(reopened.listEvents(first.project_id, { limit: 0 }).length, eventCount)
  const manifest = JSON.parse(fs.readFileSync(path.join(first.artifact_directory, 'manifest.json'), 'utf8'))
  for (const artifact of manifest.artifacts) assert.equal(hash(fs.readFileSync(path.join(first.artifact_directory, artifact.file))), artifact.sha256)
  const replay = spawnSync(process.execPath, ['compute.mjs', 'input.json', 'recomputed'], { cwd: first.artifact_directory, encoding: 'utf8', timeout: 30_000 })
  assert.equal(replay.status, 0, replay.error?.message || replay.stderr)
  const recomputed = JSON.parse(fs.readFileSync(path.join(first.artifact_directory, 'recomputed/recomputed-results.json'), 'utf8'))
  assert.deepEqual(recomputed.map(({ label, metrics }) => ({ label, ...metrics })), first.results)
  fs.writeFileSync(path.join(first.artifact_directory, 'mean-predictions.csv'), 'User changed this file.\n')
  const tampered = spawnSync(process.execPath, [path.join(appRoot, 'scripts/demo-solubility.mjs'), '--home', home, '--workspace', workspace], { encoding: 'utf8', timeout: 30_000 })
  assert.equal(tampered.status, 1)
  assert.match(tampered.stderr, /artifact differs/)
  assert.equal(fs.readFileSync(path.join(first.artifact_directory, 'mean-predictions.csv'), 'utf8'), 'User changed this file.\n')
})

test('a differently defined project metric is rejected before any trace or performance is imported', t => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-esol-contract-'))
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }))
  const home = path.join(temporary, 'home'), workspace = path.join(temporary, 'workspace')
  fs.mkdirSync(workspace)
  const store = new ResearchStore({ home })
  const definitions = structuredClone(DEMO_METRICS)
  definitions[0].description = 'A different scientific comparison.'
  const project = store.createProject({ name: 'Existing user project', workspace, metrics: definitions })
  assert.throws(() => runDemo({ home, workspace }), /different metric contract/)
  assert.deepEqual(store.getProject(project.id).metrics, definitions)
  assert.equal(store.getProject(project.id).config_revision, 1)
  assert.equal(store.snapshot(project.id).nodes.length, 0)
  assert.equal(store.listEvents(project.id, { limit: 0 }).length, 0)
  assert.equal(store.listPerformance(project.id).length, 0)
})
