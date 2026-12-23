import assert from 'node:assert/strict'
import test from 'node:test'
import { presentEvent, sourceEventFeed, sourceEventDetails } from '../src/autoqsar/ui/source-events.js'

const call = { id: 'call', type: 'tool/call', session_id: 's1', role: 'ORCHESTRATOR', payload: { data: { callId: 'c1', name: 'qsar_knowledge_search', arguments: '{}' } } }
const result = (value, overrides = {}) => ({ id: 'result', type: 'tool/result', session_id: 's1', role: 'ORCHESTRATOR', summary: JSON.stringify(value), payload: { data: { message: { source: { callId: 'c1' }, content: [{ type: 'tool-result', toolCallId: 'c1', isError: false, content: [{ type: 'text', text: JSON.stringify(value) }] }] } } }, ...overrides })

test('timeline pairs tool calls only within the same session and retains original records', () => {
  const response = result([{ title: 'A' }, { title: 'B' }]), other = { ...call, id: 'other', session_id: 's2' }
  const events = [call, other, response], before = JSON.stringify(events)
  const feed = sourceEventFeed(events, 'zh')
  assert.equal(feed.length, 2)
  assert.equal(feed[0].title, '检索先验知识')
  assert.equal(feed[0].summary, '2 条结果')
  assert.equal(feed[1].event.id, 'other')
  assert.equal(JSON.stringify(events), before)
  assert.equal(sourceEventFeed([{ ...call, session_id: null }, { ...response, session_id: null }]).length, 2)
})

test('system injections and turn bookkeeping are folded but user requests and interruptions remain visible', () => {
  const events = [
    { id: 'user', type: 'user/message', summary: 'Check dataset', payload: { message_source: 'user' } },
    { id: 'runtime', type: 'user/message', summary: 'Runtime context', payload: { message_source: 'plugin' } },
    { id: 'legacy', type: 'user/message', summary: '<system-reminder>Long injected prompt' },
    { id: 'start', type: 'turn/start', summary: '{"turn":1}' },
    { id: 'end', type: 'turn/end', payload: { data: { reason: { kind: 'completed' } } } },
    { id: 'failed', type: 'turn/end', payload: { data: { reason: { kind: 'error' } } } },
  ]
  const feed = sourceEventFeed(events, 'en')
  assert.deepEqual(feed.filter(item => !item.technical).map(item => item.event.id), ['failed', 'user'])
  assert.equal(feed[0].error, true)
  assert.equal(feed.find(item => item.event.id === 'user').summary, 'Check dataset')
})

test('structured tool results show useful short content rather than raw JSON or invented success', () => {
  assert.equal(presentEvent(result([]), [call], 'en').summary, 'No matching entries returned')
  assert.equal(presentEvent(result({ title: '条目', title_en: 'A prior', privatePath: '/tmp/private' }), [call], 'en').summary, 'A prior')
  assert.equal(presentEvent(result({ unknown: 'large data' }), [call], 'en').summary, 'Returned')
  const failed = result('actual tool error'); failed.payload.data.message.content[0].isError = true
  assert.equal(presentEvent(failed, [call], 'en').error, true)
  assert.equal(presentEvent(call, [], 'en').summary, 'Requested')
})

test('artifact and long text previews stay short; unknown structured runtime stays folded', () => {
  assert.equal(presentEvent({ type: 'evidence/file', payload: { relative_path: 'results.json' } }).summary, 'results.json')
  assert.equal(presentEvent({ type: 'assistant/message', summary: 'A'.repeat(5000) }).summary.length, 160)
  const unknown = presentEvent({ type: 'internal/state', summary: '{"unreadable":"data"}' })
  assert.equal(unknown.technical, true)
  assert.doesNotMatch(unknown.summary, /unreadable/)
  assert.equal(sourceEventFeed([call], 'en', 'prior knowledge').length, 1)
})

test('details escape untrusted text and keep originals under a second closed disclosure', () => {
  const response = result({ title: '<img src=x onerror=alert(1)>', note: 'source evidence' })
  const html = sourceEventDetails(response, [call], 'en')
  assert.doesNotMatch(html, /<img|<script|<details[^>]+open/)
  assert.match(html, /Technical details · original evidence/)
  assert.match(html, /source evidence/)
  assert.match(html, /qsar_knowledge_search/)
  assert.equal((html.match(/<details/g) || []).length, 2)
})

test('actual assistant envelopes show text, folding tool-only messages without raw JSON', () => {
  const message = { type: 'assistant/message', summary: '{"turn":1,"message":{"content":[]}}', payload: { data: { message: { content: [{ type: 'tool-call', name: 'x' }] } } } }
  assert.equal(presentEvent(message).technical, true)
  assert.equal(presentEvent(message).summary, '')
  message.payload.data.message.content.push({ type: 'text', text: 'value < 0.1 and score > 0.8; SMILES C#N' })
  assert.equal(presentEvent(message).summary, 'value < 0.1 and score > 0.8; SMILES C#N')
  message.payload.data.message.content = []
  assert.equal(presentEvent(message).technical, true)
  assert.equal(presentEvent(message).summary, '')
})

test('reused call IDs pair one-to-one with preceding compatible steps; pending calls remain visible', () => {
  const firstResult = result([]), nextCall = structuredClone(call)
  nextCall.id = 'next'; nextCall.payload.data.name = 'qsar_project_read'
  let feed = sourceEventFeed([call, firstResult, nextCall], 'en')
  assert.equal(feed.length, 2)
  assert.equal(feed[0].title, 'Read project goals and metrics')
  const nextResult = result({ name: 'Project' }, { id: 'next-result' })
  feed = sourceEventFeed([call, firstResult, nextCall, nextResult], 'en')
  assert.equal(feed.length, 2)
  assert.equal(feed[0].title, 'Read project goals and metrics')
  assert.equal(feed[1].title, 'Search prior knowledge')
  nextCall.payload.data.step = 2; nextResult.payload.data.step = 1
  feed = sourceEventFeed([nextCall, nextResult], 'en')
  assert.equal(feed.length, 2)
  assert.equal(feed[0].title, 'Result received')
})

test('technical disclosure retains full original summary alongside payload', () => {
  const event = { type: 'evidence/file', summary: 'X'.repeat(200) + ' ORIGINAL TAIL < 0.1', payload: { relative_path: 'run-123/results.json', sha256: 'hash' } }
  assert.equal(presentEvent(event).summary, 'results.json')
  const html = sourceEventDetails(event)
  assert.match(html, /ORIGINAL TAIL &lt; 0.1/)
  assert.match(html, /run-123\/results.json/)
})

test('events stored under the earlier lead-agent role name MAIN get the same role label', async () => {
  const { eventRole } = await import('../src/autoqsar/ui/source-events.js')
  for (const language of ['en', 'zh']) {
    assert.equal(eventRole({ role: 'MAIN' }, language), eventRole({ role: 'ORCHESTRATOR' }, language))
    assert.notEqual(eventRole({ role: 'MAIN' }, language), 'MAIN')
  }
})
