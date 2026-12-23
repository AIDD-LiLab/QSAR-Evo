import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runCli } from './lib/tables.mjs'

export async function fingerprint(file) {
  const before = await stat(file)
  if (!before.isFile()) throw new Error('Fingerprint input must be a regular file')
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  const after = await stat(file)
  if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) throw new Error('File changed while computing its fingerprint')
  return { path: file, bytes: after.size, sha256: hash.digest('hex') }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(async () => {
    if (process.argv.length < 3) throw new Error('Usage: node fingerprint.mjs FILE [FILE ...]')
    return {
      generatedAt: new Date().toISOString(),
      runtime: { node: process.version, platform: process.platform, architecture: process.arch },
      files: await Promise.all(process.argv.slice(2).map(fingerprint)),
      limitation: 'Hashes identify bytes; they do not prove dataset provenance, permissions, or scientific correctness. No environment variables are collected.',
    }
  })
}
