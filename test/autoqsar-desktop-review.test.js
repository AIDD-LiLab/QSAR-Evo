import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer, request as httpRequest } from 'node:http'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { createDesktopHandler } from '../src/autoqsar/desktop-plugin.js'
import { ResearchStore } from '../src/autoqsar/research-store.js'
import { createRecorder } from '../src/autoqsar/recorder.js'

async function fixture(t) {
  const home = mkdtempSync(path.join(tmpdir(), 'autoqsar-api-review-'))
  const previous = process.env.AUTOQSAR_HOME
  process.env.AUTOQSAR_HOME = home
  const cwd = path.join(home, 'research'); mkdirSync(cwd)
  const store = new ResearchStore({ home })
  const project = store.ensureProject(cwd)
  let modelCalls = 0
  const recorder = createRecorder({ store, fetchImpl: async () => { modelCalls++; throw new Error('No model call is allowed in this test.') } })
  let language = 'zh'
  const settings = {
    get(namespace) { assert.equal(namespace, 'locale'); return { preference: language } },
    async update(namespace, value) { assert.equal(namespace, 'locale'); language = value.preference },
  }
  const handler = createDesktopHandler({ store, recorder, settings, catalog: { items: [] }, zotero: { status: async () => null } })
  const server = createServer((req, res) => { void handler(req, res) })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const origin = `http://127.0.0.1:${server.address().port}`
  t.after(async () => {
    recorder.stop()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    if (previous === undefined) delete process.env.AUTOQSAR_HOME
    else process.env.AUTOQSAR_HOME = previous
    rmSync(home, { recursive: true, force: true })
  })
  const request = (route, { method = 'GET', value, raw, headers = {} } = {}) => new Promise((resolve, reject) => {
    const payload = raw ?? (value === undefined ? undefined : JSON.stringify(value))
    const req = httpRequest(`${origin}${route}`, { method, headers: {
      ...(method === 'POST' ? { 'Content-Type': 'application/json', 'X-AutoQSAR-Request': '1', Origin: origin } : {}),
      ...headers,
    } }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let data
        try { data = JSON.parse(text) } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, data })
      })
    })
    req.on('error', reject)
    req.end(payload)
  })
  return { home, cwd, project, store, recorder, request, origin, modelCalls: () => modelCalls }
}

test('desktop API rejects cross-origin/forged Host and mutation without its request marker', async t => {
  const f = await fixture(t)
  const state = `/autoqsar/api/state?projectId=${f.project.id}`
  assert.equal((await f.request(state)).status, 200)
  assert.equal((await f.request(state, { headers: { Origin: 'https://unrelated.invalid' } })).status, 403)
  assert.equal((await f.request(state, { headers: { Host: 'unrelated.invalid' } })).status, 403)
  assert.equal((await f.request(state, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403)
  assert.equal((await f.request('/autoqsar/api/chapters', { method: 'POST', value: { projectId: f.project.id, title: 'Blocked' }, headers: { 'X-AutoQSAR-Request': '' } })).status, 403)
  assert.equal(f.store.snapshot(f.project.id).chapters.length, 0)
  const asset = await f.request('/autoqsar')
  assert.equal(asset.status, 200)
  assert.match(asset.headers['content-security-policy'], /default-src 'self'/)
  assert.equal(asset.headers['cache-control'], 'no-store')
})

test('malformed, oversized and non-JSON request bodies never change persisted research data', async t => {
  const f = await fixture(t)
  const route = '/autoqsar/api/chapters'
  assert.equal((await f.request(route, { method: 'POST', raw: '{broken' })).status, 400)
  assert.equal((await f.request(route, { method: 'POST', value: [] })).status, 400)
  assert.equal((await f.request(route, { method: 'POST', value: { projectId: f.project.id, title: 'Blocked' }, headers: { 'Content-Type': 'text/plain' } })).status, 415)
  assert.equal((await f.request(route, { method: 'POST', raw: `{"title":"${'x'.repeat(1_048_576)}"}` })).status, 413)
  assert.equal(f.store.snapshot(f.project.id).chapters.length, 0)
})

test('Recorder and local-plugin secret settings remain masked through real HTTP save/read/edit', async t => {
  const f = await fixture(t)
  const secret = 'fixture-recorder-credential'
  const refused = await f.request('/autoqsar/api/recorder/settings', { method: 'POST', value: { enabled: false, apiKey: secret } })
  assert.equal(refused.status, 409)
  assert.equal(refused.data.code, 'RECORDER_REQUIRED')
  assert.equal(f.recorder.getSettings().hasApiKey, false, 'A rejected disable cannot mutate the credential')
  const configured = await f.request('/autoqsar/api/recorder/settings', { method: 'POST', value: { baseUrl: 'http://fixture.invalid/v1', model: 'local-recorder-fixture', apiKey: secret } })
  assert.equal(configured.status, 200)
  assert.doesNotMatch(configured.text, /fixture-recorder-credential/)
  const state = await f.request(`/autoqsar/api/state?projectId=${f.project.id}`)
  assert.equal(state.data.recorder.settings.apiKey, '********')
  assert.equal(state.data.recorder.readiness.configured, true)
  assert.equal((await f.request('/autoqsar/api/recorder/settings', { method: 'POST', value: { clearApiKey: true } })).status, 200)
  assert.equal((await f.request('/autoqsar/api/recorder/run', { method: 'POST', value: { projectId: f.project.id } })).status, 409)
  assert.equal(f.modelCalls(), 0)
  const modulePath = path.join(f.home, 'local-fixture.mjs')
  writeFileSync(modulePath, 'export function apply() {}\n')
  const saved = await f.request('/autoqsar/api/extensions/plugin', { method: 'POST', value: { name: 'local-fixture', modulePath, config: { nested: { apiKey: 'fixture-plugin-credential' } } } })
  assert.equal(saved.status, 200)
  assert.doesNotMatch(saved.text, /fixture-plugin-credential/)
  assert.equal(saved.data.result.config.nested.apiKey, '[stored]')
  assert.equal((await f.request('/autoqsar/api/extensions/plugin', { method: 'POST', value: { ...saved.data.result, enabled: false } })).status, 200)
  const extensions = await f.request('/autoqsar/api/extensions')
  assert.equal(extensions.data.plugins[0].enabled, false)
  assert.doesNotMatch(extensions.text, /fixture-plugin-credential/)
})

test('memory detail includes historical sources, preserves review protection, and rejects stale revisions and foreign projects', async t => {
  const f = await fixture(t)
  const old = f.store.appendEvent(f.project.id, { type: 'fixture', summary: 'Original evidence.' })
  const recent = f.store.appendEvent(f.project.id, { type: 'fixture', summary: 'New evidence.' })
  const first = f.store.saveNode(f.project.id, { title: 'Observation', body: 'First version.', source_event_ids: [old.id] })
  const revised = f.store.saveNode(f.project.id, { id: first.id, expect_revision: first.revision, title: first.title, body: 'Updated interpretation.', source_event_ids: [recent.id] })
  for (let index = 0; index < 201; index++) f.store.appendEvent(f.project.id, { type: 'fixture', summary: `Later activity ${index}.` })
  const detail = await f.request(`/autoqsar/api/node?projectId=${f.project.id}&id=${first.id}`)
  assert.equal(detail.status, 200)
  assert.deepEqual(new Set(detail.data.sources.map(event => event.id)), new Set([old.id, recent.id]))
  assert.equal(detail.data.revisions.length, 2)
  const invalid = await f.request('/autoqsar/api/nodes', { method: 'POST', value: { projectId: f.project.id, title: 'Invalid type', body: 'Content.', kind: 'approved_fact' } })
  assert.equal(invalid.status, 400)
  const review = await f.request('/autoqsar/api/nodes/review', { method: 'POST', value: { projectId: f.project.id, id: first.id, action: 'correct', body: 'Human correction.', kind: 'closed_direction', expect_revision: revised.revision } })
  assert.equal(review.data.result.human_protected, true)
  assert.equal(review.data.result.kind, 'closed_direction')
  assert.equal((await f.request('/autoqsar/api/nodes/review', { method: 'POST', value: { projectId: f.project.id, id: first.id, action: 'confirm', expect_revision: revised.revision } })).status, 409)
  const otherPath = path.join(f.home, 'other'); mkdirSync(otherPath)
  const other = f.store.ensureProject(otherPath)
  assert.equal((await f.request(`/autoqsar/api/node?projectId=${other.id}&id=${first.id}`)).status, 400)
  assert.throws(() => f.store.saveNode(f.project.id, { id: first.id, expect_revision: review.data.result.revision, title: first.title, body: 'Model overwrite.' }), /protected/)
})

test('HTTP node creation and review preserve, change and detach real parents without altering frozen history', async t => {
  const f = await fixture(t)
  const post = (route, value) => f.request(`/autoqsar/api/${route}`, { method: 'POST', value: { projectId: f.project.id, ...value } })
  const root = (await post('nodes', { title: 'Root hypothesis', body: 'A fixture root.', parent_id: null })).data.result
  const alternative = (await post('nodes', { title: 'Alternative hypothesis', body: 'Another fixture root.' })).data.result
  const created = await post('nodes', { title: 'Measured child', body: 'A fixture result.', parent_id: root.id })
  assert.equal(created.status, 200)
  const child = created.data.result
  assert.equal(child.parent_id, root.id)
  const point = (await post('performance', { node_id: child.id, node_revision: 1, label: 'Frozen fixture', metric: 'Fixture metric', value: 0, direction: 'minimize', endpoint: 'Fixture endpoint', evaluation: 'Fixed fixture', unit: '' })).data.result
  const linked = await post('nodes/review', { id: child.id, action: 'correct', parent_id: alternative.id, expect_revision: 1 })
  assert.equal(linked.status, 200)
  assert.equal(linked.data.result.parent_id, alternative.id)
  assert.equal(linked.data.result.revision, 2)
  assert.equal((await post('nodes/review', { id: child.id, action: 'correct', parent_id: null, expect_revision: 1 })).status, 409)
  const retained = await post('nodes/review', { id: child.id, action: 'correct', title: 'Reviewed title', expect_revision: 2 })
  assert.equal(retained.data.result.parent_id, alternative.id, 'Absent parent input must remain absent rather than be coerced to null by the API')
  const detached = await post('nodes/review', { id: child.id, action: 'correct', parent_id: null, expect_revision: 3 })
  assert.equal(detached.status, 200)
  assert.equal(detached.data.result.parent_id, null)
  const detail = await f.request(`/autoqsar/api/node?projectId=${f.project.id}&id=${child.id}&revision=1`)
  assert.equal(detail.data.node.parent_id, root.id)
  assert.deepEqual(detail.data.revisions.map(node => node.parent_id), [root.id, alternative.id, alternative.id, null])
  const otherPath = path.join(f.home, 'another-project'); mkdirSync(otherPath)
  const other = f.store.ensureProject(otherPath), foreign = f.store.saveNode(other.id, { title: 'Foreign', body: 'A different project.' })
  assert.equal((await post('nodes', { title: 'Invalid child', body: 'Must not save.', parent_id: foreign.id })).status, 400)
  assert.equal((await post('nodes/review', { id: child.id, action: 'correct', parent_id: foreign.id, expect_revision: 4 })).status, 400)
  assert.equal((await post('nodes/review', { id: child.id, action: 'correct', parent_id: child.id, expect_revision: 4 })).status, 400)
  const performance = await f.request(`/autoqsar/api/performance?projectId=${f.project.id}`)
  assert.deepEqual(performance.data.points, [point])
  assert.equal(performance.data.points[0].source.hashMatches, true)
  for (const asset of ['research-graph.js', 'research-graph.css', 'source-events.js']) assert.equal((await f.request(`/autoqsar/${asset}`)).status, 200)
})

test('Outbox HTTP answers persist only actual choices; empty or repeated answers never approve', async t => {
  const f = await fixture(t)
  const decision = () => f.store.createDecision(f.project.id, { category: 'irreversible', question: 'Proceed?', options: [{ label: 'No' }, { label: 'Yes' }] })
  const first = decision()
  const empty = await f.request('/autoqsar/api/decisions/resolve', { method: 'POST', value: { projectId: f.project.id, id: first.id, selected: [] } })
  assert.equal(empty.data.result.status, 'cancelled')
  assert.equal(empty.data.result.answer, null)
  const second = decision()
  const wrong = await f.request('/autoqsar/api/decisions/resolve', { method: 'POST', value: { projectId: f.project.id, id: second.id, selected: ['Fabricated'] } })
  assert.equal(wrong.status, 400)
  assert.equal(f.store.readDecision(f.project.id, second.id).status, 'pending')
  const answered = await f.request('/autoqsar/api/decisions/resolve', { method: 'POST', value: { projectId: f.project.id, id: second.id, selected: ['No'] } })
  assert.deepEqual(answered.data.result.answer.selected, ['No'])
  assert.equal(Object.hasOwn(answered.data.result, 'approved'), false)
  assert.notEqual((await f.request('/autoqsar/api/decisions/resolve', { method: 'POST', value: { projectId: f.project.id, id: second.id, selected: ['Yes'] } })).status, 200)
})

test('locale API round trips the registered settings contract and refuses unsupported values', async t => {
  const f = await fixture(t)
  assert.equal((await f.request('/autoqsar/api/locale', { method: 'POST', value: { language: 'en' } })).status, 200)
  assert.equal((await f.request('/autoqsar/api/state')).data.locale, 'en')
  assert.equal((await f.request('/autoqsar/api/locale', { method: 'POST', value: { language: 'unsafe' } })).status, 400)
  assert.equal((await f.request('/autoqsar/api/state')).data.locale, 'en')
})
