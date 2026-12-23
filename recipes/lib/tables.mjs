import { readFile } from 'node:fs/promises'

/** Small RFC-4180-style CSV reader; no chemistry or model dependencies. */
export function parseCsv(text) {
  const rows = []
  let row = [], field = '', quoted = false, closed = false
  text = text.replace(/^\uFEFF/, '')
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 1 } else { quoted = false; closed = true }
      } else field += ch
    } else if (ch === '"' && field === '' && !closed) {
      quoted = true
    } else if (ch === ',' || ch === '\n' || ch === '\r') {
      row.push(field); field = ''; closed = false
      if (ch !== ',') {
        if (ch === '\r' && text[i + 1] === '\n') i += 1
        if (row.length > 1 || row.some(value => value !== '')) rows.push(row)
        row = []
      }
    } else {
      if (closed || ch === '"') throw new Error('Malformed CSV quoting')
      field += ch
    }
  }
  if (quoted) throw new Error('Unclosed CSV quoted field')
  if (field !== '' || row.length || closed) { row.push(field); rows.push(row) }
  if (!rows.length) throw new Error('CSV is empty')
  const headers = rows.shift()
  if (new Set(headers).size !== headers.length || headers.some(header => !header.trim())) throw new Error('CSV headers must be non-empty and unique')
  return rows.map((values, index) => {
    if (values.length !== headers.length) throw new Error(`CSV row ${index + 2} has ${values.length} fields; expected ${headers.length}`)
    return Object.fromEntries(headers.map((header, i) => [header, values[i]]))
  })
}

export async function readCsv(file) { return parseCsv(await readFile(file, 'utf8')) }

export function indexRows(rows, key, label = 'table') {
  if (!rows.length) throw new Error(`${label} has no data rows`)
  const result = new Map()
  for (const row of rows) {
    if (!Object.hasOwn(row, key)) throw new Error(`${label} has no "${key}" column`)
    const id = row[key]
    if (!id?.trim()) throw new Error(`${label} contains an empty ID`)
    if (result.has(id)) throw new Error(`${label} contains duplicate ID "${id}"`)
    result.set(id, row)
  }
  return result
}

export function finiteNumber(value, label) {
  if (typeof value !== 'string' || !value.trim() || !Number.isFinite(Number(value))) throw new Error(`${label} must be finite numeric data`)
  return Number(value)
}

export function parseArgs(argv, allowed) {
  const result = {}
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]?.replace(/^--/, '')
    if (!argv[i]?.startsWith('--') || !allowed.includes(key) || argv[i + 1] === undefined || argv[i + 1].startsWith('--')) throw new Error(`Expected --${allowed.join(' VALUE, --')} VALUE`)
    if (Object.hasOwn(result, key)) throw new Error(`Duplicate option --${key}`)
    result[key] = argv[i + 1]
  }
  return result
}

export async function runCli(fn) {
  try { process.stdout.write(`${JSON.stringify(await fn(), null, 2)}\n`) }
  catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1 }
}
