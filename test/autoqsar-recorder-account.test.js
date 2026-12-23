import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { ResearchStore } from '../src/autoqsar/research-store.js'
import { createRecorder } from '../src/autoqsar/recorder.js'

// With the OpenAI account chosen in Settings the Recorder asks that account directly: no API address, key or HTTP call of its own.
function fixture(t, answer) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-recorder-account-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const workspace = path.join(root, 'workspace'); fs.mkdirSync(workspace)
  const store = new ResearchStore({ home: path.join(root, 'dsh') })
  const project = store.ensureProject(workspace)
  const fetched = [], asked = []
  const recorder = createRecorder({ store, fetchImpl: async url => { fetched.push(url); throw new Error('The API must not be used in account mode.') } })
  t.after(() => recorder.stop())
  recorder.useAccount({ complete: async request => {
    asked.push(request)
    if (answer) return answer(request, JSON.parse(request.user))
    const packet = JSON.parse(request.user)
    return JSON.stringify({ status: 'records', records: [{ title: 'Observed via account', body: 'A fixture was observed; no general claim follows.', kind: 'finding', source_event_ids: [packet.events[0].id] }] })
  } })
  const event = store.appendEvent(project.id, { type: 'tool/result', summary: 'Observed test evidence.', session_id: 'main', payload: { source_event_id: 'dsh:main:1' } })
  return { store, project, recorder, event, fetched, asked }
}

test('a signed-in OpenAI account runs the Recorder without any API configuration', async t => {
  const f = fixture(t)
  assert.equal(f.recorder.readiness().configured, false, 'API mode with nothing configured')
  f.recorder.setConnection({ mode: 'openai', ready: true })
  const readiness = f.recorder.readiness()
  assert.equal(readiness.configured, true)
  assert.equal(readiness.source, 'account')
  assert.equal(f.recorder.getSettings().source, 'account')
  assert.equal(f.recorder.getSettings().accountModel, 'gpt-5.6-luna')
  await f.recorder.run({ force: true })
  assert.deepEqual(f.fetched, [])
  assert.equal(f.asked.length, 1)
  assert.equal(f.asked[0].model, 'gpt-5.6-luna')
  assert.match(f.asked[0].system, /independent research-memory Recorder/)
  assert.ok(f.asked[0].signal instanceof AbortSignal)
  const node = f.store.listNodes(f.project.id)[0]
  assert.equal(node.review_state, 'pending_review')
  assert.equal(node.provenance.source, 'independent-recorder')
  assert.deepEqual(node.source_event_ids, [f.event.id])
  const session = f.recorder.readSession(f.recorder.status().batches[0].session_id)
  assert.equal(session.request.via, 'openai-account')
  assert.equal(session.request.model, 'gpt-5.6-luna')
  assert.equal(JSON.stringify(f.recorder.status()).includes('Bearer'), false)
})

test('choosing the account without being signed in blocks research instead of falling back to a missing API', async t => {
  const f = fixture(t)
  f.recorder.setConnection({ mode: 'openai', ready: false })
  const readiness = f.recorder.readiness()
  assert.equal(readiness.configured, false)
  assert.equal(readiness.reason, 'account-login-required')
  await assert.rejects(f.recorder.run({ force: true }), /Recorder is required/)
  assert.equal(f.asked.length, 0)
  assert.equal(f.recorder.getSettings().accountReady, false)
  f.recorder.setConnection({ mode: 'openai', ready: true })
  await f.recorder.run({ force: true })
  assert.equal(f.asked.length, 1)
  assert.equal(f.store.listNodes(f.project.id).length, 1)
})

test('switching back to the API uses the API settings again and the account is never asked', async t => {
  const f = fixture(t)
  f.recorder.setConnection({ mode: 'openai', ready: true })
  f.recorder.setConnection({ mode: 'api', ready: true })
  assert.equal(f.recorder.getSettings().source, 'api')
  assert.equal(f.recorder.readiness().configured, false)
  await assert.rejects(f.recorder.run({ force: true }), /Recorder is required/)
  assert.deepEqual(f.asked, [])
})

test('the account mode is ignored when no account route was provided', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-recorder-account-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const recorder = createRecorder({ store: new ResearchStore({ home: path.join(root, 'dsh') }) })
  t.after(() => recorder.stop())
  recorder.setConnection({ mode: 'openai', ready: true })
  assert.equal(recorder.getSettings().source, 'api')
  assert.equal(recorder.readiness().configured, false)
})

test('an account answer may be fenced or introduced by a sentence; anything without a JSON object fails the batch for retry', async t => {
  const answers = ['```json\n{"status":"skip","records":[]}\n```', 'Here is the plan: {"status":"skip","records":[]} Done.', 'no json here', 'no json here', 'no json here']
  const f = fixture(t, () => answers.shift())
  f.recorder.setConnection({ mode: 'openai', ready: true })
  await f.recorder.run({ force: true })
  assert.equal(f.recorder.status().batches[0].status, 'done')
  f.store.appendEvent(f.project.id, { type: 'tool/result', summary: 'Second batch evidence.', session_id: 'main', payload: { source_event_id: 'dsh:main:2' } })
  await f.recorder.run({ force: true })
  assert.equal(f.recorder.status().batches.at(-1).status, 'done')
  f.store.appendEvent(f.project.id, { type: 'tool/result', summary: 'Third batch evidence.', session_id: 'main', payload: { source_event_id: 'dsh:main:3' } })
  await f.recorder.run({ force: true })
  const last = f.recorder.status().batches.at(-1)
  assert.equal(last.status, 'failed')
  assert.match(last.error, /^Recorder request or validation failed/)
})

test('an unusable account fails the batch with a Recorder message, exposes nothing else and can be retried', async t => {
  let failing = true
  const f = fixture(t, () => {
    if (failing) throw Object.assign(new Error('Sign in with your OpenAI account and choose it in Settings before using it.'), { code: 'AUTOQSAR_ACCOUNT_CONNECTION' })
    return '{"status":"skip","records":[]}'
  })
  f.recorder.setConnection({ mode: 'openai', ready: true })
  await f.recorder.run({ force: true })
  const batch = f.recorder.status().batches[0]
  assert.equal(batch.status, 'failed')
  assert.match(batch.error, /^Recorder could not use the OpenAI account \(Sign in with your OpenAI account/)
  assert.match(batch.error, /retry/)
  assert.equal(f.recorder.readiness().state, 'blocked')
  failing = false
  f.recorder.retry()
  await f.recorder.run({ force: true })
  assert.equal(f.recorder.status().batches[0].status, 'done')

  const g = fixture(t, () => { throw new Error('upstream said: Bearer secret-token-value') })
  g.recorder.setConnection({ mode: 'openai', ready: true })
  await g.recorder.run({ force: true })
  assert.doesNotMatch(JSON.stringify(g.recorder.status()), /secret-token-value/)
})

test('losing the sign-in stops a running request and blocks research until it returns', async t => {
  let release
  const f = fixture(t, request => new Promise((resolve, reject) => {
    request.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
    release = () => resolve('{"status":"skip","records":[]}')
  }))
  f.recorder.setConnection({ mode: 'openai', ready: true })
  const running = f.recorder.run({ force: true })
  await new Promise(resolve => setImmediate(resolve))
  f.recorder.setConnection({ mode: 'openai', ready: false })
  await running
  assert.equal(f.recorder.status().batches[0].status, 'failed')
  assert.equal(f.recorder.readiness().configured, false)
  assert.equal(typeof release, 'function')
})

test('the account model is validated; API fields are optional only while the account is chosen', async t => {
  const f = fixture(t)
  assert.throws(() => f.recorder.configure({ batchMinEvents: 5 }), /Invalid URL|baseUrl/i, 'API mode still needs its address')
  f.recorder.setConnection({ mode: 'openai', ready: true })
  const saved = f.recorder.configure({ accountModel: 'gpt-5.5', batchMinEvents: 5, intervalMinutes: 10 })
  assert.equal(saved.accountModel, 'gpt-5.5')
  assert.equal(saved.batchMinEvents, 5)
  assert.equal(saved.configured, true)
  for (const bad of ['', 'bad model', 'x'.repeat(65), 42]) assert.throws(() => f.recorder.configure({ accountModel: bad }), /OpenAI account model/)
  assert.throws(() => f.recorder.configure({ baseUrl: 'not a url' }), /Invalid URL|HTTP/i, 'an API address that is given must still be valid')
  await f.recorder.run({ force: true })
  assert.equal(f.asked[0].model, 'gpt-5.5')
})

test('an answer that fails validation is asked again up to three times before the project pauses', async t => {
  let asks = 0
  const f = fixture(t, (_request, packet) => {
    asks++
    // The first answer names an event that is not in the batch, the second is not JSON, the third is valid.
    if (asks === 1) return JSON.stringify({ status: 'records', records: [{ title: 'Invented source', body: 'x', source_event_ids: ['event-that-does-not-exist'] }] })
    if (asks === 2) return 'sorry, I cannot produce JSON'
    return JSON.stringify({ status: 'records', records: [{ title: 'Observed after two repairs', body: 'A fixture was observed.', kind: 'finding', source_event_ids: [packet.events[0].id] }] })
  })
  f.recorder.setConnection({ mode: 'openai', ready: true })
  let paused = 0
  f.recorder.onFailure(() => { paused++ })
  await f.recorder.run({ force: true })
  assert.equal(asks, 3)
  assert.equal(paused, 0, 'the project was never paused')
  assert.equal(f.recorder.status().batches[0].status, 'done')
  assert.equal(f.recorder.status().batches[0].attempts, 1, 'the three asks are one attempt')
  assert.equal(f.recorder.readiness().state, 'ready')
  assert.equal(f.store.listNodes(f.project.id).length, 1)
  assert.equal(f.recorder.readSession(f.recorder.status().batches[0].session_id).status, 'done', 'the transcript ends as done, not as the failed asks')

  // A failure that outlasts the asks pauses the project as before, after exactly three asks.
  asks = 0
  const g = fixture(t, () => { asks++; return 'still not JSON' })
  g.recorder.setConnection({ mode: 'openai', ready: true })
  let pausedG = 0
  g.recorder.onFailure(() => { pausedG++ })
  await g.recorder.run({ force: true })
  assert.equal(asks, 3)
  assert.equal(pausedG, 1)
  assert.equal(g.recorder.status().batches[0].status, 'failed')
  assert.equal(g.recorder.readiness().state, 'blocked')
  await g.recorder.run({ force: true })
  assert.equal(asks, 3, 'backoff then prevents further asks')
})

test('a stop, an unreadable plan store and a missing sign-in are not asked again', async t => {
  // Stopping during an ask ends it without a second ask.
  let asks = 0
  const f = fixture(t, request => new Promise((_resolve, reject) => { asks++; request.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }); setTimeout(() => f.recorder.stop(), 10) }))
  f.recorder.setConnection({ mode: 'openai', ready: true })
  await f.recorder.run({ force: true })
  assert.equal(asks, 1)
  assert.equal(f.recorder.status().batches[0].status, 'failed')
  // An account that cannot be used is reported after the asks it allows, and a lost sign-in stops the asking at once.
  let accountAsks = 0
  const g = fixture(t, () => { accountAsks++; throw Object.assign(new Error('Sign in with your OpenAI account and choose it in Settings before using it.'), { code: 'AUTOQSAR_ACCOUNT_CONNECTION' }) })
  g.recorder.setConnection({ mode: 'openai', ready: true })
  g.recorder.useAccount({ complete: async () => { accountAsks++; g.recorder.setConnection({ mode: 'openai', ready: false }); throw new Error('lost') } })
  await g.recorder.run({ force: true })
  assert.equal(accountAsks, 1, 'once the sign-in is gone, asking again is pointless')
})
