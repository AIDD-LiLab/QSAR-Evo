import { fileURLToPath } from 'node:url'
import { cpSync, existsSync, readFileSync, renameSync } from 'node:fs'
import path from 'node:path'
import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  nativeImage,
  nativeTheme,
  shell,
  Tray,
} from 'electron'
import { startDshService } from './dsh-service.js'
import { applyMacTitleBarStyle } from './mac-titlebar.js'
import { createWindowOptions } from './window-options.js'
import { createTrayMenuTemplate, shouldHideWindowOnClose } from './window-lifecycle.js'
import { applyWindowsTitleBarStyle } from './windows-titlebar.js'
import { createUpdateService } from './update-service.js'
import { createApplicationMenuTemplate, createUpdateMenuTemplate } from './update-menu.js'

const APP_NAME = 'QSAR-Evo'
const STARTUP_PAGE = fileURLToPath(new URL('./startup.html', import.meta.url))
const TRAY_ICON = fileURLToPath(new URL('../assets/tray.png', import.meta.url))
const TRAY_TEMPLATE_ICON = fileURLToPath(new URL('../assets/trayTemplate.png', import.meta.url))

let mainWindow
let service
let serviceUrl
let tray
let trayAvailable = false
let isQuitting = false
let updateService

app.setName(APP_NAME)

// The application was called AutoQSAR-Evo before: carry that data folder over to the new one, once.
function migrateLegacyData() {
  try {
    const current = app.getPath('userData')
    const legacy = path.join(path.dirname(current), 'AutoQSAR-Evo')
    if (existsSync(path.join(current, 'harness')) || !existsSync(path.join(legacy, 'harness'))) return
    if (!existsSync(current)) renameSync(legacy, current)
    else cpSync(legacy, current, { recursive: true, force: false, errorOnExist: false })
  } catch { /* the old folder stays where it is and a new one is used */ }
}
migrateLegacyData()

// The interface is English unless the person chose Chinese in the language selector, which the harness keeps in its settings
// file. The choice is applied to Chromium before it starts, so the window, the menus and the embedded pages agree on it.
function interfaceLocale() {
  try {
    const settings = readFileSync(path.join(app.getPath('userData'), 'harness', 'settings.yaml'), 'utf8')
    if (/^locale:\s*\n\s+preference:\s*['"]?zh/m.test(settings)) return 'zh-CN'
  } catch { /* no settings yet: first run */ }
  return 'en-US'
}
app.commandLine?.appendSwitch?.('lang', interfaceLocale())

async function openExternalUrl(value) {
  let url
  try { url = new URL(value) } catch { return }
  if (url.protocol === 'http:' || url.protocol === 'https:') await shell.openExternal(url.href)
}

async function showMainWindow() {
  if (!mainWindow) {
    await createWindow()
    if (serviceUrl) await mainWindow?.loadURL(serviceUrl)
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

async function openInBrowser() {
  try {
    const url = serviceUrl ?? (service ? new URL('/autoqsar', await service.ready).href : undefined)
    if (url) await openExternalUrl(url)
  } catch (error) {
    console.warn(`Could not open ${APP_NAME} in the browser: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    ...createWindowOptions(process.platform, nativeTheme.shouldUseDarkColors),
    title: APP_NAME,
  })

  if (process.platform === 'win32') {
    mainWindow.setAutoHideMenuBar(trayAvailable)
    mainWindow.setMenuBarVisibility(!trayAvailable)
  }

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void openExternalUrl(url)
    return { action: 'deny' }
  })

  mainWindow.on('page-title-updated', event => event.preventDefault())

  mainWindow.webContents.on('will-navigate', (event, url) => {
    const currentUrl = mainWindow?.webContents.getURL()
    if (currentUrl && new URL(url).origin !== new URL(currentUrl).origin) {
      event.preventDefault()
      void openExternalUrl(url)
    }
  })

  mainWindow.webContents.on('did-finish-load', () => {
    if (process.platform === 'darwin') void applyMacTitleBarStyle(mainWindow.webContents)
    if (process.platform === 'win32') void applyWindowsTitleBarStyle(mainWindow.webContents)
  })

  mainWindow.once('ready-to-show', () => mainWindow?.show())
  mainWindow.on('close', (event) => {
    if (!shouldHideWindowOnClose(isQuitting, trayAvailable)) return
    event.preventDefault()
    mainWindow?.hide()
  })
  mainWindow.on('closed', () => {
    mainWindow = undefined
  })

  return mainWindow.loadFile(STARTUP_PAGE)
}

function createTray() {
  const trayIcon = nativeImage.createFromPath(
    process.platform === 'darwin' ? TRAY_TEMPLATE_ICON : TRAY_ICON,
  )
  if (process.platform === 'darwin') trayIcon.setTemplateImage(true)
  const newTray = new Tray(trayIcon)
  try {
    newTray.setToolTip(APP_NAME)
    newTray.on('click', () => void showMainWindow())
  } catch (error) {
    newTray.destroy()
    throw error
  }
  tray = newTray
  trayAvailable = true
}

function refreshMenus() {
  const updates = updateService ? createUpdateMenuTemplate({
    locale: app.getLocale(),
    state: updateService.getState(),
    enabled: false,
    check: () => void updateService.check(),
    setAutoCheck: checked => updateService.setAutoCheck(checked),
    setAutoDownload: checked => updateService.setAutoDownload(checked),
  }) : []
  Menu.setApplicationMenu(Menu.buildFromTemplate(createApplicationMenuTemplate({
    platform: process.platform,
    locale: app.getLocale(),
    updates,
  })))
  if (process.platform === 'win32') {
    mainWindow?.setAutoHideMenuBar(trayAvailable)
    mainWindow?.setMenuBarVisibility(!trayAvailable)
  }
  tray?.setContextMenu(Menu.buildFromTemplate(createTrayMenuTemplate({
    locale: app.getLocale(),
    showWindow: () => void showMainWindow(),
    openInBrowser: () => void openInBrowser(),
    hideWindow: () => mainWindow?.hide(),
    updates,
    quit: () => {
      isQuitting = true
      app.quit()
    },
  })))
}

async function configureUpdates() {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  updateService = createUpdateService({
    currentVersion: app.getVersion(),
    harnessVersion: manifest.dependencies['@deepseek-ai/dsh'],
    locale: app.getLocale(),
    showMessageBox: options => dialog.showMessageBox(options),
  })
  refreshMenus()
}

async function launch() {
  const startupReady = createWindow()
  try {
    createTray()
  } catch (error) {
    console.warn(`System tray is unavailable: ${error instanceof Error ? error.message : String(error)}`)
  }
  try {
    await configureUpdates()
  } catch (error) {
    console.warn(`Could not initialize desktop updates: ${error instanceof Error ? error.message : String(error)}`)
  }

  let safeMode = process.env.AUTOQSAR_SAFE_MODE === '1'
  const chinese = app.getLocale().toLowerCase().startsWith('zh')
  while (true) {
    try {
      service = startDshService({
        electronExecutable: process.execPath,
        dshHome: path.join(app.getPath('userData'), 'harness'),
        environment: {
          ...process.env,
          NODE_OPTIONS: '',
          DSH_DESKTOP: '1',
          ...(safeMode ? { AUTOQSAR_SAFE_MODE: '1' } : {}),
        },
      })
      serviceUrl = new URL('/autoqsar', await service.ready).href
      await startupReady
      await mainWindow?.loadURL(serviceUrl)
      console.info(`QSAR-Evo ready: ${serviceUrl}`)
      return
    } catch (error) {
      service?.stop()
      service = undefined
      serviceUrl = undefined
      const message = error instanceof Error ? error.message : String(error)
      console.error(`QSAR-Evo startup failed: ${message}`)
      const { response } = await dialog.showMessageBox({
        type: 'error',
        title: chinese ? `${APP_NAME} 启动失败` : `${APP_NAME} failed to start`,
        message: chinese ? `${APP_NAME} 无法启动。` : `${APP_NAME} could not start.`,
        detail: message,
        buttons: safeMode
          ? [chinese ? '退出' : 'Quit']
          : [chinese ? '禁用扩展重试' : 'Retry without extensions', chinese ? '退出' : 'Quit'],
        defaultId: 0,
        cancelId: safeMode ? 0 : 1,
      })
      if (!safeMode && response === 0) { safeMode = true; continue }
      app.quit()
      return
    }
  }
}

const hasSingleInstanceLock = app.requestSingleInstanceLock()

if (!hasSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    void showMainWindow()
  })

  app.whenReady().then(launch)
}

app.on('activate', () => {
  void showMainWindow()
})

app.on('window-all-closed', () => {
  if (isQuitting || (!trayAvailable && process.platform !== 'darwin')) app.quit()
})

app.on('before-quit', () => {
  isQuitting = true
  updateService?.stop()
  service?.stop()
})
