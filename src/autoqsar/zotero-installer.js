import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as localExtensions from './extensions.js'
import { resolveAutoqsarHome } from './bootstrap.js'

/**
 * Optional, user-consented installation of the third-party Zotero MCP server.
 *
 * Zotero MCP (https://github.com/54yyyu/zotero-mcp) is MIT-licensed. QSAR-Evo does NOT bundle or redistribute it:
 * on an explicit click the user's own machine downloads one fixed, hash-checked release from PyPI into a private
 * virtual environment inside the application's data folder. Nothing installs on its own, and the install can be removed
 * from the same place. See third-party-licenses/zotero-mcp-NOTICE.md.
 */
export const ZOTERO_MCP = Object.freeze({
  title: 'Zotero MCP',
  package: 'zotero-mcp-server',
  version: '0.13.2',
  wheel: 'zotero_mcp_server-0.13.2-py3-none-any.whl',
  sha256: '40e334536dbc30c94b9a4ae60257bbf765ca9238bb635e82094b8456c07004e1',
  size: 547_690,
  license: 'MIT',
  copyright: 'Copyright (c) 2025 Zotero MCP Contributors',
  homepage: 'https://github.com/54yyyu/zotero-mcp',
  licenseUrl: 'https://github.com/54yyyu/zotero-mcp/blob/main/LICENSE',
  pypiUrl: 'https://pypi.org/project/zotero-mcp-server/',
  pythonMin: Object.freeze([3, 10]),
  serverName: 'zotero',
  args: Object.freeze(['serve']),
})

const WINDOWS = process.platform === 'win32'
const TTL_MS = 30_000
const MAX_LOG = 300

export class InstallError extends Error {
  constructor(message, status = 500) { super(message); this.name = 'InstallError'; this.status = status }
}

export const toolsDirectory = home => path.join(home, 'autoqsar', 'tools', 'zotero-mcp')
const venvDirectory = home => path.join(toolsDirectory(home), 'venv')
const binDirectory = home => path.join(venvDirectory(home), WINDOWS ? 'Scripts' : 'bin')
export const managedExecutable = home => path.join(binDirectory(home), WINDOWS ? 'zotero-mcp.exe' : 'zotero-mcp')
const managedPython = home => path.join(binDirectory(home), WINDOWS ? 'python.exe' : 'python')

/** Spawn without a shell, so no argument is ever interpreted by one. Resolves with the exit code and combined output. */
export function defaultRun(command, args, { cwd = os.tmpdir(), timeoutMs = 120_000, onLine, env } = {}) {
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(command, args, { cwd, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NoDefaultCurrentDirectoryInExePath: '1', PIP_DISABLE_PIP_VERSION_CHECK: '1', PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', ...env } })
    } catch (error) { reject(error); return }
    let output = '', pending = '', timedOut = false
    const take = chunk => {
      const text = chunk.toString('utf8')
      output += text
      if (output.length > 200_000) output = output.slice(-100_000)
      pending += text
      const lines = pending.split(/\r?\n/)
      pending = lines.pop()
      for (const line of lines) if (line.trim()) onLine?.(line)
    }
    child.stdout.on('data', take); child.stderr.on('data', take)
    const timer = setTimeout(() => { timedOut = true; child.kill() }, timeoutMs)
    timer.unref?.()
    child.on('error', error => { clearTimeout(timer); reject(error) })
    child.on('close', code => { clearTimeout(timer); if (pending.trim()) onLine?.(pending); resolve({ code: timedOut ? -1 : code, stdout: output, timedOut }) })
  })
}

const lastLine = text => String(text).split(/\r?\n/).map(line => line.trim()).filter(Boolean).at(-1) ?? ''
const compareVersions = (a, b) => { for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] ?? 0) - (b[i] ?? 0); if (d) return d } return 0 }
const sameFile = (a, b) => path.resolve(String(a)) === path.resolve(String(b)) || (WINDOWS && path.resolve(String(a)).toLowerCase() === path.resolve(String(b)).toLowerCase())

const STORE_STUB = /[\\/]Microsoft[\\/]WindowsApps[\\/]/i
const UNC = /^[\\/]{2}/
// Newer interpreters often lack prebuilt wheels for some dependencies, so versions below this are preferred.
const PREFERRED_BELOW = [3, 14]
const POSIX_PYTHONS = ['/usr/bin/python3', '/usr/local/bin/python3', '/opt/homebrew/bin/python3', '/opt/local/bin/python3']

/** PEP 514 registrations (python.org, Anaconda, Miniconda, ...), read as UTF-8 through PowerShell. */
async function registryPythons(run) {
  const script = "$ErrorActionPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; foreach ($k in 'HKLM:\\SOFTWARE\\Python\\*\\*\\InstallPath','HKCU:\\SOFTWARE\\Python\\*\\*\\InstallPath','HKLM:\\SOFTWARE\\WOW6432Node\\Python\\*\\*\\InstallPath') { Get-ItemProperty $k | ForEach-Object { if ($_.ExecutablePath) { $_.ExecutablePath } elseif ($_.'(default)') { Join-Path $_.'(default)' 'python.exe' } } }"
  try {
    const result = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeoutMs: 15_000 })
    return result.code === 0 ? String(result.stdout).split(/\r?\n/).map(line => line.trim()).filter(Boolean) : []
  } catch { return [] }
}
/** Usual per-user and machine-wide install folders, for Pythons that are not on PATH (typical of conda). */
function knownWindowsPythons(env, exists, readdir) {
  const files = []
  for (const root of [env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'Python'), env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean)) {
    try { for (const entry of readdir(root)) if (/^Python3\d+/i.test(entry)) files.push(path.join(root, entry, 'python.exe')) } catch { /* folder absent */ }
  }
  for (const root of [env.ProgramData, env.USERPROFILE, env.LOCALAPPDATA].filter(Boolean)) {
    for (const name of ['anaconda3', 'miniconda3', 'miniforge3', 'mambaforge', 'Anaconda3', 'Miniconda3']) files.push(path.join(root, name, 'python.exe'))
  }
  return files.filter(file => exists(file))
}

/**
 * The newest Python that is new enough. It is looked for on PATH, in the registry and in the usual install folders,
 * because a conda Python is often on none of the paths a desktop application inherits. `extra` limits the search to
 * a path the user named. The real executable path is returned so a launcher alias cannot change meaning later.
 */
export async function findPython({ run = defaultRun, platform = process.platform, pin = ZOTERO_MCP, env = process.env, extra = [], exists = fs.existsSync, readdir = fs.readdirSync } = {}) {
  const found = [], seen = new Set()
  const consider = async (command, prefix = []) => {
    const key = [command, ...prefix].join('\0').toLowerCase()
    if (seen.has(key) || STORE_STUB.test(command) || UNC.test(command)) return
    seen.add(key)
    try {
      const result = await run(command, [...prefix, '-c', 'import sys, json; print(json.dumps({"v": list(sys.version_info[:3]), "exe": sys.executable}))'], { timeoutMs: 10_000 })
      if (result.code !== 0) return
      const info = JSON.parse(lastLine(result.stdout))
      if (Array.isArray(info.v) && typeof info.exe === 'string' && path.isAbsolute(info.exe) && !UNC.test(info.exe) && compareVersions(info.v, pin.pythonMin) >= 0 && !found.some(item => sameFile(item.command, info.exe))) found.push({ command: info.exe, version: info.v.join('.'), parts: info.v })
    } catch { /* not installed, a store alias, or not runnable: try the next candidate */ }
  }
  if (extra.length) { for (const file of extra) await consider(file) } else {
    const onPath = platform === 'win32' ? [['py', ['-3']], ['python', []], ['python3', []]] : [['python3', []], ['python', []]]
    for (const [command, prefix] of onPath) await consider(command, prefix)
    const listed = platform === 'win32' ? await run('where', ['python', 'python3'], { timeoutMs: 6000 }).catch(() => null) : null
    for (const file of String(listed?.stdout ?? '').split(/\r?\n/).map(line => line.trim()).filter(line => path.isAbsolute(line))) await consider(file)
    if (platform === 'win32') { for (const file of await registryPythons(run)) await consider(file); for (const file of knownWindowsPythons(env, exists, readdir)) await consider(file) }
    else for (const file of POSIX_PYTHONS) if (exists(file)) await consider(file)
  }
  const preferred = found.filter(item => compareVersions(item.parts, PREFERRED_BELOW) < 0)
  const best = (preferred.length ? preferred : found).sort((a, b) => compareVersions(b.parts, a.parts))[0]
  return best ? { command: best.command, version: best.version } : null
}

/** zotero-mcp executables the user already has on PATH (not the one this application manages). */
export async function findExistingExecutables({ run = defaultRun, platform = process.platform, exclude } = {}) {
  try {
    const result = platform === 'win32' ? await run('where', ['zotero-mcp'], { timeoutMs: 6000 }) : await run('which', ['-a', 'zotero-mcp'], { timeoutMs: 6000 })
    if (result.code !== 0) return []
    return [...new Set(String(result.stdout).split(/\r?\n/).map(line => line.trim()).filter(Boolean))]
      .filter(file => path.isAbsolute(file) && fs.existsSync(file) && !(exclude && sameFile(file, exclude)))
  } catch { return [] }
}

let job = null
let jobPromise = Promise.resolve()
let cache = null
let probing = null
let probeStartedAt = 0

const publicJob = value => value && { id: value.id, state: value.state, step: value.step, started_at: value.started_at, ended_at: value.ended_at ?? null, error: value.error ?? null, log: value.log.slice(-40) }
const publicPin = (pin = ZOTERO_MCP) => ({ title: pin.title, package: pin.package, version: pin.version, size: pin.size, license: pin.license, copyright: pin.copyright, homepage: pin.homepage, licenseUrl: pin.licenseUrl, pypiUrl: pin.pypiUrl, pythonMin: [...pin.pythonMin] })

/**
 * What the interface needs to offer the right choice. Probing for Python can take a couple of seconds, so it runs in the
 * background and is cached for `ttlMs`; a caller that cannot wait gets the quick facts with `probing: true` and asks again
 * later. Refreshes requested within a few seconds of a running or fresh probe share it instead of spawning another.
 */
export async function status({ home = resolveAutoqsarHome(), run = defaultRun, pin = ZOTERO_MCP, fresh = false, waitMs = 20_000, ttlMs = TTL_MS } = {}) {
  const quick = () => ({ pinned: publicPin(pin), managed: managedStatus(home), job: publicJob(job) })
  const stale = !cache || Date.now() - cache.at >= ttlMs || cache.home !== home
  if (fresh || stale) {
    const recent = probing && Date.now() - probeStartedAt < 5_000
    if (!probing || (!recent && (fresh || stale))) {
      probeStartedAt = Date.now()
      const started = (async () => {
        const [python, existing] = await Promise.all([findPython({ run, pin }), findExistingExecutables({ run, exclude: managedExecutable(home) })])
        return { python, existing }
      })()
      const mine = started.then(value => { if (probing === mine) { cache = { at: Date.now(), home, value }; probing = null } return value }, () => { if (probing === mine) probing = null; return { python: null, existing: [] } })
      probing = mine
    }
    const value = await Promise.race([probing, new Promise(resolve => { const timer = setTimeout(() => resolve(null), waitMs); timer.unref?.() })])
    return value ? { ...quick(), ...value } : { ...quick(), python: null, existing: [], probing: true }
  }
  return { ...quick(), ...cache.value }
}
const completionMarker = home => path.join(toolsDirectory(home), '.complete')
/** Installed means the last step finished: the command alone could belong to an interrupted install. */
function managedStatus(home) {
  const executable = managedExecutable(home)
  let marker = null
  try { marker = JSON.parse(fs.readFileSync(completionMarker(home), 'utf8')) } catch { /* no marker */ }
  const installed = Boolean(marker?.version) && fs.existsSync(executable)
  return { installed, version: installed ? marker.version : null, executable: installed ? executable : null, incomplete: !installed && fs.existsSync(toolsDirectory(home)) }
}
export const clearStatusCache = () => { cache = null; probing = null }

function describeFailure(label, result) {
  const tail = String(result.stdout ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(-3).join(' | ')
  return `${label} ${result.timedOut ? 'timed out' : `failed (exit code ${result.code})`}${tail ? `: ${tail.slice(0, 400)}` : ''}`
}

/** Removal can fail while the application (or antivirus) holds a file open; retry briefly, then say so. */
const removeTree = target => fs.rmSync(target, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 })

async function performInstall({ home, run, pin, pipArgs, pythonPath }) {
  const note = line => { job.log.push(line); if (job.log.length > MAX_LOG) job.log.splice(0, job.log.length - MAX_LOG) }
  const step = (name, line) => { job.step = name; note(`== ${line}`) }
  const exec = async (label, command, args, options) => {
    const result = await run(command, args, { ...options, onLine: note })
    if (result.code !== 0) throw new InstallError(describeFailure(label, result))
    return result
  }
  const directory = toolsDirectory(home), venv = venvDirectory(home), downloads = path.join(directory, 'download')
  step('python', `Looking for Python ${pin.pythonMin.join('.')} or newer`)
  const python = await findPython({ run, pin, extra: pythonPath ? [pythonPath] : [] })
  if (!python) throw new InstallError(pythonPath ? `The Python you named is not usable or is older than ${pin.pythonMin.join('.')}.` : `Python ${pin.pythonMin.join('.')} or newer was not found. Install Python (or name its path), then try again.`, 412)
  note(`Using Python ${python.version} (${python.command})`)
  // Only this application's own folder is ever removed or created, and only a leftover from an unfinished try is cleared.
  try { removeTree(directory) } catch { throw new InstallError('A leftover folder from an earlier try is in use and could not be cleared. Quit the application completely, then try again.', 409) }
  fs.mkdirSync(downloads, { recursive: true, mode: 0o700 })
  // Isolated mode: pip ignores PIP_* variables and user pip.ini, and python ignores PYTHONPATH and user site-packages, so
  // neither can redirect the package index or inject code. HTTP(S) proxy variables still apply. Tests pass their own index.
  const indexArgs = pipArgs.length ? [] : ['--index-url', 'https://pypi.org/simple']
  const pip = ['-I', '-m', 'pip', '--isolated']
  try {
    step('venv', 'Creating a private virtual environment')
    await exec('Creating the virtual environment', python.command, ['-I', '-m', 'venv', venv], { timeoutMs: 180_000 })
    const py = managedPython(home)
    step('download', `Downloading ${pin.package} ${pin.version} from the package index`)
    await exec('Downloading the package', py, [...pip, 'download', '--no-deps', '--only-binary=:all:', '--no-input', '--disable-pip-version-check', ...indexArgs, '--dest', downloads, `${pin.package}==${pin.version}`, ...pipArgs], { timeoutMs: 300_000 })
    step('verify', 'Checking the package against its pinned SHA-256')
    const wheel = path.join(downloads, pin.wheel)
    if (!fs.existsSync(wheel)) throw new InstallError(`The expected file ${pin.wheel} was not downloaded; nothing was installed.`)
    const digest = createHash('sha256').update(fs.readFileSync(wheel)).digest('hex')
    if (digest !== pin.sha256) throw new InstallError('The downloaded package does not match the pinned SHA-256; nothing was installed.')
    note(`SHA-256 verified: ${digest.slice(0, 16)}…`)
    step('install', 'Installing the verified package; its dependencies come from the package index as prebuilt wheels')
    await exec('Installing the package', py, [...pip, 'install', '--only-binary=:all:', '--no-input', '--disable-pip-version-check', ...indexArgs, wheel, ...pipArgs], { timeoutMs: 900_000 })
    step('check', 'Checking the installed command')
    const executable = managedExecutable(home)
    if (!fs.existsSync(executable)) throw new InstallError('The zotero-mcp command was not created.')
    const check = await run(executable, ['version'], { timeoutMs: 60_000, onLine: note })
    if (check.code !== 0 || !String(check.stdout).includes(pin.version)) throw new InstallError(describeFailure('The installed command did not report the expected version; zotero-mcp version', check))
    try { removeTree(downloads) } catch { /* the wheel is only a download cache; leaving it is harmless */ }
    step('configure', 'Saving it as the "zotero" MCP server')
    const existing = job.extensions.getExtensions().mcpServers.find(server => server.name === pin.serverName)
    // An entry of that name that is not this installation's own is never overwritten (it was refused before starting);
    // this one is, so its own environment (for example a Web API key) is kept and only the command is set.
    job.extensions.saveMcpServer({
      ...(existing ? { id: existing.id, env: existing.env, enabled: true } : { env: { ZOTERO_LOCAL: 'true' }, enabled: true }),
      name: pin.serverName, transport: 'stdio', command: executable, args: [...pin.args],
    })
    // Written last: only a finished install counts as installed.
    fs.writeFileSync(completionMarker(home), JSON.stringify({ version: pin.version, package: pin.package, completed_at: new Date().toISOString() }))
    step('done', 'Installed. Restart the application to connect.')
  } catch (error) {
    // The saved server entry (written only in the step before the marker) goes with the folder it points at.
    try { const entry = job.extensions.getExtensions().mcpServers.find(server => server.name === pin.serverName); if (entry && sameFile(entry.command ?? '', managedExecutable(home)) && !fs.existsSync(completionMarker(home))) job.extensions.removeMcpServer(entry.id) } catch { /* nothing saved */ }
    try { removeTree(directory) } catch { /* in use: it is reported as unfinished and cleared by the next try */ }
    throw error
  }
}

/** Starts the installation in the background and returns at once; poll {@link status} for progress. */
export function startInstall({ accept, version, python: pythonPath, home = resolveAutoqsarHome(), run = defaultRun, pin = ZOTERO_MCP, pipArgs = [], extensions = localExtensions } = {}) {
  if (accept !== true) throw new InstallError('Installing needs your explicit confirmation.', 400)
  if (version !== pin.version) throw new InstallError(`This build installs ${pin.package} ${pin.version} only. Reload the page and review it again.`, 400)
  if (job?.state === 'running') throw new InstallError('An installation is already running.', 409)
  if (pythonPath !== undefined && pythonPath !== '') {
    const named = typeof pythonPath === 'string' && path.isAbsolute(pythonPath) && !UNC.test(pythonPath) && /^python[\d.]*(\.exe)?$/i.test(path.basename(pythonPath))
    let file = false
    try { file = named && fs.statSync(pythonPath).isFile() } catch { /* not there */ }
    if (!file) throw new InstallError('Name the full path of an existing python executable on this computer, or leave it empty.', 400)
  }
  if (managedStatus(home).installed) throw new InstallError('Zotero MCP is already installed here. Remove it first if you want to install it again.', 409)
  const entry = extensions.getExtensions().mcpServers.find(server => server.name === pin.serverName)
  if (entry && !sameFile(entry.command ?? '', managedExecutable(home))) throw new InstallError('A server named "zotero" is already configured. Edit or remove it first so its settings are not overwritten.', 409)
  job = { id: `install_${Date.now().toString(36)}`, state: 'running', step: 'python', started_at: new Date().toISOString(), log: [], extensions }
  const current = job
  jobPromise = performInstall({ home, run, pin, pipArgs, pythonPath: pythonPath || undefined }).then(() => {
    current.state = 'done'; current.ended_at = new Date().toISOString()
  }, error => {
    current.state = 'failed'; current.ended_at = new Date().toISOString()
    current.error = String(error?.message ?? error).slice(0, 600)
    current.log.push(`!! ${current.error}`)
  }).finally(() => clearStatusCache())
  return publicJob(current)
}
export const installFinished = () => jobPromise

/** Removes the application's own copy and, if it points at that copy, its MCP entry. A user's own "zotero" entry is kept. */
export function uninstall({ home = resolveAutoqsarHome(), extensions = localExtensions, pin = ZOTERO_MCP } = {}) {
  if (job?.state === 'running') throw new InstallError('An installation is running; wait for it to finish.', 409)
  const executable = managedExecutable(home)
  const entry = extensions.getExtensions().mcpServers.find(server => server.name === pin.serverName)
  const own = Boolean(entry && sameFile(entry.command ?? '', executable))
  // Files first, and only if nothing is running from them: after a restart the Zotero MCP server holds its program files
  // open (Windows refuses to write to or delete a running program). Probing first means nothing is half-deleted, the
  // entry never points at a half-removed copy, and the install keeps working until it can really be removed.
  // Only Windows refuses to delete a running program; elsewhere the venv's python is a symlink to the system interpreter, which must never be opened for writing.
  const inUse = file => { if (!WINDOWS) return false; try { fs.closeSync(fs.openSync(file, 'r+')); return false } catch (error) { return ['EBUSY', 'EPERM', 'EACCES', 'ETXTBSY'].includes(error.code) } }
  const busy = new InstallError('Zotero MCP is in use and could not be removed. Quit the application completely (including its tray icon), then try again.', 409)
  if ([executable, managedPython(home)].some(inUse)) throw busy
  try { removeTree(venvDirectory(home)); removeTree(toolsDirectory(home)) } catch { throw busy }
  if (own) extensions.removeMcpServer(entry.id)
  job = null
  clearStatusCache()
  return { removed: true, server_removed: own, server_kept: Boolean(entry && !own), requiresRestart: true }
}
