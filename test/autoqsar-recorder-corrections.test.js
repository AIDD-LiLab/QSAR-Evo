import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { ResearchStore } from '../src/autoqsar/research-store.js'
import { createRecorder } from '../src/autoqsar/recorder.js'

// All requests use this local responder and all persistence uses an isolated temporary profile.
function fixture(t, respond = () => ({ status: 'skip', records: [] })) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-recorder-corrections-'))
  const workspace = path.join(root, 'workspace'); fs.mkdirSync(workspace)
  const store = new ResearchStore({ home: path.join(root, 'home') })
  const project = store.ensureProject(workspace)
  const packets = []
  const fetchImpl = async (_url, options) => {
    const packet = JSON.parse(JSON.parse(options.body).messages[1].content)
    packets.push(packet)
    const plan = await respond(packet)
    return { ok: true, text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(plan) } }] }) }
  }
  const recorder = createRecorder({ store, fetchImpl })
  recorder.configure({ enabled: true, baseUrl: 'https://offline-fixture.invalid/v1', model: 'offline-fixture', authMode: 'none', batchMinEvents: 3 })
  const recorders = [recorder]
  t.after(() => { recorders.forEach(item => item.stop()); fs.rmSync(root, { recursive: true, force: true }) })
  let sequence = 0
  const events = () => Array.from({ length: 3 }, () => store.appendEvent(project.id, { type: 'tool/result', summary: `Observed independent evidence ${++sequence}.` }))
  const corrected = count => Array.from({ length: count }, (_, index) => {
    const node = store.saveNode(project.id, { title: `Scientific claim ${index}`, body: 'Original claim.' })
    return store.reviewNode(project.id, node.id, { action: 'correct', body: `Human-corrected scope ${index}.`, expect_revision: 1 })
  })
  const restart = () => {
    const result = createRecorder({ store: new ResearchStore({ home: store.home }), fetchImpl })
    recorders.push(result)
    return result
  }
  const queue = () => {
    const state = recorder._state()
    recorder._queue(state, recorder._settings(), { force: true, projectId: project.id })
    recorder._save(state)
    return state
  }
  return { store, project, recorder, packets, events, corrected, restart, queue }
}

test('41 corrections drain 20/20/1 across real event batches, including queued packets and restart', async t => {
  const f = fixture(t)
  const corrected = f.corrected(41)
  assert.equal(f.recorder.status().pendingHumanCorrections, 41)
  f.events(); f.queue()
  f.events(); const queued = f.queue()
  assert.deepEqual(queued.batches[0].packet.pending_human_corrections, queued.batches[1].packet.pending_human_corrections, 'Both packets initially predate any acknowledgement')
  await f.recorder.run()
  assert.equal(f.recorder.status().pendingHumanCorrections, 21)
  const restarted = f.restart()
  await restarted.run()
  assert.equal(restarted.status().pendingHumanCorrectionsByProject[f.project.id], 1)
  // Pending correction metadata alone must not cause an extra paid, evidence-free model request.
  await restarted.run({ force: true })
  assert.equal(f.packets.length, 2)
  f.events()
  await restarted.run()
  assert.deepEqual(f.packets.map(packet => packet.pending_human_corrections.length), [20, 20, 1])
  const delivered = f.packets.flatMap(packet => packet.pending_human_corrections.map(node => `${node.id}:${node.revision}`))
  assert.deepEqual([...new Set(delivered)].sort(), corrected.map(node => `${node.id}:2`).sort())
  assert.equal(delivered.length, 41, 'No previously acknowledged correction is repeatedly charged as pending')
  assert.equal(restarted.status().pendingHumanCorrections, 0)
  assert.ok(f.packets.every(packet => packet.events.length === 3 && packet.memory.length <= 30))
  const sourceIds = f.packets.flatMap(packet => packet.events.map(event => event.id))
  assert.equal(new Set(sourceIds).size, 9, 'Refreshing context preserves disjoint genuine event batches')
  assert.equal(f.store.listNodes(f.project.id).length, 41, 'A skip does not manufacture research findings')
  const finalRestart = f.restart()
  await finalRestart.run({ force: true })
  assert.equal(f.packets.length, 3)
  assert.equal(finalRestart.status().pendingHumanCorrections, 0)
})

test('a waiting packet receives a correction made after it was queued and persists the exact request snapshot', async t => {
  const f = fixture(t)
  f.events(); f.queue()
  const [node] = f.corrected(1)
  await f.recorder.run()
  assert.deepEqual(f.packets[0].pending_human_corrections.map(item => [item.id, item.revision]), [[node.id, 2]])
  const [batch] = f.recorder._state().batches
  const session = f.recorder.readSession(batch.session_id)
  assert.deepEqual(batch.packet, f.packets[0])
  assert.deepEqual(batch.acknowledged_corrections, [{ id: node.id, revision: 2 }])
  assert.deepEqual(session.request.pending_human_correction_revisions, batch.acknowledged_corrections)
  assert.equal(session.request.packet_sha256, createHash('sha256').update(JSON.stringify(batch.packet)).digest('hex'))
})

test('an in-flight revision acknowledgement never clears a newer human correction', async t => {
  let release, entered
  const gate = new Promise(resolve => { release = resolve })
  const reached = new Promise(resolve => { entered = resolve })
  const f = fixture(t, async () => {
    if (f.packets.length === 1) { entered(); await gate }
    return { status: 'skip', records: [] }
  })
  const [node] = f.corrected(1)
  f.events()
  const first = f.recorder.run()
  await reached
  f.store.reviewNode(f.project.id, node.id, { action: 'correct', body: 'A second scientific correction during the request.', expect_revision: 2 })
  release(); await first
  assert.deepEqual(f.recorder.status().batches[0].acknowledged_corrections, [{ id: node.id, revision: 2 }])
  assert.equal(f.recorder.status().pendingHumanCorrections, 1)
  const restarted = f.restart()
  f.events(); await restarted.run()
  assert.deepEqual(f.packets.map(packet => packet.pending_human_corrections.map(item => item.revision)), [[2], [3]])
  assert.equal(restarted.status().pendingHumanCorrections, 0)
})

test('a failed request acknowledges nothing, retains source validation, and refreshes corrections on explicit retry', async t => {
  let fail = true
  const f = fixture(t, packet => fail
    ? { status: 'records', records: [{ title: 'Invalid source', body: 'Memory is not new evidence.', source_event_ids: [packet.pending_human_corrections[0].id] }] }
    : { status: 'skip', records: [] })
  const [node] = f.corrected(1)
  f.events(); await f.recorder.run()
  assert.equal(f.recorder.status().batches[0].status, 'failed')
  assert.match(f.recorder.status().lastError, /source event IDs/)
  assert.equal(f.recorder.status().pendingHumanCorrections, 1)
  assert.equal(f.recorder.status().batches[0].acknowledged_corrections, undefined)
  await f.recorder.run({ force: true })
  assert.equal(f.packets.length, 3, 'Three asks before the pause; failure backoff then still prevents repeated requests')
  f.store.reviewNode(f.project.id, node.id, { action: 'correct', body: 'Revised while awaiting retry.', expect_revision: 2 })
  fail = false
  const restarted = f.restart()
  restarted.retry(); await restarted.run({ force: true })
  assert.equal(f.packets.length, 4)
  assert.deepEqual(f.packets[3].events, f.packets[0].events)
  assert.equal(f.packets[3].pending_human_corrections[0].revision, 3)
  assert.equal(restarted.status().pendingHumanCorrections, 0)
  assert.equal(f.store.listNodes(f.project.id).length, 1)
})

test('partial writes with a paid plan retain their original correction revisions across restart', async t => {
  const f = fixture(t, packet => ({ status: 'records', records: ['First finding', 'Second finding'].map(title => ({ title, body: 'Observed evidence.', source_event_ids: [packet.events[0].id] })) }))
  const [node] = f.corrected(1)
  const save = f.store.saveNode.bind(f.store)
  let writes = 0
  f.store.saveNode = (...args) => { if (++writes === 2) throw new Error('fixture disk failure'); return save(...args) }
  f.events(); await f.recorder.run()
  assert.equal(f.recorder.status().batches[0].status, 'failed')
  assert.equal(f.recorder.status().pendingHumanCorrections, 1)
  f.store.reviewNode(f.project.id, node.id, { action: 'correct', body: 'New human correction during a paused partial write.', expect_revision: 2 })
  const restarted = f.restart()
  restarted.retry(); await restarted.run({ force: true })
  assert.equal(f.packets.length, 1, 'A persisted valid plan resumes without a second model request')
  assert.equal(f.store.listNodes(f.project.id).length, 3, 'Capture keys keep already-written records idempotent')
  assert.deepEqual(restarted.status().batches[0].acknowledged_corrections, [{ id: node.id, revision: 2 }])
  assert.equal(restarted.status().pendingHumanCorrections, 1, 'The newer revision has not been sent')
  f.events(); await restarted.run()
  assert.equal(f.packets[1].pending_human_corrections[0].revision, 3)
  assert.equal(restarted.status().pendingHumanCorrections, 0)
})

test('legacy completed packets acknowledge only their uniquely matched historical correction views', async t => {
  const f = fixture(t)
  f.corrected(41)
  f.events(); await f.recorder.run()
  const state = f.recorder._state()
  const deliveredIds = state.batches[0].packet.pending_human_corrections.map(node => node.id)
  // This is the old stored shape: bounded correction views with no revision field or explicit receipts.
  delete state.batches[0].acknowledged_corrections
  for (const node of [...state.batches[0].packet.memory, ...state.batches[0].packet.pending_human_corrections]) delete node.revision
  f.recorder._save(state)
  const restarted = f.restart()
  assert.equal(restarted.status().pendingHumanCorrections, 21, 'Reliable legacy deliveries do not all replay on upgrade')
  f.store.reviewNode(f.project.id, deliveredIds[0], { action: 'correct', body: 'A new correction after the legacy delivery.', expect_revision: 2 })
  assert.equal(restarted.status().pendingHumanCorrections, 22, 'Only the historical delivered revision was acknowledged')
  f.events(); await restarted.run()
  assert.ok(f.packets[1].pending_human_corrections.every(node => !deliveredIds.includes(node.id) || node.revision === 3))
  f.events(); await restarted.run()
  assert.equal(restarted.status().pendingHumanCorrections, 0)
  assert.ok(f.packets.slice(1).flatMap(packet => packet.pending_human_corrections).some(node => node.id === deliveredIds[0] && node.revision === 3))
})

test('ambiguous or missing legacy correction evidence remains pending instead of using a time watermark', async t => {
  const f = fixture(t)
  const [node] = f.corrected(1)
  f.events(); await f.recorder.run()
  const state = f.recorder._state()
  delete state.batches[0].acknowledged_corrections
  delete state.batches[0].packet.pending_human_corrections[0].revision
  f.recorder._save(state)
  const actualHistory = f.store.nodeHistory.bind(f.store)
  f.store.nodeHistory = (...args) => {
    const history = actualHistory(...args)
    return [...history, { ...history.at(-1), revision: 3 }]
  }
  assert.equal(f.recorder.status().pendingHumanCorrections, 1, 'Indistinguishable saved views cannot establish one exact revision')
  f.store.nodeHistory = actualHistory
  delete state.batches[0].packet
  f.recorder._save(state)
  assert.equal(f.recorder.status().pendingHumanCorrections, 1, 'A completed timestamp alone is not a delivery receipt')
  f.events(); await f.recorder.run()
  assert.deepEqual(f.packets[1].pending_human_corrections.map(item => [item.id, item.revision]), [[node.id, 2]])
  assert.equal(f.recorder.status().pendingHumanCorrections, 0)
})

test('a complete correction tail is delivered before acknowledgement and old truncated views are replayed', async t => {
  const f = fixture(t)
  const [initial] = f.corrected(1)
  const body = `${'Background evidence. '.repeat(180)}Critical tail: the proposed activity gain was an assay artifact.`
  const node = f.store.reviewNode(f.project.id, initial.id, { action: 'correct', body, expect_revision: 2 })
  f.events(); await f.recorder.run()
  const packet = f.packets[0]
  assert.equal(packet.pending_human_corrections[0].body, body)
  assert.equal(packet.pending_human_corrections[0].content_complete, true)
  assert.ok(packet.memory[0].body.length <= 2000, 'Ordinary retrieval remains a bounded preview')
  assert.equal(f.recorder.status().pendingHumanCorrections, 0)
  // An older completed request only transmitted its preview, even if its saved timestamp
  // and (for an intermediate version) revision identify the full historical node.
  const state = f.recorder._state()
  const legacy = state.batches[0].packet.pending_human_corrections[0]
  legacy.body = legacy.body.slice(0, 2000)
  delete legacy.content_complete
  delete state.batches[0].acknowledged_corrections
  f.recorder._save(state)
  const restarted = f.restart()
  assert.equal(restarted.status().pendingHumanCorrections, 1)
  f.events(); await restarted.run()
  assert.deepEqual(f.packets[1].pending_human_corrections.map(item => [item.id, item.revision, item.body]), [[node.id, 3, body]])
  assert.equal(restarted.status().pendingHumanCorrections, 0)
})

test('large complete structured corrections respect the text budget without silently clipping or acknowledging the rest', async t => {
  const f = fixture(t)
  const nodes = f.corrected(3).map(node => f.store.reviewNode(f.project.id, node.id, {
    action: 'correct', expect_revision: 2, question: 'Q'.repeat(8000), finding: 'F'.repeat(8000),
    decision: 'D'.repeat(8000), rationale: 'R'.repeat(8000), details: `${'E'.repeat(7900)}Critical final scope.`, note: 'N'.repeat(12000),
  }))
  for (let batch = 0; batch < 3; batch++) {
    f.events(); await f.recorder.run()
    const corrections = f.packets[batch].pending_human_corrections
    assert.equal(corrections.length, 1, 'One full correction fits; a second would exceed the readable-text context budget')
    assert.equal(corrections[0].body, nodes.find(node => node.id === corrections[0].id).body)
    assert.ok(corrections[0].body.endsWith('Critical final scope.'))
    assert.equal(corrections[0].human_note.length, 12000)
    assert.equal(f.recorder.status().pendingHumanCorrections, 2 - batch)
  }
  assert.equal(new Set(f.packets.flatMap(packet => packet.pending_human_corrections.map(node => node.id))).size, 3)
})
