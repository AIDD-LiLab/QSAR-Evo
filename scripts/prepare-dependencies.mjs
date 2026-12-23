import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { prepareBranding } from './prepare-branding.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const apiProxyPath = path.join(
  root,
  'node_modules',
  '@deepseek-ai',
  'dsh-host-apiproxy',
  'lib',
  'index.js',
)
const settingsGeneralClientPath = path.join(
  root,
  'node_modules',
  '@deepseek-ai',
  'dsh-client-ui-settings-general',
  'lib',
  'client.js',
)
const dshManifestPath = path.join(root, 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
const windowsNodePath = path.join(root, 'assets', 'dsh-node.exe')
const nodeLicensePath = path.join(root, 'third-party-licenses', 'nodejs-LICENSE')

const ORIGINAL_WINDOWS_OPENER = `async function openWindowsPath(path, signal, run) {
\tawait run("powershell.exe", [
\t\t"-NoProfile",
\t\t"-Command",
\t\t\`Invoke-Item -LiteralPath \${powershellLiteral(path)}\`
\t], signal);
}`

const PATCHED_WINDOWS_OPENER = `async function openWindowsPath(path, signal, run) {
\tconst command = \`Invoke-Item -LiteralPath \${powershellLiteral(path)}\`;
\tconst encodedCommand = Buffer.from(command, "utf16le").toString("base64");
\tawait run("powershell.exe", [
\t\t"-NoLogo",
\t\t"-NoProfile",
\t\t"-NonInteractive",
\t\t"-EncodedCommand",
\t\tencodedCommand
\t], signal);
}`

export function encodeWindowsOpenCommand(targetPath) {
  const literal = `'${targetPath.replaceAll("'", "''")}'`
  const command = `Invoke-Item -LiteralPath ${literal}`
  return Buffer.from(command, 'utf16le').toString('base64')
}

export function patchWindowsPathOpener(source) {
  if (source.includes(PATCHED_WINDOWS_OPENER)) return source
  const matches = source.split(ORIGINAL_WINDOWS_OPENER).length - 1
  if (matches !== 1) {
    throw new Error(`Expected exactly one runtime Windows path opener, found ${matches}`)
  }
  return source.replace(ORIGINAL_WINDOWS_OPENER, PATCHED_WINDOWS_OPENER)
}

export function prepareApiProxy(target = apiProxyPath) {
  const source = readFileSync(target, 'utf8')
  const patched = patchWindowsPathOpener(source)
  if (patched !== source) writeFileSync(target, patched)
}

// Remove artifacts injected by older desktop releases. Fresh dependencies are
// left byte-for-byte intact; installation never adds a market dependency or UI.
export function removeLegacyMarketNavIcon(source) {
  if (!source.includes('if (id === "market")')) return source
  const pattern = /(\t\tfunction navIcon\(id\) \{\r?\n)\t\t\tif \(id === "market"\) return [\s\S]*?(?=\t\t\tif \(id === "models"\))/g
  const matches = [...source.matchAll(pattern)]
  if (matches.length !== 1) throw new Error('Unrecognized legacy desktop marketplace icon patch')
  return source.replace(pattern, '$1')
}

export function removeLegacyMarketDependency(source) {
  const manifest = JSON.parse(source)
  if (manifest.name !== '@deepseek-ai/dsh' || typeof manifest.dependencies !== 'object') {
    throw new Error('Expected the @deepseek-ai/dsh package manifest')
  }
  if (!Object.hasOwn(manifest.dependencies, 'dshmarket')) return source
  delete manifest.dependencies.dshmarket
  return JSON.stringify(manifest, null, 2) + '\n'
}

export function removeLegacyMarketplace({ client = settingsGeneralClientPath, manifest = dshManifestPath } = {}) {
  for (const [target, transform] of [[client, removeLegacyMarketNavIcon], [manifest, removeLegacyMarketDependency]]) {
    const source = readFileSync(target, 'utf8')
    const result = transform(source)
    if (source !== result) writeFileSync(target, result)
  }
}

export function findNodeLicense(executablePath = process.execPath) {
  const executableDirectory = path.dirname(executablePath)
  const candidates = [
    path.join(executableDirectory, 'LICENSE'),
    path.join(executableDirectory, 'LICENSE.md'),
    path.join(executableDirectory, '..', 'LICENSE'),
  ]
  return candidates.find(existsSync)
}

export function prepareWindowsNode({
  platform = process.platform,
  executablePath = process.execPath,
  outputPath = windowsNodePath,
  licenseOutputPath = nodeLicensePath,
  requireLicense = false,
  warn = message => console.warn(message),
} = {}) {
  if (platform !== 'win32') return
  // The Node.js installer for Windows puts no license file next to node.exe, so a source checkout must not depend on one.
  // A package that redistributes node.exe must carry it: packaging asks for it with --require-node-license.
  const licensePath = findNodeLicense(executablePath)
  if (!licensePath && requireLicense) {
    throw new Error(`Could not find the Node.js license next to ${executablePath}`)
  }

  mkdirSync(path.dirname(outputPath), { recursive: true })
  copyFileSync(executablePath, outputPath)
  if (!licensePath) {
    warn(`No Node.js license file next to ${executablePath}: running from source is unaffected; building a package needs it.`)
    return
  }
  mkdirSync(path.dirname(licenseOutputPath), { recursive: true })
  copyFileSync(licensePath, licenseOutputPath)
}

function isMainModule() {
  return process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
}

if (isMainModule()) {
  prepareApiProxy()
  removeLegacyMarketplace()
  prepareBranding()
  prepareWindowsNode({ requireLicense: process.argv.includes('--require-node-license') })
}
