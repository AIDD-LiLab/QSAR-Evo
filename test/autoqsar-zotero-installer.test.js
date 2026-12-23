import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import test from 'node:test'
import {
  ZOTERO_MCP, clearStatusCache, defaultRun, findExistingExecutables, findPython, installFinished, managedExecutable, startInstall, status, toolsDirectory, uninstall,
} from '../src/autoqsar/zotero-installer.js'
import { getExtensions, saveMcpServer } from '../src/autoqsar/extensions.js'

// The third-party Zotero MCP (MIT) is never bundled: the user's machine downloads one fixed, hash-checked release
// into a private virtual environment after an explicit acceptance. Nothing here touches the network or a real library.
function appHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-zotero-install-'))
  const previous = process.env.AUTOQSAR_HOME
  process.env.AUTOQSAR_HOME = home
  t.after(() => { if (previous === undefined) delete process.env.AUTOQSAR_HOME; else process.env.AUTOQSAR_HOME = previous; fs.rmSync(home, { recursive: true, force: true }) })
  return home
}
const wheelBytes = Buffer.from('not really a wheel, only bytes whose hash is pinned in this test')
const testPin = { ...ZOTERO_MCP, sha256: createHash('sha256').update(wheelBytes).digest('hex'), size: wheelBytes.length }

/** A scripted stand-in for spawning processes: it records every command and creates the files a real pip/venv would. */
function scripted(home, { version = [3, 12, 1], bytes = wheelBytes, fail, existing = [] } = {}) {
  const calls = []
  const venv = path.dirname(path.dirname(managedExecutable(home)))
  const run = async (command, args, options = {}) => {
    calls.push({ command, args, options })
    options.onLine?.(`output of ${path.basename(command)}`)
    const text = args.join(' ')
    if (fail && args.includes(fail)) return { code: 1, stdout: `ERROR: ${fail} went wrong` }
    if (args.some(arg => String(arg).includes('sys.version_info'))) return { code: 0, stdout: `${JSON.stringify({ v: version, exe: process.platform === 'win32' ? 'C:/Python/python.exe' : '/usr/bin/python3' })}\n` }
    if ((command === 'where' || command === 'which') && args.includes('zotero-mcp')) return { code: existing.length ? 0 : 1, stdout: existing.join('\n') }
    if (args.includes('venv')) { fs.mkdirSync(path.dirname(managedExecutable(home)), { recursive: true }); fs.writeFileSync(path.join(path.dirname(managedExecutable(home)), process.platform === 'win32' ? 'python.exe' : 'python'), ''); return { code: 0, stdout: '' } }
    if (args.includes('download')) { fs.writeFileSync(path.join(args[args.indexOf('--dest') + 1], testPin.wheel), bytes); return { code: 0, stdout: 'Saved wheel' } }
    if (args.includes('install')) { fs.mkdirSync(path.join(venv, 'Lib', 'site-packages', `zotero_mcp_server-${testPin.version}.dist-info`), { recursive: true }); fs.writeFileSync(managedExecutable(home), ''); return { code: 0, stdout: 'Successfully installed' } }
    if (args[0] === 'version') return { code: 0, stdout: `Zotero MCP v${testPin.version}\n` }
    return { code: 0, stdout: '' }
  }
  return { run, calls }
}
const begin = (home, harness, extra = {}) => startInstall({ accept: true, version: testPin.version, home, run: harness.run, pin: testPin, ...extra })

test('the pinned release names its license, copyright, sources and an exact hash', () => {
  assert.equal(ZOTERO_MCP.package, 'zotero-mcp-server')
  assert.match(ZOTERO_MCP.sha256, /^[0-9a-f]{64}$/)
  assert.equal(ZOTERO_MCP.wheel, `zotero_mcp_server-${ZOTERO_MCP.version}-py3-none-any.whl`)
  assert.equal(ZOTERO_MCP.license, 'MIT')
  assert.match(ZOTERO_MCP.copyright, /Zotero MCP Contributors/)
  for (const url of [ZOTERO_MCP.homepage, ZOTERO_MCP.licenseUrl, ZOTERO_MCP.pypiUrl]) assert.match(url, /^https:\/\//)
  assert.ok(Object.isFrozen(ZOTERO_MCP) && Object.isFrozen(ZOTERO_MCP.pythonMin))
  const notice = fs.readFileSync(new URL('../third-party-licenses/zotero-mcp-NOTICE.md', import.meta.url), 'utf8')
  for (const fact of [ZOTERO_MCP.sha256, ZOTERO_MCP.version, 'MIT', 'Zotero MCP Contributors', 'not part of QSAR-Evo', 'trademark']) assert.ok(notice.includes(fact), fact)
})

test('nothing installs without an explicit acceptance, for the pinned version only, one run at a time', async t => {
  const home = appHome(t)
  const harness = scripted(home)
  assert.throws(() => startInstall({ home, run: harness.run, pin: testPin, version: testPin.version }), /explicit confirmation/)
  assert.throws(() => startInstall({ home, run: harness.run, pin: testPin, version: testPin.version, accept: 'yes' }), error => error.status === 400)
  assert.throws(() => startInstall({ home, run: harness.run, pin: testPin, accept: true, version: '9.9.9' }), /installs zotero-mcp-server 0\.13\.2 only/)
  assert.equal(harness.calls.length, 0, 'A refused request runs nothing')
  assert.equal(fs.existsSync(toolsDirectory(home)), false)
  begin(home, harness)
  assert.throws(() => begin(home, harness), error => error.status === 409)
  await installFinished()
})

test('a successful install runs only fixed argument lists, verifies the hash first, and saves the MCP server', async t => {
  const home = appHome(t)
  const harness = scripted(home)
  const started = begin(home, harness)
  assert.equal(started.state, 'running')
  await installFinished()
  const result = (await status({ home, run: harness.run, pin: testPin, fresh: true })).job
  assert.equal(result.state, 'done', result.error ?? '')
  const names = harness.calls.map(call => `${path.basename(call.command)} ${call.args.filter(arg => !String(arg).includes(path.sep)).slice(0, 6).join(' ')}`)
  const download = harness.calls.find(call => call.args.includes('download'))
  const destination = download.args[download.args.indexOf('--dest') + 1]
  assert.deepEqual(download.args, ['-I', '-m', 'pip', '--isolated', 'download', '--no-deps', '--only-binary=:all:', '--no-input', '--disable-pip-version-check', '--index-url', 'https://pypi.org/simple', '--dest', destination, `${testPin.package}==${testPin.version}`],
    'An exact pin from the official index; pip and python run isolated so no PIP_* variable, pip.ini or PYTHONPATH can redirect them')
  const venvCall = harness.calls.find(call => call.args.includes('venv'))
  assert.deepEqual(venvCall.args.slice(0, 3), ['-I', '-m', 'venv'])
  const install = harness.calls.find(call => call.args.includes('install'))
  assert.deepEqual(install.args.slice(0, 5), ['-I', '-m', 'pip', '--isolated', 'install'])
  assert.ok(install.args.includes('--index-url'), 'Dependencies come from the same pinned index')
  assert.ok(install.args.includes('--only-binary=:all:'), 'No source build scripts from the package index are run')
  assert.ok(String(install.args.find(arg => String(arg).endsWith('.whl'))).endsWith(testPin.wheel), 'Installs the verified file, not a fresh download by name')
  assert.ok(harness.calls.every(call => Array.isArray(call.args) && !/shell/i.test(JSON.stringify(call.options))), 'Arguments are lists, never a shell string')
  assert.ok(names.findIndex(name => name.includes('download')) < names.findIndex(name => name.includes('install')), 'Verification sits between download and install')
  const saved = getExtensions().mcpServers.find(server => server.name === 'zotero')
  assert.equal(saved.command, managedExecutable(home))
  assert.deepEqual(saved.args, ['serve'])
  assert.deepEqual(Object.keys(saved.env), ['ZOTERO_LOCAL'])
  assert.equal(saved.enabled, true)
  const managed = (await status({ home, run: harness.run, pin: testPin, fresh: true })).managed
  assert.deepEqual([managed.installed, managed.version, managed.incomplete], [true, testPin.version, false])
  assert.equal(fs.existsSync(path.join(toolsDirectory(home), 'download')), false, 'The downloaded wheel is cleaned up')
})

test('a package whose hash differs from the pin is never installed and leaves nothing behind', async t => {
  const home = appHome(t)
  const harness = scripted(home, { bytes: Buffer.from('tampered bytes') })
  begin(home, harness)
  await installFinished()
  const job = (await status({ home, run: harness.run, pin: testPin, fresh: true })).job
  assert.equal(job.state, 'failed')
  assert.match(job.error, /does not match the pinned SHA-256; nothing was installed/)
  assert.equal(harness.calls.some(call => call.args.includes('install')), false, 'pip install never ran')
  assert.equal(fs.existsSync(toolsDirectory(home)), false, 'The partial environment was removed')
  assert.equal(getExtensions().mcpServers.length, 0, 'No MCP server was saved')
})

test('a failing step reports its own output, cleans up, and can be retried', async t => {
  const home = appHome(t)
  const first = scripted(home, { fail: 'download' })
  begin(home, first)
  await installFinished()
  let job = (await status({ home, run: first.run, pin: testPin, fresh: true })).job
  assert.equal(job.state, 'failed')
  assert.match(job.error, /Downloading the package failed \(exit code 1\): ERROR: download went wrong/)
  assert.ok(job.log.some(line => line.startsWith('!! ')))
  assert.equal(fs.existsSync(toolsDirectory(home)), false)
  const second = scripted(home)
  begin(home, second)
  await installFinished()
  job = (await status({ home, run: second.run, pin: testPin, fresh: true })).job
  assert.equal(job.state, 'done')
})

test('Python is required: missing or too old stops before anything is created', async t => {
  const home = appHome(t)
  for (const version of [[3, 9, 18], null]) {
    const harness = scripted(home, { version: version ?? [3, 12, 1] })
    const run = version ? harness.run : async () => ({ code: 9009, stdout: 'Python was not found' })
    begin(home, { run })
    await installFinished()
    const job = (await status({ home, run, pin: testPin, fresh: true })).job
    assert.equal(job.state, 'failed')
    assert.match(job.error, /Python 3\.10 or newer was not found/)
    assert.equal(fs.existsSync(toolsDirectory(home)), false)
  }
  assert.equal((await findPython({ run: async () => ({ code: 0, stdout: JSON.stringify({ v: [3, 10, 0], exe: '/usr/bin/python3' }) }), platform: 'linux' })).version, '3.10.0')
})

test('an existing zotero server that is not this installation is refused up front and left exactly as it was', async t => {
  const home = appHome(t)
  const mine = saveMcpServer({ name: 'zotero', transport: 'http', url: 'https://example.test/zotero-mcp', headers: { Authorization: 'Bearer user-secret' }, enabled: false })
  const harness = scripted(home)
  assert.throws(() => begin(home, harness), error => error.status === 409 && /already configured/.test(error.message))
  assert.equal(harness.calls.length, 0, 'Nothing ran')
  assert.equal(fs.existsSync(toolsDirectory(home)), false)
  const [kept] = getExtensions().mcpServers
  assert.deepEqual([kept.id, kept.transport, kept.url, kept.enabled], [mine.id, 'http', 'https://example.test/zotero-mcp', false], 'Its transport, URL and disabled state are untouched')
  assert.equal(JSON.stringify(getExtensions()).includes('user-secret'), false)
})

test('this installation\'s own entry is adopted again and keeps its id and environment', async t => {
  const home = appHome(t)
  const mine = saveMcpServer({ name: 'zotero', transport: 'stdio', command: managedExecutable(home), args: ['serve'], env: { ZOTERO_API_KEY: 'user-secret', ZOTERO_LIBRARY_ID: '123' }, enabled: false })
  const harness = scripted(home)
  begin(home, harness)
  await installFinished()
  const servers = getExtensions().mcpServers.filter(server => server.name === 'zotero')
  assert.equal(servers.length, 1)
  assert.deepEqual([servers[0].id, servers[0].enabled, servers[0].command], [mine.id, true, managedExecutable(home)])
  assert.deepEqual(Object.keys(servers[0].env).sort(), ['ZOTERO_API_KEY', 'ZOTERO_LIBRARY_ID'])
  assert.doesNotMatch(JSON.stringify(getExtensions()), /user-secret/)
})

test('a finished install is not started again, and only a completion marker counts as installed', async t => {
  const home = appHome(t)
  const harness = scripted(home)
  begin(home, harness)
  await installFinished()
  assert.ok(fs.existsSync(path.join(toolsDirectory(home), '.complete')))
  assert.throws(() => begin(home, harness), error => error.status === 409 && /already installed/.test(error.message))
  // The command without the marker is an interrupted install, not an installed one.
  fs.rmSync(path.join(toolsDirectory(home), '.complete'))
  const report = (await status({ home, run: harness.run, pin: testPin, fresh: true })).managed
  assert.deepEqual([report.installed, report.incomplete], [false, true])
  const calls = harness.calls.length
  begin(home, harness)
  await installFinished()
  assert.ok(harness.calls.length > calls, 'An unfinished folder can be installed over')
})

test('removal that cannot delete the files changes nothing else (Windows locks the image of a running program)', async t => {
  if (process.platform !== 'win32') return t.skip('A running program can be deleted on this platform')
  const home = appHome(t)
  const harness = scripted(home)
  begin(home, harness)
  await installFinished()
  // Make the managed command a real running program: after a restart this is the running Zotero MCP server.
  fs.copyFileSync(process.execPath, managedExecutable(home))
  const running = spawn(managedExecutable(home), ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore', windowsHide: true })
  const exited = new Promise(resolve => running.once('exit', resolve))
  t.after(() => running.kill())
  await new Promise(resolve => setTimeout(resolve, 600))
  assert.throws(() => uninstall({ home }), error => error.status === 409 && /in use and could not be removed/.test(error.message))
  assert.equal(getExtensions().mcpServers.length, 1, 'The server entry is still there, so it never points at a half-removed copy')
  assert.equal(fs.existsSync(path.join(toolsDirectory(home), '.complete')), true, 'The install is still recognized')
  running.kill(); await exited
  await new Promise(resolve => setTimeout(resolve, 300))
  assert.equal(uninstall({ home }).server_removed, true, 'Once the program has stopped the removal completes')
  assert.equal(fs.existsSync(toolsDirectory(home)), false)
})

test('the probe cache really expires, and a burst of refreshes shares one probe', async t => {
  const home = appHome(t)
  const harness = scripted(home)
  const probes = () => harness.calls.filter(call => call.args.some(arg => String(arg).includes('sys.version_info'))).length
  clearStatusCache()
  await status({ home, run: harness.run, pin: testPin })
  const first = probes()
  assert.ok(first > 0)
  await status({ home, run: harness.run, pin: testPin })
  assert.equal(probes(), first, 'Within the TTL the cached answer is used')
  await status({ home, run: harness.run, pin: testPin, ttlMs: 0 })
  assert.ok(probes() > first, 'After the TTL a new probe runs (installing Python later is noticed)')
  const afterExpiry = probes()
  await Promise.all([status({ home, run: harness.run, pin: testPin, fresh: true }), status({ home, run: harness.run, pin: testPin, fresh: true })])
  assert.ok(probes() - afterExpiry <= first + 1, 'Simultaneous refreshes do not multiply probes')
  clearStatusCache()
})

// Windows interpreter discovery uses Windows paths, which only exist as absolute paths on Windows.
test('python is chosen from versions wheels exist for, and a UNC, relative or missing path is never run', { skip: process.platform !== 'win32' }, async () => {
  const versions = { 'C:/py/312/python.exe': [3, 12, 8], 'C:/py/314/python.exe': [3, 14, 0], 'C:/py/310/python.exe': [3, 10, 1] }
  const run = async (command, args) => {
    if (command === 'where') return { code: 0, stdout: Object.keys(versions).join('\n') }
    const v = versions[command]
    return v && args.some(arg => String(arg).includes('sys.version_info')) ? { code: 0, stdout: JSON.stringify({ v, exe: command }) } : { code: 1, stdout: '' }
  }
  assert.equal((await findPython({ run, platform: 'win32', exists: () => false })).version, '3.12.8', 'Newest below 3.14, not the newest overall')
  const onlyNew = async (command, args) => command === 'where' ? { code: 0, stdout: 'C:/py/314/python.exe' } : (command === 'C:/py/314/python.exe' && args.some(arg => String(arg).includes('sys.version_info')) ? { code: 0, stdout: JSON.stringify({ v: [3, 14, 0], exe: command }) } : { code: 1, stdout: '' })
  assert.equal((await findPython({ run: onlyNew, platform: 'win32', exists: () => false })).version, '3.14.0', 'A newer one is still used when it is all there is')
  const ran = []
  const spy = async (command) => { ran.push(command); return { code: 1, stdout: '' } }
  await findPython({ run: spy, extra: ['\\\\attacker\\share\\python.exe', '//attacker/share/python.exe'], platform: 'win32' })
  assert.deepEqual(ran, [], 'A network path is never executed')
  const lying = async () => ({ code: 0, stdout: JSON.stringify({ v: [3, 12, 0], exe: '\\\\attacker\\share\\python.exe' }) })
  assert.equal(await findPython({ run: lying, extra: ['C:/py/312/python.exe'], platform: 'win32' }), null, 'A probed interpreter reporting a network or relative path is rejected')
})

test('a named python must be an existing local file called python', async t => {
  const home = appHome(t)
  const harness = scripted(home)
  const folder = path.join(home, 'python.exe')
  fs.mkdirSync(folder)
  const file = path.join(home, 'python3.12.exe')
  fs.writeFileSync(file, '')
  const refuse = python => assert.throws(() => begin(home, harness, { python }), error => error.status === 400, String(python))
  for (const python of ['python.exe', '\\\\host\\share\\python.exe', path.join(home, 'missing', 'python.exe'), folder, path.join(home, 'notpython.exe'), 42]) refuse(python)
  assert.equal(harness.calls.length, 0)
  begin(home, harness, { python: file })
  await installFinished()
})

test('child processes get a neutral working directory and no implicit current-directory program lookup', async () => {
  const result = await defaultRun(process.execPath, ['-e', 'console.log(process.cwd() + "|" + process.env.NoDefaultCurrentDirectoryInExePath)'], { timeoutMs: 20_000 })
  const [cwd, flag] = result.stdout.trim().split('|')
  assert.equal(fs.realpathSync(cwd).toLowerCase(), fs.realpathSync(os.tmpdir()).toLowerCase())
  assert.equal(flag, '1')
})

test('removal deletes only the managed copy and only a server entry that points at it', async t => {
  const home = appHome(t)
  const harness = scripted(home)
  begin(home, harness)
  await installFinished()
  const removed = uninstall({ home })
  assert.deepEqual([removed.removed, removed.server_removed, removed.server_kept, removed.requiresRestart], [true, true, false, true])
  assert.equal(fs.existsSync(toolsDirectory(home)), false)
  assert.equal(getExtensions().mcpServers.length, 0)
  // The user's own entry, installed elsewhere, survives a removal of the managed copy.
  saveMcpServer({ name: 'zotero', transport: 'stdio', command: 'C:/mine/zotero-mcp.exe', args: ['serve'], env: { ZOTERO_LOCAL: 'true' }, enabled: true })
  fs.mkdirSync(toolsDirectory(home), { recursive: true })
  const kept = uninstall({ home })
  assert.deepEqual([kept.server_removed, kept.server_kept], [false, true])
  assert.equal(getExtensions().mcpServers[0].command, 'C:/mine/zotero-mcp.exe')
})

test('status reports Python, an existing zotero-mcp on PATH (not the managed one) and an unfinished folder', async t => {
  const home = appHome(t)
  const found = path.join(home, 'other', 'zotero-mcp.exe')
  fs.mkdirSync(path.dirname(found), { recursive: true }); fs.writeFileSync(found, '')
  const harness = scripted(home, { existing: [found, 'relative\\zotero-mcp.exe', path.join(home, 'gone', 'zotero-mcp.exe')] })
  let report = await status({ home, run: harness.run, pin: testPin, fresh: true })
  assert.deepEqual(report.existing, [found], 'Relative and non-existent results are ignored')
  assert.equal(report.python.version, '3.12.1')
  assert.deepEqual(report.managed, { installed: false, version: null, executable: null, incomplete: false })
  assert.equal(report.pinned.license, 'MIT')
  assert.equal(JSON.stringify(report).includes('sha256'), false, 'The pin is described without internals the interface does not need')
  fs.mkdirSync(toolsDirectory(home), { recursive: true })
  assert.equal((await status({ home, run: harness.run, pin: testPin, fresh: true })).managed.incomplete, true)
  const before = harness.calls.length
  await status({ home, run: harness.run, pin: testPin })
  assert.equal(harness.calls.length, before, 'Probes are cached briefly so opening the page stays fast')
  assert.deepEqual(await findExistingExecutables({ run: harness.run, exclude: found }), [])
})

test('processes run without a shell: metacharacters stay literal', async () => {
  const result = await defaultRun(process.execPath, ['-e', 'console.log(process.argv[1])', '&& echo injected & whoami | more'], { timeoutMs: 20_000 })
  assert.equal(result.code, 0)
  assert.equal(result.stdout.trim(), '&& echo injected & whoami | more')
  const slow = await defaultRun(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { timeoutMs: 300 })
  assert.equal(slow.timedOut, true)
})

// ---------------------------------------------------------------------------------------------------------------
// The same code path with the REAL Python, venv and pip against a local stand-in wheel (no network, no real package).
function buildStandInWheel(directory, pythonCommand) {
  const python = spawnSync(pythonCommand, ['-c', `
import base64, hashlib, sys, zipfile
name = sys.argv[1]
files = {
  'zotero_mcp_server/__init__.py': 'import sys\\ndef main():\\n    print("Zotero MCP v${ZOTERO_MCP.version}" if sys.argv[1:2] == ["version"] else "stand-in server")\\n',
  'zotero_mcp_server-${ZOTERO_MCP.version}.dist-info/METADATA': 'Metadata-Version: 2.1\\nName: zotero-mcp-server\\nVersion: ${ZOTERO_MCP.version}\\n',
  'zotero_mcp_server-${ZOTERO_MCP.version}.dist-info/WHEEL': 'Wheel-Version: 1.0\\nGenerator: test\\nRoot-Is-Purelib: true\\nTag: py3-none-any\\n',
  'zotero_mcp_server-${ZOTERO_MCP.version}.dist-info/entry_points.txt': '[console_scripts]\\nzotero-mcp = zotero_mcp_server:main\\n',
}
record = []
for path, text in files.items():
    data = text.encode()
    digest = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b'=').decode()
    record.append(f'{path},sha256={digest},{len(data)}')
record.append('zotero_mcp_server-${ZOTERO_MCP.version}.dist-info/RECORD,,')
files['zotero_mcp_server-${ZOTERO_MCP.version}.dist-info/RECORD'] = '\\n'.join(record) + '\\n'
with zipfile.ZipFile(name, 'w') as archive:
    for path, text in files.items():
        archive.writestr(path, text)
`, path.join(directory, ZOTERO_MCP.wheel)], { encoding: 'utf8' })
  assert.equal(python.status, 0, python.stderr)
  return path.join(directory, ZOTERO_MCP.wheel)
}

test('end to end with real Python, venv and pip: installs, runs the command, saves the server, and removes cleanly', { timeout: 240_000 }, async t => {
  const python = await findPython()
  if (!python) return t.skip('No Python 3.10+ on this machine')
  const home = appHome(t)
  const wheels = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-standin-wheel-'))
  t.after(() => fs.rmSync(wheels, { recursive: true, force: true }))
  const wheel = buildStandInWheel(wheels, python.command)
  const pin = { ...ZOTERO_MCP, sha256: createHash('sha256').update(fs.readFileSync(wheel)).digest('hex'), size: fs.statSync(wheel).size }
  startInstall({ accept: true, version: pin.version, home, pin, pipArgs: ['--no-index', '--find-links', wheels] })
  await installFinished()
  const report = await status({ home, pin, fresh: true })
  assert.equal(report.job.state, 'done', `${report.job.error}\n${report.job.log.join('\n')}`)
  assert.deepEqual([report.managed.installed, report.managed.version], [true, pin.version])
  assert.ok(report.job.log.some(line => line.includes('SHA-256 verified')))
  const run = spawnSync(managedExecutable(home), ['version'], { encoding: 'utf8' })
  assert.match(run.stdout, new RegExp(`Zotero MCP v${pin.version.replaceAll('.', '\\.')}`))
  const saved = getExtensions().mcpServers.find(server => server.name === 'zotero')
  assert.equal(saved.command, managedExecutable(home))
  assert.equal(uninstall({ home, pin }).server_removed, true)
  assert.equal(fs.existsSync(toolsDirectory(home)), false)
})
