import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { parseCsv, indexRows } from '../recipes/lib/tables.mjs'
import { fingerprint } from '../recipes/fingerprint.mjs'
import { auditSplit } from '../recipes/audit-split.mjs'
import { comparePredictions, score } from '../recipes/compare-predictions.mjs'
import { compareInvariance } from '../recipes/compare-invariance.mjs'
import { auditManifest } from '../recipes/audit-manifest.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const fixture = () => ({
  truth: parseCsv('id,y,series\na,0,A\nb,2,A\nc,4,B\nd,6,B\n'),
  baseline: parseCsv('id,prediction\na,1\nb,3\nc,5\nd,7\n'),
  candidate: parseCsv('id,prediction\nd,6\nc,4\nb,2\na,0\n'),
})

test('CSV preserves quoted fields and missing-data rows rather than silently dropping them', () => {
  assert.deepEqual(parseCsv('\uFEFFid,note\r\na,"one,two"\r\nb,"line 1\nline 2"\r\n'), [
    { id: 'a', note: 'one,two' }, { id: 'b', note: 'line 1\nline 2' },
  ])
  assert.equal(parseCsv('id,y\n,\n').length, 1)
  assert.throws(() => indexRows(parseCsv('id,y\n,\n'), 'id'), /empty ID/)
  assert.throws(() => parseCsv('id,id\na,b\n'), /unique/)
  assert.throws(() => parseCsv('id,y\na,"2\n'), /Unclosed/)
  assert.throws(() => parseCsv('id,y\na,"2"x\n'), /Malformed/)
})

test('split auditor finds exact leakage and declared group overlap and rejects duplicates', () => {
  const train = parseCsv('id,scaffold\na,X\nb,Y\n')
  const evalRows = parseCsv('id,scaffold\na,Z\nc,Y\n')
  const result = auditSplit(train, evalRows, 'id', 'scaffold')
  assert.deepEqual(result.overlappingIds, ['a'])
  assert.deepEqual(result.overlappingGroups, ['Y'])
  assert.equal(result.passesDeclaredDisjointness, false)
  assert.throws(() => auditSplit([...train, train[0]], evalRows), /duplicate/)
  assert.throws(() => auditSplit(train, [{ id: 'c' }], 'id', 'scaffold'), /Missing/)
})

test('paired comparison aligns shuffled IDs and produces a deterministic known MAE effect', () => {
  const { truth, baseline, candidate } = fixture()
  const result = comparePredictions(truth, baseline, candidate, { resamples: 100, seed: 123 })
  assert.equal(result.baseline, 1)
  assert.equal(result.candidate, 0)
  assert.equal(result.deltaCandidateMinusBaseline, -1)
  assert.deepEqual(result.pairedPercentile95, [-1, -1])
  assert.equal(result.descriptiveVerdict, 'candidate-lower-error')
  assert.deepEqual(result, comparePredictions(truth, baseline, candidate, { resamples: 100, seed: 123 }))
})

test('RAE uses the current draw denominator and undefined draws are not promoted to certainty', () => {
  assert.equal(score([0, 2], [1, 3], 'rae'), 1)
  assert.equal(score([0, 4], [1, 5], 'rae'), 0.5)
  assert.equal(score([2, 2], [1, 3], 'rae'), null)
  const truth = parseCsv('id,y\na,0\nb,2\n')
  const baseline = parseCsv('id,prediction\na,1\nb,3\n')
  const candidate = parseCsv('id,prediction\na,0\nb,2\n')
  const result = comparePredictions(truth, baseline, candidate, { metric: 'rae', resamples: 100, seed: 0 })
  assert.equal(result.pairedPercentile95, null)
  assert.equal(result.descriptiveVerdict, 'insufficient-bootstrap-support')
  assert.ok(result.validResamples < result.resamples)
})

test('cluster resampling tracks independent units and enforces a valid declared unit', () => {
  const { truth, baseline, candidate } = fixture()
  const result = comparePredictions(truth, baseline, candidate, { cluster: 'series', resamples: 100 })
  assert.equal(result.independentUnits, 2)
  assert.deepEqual(result.pairedPercentile95, [-1, -1])
  assert.throws(() => comparePredictions(truth, baseline, candidate, { cluster: 'missing', resamples: 100 }), /cluster/)
  assert.throws(() => comparePredictions(truth.map(row => ({ ...row, series: 'same' })), baseline, candidate, { cluster: 'series' }), /two independent/)
})

test('comparison refuses incomplete IDs, duplicates, nonfinite values and invalid resampling parameters', () => {
  const { truth, baseline, candidate } = fixture()
  assert.throws(() => comparePredictions(truth, baseline, candidate.slice(1)), /IDs differ/)
  assert.throws(() => comparePredictions(truth, baseline, [...candidate, candidate[0]]), /duplicate/)
  assert.throws(() => comparePredictions(truth, baseline, candidate.map((row, i) => i === 0 ? { ...row, prediction: 'NaN' } : row)), /finite/)
  assert.throws(() => comparePredictions(truth, baseline, candidate, { resamples: 0 }), /resamples/)
  assert.throws(() => comparePredictions(truth, baseline, candidate, { seed: -1 }), /seed/)
})

test('prediction invariance needs no truth labels and detects constant offsets hidden by correlation', () => {
  const { baseline, candidate } = fixture()
  const result = compareInvariance(baseline, candidate)
  assert.equal(result.maxAbsoluteDifference, 1)
  assert.equal(result.changedPredictions, 4)
  assert.equal(result.withinDeclaredTolerance, false)
  assert.equal(compareInvariance(baseline, candidate, { tolerance: 1 }).withinDeclaredTolerance, true)
  assert.equal(compareInvariance(baseline, [...baseline].reverse()).withinDeclaredTolerance, true)
  assert.throws(() => compareInvariance(baseline, candidate, { tolerance: -1 }), /tolerance/)
})

test('fingerprints and manifests detect changed artifacts without ever executing a command', async t => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'autoqsar-recipe-'))
  t.after(() => rm(workspace, { recursive: true, force: true }))
  await writeFile(path.join(workspace, 'predictions.csv'), 'id,prediction\na,1\n')
  const before = await fingerprint(path.join(workspace, 'predictions.csv'))
  const manifest = {
    runId: 'synthetic-check', status: 'completed', command: 'must-never-execute', seed: 0,
    environment: { node: process.version }, startedAt: '2026-01-01T00:00:00Z', endedAt: '2026-01-01T00:00:01Z',
    evaluationContract: { mode: 'frozen-replay', metric: 'mae' },
    files: [{ path: 'predictions.csv', sha256: before.sha256, role: 'prediction' }],
  }
  const result = await auditManifest(manifest, workspace)
  assert.equal(result.allFilesMatch, true)
  assert.equal(result.commandExecuted, false)
  await writeFile(path.join(workspace, 'predictions.csv'), 'id,prediction\na,2\n')
  assert.equal((await auditManifest(manifest, workspace)).allFilesMatch, false)
  await mkdir(path.join(workspace, 'nested'))
  await assert.rejects(auditManifest({ ...manifest, files: [{ path: '../predictions.csv', sha256: before.sha256 }] }, path.join(workspace, 'nested')), /escapes/)
  await assert.rejects(auditManifest({ ...manifest, files: [{ path: 'predictions.csv', sha256: 'bad' }] }, workspace), /SHA256/)
})

test('the shipped prior library contains English methods and candidate plans without private provenance', async () => {
  const raw = await readFile(path.join(repo, 'src/autoqsar/knowledge/catalog.json'), 'utf8')
  const catalog = JSON.parse(raw)
  assert.equal(catalog.packId, 'autoqsar-priors-v1')
  assert.equal(catalog.title, 'Prior knowledge')
  assert.doesNotMatch(raw, /_en"|[\u3400-\u9fff]/, 'The built-in library has one language and no separate English copies')
  assert.ok(Number.isSafeInteger(catalog.contentVersion) && catalog.contentVersion >= 4)
  assert.deepEqual(Object.keys(catalog).sort(), ['schemaVersion', 'packId', 'contentVersion', 'title', 'description', 'items'].sort())
  assert.ok(catalog.items.length > 0)
  assert.equal(new Set(catalog.items.map(item => item.id)).size, catalog.items.length)
  assert.deepEqual(catalog.items.filter(item => item.tags.includes('model-candidate')).map(item => item.id), [
    'candidate-feature-representations', 'candidate-model-families', 'candidate-learning-mechanisms',
  ], 'The default pool has three consolidated guides, without per-model or per-feature cards')
  const allowedFields = new Set(['id', 'kind', 'origin', 'revision', 'archived', 'created_at', 'updated_at', 'title', 'title_en', 'summary', 'summary_en', 'body', 'body_en', 'whenToUse', 'whenToUse_en', 'limitations', 'limitations_en', 'tags', 'recipe', 'sources', 'packId', 'source'])
  assert.doesNotMatch(raw, /"(?:sourceArchive|evidencePolicy|evidenceLevel|verification|migrationBasis|notePath|logPath|sessionId|originSessionId|source_event_ids|snapshotSha256)"/)
  assert.doesNotMatch(raw, /PXR|HELM_PXR|\.claude|\.jsonl/)
  for (const item of catalog.items) {
    for (const key of Object.keys(item)) assert.ok(allowedFields.has(key), `${item.id}: ${key}`)
    assert.ok(item.title && item.summary)
    if (item.tags.includes('model-candidate')) assert.ok(item.limitations.length && item.whenToUse.length)
    else {
      assert.ok(item.body?.split('\n\n').length >= 2, 'Knowledge articles explain their subject in several paragraphs')
      assert.equal(item.recipe, undefined, 'General knowledge does not inherit a procedural template')
    }
    assert.deepEqual(item.sources, [])
    if (item.packId !== undefined) assert.equal(item.packId, catalog.packId)
    if (item.recipe) {
      assert.equal(item.recipe.executesTraining, false)
      if (item.recipe.path) await readFile(path.join(repo, item.recipe.path))
      else assert.ok(item.recipe.steps?.length, 'A content-only prior may supply a plan without a bundled implementation')
    }
    if (item.tags.includes('model-candidate')) {
      assert.ok(item.recipe.steps.length)
      assert.ok(!item.recipe.commandTemplate, 'Candidate plans do not bundle training commands')
      assert.ok(!item.recipe.path, 'Candidates do not claim an installed training implementation')
    }
  }
})
