import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readCsv, indexRows, parseArgs, runCli } from './lib/tables.mjs'

export function auditSplit(trainRows, evaluationRows, key = 'id', group) {
  const train = indexRows(trainRows, key, 'training table')
  const evaluation = indexRows(evaluationRows, key, 'evaluation table')
  const overlap = [...evaluation.keys()].filter(id => train.has(id))
  let groupOverlap
  if (group) {
    for (const row of [...trainRows, ...evaluationRows]) if (!row[group]?.trim()) throw new Error(`Missing "${group}" group; refusing an incomplete group-overlap check`)
    const trainingGroups = new Set(trainRows.map(row => row[group]))
    groupOverlap = [...new Set(evaluationRows.map(row => row[group]))].filter(value => trainingGroups.has(value))
  }
  return {
    trainingRows: train.size, evaluationRows: evaluation.size, key,
    overlappingIds: overlap,
    ...(group ? { group, overlappingGroups: groupOverlap } : {}),
    passesDeclaredDisjointness: overlap.length === 0 && (!group || groupOverlap.length === 0),
    limitation: 'Exact-key/group comparison only. Use independently validated canonical structure keys and declared scaffold/series groups for chemical deduplication. This does not detect label access, preprocessing leakage, near-duplicates, or prior selection on the evaluation set.',
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(async () => {
    const args = parseArgs(process.argv.slice(2), ['train', 'evaluation', 'key', 'group'])
    if (!args.train || !args.evaluation) throw new Error('Require --train train.csv --evaluation evaluation.csv [--key canonical_id] [--group scaffold]')
    const result = auditSplit(await readCsv(args.train), await readCsv(args.evaluation), args.key ?? 'id', args.group)
    if (!result.passesDeclaredDisjointness) process.exitCode = 2
    return result
  })
}
