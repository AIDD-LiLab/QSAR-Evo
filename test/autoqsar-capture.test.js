import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { ResearchStore } from '../src/autoqsar/research-store.js'
import { captureSessionEvent } from '../src/autoqsar/capture-plugin.js'

test('actual event shapes retain call identity and source, deduplicate, and omit secrets/reasoning', t => {
  const home = mkdtempSync(path.join(tmpdir(), 'autoqsar-capture-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const cwd = path.join(home, 'project'); mkdirSync(cwd)
  const store = new ResearchStore({ home })
  const session = { id: 'example-session', header: { cwd } }
  const event = { seq: 2, type: 'tool/result', data: { message: { source: { kind: 'tool', callId: 'call-123' }, content: [
    { type: 'tool_result', content: [{ type: 'text', text: 'Measured 8 observations. sk-EXAMPLESECRET01234567' }] },
    { type: 'reasoning', text: 'PRIVATE_COT' },
  ], reasoning_content: 'PRIVATE_COT', replayState: { secret: 'PRIVATE_COT' } } } }
  const captured = captureSessionEvent(store, session, event)
  assert.equal(captured.event.call_id, 'call-123')
  assert.equal(captured.event.payload.message_source, 'tool')
  assert.doesNotMatch(JSON.stringify(captured), /PRIVATE_COT|EXAMPLESECRET/)
  assert.deepEqual(captureSessionEvent(store, session, event), captured)
  assert.equal(store.listEvents(captured.project.id).length, 1)
  assert.equal(captureSessionEvent(store, session, { type: 'assistant/chunk' }), undefined)
})

test('large captured tool output retains a source pointer within the total storage budget', t => {
  const home = mkdtempSync(path.join(tmpdir(), 'autoqsar-capture-large-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const cwd = path.join(home, 'project'); mkdirSync(cwd)
  const store = new ResearchStore({ home })
  const { event } = captureSessionEvent(store, { id: 'session', header: { cwd } }, {
    seq: 10, type: 'tool/result', data: { message: { source: { kind: 'tool', callId: 'large-call' }, content: Array.from({ length: 40 }, () => ({ type: 'text', text: 'a'.repeat(12000) })) } },
  })
  assert.equal(event.id, 'dsh:session:10')
  assert.equal(event.call_id, 'large-call')
  assert.match(event.payload.data.capture_note, /truncated/)
  assert.ok(JSON.stringify(event.payload).length < 100_000)
})
