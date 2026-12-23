import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readCsv, indexRows, finiteNumber, parseArgs, runCli } from './lib/tables.mjs'

function mean(values) { return values.reduce((total, value) => total + value, 0) / values.length }
function percentile(sorted, p) {
  const offset = (sorted.length - 1) * p, lower = Math.floor(offset), fraction = offset - lower
  return sorted[lower] * (1 - fraction) + sorted[Math.ceil(offset)] * fraction
}
function pearson(a, b) {
  const ma = mean(a), mb = mean(b)
  let numerator = 0, da = 0, db = 0
  for (let i = 0; i < a.length; i += 1) { const x = a[i] - ma, y = b[i] - mb; numerator += x * y; da += x * x; db += y * y }
  return da && db ? numerator / Math.sqrt(da * db) : null
}
function randomGenerator(seed) {
  let state = seed >>> 0
  return () => { state += 0x6D2B79F5; let value = state; value = Math.imul(value ^ value >>> 15, value | 1); value ^= value + Math.imul(value ^ value >>> 7, value | 61); return ((value ^ value >>> 14) >>> 0) / 4294967296 }
}

export function score(truth, prediction, metric) {
  const mae = mean(truth.map((value, i) => Math.abs(value - prediction[i])))
  if (metric === 'mae') return mae
  if (metric !== 'rae') throw new Error('Supported metrics are mae and rae')
  const truthMean = mean(truth)
  const denominator = mean(truth.map(value => Math.abs(value - truthMean)))
  return denominator === 0 ? null : mae / denominator
}

export function comparePredictions(truthRows, baselineRows, candidateRows, options = {}) {
  const { id = 'id', target = 'y', prediction = 'prediction', metric = 'mae', cluster, resamples = 2000, seed = 0 } = options
  if (!['mae', 'rae'].includes(metric)) throw new Error('Supported metrics are mae and rae')
  if (!Number.isSafeInteger(resamples) || resamples < 100 || resamples > 100000) throw new Error('resamples must be an integer from 100 to 100000')
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error('seed must be an integer from 0 to 4294967295')
  const truth = indexRows(truthRows, id, 'truth'), baseline = indexRows(baselineRows, id, 'baseline'), candidate = indexRows(candidateRows, id, 'candidate')
  for (const [label, table] of [['baseline', baseline], ['candidate', candidate]]) {
    if (table.size !== truth.size || [...truth.keys()].some(key => !table.has(key))) throw new Error(`${label} IDs differ from truth; refusing silent dropping, positional alignment, or imputation`)
  }
  const aligned = [...truth].map(([key, row]) => ({
    y: finiteNumber(row[target], `${key}.${target}`),
    a: finiteNumber(baseline.get(key)[prediction], `baseline ${key}.${prediction}`),
    b: finiteNumber(candidate.get(key)[prediction], `candidate ${key}.${prediction}`),
    unit: cluster ? row[cluster] : key,
  }))
  if (aligned.some(row => !row.unit?.trim())) throw new Error('Every truth row requires a non-empty cluster value')
  const units = new Map()
  for (const row of aligned) { if (!units.has(row.unit)) units.set(row.unit, []); units.get(row.unit).push(row) }
  if (units.size < 2) throw new Error('At least two independent resampling units are required')
  const values = rows => ({ y: rows.map(row => row.y), a: rows.map(row => row.a), b: rows.map(row => row.b) })
  const original = values(aligned)
  const a = score(original.y, original.a, metric), b = score(original.y, original.b, metric)
  if (a === null || b === null) throw new Error('RAE is undefined for constant truth labels')
  const groups = [...units.values()], random = randomGenerator(seed), deltas = []
  for (let i = 0; i < resamples; i += 1) {
    const sampled = []
    for (let j = 0; j < groups.length; j += 1) for (const row of groups[Math.floor(random() * groups.length)]) sampled.push(row)
    const draw = values(sampled), sa = score(draw.y, draw.a, metric), sb = score(draw.y, draw.b, metric)
    if (sa !== null && sb !== null) deltas.push(sb - sa)
  }
  deltas.sort((left, right) => left - right)
  // Do not publish a convincing-looking interval when degeneracy invalidates
  // more than 5% of requested draws (common for tiny constant-label samples).
  const interval = deltas.length >= resamples * 0.95 ? [percentile(deltas, 0.025), percentile(deltas, 0.975)] : null
  return {
    metric, n: aligned.length, independentUnits: units.size, unit: cluster ?? id,
    baseline: a, candidate: b, deltaCandidateMinusBaseline: b - a,
    pairedPercentile95: interval, resamples, validResamples: deltas.length, seed,
    descriptiveVerdict: !interval ? 'insufficient-bootstrap-support' : interval[1] < 0 ? 'candidate-lower-error' : interval[0] > 0 ? 'candidate-higher-error' : 'indistinguishable',
    predictionPearson: pearson(original.a, original.b),
    limitation: 'A descriptive paired percentile bootstrap, not correction for repeated model selection or a proof of transport to another distribution. The resampling unit must match study dependence; use --cluster when declared groups are the independent units. No universal correlation or minimum-improvement threshold is applied. For RAE, each draw recomputes its own truth-mean denominator.',
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(async () => {
    const args = parseArgs(process.argv.slice(2), ['truth', 'baseline', 'candidate', 'id', 'target', 'prediction', 'metric', 'cluster', 'resamples', 'seed'])
    if (!args.truth || !args.baseline || !args.candidate) throw new Error('Require --truth truth.csv --baseline baseline.csv --candidate candidate.csv')
    return comparePredictions(await readCsv(args.truth), await readCsv(args.baseline), await readCsv(args.candidate), {
      ...args, ...(args.resamples ? { resamples: Number(args.resamples) } : {}), ...(args.seed ? { seed: Number(args.seed) } : {}),
    })
  })
}
