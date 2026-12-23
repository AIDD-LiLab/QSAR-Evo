import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import {
  buildDshEnvironment,
  buildDshCommand,
  buildDshArgs,
  extractReadyUrl,
  inspectDshOutput,
  resolveDshEntry,
  resolveBundledPnpmEntry,
  resolveBundledToolDirectory,
  resolveWindowsHiddenConsoleLauncher,
  resolveWindowsNodeExecutable,
  resolveWindowsPickerPatch,
  unpackedPath,
} from '../src/dsh-service.js'

test('extractReadyUrl reads the canonical loopback readiness URL', () => {
  assert.equal(
    extractReadyUrl('booting\ndsh web: http://127.0.0.1:60882\n'),
    'http://127.0.0.1:60882',
  )
})

test('extractReadyUrl ignores non-loopback output', () => {
  assert.equal(extractReadyUrl('dsh web: http://192.168.1.10:3080'), undefined)
})

test('startup diagnostics stay within 64 KiB while readiness survives chunk boundaries and large chunks', () => {
  let result = inspectDshOutput(Buffer.alloc(0), Buffer.from('\u754c'.repeat(100000) + '\ndsh web: http://127.0.'))
  assert.equal(result.tail.length, 64 * 1024)
  assert.equal(result.url, undefined)
  result = inspectDshOutput(result.tail, '0.1:60882\n' + 'noise'.repeat(40000))
  assert.equal(result.url, 'http://127.0.0.1:60882')
  assert.equal(result.tail.length, 64 * 1024)
  assert.equal(result.tail.toString(), 'noise'.repeat(40000).slice(-64 * 1024))
})

test('resolveDshEntry finds the application-owned runtime, not the generic profile CLI', () => {
  assert.equal(resolveDshEntry().endsWith(path.join('config', 'autoqsar-runtime.mjs')), true)
})

test('unpackedPath maps packaged dependencies to Electron unpacked resources', () => {
  assert.equal(
    unpackedPath('/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/node_modules/@deepseek-ai/dsh/lib/bin.js'),
    '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar.unpacked/node_modules/@deepseek-ai/dsh/lib/bin.js',
  )
  assert.equal(unpackedPath('/workspace/node_modules/@deepseek-ai/dsh/lib/bin.js'), '/workspace/node_modules/@deepseek-ai/dsh/lib/bin.js')
})

test('application startup exposes only its fixed loopback web arguments, without profile or patch selection', () => {
  assert.deepEqual(buildDshArgs('/app/runtime.mjs'), [
    '--expose-internals', '/app/runtime.mjs', '--host', '127.0.0.1', '--port', '0', '--no-open',
  ])
  assert.equal(resolveWindowsPickerPatch().endsWith('windows-directory-picker.patch.yml'), true)
})

test('buildDshCommand uses the hidden-console launcher on Windows', () => {
  assert.deepEqual(buildDshCommand({
    electronExecutable: 'app.exe', entry: 'runtime.mjs', platform: 'win32',
    windowsLauncher: 'hidden-console.exe', windowsNodeExecutable: 'dsh-node.exe',
  }), { command: 'hidden-console.exe', args: ['dsh-node.exe', ...buildDshArgs('runtime.mjs')] })
})

test('buildDshCommand starts Electron directly on other platforms', () => {
  assert.deepEqual(buildDshCommand({ electronExecutable: '/app/electron', entry: '/app/runtime.mjs', platform: 'linux' }),
    { command: '/app/electron', args: buildDshArgs('/app/runtime.mjs') })
})

test('buildDshEnvironment exposes the bundled pnpm wrapper on macOS and Linux', () => {
  assert.deepEqual(buildDshEnvironment({
    PATH: '/usr/bin',
    NODE_OPTIONS: '--trace-warnings',
  }, {
    platform: 'darwin',
    nodeExecutable: '/app/DeepSeek Harness',
    bundledToolDirectory: '/app/assets/bin',
    bundledPnpmEntry: '/app/node_modules/pnpm/bin/pnpm.cjs',
  }), {
    PATH: '/app/assets/bin:/usr/bin',
    NODE_OPTIONS: '--trace-warnings',
    DSH_DESKTOP_NODE_EXECUTABLE: '/app/DeepSeek Harness',
    DSH_DESKTOP_PNPM_CLI: '/app/node_modules/pnpm/bin/pnpm.cjs',
    ELECTRON_RUN_AS_NODE: '1',
  })
})

test('buildDshEnvironment exposes the bundled pnpm wrapper on Windows', () => {
  assert.deepEqual(buildDshEnvironment({
    Path: 'C:\\Windows\\System32',
  }, {
    platform: 'win32',
    nodeExecutable: 'C:\\app\\dsh-node.exe',
    bundledToolDirectory: 'C:\\app\\assets\\bin',
    bundledPnpmEntry: 'C:\\app\\node_modules\\pnpm\\bin\\pnpm.cjs',
  }), {
    Path: 'C:\\app\\assets\\bin;C:\\Windows\\System32',
    DSH_DESKTOP_NODE_EXECUTABLE: 'C:\\app\\dsh-node.exe',
    DSH_DESKTOP_PNPM_CLI: 'C:\\app\\node_modules\\pnpm\\bin\\pnpm.cjs',
  })
})

test('bundled pnpm paths point to packaged runtime assets', () => {
  assert.equal(resolveBundledToolDirectory().endsWith(path.join('assets', 'bin')), true)
  assert.equal(resolveBundledPnpmEntry().endsWith(path.join('node_modules', 'pnpm', 'bin', 'pnpm.cjs')), true)
})

test('resolveWindowsHiddenConsoleLauncher points to the packaged launcher', () => {
  assert.equal(
    resolveWindowsHiddenConsoleLauncher().endsWith(path.join('assets', 'windows-hidden-console.exe')),
    true,
  )
})

test('resolveWindowsNodeExecutable points to the packaged console-subsystem Node runtime', () => {
  assert.equal(
    resolveWindowsNodeExecutable().endsWith(path.join('assets', 'dsh-node.exe')),
    true,
  )
})
