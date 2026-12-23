import assert from 'node:assert/strict'
import test from 'node:test'
import { createUpdateService } from '../src/update-service.js'

function fixture(options = {}) {
  const calls = []
  const dialogs = []
  const service = createUpdateService({
    currentVersion: '0.3.8',
    harnessVersion: '0.1.1-rc.2',
    preferences: { autoCheck: true, autoDownload: true },
    nativeUpdater: {
      checkForUpdates: () => calls.push('native-check'),
      downloadUpdate: () => calls.push('native-download'),
      quitAndInstall: () => calls.push('native-install'),
    },
    fetchRelease: () => calls.push('fetch-release'),
    openExternal: () => calls.push('external'),
    savePreferences: () => calls.push('save-preferences'),
    timers: {
      setTimeout: () => calls.push('timeout'),
      setInterval: () => calls.push('interval'),
      clearTimeout: () => calls.push('clear-timeout'),
      clearInterval: () => calls.push('clear-interval'),
    },
    showMessageBox: async options => { dialogs.push(options); return { response: 0 } },
    ...options,
  })
  return { service, calls, dialogs }
}

test('old preferences and injected native updater cannot re-enable updates', async t => {
  t.mock.method(globalThis, 'fetch', () => { assert.fail('Custom build must not access a release server') })
  const { service, calls, dialogs } = fixture()
  assert.deepEqual(service.getState(), {
    enabled: false,
    reason: 'release-source-not-configured',
    busy: false,
    downloaded: false,
    autoCheck: false,
    autoDownload: false,
    canInstall: false,
  })
  assert.equal(service.setAutoCheck(true), false)
  assert.equal(service.setAutoDownload(true), false)
  service.start()
  service.start()
  await service.check({ manual: false })
  assert.deepEqual(dialogs, [])
  await service.check()
  assert.equal(dialogs.length, 1)
  assert.match(dialogs[0].message, /no configured update source/)
  assert.match(dialogs[0].detail, /QSAR-Evo: 0\.3\.8/)
  assert.match(dialogs[0].detail, /Bundled runtime: 0\.1\.1-rc\.2/)
  assert.deepEqual(calls, [])
  assert.equal(service.getState().downloaded, false)
  assert.equal(service.getState().canInstall, false)
})

test('state mutation cannot enable checks or downloads', async () => {
  const { service, calls } = fixture()
  Object.assign(service.getState(), { enabled: true, autoCheck: true, autoDownload: true, canInstall: true })
  assert.equal(service.getState().enabled, false)
  assert.equal(service.getState().autoCheck, false)
  service.start()
  await service.check({ manual: false })
  assert.deepEqual(calls, [])
})

test('Chinese explanation identifies the custom build and its bundled engine', async () => {
  const { service, dialogs } = fixture({ locale: 'zh-CN' })
  await service.check()
  assert.equal(dialogs[0].title, 'QSAR-Evo 更新')
  assert.match(dialogs[0].message, /定制版尚未配置更新源/)
  assert.match(dialogs[0].detail, /自动检查、下载和安装已关闭/)
})

test('stop suppresses subsequent notices and no scheduling survives shutdown', async () => {
  const { service, calls, dialogs } = fixture()
  service.start()
  service.stop()
  service.start()
  await service.check()
  assert.deepEqual(calls, [])
  assert.deepEqual(dialogs, [])
})

test('overlapping manual notices are deduplicated and dialog errors do not escape', async () => {
  let resolve
  let shown = 0
  const pending = new Promise(yes => { resolve = yes })
  const { service } = fixture({ showMessageBox: () => { shown++; return pending } })
  const first = service.check()
  await service.check()
  assert.equal(shown, 1)
  resolve()
  await first
  const warnings = []
  const failing = fixture({
    showMessageBox: async () => { throw new Error('window closed') },
    logger: { warn: message => warnings.push(message) },
  })
  await assert.doesNotReject(failing.service.check())
  assert.match(warnings[0], /window closed/)
})
