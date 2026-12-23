import assert from 'node:assert/strict'
import test from 'node:test'
import {
  applyWindowsTitleBarStyle,
  WINDOWS_TITLEBAR_CSS,
  WINDOWS_TITLEBAR_HEIGHT,
} from '../src/windows-titlebar.js'

test('Windows title bar moves the Web UI below native window controls', () => {
  assert.match(
    WINDOWS_TITLEBAR_CSS,
    new RegExp(`padding-top:\\s*env\\(titlebar-area-height,\\s*${WINDOWS_TITLEBAR_HEIGHT}px\\)\\s*!important`),
  )
  assert.match(WINDOWS_TITLEBAR_CSS, /height:\s*100vh\s*!important/)
})

test('Windows title bar identifies the application without taking space from native controls', () => {
  assert.equal(WINDOWS_TITLEBAR_HEIGHT, 32)
  assert.match(WINDOWS_TITLEBAR_CSS, /html::after\s*\{\s*content:\s*"QSAR-Evo"/)
  assert.match(WINDOWS_TITLEBAR_CSS, /width:\s*env\(titlebar-area-width,\s*100%\)/)
  assert.match(WINDOWS_TITLEBAR_CSS, /text-overflow:\s*ellipsis/)
  assert.match(WINDOWS_TITLEBAR_CSS, /user-select:\s*none/)
})

test('Windows title bar backdrop does not intercept the caption buttons and supports dark appearance', () => {
  const backdrop = WINDOWS_TITLEBAR_CSS.match(/html::before\s*\{([^}]+)\}/)[1]
  assert.match(backdrop, /width:\s*100%/)
  assert.match(backdrop, /pointer-events:\s*none/)
  assert.match(WINDOWS_TITLEBAR_CSS, /@media\s*\(prefers-color-scheme:\s*dark\)/)
  // The startup file and hosted workbench share this style; neither needs an asset URL or DOM injection.
  assert.doesNotMatch(WINDOWS_TITLEBAR_CSS, /url\(/)
})

test('Windows title bar exposes an explicit drag region', () => {
  assert.match(WINDOWS_TITLEBAR_CSS, /html::after/)
  assert.match(WINDOWS_TITLEBAR_CSS, /-webkit-app-region:\s*drag/)
  assert.match(WINDOWS_TITLEBAR_CSS, /env\(titlebar-area-x,\s*0px\)/)
  assert.match(WINDOWS_TITLEBAR_CSS, /env\(titlebar-area-width,\s*100%\)/)
})

test('keyboard skip link stays below the desktop drag region when focused', () => {
  assert.match(
    WINDOWS_TITLEBAR_CSS,
    new RegExp(`\\.skip-link:focus\\s*\\{\\s*top:\\s*calc\\(env\\(titlebar-area-height,\\s*${WINDOWS_TITLEBAR_HEIGHT}px\\)\\s*\\+\\s*8px\\)`),
  )
})

test('Windows title bar styling is inserted into each loaded page', async () => {
  let insertedCSS

  await applyWindowsTitleBarStyle({
    insertCSS(css) {
      insertedCSS = css
      return Promise.resolve('stylesheet-key')
    },
  })

  assert.equal(insertedCSS, WINDOWS_TITLEBAR_CSS)
})
