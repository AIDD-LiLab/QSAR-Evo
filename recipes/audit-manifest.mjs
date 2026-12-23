import { readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fingerprint } from './fingerprint.mjs'
import { parseArgs, runCli } from './lib/tables.mjs'

export async function auditManifest(manifest, workspace) {
  const required = ['runId', 'status', 'command', 'seed', 'environment', 'startedAt', 'endedAt', 'evaluationContract', 'files']
  const missing = required.filter(key => !Object.hasOwn(manifest, key) || manifest[key] === null || manifest[key] === '')
  if (missing.length) throw new Error(`Manifest is missing: ${missing.join(', ')}`)
  if (!['completed', 'failed', 'cancelled', 'did-not-run'].includes(manifest.status)) throw new Error('Invalid manifest status')
  if (!Array.isArray(manifest.files) || !manifest.files.length) throw new Error('Manifest files must be a non-empty array')
  const root = await realpath(workspace), files = []
  for (const entry of manifest.files) {
    if (!entry.path || path.isAbsolute(entry.path) || !/^[a-f0-9]{64}$/i.test(entry.sha256 ?? '')) throw new Error('Manifest files need relative path and SHA256')
    const resolved = await realpath(path.resolve(root, entry.path))
    const relative = path.relative(root, resolved)
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error('Manifest file escapes the declared workspace')
    const actual = await fingerprint(resolved)
    files.push({ path: entry.path, role: entry.role ?? 'unspecified', matches: actual.sha256.toLowerCase() === entry.sha256.toLowerCase(), bytes: actual.bytes, actualSha256: actual.sha256 })
  }
  return {
    runId: manifest.runId, declaredStatus: manifest.status, files,
    allFilesMatch: files.every(entry => entry.matches),
    commandExecuted: false,
    limitation: 'Checks required metadata and current artifact bytes only. It never executes the recorded command, authenticates its provenance, or verifies the scientific claim. Distinguish frozen replay, saved-weight inference, and refitting in evaluationContract.',
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(async () => {
    const args = parseArgs(process.argv.slice(2), ['manifest', 'workspace'])
    if (!args.manifest || !args.workspace) throw new Error('Require --manifest manifest.json --workspace WORKSPACE')
    const result = await auditManifest(JSON.parse(await readFile(args.manifest, 'utf8')), args.workspace)
    if (!result.allFilesMatch) process.exitCode = 2
    return result
  })
}
