import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createToolResultMessage } from '@deepseek-ai/dsh-llm'
import { ResearchStore, scopeFromAgent } from '../src/autoqsar/research-store.js'
import { createMemoryTools, deliverDecisionToMain } from '../src/autoqsar/memory-plugin.js'

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-memory-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const workspace = path.join(root, 'workspace')
  const other = path.join(root, 'other')
  fs.mkdirSync(workspace); fs.mkdirSync(other)
  const store = new ResearchStore({ home: path.join(root, 'dsh') })
  const project = store.ensureProject(workspace)
  const signal = new AbortController()
  const agent = { id: 'session-one', session: { header: { cwd: workspace }, events: [] } }
  return { root, workspace, other, store, project, signal, agent, exec: { agent, callId: 'current-call', signal: signal.signal } }
}
function evidence(f) { return f.store.appendEvent(f.project.id, { type: 'tool/result', summary: 'A real completed tool result.', session_id: 'session-one', payload: { source_event_id: 'dsh:session-one:2' } }) }
function tools(f, userQuestions = {}) { return Object.fromEntries(createMemoryTools({ userQuestions }, { store: f.store }).map(tool => [tool.name, tool])) }
const nodeInput = { title: 'Baseline is reproducible', body: 'The fixture is evidence for this test only.', kind: 'finding' }

test('workspace identity is canonical, persistent and strictly isolated', t => {
  const f = fixture(t)
  const event = evidence(f)
  const node = f.store.saveNode(f.project.id, { ...nodeInput, source_event_ids: [event.id] }, { session_id: f.agent.id })
  const reopened = new ResearchStore({ home: f.store.home })
  assert.deepEqual(reopened.readNode(f.project.id, node.id), node)
  const another = f.store.ensureProject(f.other)
  assert.throws(() => reopened.readNode(another.id, node.id), /not found/)
  assert.throws(() => reopened.saveNode(another.id, { ...nodeInput, source_event_ids: [event.id] }), /Unknown source/)
  assert.equal(f.store.ensureProject(path.join(f.workspace, '.')).id, f.project.id)
  assert.throws(() => scopeFromAgent({ id: 'x', session: { header: {} } }), /selected workspace/)
})

test('actual source events are idempotent but changed evidence cannot reuse an ID', t => {
  const f = fixture(t)
  const event = evidence(f)
  assert.deepEqual(evidence(f), event)
  assert.equal(f.store.listEvents(f.project.id).length, 1)
  assert.throws(() => f.store.appendEvent(f.project.id, { type: 'tool/result', summary: 'changed', session_id: 'session-one', payload: { source_event_id: event.id } }), /different content/)
})

test('revisions retain history and human corrections survive all model updates', t => {
  const f = fixture(t)
  const node = f.store.saveNode(f.project.id, nodeInput)
  assert.throws(() => f.store.saveNode(f.project.id, { ...nodeInput, id: node.id, expect_revision: 0 }), /revision changed/)
  const changed = f.store.saveNode(f.project.id, { ...nodeInput, body: 'Machine revision.', id: node.id, expect_revision: 1 })
  assert.throws(() => f.store.reviewNode(f.project.id, node.id, { action: 'correct', kind: 'invalid-type' }), /kind/)
  const reviewed = f.store.reviewNode(f.project.id, node.id, { action: 'correct', body: 'Human correction.', kind: 'closed_direction', expect_revision: changed.revision })
  assert.equal(reviewed.human_protected, true)
  assert.equal(reviewed.kind, 'closed_direction')
  assert.equal(f.store.nodeHistory(f.project.id, node.id)[0].kind, 'finding')
  assert.throws(() => f.store.saveNode(f.project.id, { ...nodeInput, id: node.id, expect_revision: reviewed.revision }), /protected/)
  assert.deepEqual(f.store.nodeHistory(f.project.id, node.id).map(item => item.body), [nodeInput.body, 'Machine revision.', 'Human correction.'])
  assert.equal(f.store.saveNode(f.project.id, { ...nodeInput, parent_id: node.id }).parent_id, node.id)
})

test('memory tool reads evidence from every retained revision without borrowing another project', async t => {
  const f = fixture(t)
  const old = evidence(f)
  const newer = f.store.appendEvent(f.project.id, { type: 'tool/result', summary: 'New observed evidence.' })
  const other = f.store.ensureProject(f.other)
  f.store.appendEvent(other.id, { type: 'tool/result', summary: 'Different workspace evidence.' })
  const first = f.store.saveNode(f.project.id, { ...nodeInput, source_event_ids: [old.id] })
  f.store.saveNode(f.project.id, { ...nodeInput, id: first.id, expect_revision: first.revision, source_event_ids: [newer.id] })
  const result = await tools(f).qsar_memory_read.execute({ id: first.id }, f.exec)
  assert.equal(result.revisions.length, 2)
  assert.deepEqual(new Set(result.sources.map(event => event.id)), new Set([old.id, newer.id]))
  assert.ok(result.sources.every(event => event.project_id === f.project.id))
})

test('parent and chapter links cannot escape the project or form cycles', t => {
  const f = fixture(t)
  const a = f.store.saveNode(f.project.id, nodeInput)
  const b = f.store.saveNode(f.project.id, { ...nodeInput, parent_id: a.id })
  assert.throws(() => f.store.saveNode(f.project.id, { ...nodeInput, id: a.id, expect_revision: 1, parent_id: b.id }), /cycle/)
  const other = f.store.ensureProject(f.other)
  const chapter = f.store.createChapter(other.id, { title: 'Other workspace' })
  assert.throws(() => f.store.saveNode(f.project.id, { ...nodeInput, chapter_id: chapter.id }), /already exist/)
})

test('human parent edits and explicit detachment are versioned without rewriting frozen performance sources', t => {
  const f = fixture(t)
  const parent = f.store.saveNode(f.project.id, { ...nodeInput, title: 'Earlier hypothesis' })
  const child = f.store.saveNode(f.project.id, { ...nodeInput, title: 'Measured result', parent_id: parent.id })
  const human = { source: 'desktop-user', role: 'HUMAN' }
  const point = f.store.appendPerformance(f.project.id, { node_id: child.id, node_revision: 1, label: 'Frozen experiment', metric: 'Fixture metric', value: 0, direction: 'minimize', unit: '', endpoint: 'Fixture', evaluation: 'Fixed fixture' }, human)
  const detached = f.store.saveNode(f.project.id, { ...nodeInput, id: child.id, expect_revision: 1, parent_id: null })
  assert.equal(detached.parent_id, null)
  assert.equal(detached.revision, 2)
  const linked = f.store.reviewNode(f.project.id, child.id, { action: 'correct', parent_id: parent.id, expect_revision: 2 })
  assert.equal(linked.parent_id, parent.id)
  assert.equal(linked.revision, 3)
  assert.equal(linked.human_protected, true)
  assert.throws(() => f.store.reviewNode(f.project.id, child.id, { action: 'correct', parent_id: null, expect_revision: 2 }), /revision changed/)
  assert.deepEqual(f.store.readNode(f.project.id, child.id), linked)
  const retained = f.store.reviewNode(f.project.id, child.id, { action: 'correct', title: 'Human revised title', expect_revision: 3 })
  assert.equal(retained.parent_id, parent.id, 'Omitting the field must preserve the relationship')
  const cleared = f.store.reviewNode(f.project.id, child.id, { action: 'correct', parent_id: null, expect_revision: 4 })
  assert.equal(cleared.parent_id, null)
  const history = f.store.nodeHistory(f.project.id, child.id)
  assert.deepEqual(history.map(item => item.parent_id), [parent.id, null, parent.id, parent.id, null])
  assert.deepEqual(history.map(item => item.revision), [1, 2, 3, 4, 5])
  assert.deepEqual(history[0], child)
  const reopened = new ResearchStore({ home: f.store.home })
  assert.deepEqual(reopened.listPerformance(f.project.id), [point], 'Old point values, hashes and exact node revision links must remain byte-equivalent')
  assert.equal(reopened.listPerformance(f.project.id)[0].source.hashMatches, true)
})

test('manual parent edits reject self, cross-project, missing and cyclic references without partial revisions', t => {
  const f = fixture(t)
  const a = f.store.saveNode(f.project.id, nodeInput)
  const b = f.store.saveNode(f.project.id, { ...nodeInput, parent_id: a.id })
  const other = f.store.ensureProject(f.other)
  const elsewhere = f.store.saveNode(other.id, nodeInput)
  const file = path.join(f.store.projectsDirectory, f.project.id, 'project.json')
  const original = fs.readFileSync(file, 'utf8')
  for (const parent_id of [a.id, elsewhere.id, 'missing-node', '', 0, false, {}, [], b.id]) {
    assert.throws(() => f.store.reviewNode(f.project.id, a.id, { action: 'correct', title: 'Must not save', parent_id, expect_revision: 1 }), /parent|cycle/)
    assert.equal(fs.readFileSync(file, 'utf8'), original)
  }
  for (const parent_id of ['', false, {}, elsewhere.id]) assert.throws(() => f.store.saveNode(f.project.id, { ...nodeInput, parent_id }), /parent/)
  assert.deepEqual(f.store.nodeHistory(f.project.id, a.id), [a])
})

test('existing malformed ancestor chains fail promptly and can be repaired by explicit human detachment', t => {
  const f = fixture(t)
  const a = f.store.saveNode(f.project.id, nodeInput)
  const b = f.store.saveNode(f.project.id, { ...nodeInput, parent_id: a.id })
  const c = f.store.saveNode(f.project.id, nodeInput)
  const file = path.join(f.store.projectsDirectory, f.project.id, 'project.json')
  const state = JSON.parse(fs.readFileSync(file, 'utf8'))
  state.nodes.find(node => node.id === a.id).parent_id = b.id // Simulate previously damaged local state.
  fs.writeFileSync(file, JSON.stringify(state))
  const corrupted = fs.readFileSync(file, 'utf8')
  assert.throws(() => f.store.saveNode(f.project.id, { ...nodeInput, parent_id: a.id }), /contains a cycle/)
  assert.throws(() => f.store.reviewNode(f.project.id, c.id, { action: 'correct', parent_id: b.id, expect_revision: 1 }), /contains a cycle/)
  assert.equal(fs.readFileSync(file, 'utf8'), corrupted)
  f.store.reviewNode(f.project.id, a.id, { action: 'correct', parent_id: null, expect_revision: 1 })
  assert.equal(f.store.reviewNode(f.project.id, c.id, { action: 'correct', parent_id: b.id, expect_revision: 1 }).parent_id, b.id)
  const broken = JSON.parse(fs.readFileSync(file, 'utf8'))
  broken.nodes.find(node => node.id === b.id).parent_id = 'missing-ancestor'
  fs.writeFileSync(file, JSON.stringify(broken))
  assert.throws(() => f.store.saveNode(f.project.id, { ...nodeInput, parent_id: b.id }), /missing node/)
})

test('corrupt evidence log fails loudly instead of returning empty history', t => {
  const f = fixture(t)
  evidence(f)
  fs.appendFileSync(path.join(f.store.projectsDirectory, f.project.id, 'events.jsonl'), '{broken')
  assert.throws(() => f.store.listEvents(f.project.id), /damaged/)
})

test('writes from multiple store instances retain each revision and never lose nodes', async t => {
  const f = fixture(t)
  const second = new ResearchStore({ home: f.store.home })
  await Promise.all(Array.from({ length: 25 }, (_, index) => Promise.resolve().then(() => (index % 2 ? f.store : second).saveNode(f.project.id, { ...nodeInput, title: `Result ${index}` }))))
  assert.equal(second.listNodes(f.project.id).length, 25)
})

test('model tools reject project/provenance spoofing and verify real DSH evidence blocks', async t => {
  const f = fixture(t)
  const memory = tools(f)
  await assert.rejects(memory.qsar_memory_save.execute({ ...nodeInput, project_id: 'other' }, f.exec), /runtime/)
  f.agent.session.events.push({ type: 'tool/result', seq: 1, data: { message: createToolResultMessage({ callId: 'completed', content: [{ type: 'text', text: 'real result' }], isError: false }) } })
  const saved = await memory.qsar_memory_save.execute({ ...nodeInput, evidence: [{ type: 'tool_result', call_id: 'completed' }] }, f.exec)
  assert.equal(saved.provenance.session_id, f.agent.id)
  assert.equal(saved.source_event_ids.length, 1)
  await assert.rejects(memory.qsar_memory_save.execute({ ...nodeInput, evidence: [{ type: 'tool_result', call_id: 'invented' }] }, f.exec), /no completed/)
  fs.writeFileSync(path.join(f.workspace, 'results.txt'), 'measured output')
  const fileNode = await memory.qsar_memory_save.execute({ ...nodeInput, evidence: [{ type: 'file', path: 'results.txt' }] }, f.exec)
  const source = f.store.listEvents(f.project.id).find(item => item.id === fileNode.source_event_ids[0])
  assert.match(source.payload.sha256, /^[a-f0-9]{64}$/)
  fs.writeFileSync(path.join(f.other, 'secret.txt'), 'do not read')
  await assert.rejects(memory.qsar_memory_save.execute({ ...nodeInput, evidence: [{ type: 'file', path: path.join(f.other, 'secret.txt') }] }, f.exec), /within/)
})

test('normal Outbox returns pending immediately and empty UI responses never approve', async t => {
  const f = fixture(t)
  const memory = tools(f, { ask() { throw new Error('must not ask') } })
  const decision = await memory.qsar_request_decision.execute({ category: 'marginal_benefit', question: 'Run another experiment?', options: [{ label: 'Yes' }, { label: 'No' }] }, f.exec)
  assert.equal(decision.status, 'pending')
  assert.equal(decision.answer, null)
  const cancelled = f.store.resolveDecision(f.project.id, decision.id, { selected: [], custom: '' })
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(cancelled.answer, null)
  assert.throws(() => f.store.resolveDecision(f.project.id, decision.id, { selected: ['Yes'] }), /already/)
})

test('urgent request is durable while waiting and records only the actual response', async t => {
  const f = fixture(t)
  let answer
  const memory = tools(f, { ask(request) { return new Promise(resolve => { answer = () => resolve({ answers: [{ id: request.questions[0].id, selected: ['No'], custom: '' }] }) }) } })
  const pending = memory.qsar_request_decision.execute({ category: 'licensing', question: 'Publish?', urgency: 'urgent', options: [{ label: 'Yes' }, { label: 'No' }] }, f.exec)
  assert.equal(f.store.listDecisions(f.project.id)[0].status, 'pending')
  answer()
  const resolved = await pending
  assert.deepEqual(resolved.answer.selected, ['No'])
  assert.equal(resolved.status, 'answered')
  assert.equal(resolved.approved, undefined)
})

test('urgent cancellation remains cancelled and an Outbox answer releases the native waiter', async t => {
  const f = fixture(t)
  let abortCount = 0
  const memory = tools(f, { ask({ signal }) { return new Promise((_resolve, reject) => signal.addEventListener('abort', () => { abortCount++; reject(Object.assign(new Error('cancelled'), { code: 'ASK_ABORTED' })) }, { once: true })) } })
  const pending = memory.qsar_request_decision.execute({ category: 'generalization', question: 'Expand the claim?', urgency: 'urgent' }, f.exec)
  f.signal.abort()
  assert.equal((await pending).status, 'cancelled')
  const nextExec = { ...f.exec, signal: new AbortController().signal }
  const another = memory.qsar_request_decision.execute({ category: 'generalization', question: 'Choose the scope.', urgency: 'urgent' }, nextExec)
  const decision = f.store.listDecisions(f.project.id).at(-1)
  f.store.resolveDecision(f.project.id, decision.id, { custom: 'Keep the scope limited to the measured dataset.' })
  assert.equal((await another).answer.custom, 'Keep the scope limited to the measured dataset.')
  assert.equal(abortCount, 2)
})

test('an unavailable question provider is a failed decision rather than silent approval', async t => {
  const f = fixture(t)
  const memory = tools(f, { ask() { throw Object.assign(new Error('unavailable'), { code: 'NO_PROVIDER' }) } })
  await assert.rejects(memory.qsar_request_decision.execute({ category: 'irreversible', question: 'Delete?', urgency: 'urgent' }, f.exec), /unavailable/)
  assert.equal(f.store.listDecisions(f.project.id)[0].status, 'failed')
  assert.equal(f.store.listDecisions(f.project.id)[0].answer, null)
})

test('ordinary human answers enter only their live ORCHESTRATOR inbox without waking or pretending to execute', t => {
  const f = fixture(t)
  const messages = []
  f.agent.inject = message => messages.push(message)
  f.agent.steer = () => assert.fail('ordinary decisions must not trigger another paid turn')
  const ctx = { get: () => ({ get: id => id === f.agent.id ? f.agent : undefined, roots: () => [f.agent] }) }
  const pending = f.store.createDecision(f.project.id, { category: 'marginal_benefit', question: 'Spend another run?' }, { session_id: f.agent.id })
  const answer = f.store.resolveDecision(f.project.id, pending.id, { custom: 'Keep working on the independent analysis only.' })
  assert.equal(deliverDecisionToMain(ctx, f.store, answer), true)
  assert.equal(messages[0].source.kind, 'plugin')
  assert.match(messages[0].content[0].text, /not evidence that any requested action has run/)
  assert.equal(deliverDecisionToMain({ get: () => ({ get: () => undefined }) }, f.store, answer), false)
  f.agent.session.header.cwd = f.other
  assert.equal(deliverDecisionToMain(ctx, f.store, answer), false)
  assert.equal(messages.length, 1)
})
