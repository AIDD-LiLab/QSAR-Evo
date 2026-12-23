import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { createWindowOptions } from '../src/window-options.js'

test('macOS extends themed web content into the native title bar', () => {
  const options = createWindowOptions('darwin')

  assert.equal(options.titleBarStyle, 'hiddenInset')
  assert.equal(options.titleBarOverlay, true)
})

test('Windows reserves a native window-controls title bar above the Web UI', () => {
  const options = createWindowOptions('win32')

  assert.equal(options.autoHideMenuBar, true)
  assert.equal(options.titleBarStyle, 'hidden')
  assert.deepEqual(options.titleBarOverlay, {
    color: '#00000000',
    symbolColor: '#171513',
    height: 32,
  })
})

test('compact Windows title bar keeps native controls and the sandboxed renderer', () => {
  const options = createWindowOptions('win32')
  assert.equal(options.title, 'QSAR-Evo')
  assert.notEqual(options.frame, false)
  assert.deepEqual(options.webPreferences, {
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
  })
  assert.equal(createWindowOptions('linux').titleBarStyle, 'default')
  assert.equal(createWindowOptions('linux').titleBarOverlay, false)
})

test('Windows title bar controls follow the system appearance', () => {
  assert.equal(createWindowOptions('win32', false).titleBarOverlay.symbolColor, '#171513')
  assert.equal(createWindowOptions('win32', true).titleBarOverlay.symbolColor, '#f5f5f5')
})

test('every platform window carries the application icon, so a development launch does not show the Electron icon', () => {
  for (const platform of ['win32', 'darwin', 'linux']) {
    const { icon } = createWindowOptions(platform)
    assert.ok(path.isAbsolute(icon), icon)
    assert.equal(path.basename(icon), 'icon.png')
    assert.ok(fs.existsSync(icon), 'the icon file ships with the application')
    assert.deepEqual([...fs.readFileSync(icon).subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], 'a real PNG')
  }
})

test('window background follows the system appearance before content loads', () => {
  assert.equal(createWindowOptions('darwin', false).backgroundColor, '#ffffff')
  assert.equal(createWindowOptions('darwin', true).backgroundColor, '#151517')
})
