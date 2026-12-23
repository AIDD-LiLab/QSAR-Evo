import assert from 'node:assert/strict'
import test from 'node:test'
import {
  encodeWindowsOpenCommand,
  removeLegacyMarketDependency,
  removeLegacyMarketNavIcon,
  patchWindowsPathOpener,
} from '../scripts/prepare-dependencies.mjs'

const ORIGINAL = `async function openWindowsPath(path, signal, run) {
\tawait run("powershell.exe", [
\t\t"-NoProfile",
\t\t"-Command",
\t\t\`Invoke-Item -LiteralPath \${powershellLiteral(path)}\`
\t], signal);
}`

test('Windows path opener uses a UTF-16LE encoded PowerShell command', () => {
  const encoded = encodeWindowsOpenCommand("C:\\\u9879\u76ee\\Researcher's file.txt")
  assert.equal(
    Buffer.from(encoded, 'base64').toString('utf16le'),
    "Invoke-Item -LiteralPath 'C:\\\u9879\u76ee\\Researcher''s file.txt'",
  )
})

test('dependency patch replaces exactly the pinned Windows path opener', () => {
  const patched = patchWindowsPathOpener(`before\n${ORIGINAL}\nafter`)
  assert.match(patched, /Buffer\.from\(command, "utf16le"\)/)
  assert.match(patched, /"-EncodedCommand"/)
  assert.doesNotMatch(patched, /"-Command",/)
  assert.equal(patchWindowsPathOpener(patched), patched)
})

test('dependency patch fails loudly when upstream implementation drifts', () => {
  assert.throws(
    () => patchWindowsPathOpener('async function openWindowsPath() {}'),
    /Expected exactly one/,
  )
})

test('dependency preparation removes legacy market navigation and leaves fresh clients untouched', () => {
  const fresh = 'before\n\t\tfunction navIcon(id) {\n\t\t\tif (id === "models") return modelIcon\n\t\t}\nafter'
  const legacy = fresh.replace('\t\t\tif (id === "models")', '\t\t\tif (id === "market") return oldMarketIcon;\n\t\t\tif (id === "models")')
  assert.equal(removeLegacyMarketNavIcon(legacy), fresh)
  assert.equal(removeLegacyMarketNavIcon(fresh), fresh)
  assert.throws(() => removeLegacyMarketNavIcon('if (id === "market") unknown upstream format'), /Unrecognized/)
})

test('dependency preparation strips historical dshmarket manifest injection without changing other dependencies', () => {
  const source = JSON.stringify({ name: '@deepseek-ai/dsh', dependencies: { commander: '^15.0.0', dshmarket: '1.40.0' } }, null, 2)
  const cleaned = removeLegacyMarketDependency(source)
  assert.deepEqual(JSON.parse(cleaned).dependencies, { commander: '^15.0.0' })
  assert.equal(removeLegacyMarketDependency(cleaned), cleaned)
  assert.throws(() => removeLegacyMarketDependency('{"name":"unrelated","dependencies":{}}'), /Expected/)
})

test('a source checkout prepares the Windows Node copy without a license file, while packaging requires one', async t => {
  const { mkdtempSync, writeFileSync, existsSync, readFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const path = await import('node:path')
  const { prepareWindowsNode } = await import('../scripts/prepare-dependencies.mjs')
  const dir = mkdtempSync(path.join(tmpdir(), 'qsar-node-license-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  // The Node.js installer for Windows ships node.exe without a LICENSE file beside it.
  const executablePath = path.join(dir, 'installed', 'node.exe')
  const { mkdirSync } = await import('node:fs')
  mkdirSync(path.dirname(executablePath), { recursive: true })
  writeFileSync(executablePath, 'node binary')
  const outputPath = path.join(dir, 'assets', 'dsh-node.exe'), licenseOutputPath = path.join(dir, 'licenses', 'nodejs-LICENSE')
  const warnings = []
  prepareWindowsNode({ platform: 'win32', executablePath, outputPath, licenseOutputPath, warn: message => warnings.push(message) })
  assert.equal(readFileSync(outputPath, 'utf8'), 'node binary')
  assert.equal(existsSync(licenseOutputPath), false)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /running from source is unaffected/)
  assert.throws(() => prepareWindowsNode({ platform: 'win32', executablePath, outputPath, licenseOutputPath, requireLicense: true }), /Could not find the Node\.js license/)

  writeFileSync(path.join(dir, 'installed', 'LICENSE'), 'node license')
  const quiet = []
  prepareWindowsNode({ platform: 'win32', executablePath, outputPath, licenseOutputPath, requireLicense: true, warn: message => quiet.push(message) })
  assert.equal(readFileSync(licenseOutputPath, 'utf8'), 'node license')
  assert.deepEqual(quiet, [])

  const untouched = path.join(dir, 'other', 'dsh-node.exe')
  prepareWindowsNode({ platform: 'linux', executablePath, outputPath: untouched, licenseOutputPath })
  assert.equal(existsSync(untouched), false, 'Other platforms need no Node copy')
})
