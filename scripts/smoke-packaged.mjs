import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { once } from 'node:events'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const defaultAppPath = process.platform === 'win32'
  ? path.join(root, 'dist', 'win-unpacked', 'QSAR-Evo.exe')
  : process.platform === 'linux'
    ? path.join(root, 'dist', 'linux-unpacked', 'qsar-evo')
    : path.join(root, 'dist', process.arch === 'x64' ? 'mac' : 'mac-arm64', 'QSAR-Evo.app')
const appPath = process.env.PACKAGED_APP_PATH ?? defaultAppPath
const electronExecutable = process.platform === 'win32' || process.platform === 'linux'
  ? appPath
  : path.join(appPath, 'Contents', 'MacOS', 'QSAR-Evo')
const packagedResourcesRoot = process.platform === 'win32' || process.platform === 'linux'
  ? path.join(path.dirname(appPath), 'resources', 'app')
  : path.join(appPath, 'Contents', 'Resources', 'app')
const temporaryRoot = process.env.PACKAGED_APP_PATH ? undefined : mkdtempSync(path.join(os.tmpdir(), 'dsh-packaged-smoke-'))
const resourcesRoot = temporaryRoot === undefined
  ? packagedResourcesRoot
  : path.join(temporaryRoot, 'app')

if (temporaryRoot !== undefined) {
  cpSync(packagedResourcesRoot, resourcesRoot, { recursive: true })
}

const windowsNodeExecutable = path.join(resourcesRoot, 'assets', 'dsh-node.exe')
// Import the packaged implementation; the checkout's implementation would seed
// plugin URLs pointing at the development directory and hide relocation bugs.
const { startDshService } = await import(pathToFileURL(path.join(resourcesRoot, 'src/dsh-service.js')).href)
const smokeHome = mkdtempSync(path.join(os.tmpdir(), 'autoqsar-packaged-home-'))

function verifyPackagedWindowsNodePty() {
  if (process.platform !== 'win32') return

  const nodePtyPath = path.join(resourcesRoot, 'node_modules', 'node-pty')
  const script = `
const path = require('node:path')
const { loadNativeModule } = require(path.join(${JSON.stringify(nodePtyPath)}, 'lib', 'utils.js'))
const loaded = ['conpty', 'conpty_console_list'].map((name) => {
  const result = loadNativeModule(name)
  return name + '=' + result.dir
})
process.stdout.write('PACKAGED_NODE_PTY_OK ' + loaded.join(','))
`
  const result = spawnSync(windowsNodeExecutable, ['-e', script], {
    cwd: resourcesRoot,
    encoding: 'utf8',
    timeout: 15_000,
  })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim()
  if (result.error) throw result.error
  if (result.status !== 0 || !output.includes('PACKAGED_NODE_PTY_OK')) {
    throw new Error(
      `Packaged Node runtime could not load node-pty (status ${String(result.status)}): ${output}`,
    )
  }
  console.log(`packaged node-pty smoke: ${output}`)
}

function verifyPackagedWindowsAclSandbox() {
  if (process.platform !== 'win32') return

  const runner = path.join(
    resourcesRoot,
    'node_modules',
    '@deepseek-ai',
    'dsh-sandbox-windows-acl',
    'lib',
    'runner.js',
  )
  const script = `
const assert = require('node:assert/strict')
const { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } = require('node:fs')
const { spawnSync } = require('node:child_process')
const path = require('node:path')
const os = require('node:os')
const { pathToFileURL } = require('node:url')
const packagedRoot = ${JSON.stringify(resourcesRoot)}
const ownedRoot = mkdtempSync(path.join(os.tmpdir(), 'autoqsar-packaged-acl-'))
const workspace = path.join(ownedRoot, 'workspace')
const tempRoot = path.join(ownedRoot, 'read-only-temp')
const powershell = ['C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe', '-NoLogo', '-NoProfile', '-NonInteractive', '-Command']
let context
let privateTemp
function run(argv, marker) {
  const result = spawnSync(argv[0], argv.slice(1), { cwd: workspace, encoding: 'utf8', timeout: 20_000 })
  if (result.error) throw result.error
  assert.equal(result.status, 0, (result.stdout ?? '') + (result.stderr ?? ''))
  assert.ok((result.stdout ?? '').includes(marker), 'Missing confined command marker: ' + marker)
  process.stdout.write(result.stdout ?? '')
}
async function main() {
  mkdirSync(workspace)
  mkdirSync(tempRoot)
  try {
    run([process.execPath, ${JSON.stringify(runner)}, '--workspace', workspace, '--temp', tempRoot, '--mode', 'read-only', '--', ...powershell, 'Write-Output PACKAGED_ACL_POWERSHELL_OK'], 'PACKAGED_ACL_POWERSHELL_OK')

    // Exercise the real provider's session-bound materialization path. The
    // standalone read-only runner above never grants workspace/temp ACLs.
    const load = name => import(pathToFileURL(path.join(packagedRoot, 'node_modules', '@deepseek-ai', name, 'lib', 'index.js')).href)
    const { Context } = await load('cordis')
    const { default: LocalSandbox } = await load('dsh-sandbox-local')
    context = new Context()
    await context.plugin(LocalSandbox, {})
    const policy = { mode: 'workspace-write', workspaceRoot: realpathSync.native(workspace), sessionId: 'packaged-acl-smoke-' + process.pid }
    const command = "$ErrorActionPreference = 'Stop'; [System.IO.File]::WriteAllText('workspace-write.txt', 'WORKSPACE_WRITE_OK'); [System.IO.File]::WriteAllText([System.IO.Path]::Combine($env:TEMP, 'temp-write.txt'), 'TEMP_WRITE_OK'); Write-Output PACKAGED_ACL_SESSION_WRITE_OK"
    const wrapped = context.sandbox.confine([...powershell, command], policy)
    assert.equal(wrapped.enforcement, 'partial', 'Expected the real Windows ACL restricted-token backend')
    assert.ok(wrapped.argv.includes('--write-sid') && wrapped.argv.includes('--temp-write-sid'), 'Expected session-bound workspace and private-temp grants')
    privateTemp = wrapped.argv[wrapped.argv.indexOf('--temp') + 1]
    const relativeTemp = path.relative(realpathSync.native(os.tmpdir()), realpathSync.native(privateTemp))
    assert.ok(relativeTemp && relativeTemp !== '..' && !relativeTemp.startsWith('..' + path.sep) && !path.isAbsolute(relativeTemp), 'Private temp must be a child of the platform temp directory')
    assert.notEqual(realpathSync.native(privateTemp), realpathSync.native(workspace))
    run(wrapped.argv, 'PACKAGED_ACL_SESSION_WRITE_OK')
    assert.equal(readFileSync(path.join(workspace, 'workspace-write.txt'), 'utf8'), 'WORKSPACE_WRITE_OK')
    assert.equal(readFileSync(path.join(privateTemp, 'temp-write.txt'), 'utf8'), 'TEMP_WRITE_OK')
    const repeated = context.sandbox.confine([...powershell, "Write-Output ([System.IO.File]::ReadAllText('workspace-write.txt')); Write-Output ([System.IO.File]::ReadAllText([System.IO.Path]::Combine($env:TEMP, 'temp-write.txt')))"], policy)
    assert.equal(repeated.argv[repeated.argv.indexOf('--temp') + 1], privateTemp, 'The same live session reuses only its own private temp')
    run(repeated.argv, 'WORKSPACE_WRITE_OK')
    await context.fiber.dispose()
    context = undefined
    assert.equal(existsSync(privateTemp), false, 'Provider disposal must remove its private temp grant directory')
    process.stdout.write('PACKAGED_ACL_SESSION_CLEANUP_OK\\n')
  } finally {
    if (context) await context.fiber.dispose()
    if (!ownedRoot.startsWith(path.join(os.tmpdir(), 'autoqsar-packaged-acl-'))) throw new Error('Refusing cleanup outside the owned ACL smoke directory')
    rmSync(ownedRoot, { recursive: true, force: true })
  }
}
main().catch(error => {
  const describe = item => ({ name: item.name, message: item.message, ...(item.code !== undefined ? { code: item.code } : {}), ...(item.errors ? { errors: [...item.errors].map(describe) } : {}) })
  process.stderr.write(JSON.stringify(describe(error)) + '\\n')
  process.exitCode = 1
})
`
  const launcher = path.join(resourcesRoot, 'assets', 'windows-hidden-console.exe')
  const result = spawnSync(launcher, [windowsNodeExecutable, '-e', script], {
    cwd: resourcesRoot,
    encoding: 'utf8',
    timeout: 60_000,
  })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim()
  if (result.error) throw result.error
  const expected = ['PACKAGED_ACL_POWERSHELL_OK', 'PACKAGED_ACL_SESSION_WRITE_OK', 'PACKAGED_ACL_SESSION_CLEANUP_OK']
  if (result.status !== 0 || expected.some(marker => !output.includes(marker))) {
    throw new Error(
      `Packaged Windows ACL sandbox read/write or cleanup check failed (status ${String(result.status)}): ${output}`,
    )
  }
  console.log(`packaged ACL sandbox smoke: ${output}`)
}

verifyPackagedWindowsNodePty()
verifyPackagedWindowsAclSandbox()

const service = startDshService({
  electronExecutable,
  windowsLauncher: path.join(resourcesRoot, 'assets', 'windows-hidden-console.exe'),
  windowsNodeExecutable,
  environment: {
    ...process.env,
    NODE_OPTIONS: '',
    NODE_PATH: '',
    AUTOQSAR_HOME: smokeHome,
  },
})

try {
  const url = await service.ready
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`Packaged QSAR-Evo returned HTTP ${response.status}`)
  }
  const html = await response.text()
  if (!html.includes('__DSH_BOOT__')) {
    throw new Error('Packaged QSAR-Evo did not return its Web UI')
  }
  if (html.includes('dshmarket/client')) throw new Error('The removed marketplace was packaged')
  const bootMatch = html.match(/(?:globalThis|window)\["__DSH_BOOT__"\]\s*=\s*(\{[^\n]*?\})\s*;?<\/script>/)
  if (!bootMatch) throw new Error('Packaged client module graph is missing')
  const boot = JSON.parse(bootMatch[1])
  for (const name of ['@deepseek-ai/dsh-client-modules', '@deepseek-ai/dsh-client-runtime', '@deepseek-ai/dsh-client-ui-conversation']) {
    const entry = boot.entries.find(item => item.id === name)
    if (!entry) throw new Error(`Packaged client module is absent: ${name}`)
    const bundle = await fetch(new URL(entry.url, url))
    const body = await bundle.text()
    if (!bundle.ok || !body.includes('__ModuleLoader__') || !body.includes(name)) throw new Error(`Packaged client bundle is invalid: ${name}`)
  }
  for (const name of ['dshmarket', '@deepseek-ai/dsh-client-ui-agent-preset', '@deepseek-ai/dsh-client-ui-settings-plugins']) {
    if (boot.entries.some(entry => entry.id === name)) throw new Error(`Removed UI remains mounted: ${name}`)
  }
  const workbench = await fetch(`${url}/autoqsar`)
  if (!workbench.ok || !(await workbench.text()).includes('QSAR-Evo')) throw new Error('Packaged research workbench is unavailable')
  for (const asset of ['app.js', 'styles.css', 'i18n.js', 'performance.js', 'performance.css', 'agents.js', 'agents.css', 'research-mode.js', 'account-connections.js', 'icon.png']) {
    const response = await fetch(`${url}/autoqsar/${asset}`)
    if (!response.ok) throw new Error(`Packaged workbench asset is missing: ${asset}`)
  }
  const accountsResponse = await fetch(`${url}/autoqsar/api/accounts`)
  assert.equal(accountsResponse.status, 200, 'Packaged account services must be mounted')
  const accounts = await accountsResponse.json()
  assert.deepEqual(accounts.codex, { configured: false, enabled: false, state: 'idle' }, 'Fresh profiles must not borrow an existing Codex login')
  assert.equal(accounts.claude.enabled, false)
  assert.equal(accounts.claude.authState, 'unknown', 'Opening settings must not probe a Claude account')
  assert.equal(accounts.claude.executable, '')
  assert.equal(accounts.claude.model, 'sonnet')
  assert.equal(accounts.claude.timeoutSeconds, 180)
  console.log('Packaged account connections: explicit-login defaults and UI verified; no login, CLI account probe or model request made')
  const { componentCatalog } = await import(pathToFileURL(path.join(root, 'src/autoqsar/component-catalog.js')).href)
  const packagedCatalog = await import(pathToFileURL(path.join(resourcesRoot, 'src/autoqsar/component-catalog.js')).href)
  const components = packagedCatalog.componentCatalog()
  assert.deepEqual(components, componentCatalog(), 'Packaged component catalog differs from the actual checkout catalog')
  const { researchFormMarkup } = await import(pathToFileURL(path.join(resourcesRoot, 'src/autoqsar/ui/research-mode.js')).href)
  for (const language of ['en', 'zh']) {
    const form = researchFormMarkup({ mode: 'component' }, language)
    assert.match(form, /<option value="guided" selected>/, `Packaged ${language} form must open a stored component project as guided`)
    assert.ok(form.includes('<option value="expert"') && !form.includes('value="component"'), `Packaged ${language} form must offer only guided and expert`)
  }
  console.log(`Packaged components: catalog v${components.version}, ${components.entries.length} definitions match the checkout; the research form offers guided and expert only`)
  const research = await fetch(`${url}/autoqsar/api/state`)
  if (!research.ok) throw new Error('Packaged research store is unavailable')
  const expectedKnowledge = JSON.parse(readFileSync(path.join(root, 'src/autoqsar/knowledge/catalog.json'), 'utf8'))
  const knowledgeResponse = await fetch(`${url}/autoqsar/api/knowledge`)
  if (!knowledgeResponse.ok) throw new Error('Packaged knowledge library is unavailable')
  const knowledge = await knowledgeResponse.json()
  if (knowledge.contentVersion !== expectedKnowledge.contentVersion || knowledge.items.length !== expectedKnowledge.items.length) throw new Error('Packaged knowledge edition differs from the checkout')
  for (const expected of expectedKnowledge.items) {
    const item = knowledge.items.find(item => item.id === expected.id)
    if (!item || item.body !== expected.body || item.body_en !== expected.body || item.sources?.length !== 0) throw new Error(`Packaged knowledge content differs: ${expected.id}`)
  }
  console.log(`Packaged prior knowledge: edition ${knowledge.contentVersion}, ${knowledge.items.length} articles verified`)
  const initial = await research.json()
  if (initial.preferences?.onboarding_completed !== false) throw new Error('Fresh packaged home did not offer research-mode onboarding')
  const postResearch = (endpoint, body) => fetch(`${url}/autoqsar/api/${endpoint}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-autoqsar-request': '1' }, body: JSON.stringify(body),
  })
  const preference = await postResearch('preferences', { onboarding_completed: true, experience: 'new', default_mode: 'guided' })
  if (!preference.ok) throw new Error('Packaged research preferences could not be saved')
  const created = await postResearch('project/create', { name: 'Packaged guided clarification fixture', metrics: [], research: { mode: 'guided', brief: { goal: 'A synthetic package check' } } })
  if (!created.ok) throw new Error('Packaged guided project could not be created')
  const { result: project } = await created.json()
  if (project.research?.mode !== 'guided' || project.metrics.length || project.loop.enabled || project.loop.max_rounds !== 3) throw new Error('Guided project defaults or clarification-only behavior are incorrect')
  const refreshed = await (await fetch(`${url}/autoqsar/api/state`)).json()
  if (!refreshed.preferences?.onboarding_completed || refreshed.preferences?.default_mode !== 'guided') throw new Error('Packaged research preferences were not persisted')
  console.log('packaged guided smoke: onboarding, preferences, project brief and safe three-round defaults ready; no model request made')
  const removedMode = await postResearch('project/create', { name: 'Removed component mode', metrics: [], research: { mode: 'component', brief: { goal: 'Synthetic' } } })
  assert.equal(removedMode.status, 400, 'The removed component mode must be rejected for new projects')
  assert.equal((await (await fetch(`${url}/autoqsar/api/state?projectId=${encodeURIComponent(project.id)}`)).json()).project.research.mode, 'guided', 'A rejected request must not change the guided project')
  console.log('packaged mode smoke: component mode is rejected, guided and expert remain')
  if (process.platform === 'win32' && !html.includes('@deepseek-ai/dsh-client-ui-directory-picker-browse')) {
    throw new Error('Packaged Windows app did not mount the browse directory picker')
  }
  console.log(`packaged smoke: ${response.status} ${url}, integrated workbench and research API ready`)
} finally {
  service.stop()
  if (service.child.exitCode === null) {
    await once(service.child, 'exit')
  }
  if (!smokeHome.startsWith(path.join(os.tmpdir(), 'autoqsar-packaged-home-'))) throw new Error('Refusing cleanup outside the smoke-test directory')
  rmSync(smokeHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  if (temporaryRoot !== undefined) {
    try {
      rmSync(temporaryRoot, {
        recursive: true,
        force: true,
        maxRetries: process.platform === 'win32' ? 10 : 0,
        retryDelay: 200,
      })
    } catch (error) {
      if (process.platform !== 'win32') throw error
      console.warn(`packaged smoke cleanup skipped: ${error.message}`)
    }
  }
}
