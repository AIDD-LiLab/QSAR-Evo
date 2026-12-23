import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readCsv, indexRows, finiteNumber, parseArgs, runCli } from './lib/tables.mjs'

export function compareInvariance(referenceRows, candidateRows, options = {}) {
  const { id = 'id', prediction = 'prediction', tolerance = 0 } = options
  if (!Number.isFinite(tolerance) || tolerance < 0) throw new Error('tolerance must be a finite non-negative number')
  const reference = indexRows(referenceRows, id, 'reference'), candidate = indexRows(candidateRows, id, 'candidate')
  if (reference.size !== candidate.size || [...reference.keys()].some(key => !candidate.has(key))) throw new Error('Reference and candidate IDs differ')
  const differences = [...reference].map(([key, row]) => Math.abs(finiteNumber(row[prediction], `reference ${key}`) - finiteNumber(candidate.get(key)[prediction], `candidate ${key}`)))
  const maxAbsoluteDifference = differences.reduce((maximum, value) => Math.max(maximum, value), 0)
  return {
    n: reference.size, tolerance, maxAbsoluteDifference,
    meanAbsoluteDifference: differences.reduce((a, b) => a + b, 0) / differences.length,
    changedPredictions: differences.filter(value => value !== 0).length,
    outsideTolerance: differences.filter(value => value > tolerance).length,
    withinDeclaredTolerance: maxAbsoluteDifference <= tolerance,
    limitation: 'Compares finite parsed CSV prediction values after ID alignment. It does not run inference or prove bitwise equality of original tensors or model state.',
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(async () => {
    const args = parseArgs(process.argv.slice(2), ['reference', 'candidate', 'id', 'prediction', 'tolerance'])
    if (!args.reference || !args.candidate) throw new Error('Require --reference reference.csv --candidate candidate.csv [--tolerance 0]')
    const result = compareInvariance(await readCsv(args.reference), await readCsv(args.candidate), { ...args, ...(args.tolerance ? { tolerance: Number(args.tolerance) } : {}) })
    if (!result.withinDeclaredTolerance) process.exitCode = 2
    return result
  })
}
