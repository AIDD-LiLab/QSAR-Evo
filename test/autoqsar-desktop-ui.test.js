import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { Context } from '@deepseek-ai/cordis'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import { ResearchStore } from '../src/autoqsar/research-store.js'
import { createRecorder } from '../src/autoqsar/recorder.js'
import { createDesktopHandler } from '../src/autoqsar/desktop-plugin.js'
import { strings, translate } from '../src/autoqsar/ui/i18n.js'

test('installed DSH WebServer serves the complete workbench while retaining the native Harness fallback', async t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'autoqsar-webserver-'))
  const root = new Context()
  const store = new ResearchStore({ home: directory })
  const recorder = createRecorder({ store, fetchImpl: () => { assert.fail('Rendering cannot contact a model API') } })
  t.after(async () => {
    recorder.stop()
    await root.fiber.dispose()
    rmSync(directory, { recursive: true, force: true })
  })
  await root.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  const dispose = root.webServer.register({ kind: 'prefix', path: '/autoqsar', handler: createDesktopHandler({ store, recorder, catalog: { items: [] } }) })
  root.webServer.registerFallback((_req, res) => { res.end('Native Harness') })
  const origin = `http://127.0.0.1:${root.webServer.port}`
  assert.equal(await (await fetch(origin)).text(), 'Native Harness')
  const index = await fetch(`${origin}/autoqsar`)
  const html = await index.text()
  assert.equal(index.status, 200)
  assert.match(html, /QSAR-Evo research chat/)
  assert.match(html, /language-select/)
  assert.match(html, /icon\.png/)
  assert.match(index.headers.get('content-security-policy'), /script-src 'self'/)
  for (const [asset, type] of [['app.js', 'text/javascript'], ['i18n.js', 'text/javascript'], ['research-mode.js', 'text/javascript'], ['performance.js', 'text/javascript'], ['performance.css', 'text/css'], ['agents.js', 'text/javascript'], ['agents.css', 'text/css'], ['styles.css', 'text/css'], ['icon.png', 'image/png']]) {
    const response = await fetch(`${origin}/autoqsar/${asset}`)
    assert.equal(response.status, 200, asset)
    assert.ok(response.headers.get('content-type').startsWith(type), asset)
    assert.ok((await response.arrayBuffer()).byteLength > 100, asset)
  }
  const state = await (await fetch(`${origin}/autoqsar/api/state`)).json()
  assert.deepEqual(state.nodes, [])
  assert.deepEqual(state.projects, [])
  assert.equal(state.recorder.settings.enabled, true)
  assert.equal(state.recorder.settings.required, true)
  assert.equal(state.recorder.readiness.configured, false)
  assert.equal((await fetch(`${origin}/autoqsar/missing.js`)).status, 404)
  dispose()
  assert.equal(await (await fetch(`${origin}/autoqsar`)).text(), 'Native Harness')
})

test('Chinese and English labels cover persisted record and decision states', () => {
  for (const [key, pair] of Object.entries(strings)) {
    assert.equal(pair.length, 2, key)
    assert.ok(pair.every(value => typeof value === 'string' && value.trim()), key)
  }
  for (const state of ['confirmed', 'corrected', 'unreviewed', 'pending', 'answered', 'cancelled', 'failed', 'closed_direction']) {
    assert.notEqual(translate('zh', state), state)
    assert.notEqual(translate('en', state), state)
  }
})
