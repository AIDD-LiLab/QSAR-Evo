import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer, request as httpRequest } from 'node:http'
import test from 'node:test'
import { createDesktopHandler } from '../src/autoqsar/desktop-plugin.js'
import { ResearchStore } from '../src/autoqsar/research-store.js'
import { createRecorder } from '../src/autoqsar/recorder.js'

// The install endpoints must be reachable only from this application's own page, must refuse anything that is not an
// explicit acceptance of the one pinned release, and must never be triggered by a plain GET.
async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-zotero-api-'))
  const store = new ResearchStore({ home: path.join(root, 'home') })
  const recorder = createRecorder({ store, fetchImpl: async () => { throw new Error('No model call is allowed in this test.') } })
  const calls = []
  const ready = { pinned: { title: 'Zotero MCP', package: 'zotero-mcp-server', version: '0.13.2', size: 547690, license: 'MIT', copyright: 'Copyright (c) 2025 Zotero MCP Contributors', pythonMin: [3, 10] }, python: { command: 'C:/Python312/python.exe', version: '3.12.3' }, existing: [], managed: { installed: false, version: null, executable: null, incomplete: false }, job: null }
  const zotero = {
    status: async options => { calls.push(['status', options]); return ready },
    startInstall: input => {
      calls.push(['install', input])
      if (input.accept !== true) throw Object.assign(new Error('Installing needs your explicit confirmation.'), { status: 400 })
      if (input.version !== '0.13.2') throw Object.assign(new Error('This build installs zotero-mcp-server 0.13.2 only.'), { status: 400 })
      return { id: 'install_1', state: 'running', step: 'python', log: [] }
    },
    uninstall: () => { calls.push(['uninstall']); return { removed: true, server_removed: true, server_kept: false, requiresRestart: true } },
  }
  const handler = createDesktopHandler({ store, recorder, settings: { get: () => ({ preference: 'en' }) }, catalog: { items: [] }, zotero })
  const server = createServer((req, res) => { void handler(req, res) })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const origin = `http://127.0.0.1:${server.address().port}`
  t.after(async () => { recorder.stop(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); fs.rmSync(root, { recursive: true, force: true }) })
  const request = (route, { method = 'GET', value, headers = {} } = {}) => new Promise((resolve, reject) => {
    const payload = value === undefined ? undefined : JSON.stringify(value)
    const req = httpRequest(`${origin}${route}`, { method, headers: { ...(method === 'POST' ? { 'Content-Type': 'application/json', 'X-AutoQSAR-Request': '1', Origin: origin } : {}), ...headers } }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let data; try { data = JSON.parse(text) } catch { /* not JSON */ } resolve({ status: res.statusCode, data, text }) })
    })
    req.on('error', reject)
    if (payload !== undefined) req.write(payload)
    req.end()
  })
  return { calls, request, origin, ready }
}

test('status is readable, can be refreshed on demand, and rides along with the extensions page', async t => {
  const f = await fixture(t)
  const direct = await f.request('/autoqsar/api/zotero')
  assert.equal(direct.status, 200)
  assert.equal(direct.data.pinned.license, 'MIT')
  assert.deepEqual(f.calls.at(-1), ['status', { fresh: false }])
  await f.request('/autoqsar/api/zotero?fresh=1')
  assert.deepEqual(f.calls.at(-1), ['status', { fresh: true }])
  const extensions = await f.request('/autoqsar/api/extensions')
  assert.equal(extensions.data.zotero_install.python.version, '3.12.3')
  assert.deepEqual(f.calls.at(-1), ['status', { waitMs: 1200 }], 'The extensions page never waits long on slow probing')
})

test('an install needs an explicit acceptance and the pinned version, and a plain GET never installs', async t => {
  const f = await fixture(t)
  const refused = await f.request('/autoqsar/api/zotero/install', { method: 'POST', value: { version: '0.13.2' } })
  assert.equal(refused.status, 400)
  assert.match(refused.data.error, /explicit confirmation/)
  const wrongVersion = await f.request('/autoqsar/api/zotero/install', { method: 'POST', value: { accept: true, version: '9.9.9' } })
  assert.equal(wrongVersion.status, 400)
  assert.match(wrongVersion.data.error, /0\.13\.2 only/)
  const accepted = await f.request('/autoqsar/api/zotero/install', { method: 'POST', value: { accept: true, version: '0.13.2', python: 'C:/Python312/python.exe' } })
  assert.equal(accepted.status, 200)
  assert.equal(accepted.data.result.state, 'running')
  assert.deepEqual(f.calls.filter(call => call[0] === 'install').at(-1)[1], { accept: true, version: '0.13.2', python: 'C:/Python312/python.exe' }, 'Only the acceptance, the version and an optional Python path are forwarded')
  const before = f.calls.length
  assert.equal((await f.request('/autoqsar/api/zotero/install')).status, 404, 'GET is not an install route')
  assert.equal(f.calls.length, before)
})

test('install and removal are refused from other pages or without the application header', async t => {
  const f = await fixture(t)
  for (const route of ['install', 'uninstall']) {
    const base = `/autoqsar/api/zotero/${route}`
    const body = { accept: true, version: '0.13.2' }
    assert.equal((await f.request(base, { method: 'POST', value: body, headers: { 'X-AutoQSAR-Request': '' } })).status, 403, 'Missing application header')
    assert.equal((await f.request(base, { method: 'POST', value: body, headers: { Origin: 'https://evil.example' } })).status, 403, 'Another origin')
    assert.equal((await f.request(base, { method: 'POST', value: body, headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403, 'A cross-site request')
    assert.equal((await f.request(base, { method: 'POST', value: body, headers: { Host: 'attacker.example' } })).status, 403, 'A request addressed to another host name (DNS rebinding)')
  }
  assert.equal(f.calls.some(call => call[0] === 'install' || call[0] === 'uninstall'), false, 'None of the refused requests reached the installer')
})

test('removal is a POST that reports what it did', async t => {
  const f = await fixture(t)
  const removed = await f.request('/autoqsar/api/zotero/uninstall', { method: 'POST', value: {} })
  assert.equal(removed.status, 200)
  assert.deepEqual(removed.data.result, { removed: true, server_removed: true, server_kept: false, requiresRestart: true })
})
