import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'

export const FEATURES = ['molecular_weight', 'hbond_donors', 'rings', 'rotatable_bonds', 'polar_surface_area']
export const PLAN = [
  { id: 'mean', label: '01 Mean baseline', features: [], alpha: 0 },
  { id: 'mw-linear', label: '02 Molecular-weight linear', features: ['molecular_weight'], alpha: 0 },
  { id: 'ridge', label: '03 Five-descriptor ridge', features: FEATURES, alpha: 1 },
]
const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length
const hash = value => createHash('sha256').update(value).digest('hex')
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0
const numeric = (value, label) => {
  if ((typeof value !== 'number' && typeof value !== 'string') || String(value).trim() === '' || !Number.isFinite(Number(value))) throw new Error(`${label} must be finite.`)
  return Number(value)
}

/** Selection and partition depend only on molecular SMILES, never outcomes. */
export function selectPublicSubset(sourceRows, size = 96) {
  const unique = new Map()
  sourceRows.forEach((row, index) => {
    const smiles = String(row.smiles ?? '').trim()
    if (!smiles) throw new Error(`Missing SMILES at source row ${index + 2}.`)
    if (!unique.has(smiles)) unique.set(smiles, { row, smiles, source_row: index + 2 })
  })
  if (!Number.isInteger(size) || size < 12 || unique.size < size) throw new Error('Invalid subset size.')
  const selected = [...unique.values()].sort((a, b) => compare(hash(`autoqsar-esol-subset-v1\0${a.smiles}`), hash(`autoqsar-esol-subset-v1\0${b.smiles}`))).slice(0, size)
  selected.sort((a, b) => compare(hash(`autoqsar-esol-split-v1\0${a.smiles}`), hash(`autoqsar-esol-split-v1\0${b.smiles}`)))
  const columns = ['Molecular Weight', 'Number of H-Bond Donors', 'Number of Rings', 'Number of Rotatable Bonds', 'Polar Surface Area']
  return selected.map(({ row, smiles, source_row }, index) => ({
    id: `esol-${hash(smiles).slice(0, 16)}`, smiles, source_row,
    compound: String(row['Compound ID']), split: index < Math.floor(size * 0.75) ? 'train' : 'test',
    target: numeric(row['measured log solubility in mols per litre'], 'Measured solubility'),
    features: Object.fromEntries(FEATURES.map((name, i) => [name, numeric(row[columns[i]], name)])),
  }))
}

export function validateDataset(rows) {
  if (!Array.isArray(rows) || rows.length < 4) throw new Error('Expected molecular records.')
  const ids = new Set(), molecules = new Set()
  for (const row of rows) {
    if (typeof row.id !== 'string' || !row.id || ids.has(row.id)) throw new Error('Missing or duplicate sample ID.')
    if (typeof row.smiles !== 'string' || !row.smiles.trim() || molecules.has(row.smiles.trim())) throw new Error('Missing or repeated molecular SMILES.')
    if (!['train', 'test'].includes(row.split)) throw new Error('Invalid split.')
    if (typeof row.target !== 'number' || !Number.isFinite(row.target)) throw new Error('Nonfinite target.')
    for (const key of FEATURES) if (typeof row.features?.[key] !== 'number' || !Number.isFinite(row.features[key])) throw new Error(`Nonfinite descriptor: ${key}.`)
    ids.add(row.id); molecules.add(row.smiles.trim())
  }
  for (const split of ['train', 'test']) if (rows.filter(row => row.split === split).length < 2) throw new Error(`Insufficient ${split} rows.`)
  return rows
}

function solve(matrix, vector) {
  const a = matrix.map((row, i) => [...row, vector[i]]), n = vector.length
  for (let col = 0; col < n; col++) {
    let pivot = col
    for (let row = col + 1; row < n; row++) if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row
    if (Math.abs(a[pivot][col]) < 1e-12) throw new Error('Singular regression matrix.')
    ;[a[col], a[pivot]] = [a[pivot], a[col]]
    const divisor = a[col][col]
    for (let j = col; j <= n; j++) a[col][j] /= divisor
    for (let row = 0; row < n; row++) if (row !== col) {
      const factor = a[row][col]
      for (let j = col; j <= n; j++) a[row][j] -= factor * a[col][j]
    }
  }
  return a.map(row => row[n])
}

/** Minimize sum squared errors + alpha * sum(beta^2); intercept is unpenalized. */
export function fitModel(train, spec) {
  const features = [...spec.features], intercept = mean(train.map(row => row.target))
  if (!features.length) return { ...spec, features, intercept, means: [], scales: [], coefficients: [] }
  const means = features.map(key => mean(train.map(row => row.features[key])))
  const scales = features.map((key, j) => Math.sqrt(mean(train.map(row => (row.features[key] - means[j]) ** 2))) || 1)
  const x = train.map(row => features.map((key, j) => (row.features[key] - means[j]) / scales[j]))
  const matrix = features.map((_, j) => features.map((__, k) => x.reduce((sum, row) => sum + row[j] * row[k], 0) + (j === k ? spec.alpha : 0)))
  const vector = features.map((_, j) => x.reduce((sum, row, i) => sum + row[j] * (train[i].target - intercept), 0))
  const coefficients = solve(matrix, vector)
  if ([intercept, ...means, ...scales, ...coefficients].some(value => !Number.isFinite(value))) throw new Error('Nonfinite fitted model.')
  return { ...spec, features, intercept, means, scales, coefficients }
}
export function predict(model, row) {
  const value = model.features.reduce((sum, key, j) => sum + model.coefficients[j] * (row.features[key] - model.means[j]) / model.scales[j], model.intercept)
  if (!Number.isFinite(value)) throw new Error('Nonfinite prediction.')
  return value
}
export function metrics(truth, predictions) {
  if (truth.length < 2 || truth.length !== predictions.length || [...truth, ...predictions].some(value => typeof value !== 'number' || !Number.isFinite(value))) throw new Error('Metrics require paired finite predictions.')
  const errors = truth.map((value, i) => predictions[i] - value)
  const sse = errors.reduce((sum, value) => sum + value ** 2, 0)
  const center = mean(truth), sst = truth.reduce((sum, value) => sum + (value - center) ** 2, 0)
  if (sst === 0) throw new Error('R2 is undefined for constant evaluation targets.')
  return { MAE: mean(errors.map(Math.abs)), RMSE: Math.sqrt(sse / truth.length), R2: 1 - sse / sst }
}
export function runExperiments(input) {
  const rows = validateDataset(input), train = rows.filter(row => row.split === 'train'), test = rows.filter(row => row.split === 'test')
  return PLAN.map(spec => {
    const model = fitModel(train, spec)
    const predictions = test.map(row => ({ id: row.id, smiles: row.smiles, measured: row.target, predicted: predict(model, row) }))
    return { id: spec.id, label: spec.label, train_count: train.length, test_count: test.length, model,
      metrics: metrics(predictions.map(row => row.measured), predictions.map(row => row.predicted)), predictions }
  })
}

// This file is copied into each run; it can recompute results offline on its own.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 4) throw new Error('Usage: node compute.mjs input.json output-directory')
    const results = runExperiments(JSON.parse(fs.readFileSync(process.argv[2], 'utf8')))
    fs.mkdirSync(process.argv[3], { recursive: true })
    fs.writeFileSync(path.join(process.argv[3], 'recomputed-results.json'), `${JSON.stringify(results, null, 2)}\n`, { flag: 'wx' })
    process.stdout.write(`${JSON.stringify(results.map(({ id, metrics }) => ({ id, metrics })), null, 2)}\n`)
  } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1 }
}
