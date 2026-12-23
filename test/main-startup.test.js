import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import test from 'node:test'

const mainUrl = new URL('../src/main.js', import.meta.url).href
let sequence = 0

async function launchFixture(t, options = {}) {
  const id = ++sequence
  const key = `__desktopStartupTest${id}`
  const fixture = { switches: [], windows: [], trays: [], menus: [], dialogs: [], external: [], environments: [], starts: 0, stops: 0, updateStarts: 0, updateStops: 0, quits: 0 }
  const app = Object.assign(new EventEmitter(), {
    isPackaged: options.packaged ?? true,
    setName(value) { fixture.appName = value },
    getPath: () => options.userData ?? '/unused/test-user-data',
    commandLine: { appendSwitch(name, value) { fixture.switches.push([name, value]) } },
    getLocale: () => 'en',
    getVersion: () => '0.3.8',
    requestSingleInstanceLock: () => true,
    whenReady: () => ({ then(callback) { fixture.launch = Promise.resolve().then(callback); return fixture.launch } }),
    quit() { fixture.quits++; app.emit('before-quit') },
  })
  class BrowserWindow extends EventEmitter {
    constructor(windowOptions) {
      super()
      this.options = windowOptions
      this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: handler => { this.openHandler = handler }, getURL: () => this.url })
      fixture.windows.push(this)
    }
    loadFile() { return Promise.resolve() }
    loadURL(url) { this.url = url; return Promise.resolve() }
    setAutoHideMenuBar(value) { this.autoHide = value }
    setMenuBarVisibility(value) { this.menuVisible = value }
    show() {}
    hide() { this.hidden = true }
    focus() {}
    isMinimized() { return false }
  }
  class Tray extends EventEmitter {
    constructor() { super(); fixture.trays.push(this) }
    setToolTip() { if (options.trayFailure) throw new Error('Injected unavailable tray') }
    setContextMenu(menu) { assert.equal(this.destroyed, undefined); this.menu = menu }
    destroy() { this.destroyed = true }
  }
  fixture.electron = {
    app, BrowserWindow, Tray,
    dialog: { async showMessageBox(value) { fixture.dialogs.push(value); return { response: 0 } } },
    Menu: {
      buildFromTemplate: value => value,
      setApplicationMenu(value) {
        if (options.menuFailure) throw new Error('Injected menu failure')
        fixture.menus.push(value)
      },
    },
    nativeImage: { createFromPath: () => ({ setTemplateImage() {} }) },
    nativeTheme: { shouldUseDarkColors: false },
    shell: { async openExternal(url) { fixture.external.push(url) } },
  }
  fixture.dsh = {
    startDshService(serviceOptions) {
      fixture.starts++
      fixture.serviceOptions = serviceOptions
      fixture.environments.push(serviceOptions.environment)
      return { ready: options.serviceFailure && fixture.starts === 1
        ? Promise.reject(new Error('Injected incompatible local plugin'))
        : Promise.resolve('http://127.0.0.1:54321'), stop() { fixture.stops++ } }
    },
  }
  fixture.updates = {
    createUpdateService() {
      if (options.configurationFailure) throw new Error('Injected update configuration failure')
      return {
        getState: () => ({ enabled: false, autoCheck: false, autoDownload: false, busy: false, canInstall: false }),
        start() {
          fixture.updateStarts++
          if (options.scheduleFailure) throw new Error('Injected scheduling failure')
        },
        stop() { fixture.updateStops++ },
      }
    },
  }
  globalThis[key] = fixture
  const modules = new Map([
    ['electron', 'electron'], ['./dsh-service.js', 'dsh'],
    ['./update-service.js', 'updates'],
  ])
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      const name = context.parentURL?.startsWith(mainUrl) && modules.get(specifier)
      return name ? { url: `desktop-test:${id}:${name}`, shortCircuit: true } : nextResolve(specifier, context)
    },
    load(url, context, nextLoad) {
      if (!url.startsWith(`desktop-test:${id}:`)) return nextLoad(url, context)
      const name = url.split(':')[2]
      return {
        format: 'module', shortCircuit: true,
        source: Object.keys(fixture[name]).map(exportName =>
          `export const ${exportName} = globalThis[${JSON.stringify(key)}][${JSON.stringify(name)}][${JSON.stringify(exportName)}];`,
        ).join('\n'),
      }
    },
  })
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  if (options.platform) Object.defineProperty(process, 'platform', { value: options.platform })
  t.mock.method(console, 'warn', () => {})
  t.mock.method(console, 'info', () => {})
  t.mock.method(console, 'error', () => {})
  t.after(() => { hooks.deregister(); delete globalThis[key]; Object.defineProperty(process, 'platform', platform) })
  await import(`${mainUrl}?startup-test=${id}`)
  await fixture.launch
  assert.equal(fixture.starts, options.serviceFailure ? 2 : 1)
  assert.equal(fixture.windows[0].url, 'http://127.0.0.1:54321/autoqsar')
  assert.equal(fixture.quits, 0)
  if (!options.serviceFailure) assert.deepEqual(fixture.dialogs, [])
  return fixture
}

test('packaged custom startup never schedules updates and normal quit stops Harness', async t => {
  const fixture = await launchFixture(t)
  assert.equal(fixture.appName, 'QSAR-Evo')
  assert.equal(fixture.windows[0].options.title, 'QSAR-Evo')
  assert.equal(fixture.serviceOptions.dshHome, path.join('/unused/test-user-data', 'harness'))
  assert.equal(fixture.updateStarts, 0)
  let prevented = false
  fixture.windows[0].emit('page-title-updated', { preventDefault() { prevented = true } })
  assert.equal(prevented, true)
  fixture.electron.app.emit('before-quit')
  assert.equal(fixture.stops, 1)
  assert.equal(fixture.updateStops, 1)
})

test('development starts Harness without scheduling updates and disables update actions', async t => {
  const fixture = await launchFixture(t, { packaged: false })
  assert.equal(fixture.updateStarts, 0)
  const items = fixture.menus.flatMap(menu => menu.flatMap(item => item.submenu ?? []))
  assert.equal(items.find(item => item.label === 'Custom build: update source not configured').enabled, false)
  assert.equal(items.some(item => item.label === 'Check for Updates…'), false)
})

for (const fault of ['configurationFailure', 'menuFailure']) {
  test(`update ${fault} does not prevent Harness startup or quit the application`, async t => {
    await launchFixture(t, { [fault]: true })
  })
}

test('custom startup does not invoke even a failing legacy update scheduler', async t => {
  const fixture = await launchFixture(t, { scheduleFailure: true })
  assert.equal(fixture.updateStarts, 0)
})

test('failed Windows tray is discarded and updates remain visible in the application menu', async t => {
  const fixture = await launchFixture(t, { trayFailure: true, platform: 'win32' })
  assert.equal(fixture.trays[0].destroyed, true)
  assert.equal(fixture.windows[0].autoHide, false)
  assert.equal(fixture.windows[0].menuVisible, true)
  assert.equal(fixture.menus.at(-1)[0].label, 'Updates')
  let prevented = false
  fixture.windows[0].emit('close', { preventDefault() { prevented = true } })
  assert.equal(prevented, false)
})

test('failed extension startup retries once in recovery mode without rewriting persistent settings', async t => {
  const fixture = await launchFixture(t, { serviceFailure: true })
  assert.equal(fixture.dialogs.length, 1)
  assert.deepEqual(fixture.dialogs[0].buttons, ['Retry without extensions', 'Quit'])
  assert.equal(fixture.environments[1].AUTOQSAR_SAFE_MODE, '1')
  assert.equal(fixture.stops, 1)
  assert.equal(fixture.windows[0].url, 'http://127.0.0.1:54321/autoqsar')
})

test('reopening a closed window and opening the browser both use the integrated workbench', async t => {
  const fixture = await launchFixture(t)
  const tray = fixture.trays[0]
  tray.menu.find(item => item.label === 'Open in Browser').click()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(fixture.external, ['http://127.0.0.1:54321/autoqsar'])
  fixture.windows[0].emit('closed')
  tray.menu.find(item => item.label === 'Open QSAR-Evo').click()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(fixture.windows[1].url, 'http://127.0.0.1:54321/autoqsar')
})

test('new windows and external navigation reject non-HTTP schemes', async t => {
  const fixture = await launchFixture(t)
  const window = fixture.windows[0]
  for (const url of ['file:///C:/private.txt', 'javascript:alert(1)', 'ms-settings:privacy', 'not-a-url']) {
    assert.deepEqual(window.openHandler({ url }), { action: 'deny' })
  }
  window.openHandler({ url: 'https://example.org/research' })
  let prevented = false
  window.webContents.emit('will-navigate', { preventDefault() { prevented = true } }, 'file:///C:/private.txt')
  assert.equal(prevented, true)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(fixture.external, ['https://example.org/research'])
})

test('the interface starts in English and follows only an explicit Chinese choice', async t => {
  const first = await launchFixture(t)
  assert.deepEqual(first.switches, [['lang', 'en-US']], 'No settings yet: English, whatever the operating system language is')
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-locale-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  fs.mkdirSync(path.join(directory, 'harness'))
  const settings = path.join(directory, 'harness', 'settings.yaml')
  fs.writeFileSync(settings, 'locale:\n  preference: en\n')
  assert.deepEqual((await launchFixture(t, { userData: directory })).switches, [['lang', 'en-US']])
  fs.writeFileSync(settings, 'ui-onboarding:\n  welcomeNoticeVersion: x\nlocale:\n  preference: zh\n')
  assert.deepEqual((await launchFixture(t, { userData: directory })).switches, [['lang', 'zh-CN']], 'The language selector\'s choice is honored')
  fs.writeFileSync(settings, 'locale:\n  preference: system\n')
  assert.deepEqual((await launchFixture(t, { userData: directory })).switches, [['lang', 'en-US']], 'The \'system\' preference is not a Chinese choice')
})
