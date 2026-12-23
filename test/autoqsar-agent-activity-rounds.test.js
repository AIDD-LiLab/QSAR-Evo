import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { buildAgentActivity } from '../src/autoqsar/agent-activity.js'
import { ResearchStore } from '../src/autoqsar/research-store.js'
import { renderAgents } from '../src/autoqsar/ui/agents.js'

// How ORCHESTRATOR's own steps are attributed, what counts as a failure, and the limits that keep the page responsive.
const at = (minute, second = 0) => new Date(Date.UTC(2026, 9, 4, 12, minute, second)).toISOString()
let counter = 0
const event = (type, when, session, role, data, extra = {}) => ({
  id: `dsh:${session}:${++counter}`, project_id: 'p', created_at: when, type, summary: '', session_id: session, role, ...(extra.call_id ? { call_id: extra.call_id } : {}),
  payload: { source: 'qsar-evo-runtime', message_source: extra.source ?? null, data },
})
const text = value => ({ message: { content: [{ type: 'text', text: value }] } })
const human = (when, value) => event('user/message', when, 'main-1', 'ORCHESTRATOR', text(value), { source: 'user' })
const reply = (when, session, role, value, usage) => event('assistant/message', when, session, role, { ...text(value), ...(usage ? { usage } : {}) })
const measured = (run, minute) => ({ id: `point_${run}`, project_id: 'p', created_at: at(minute), metric: 'RMSE', value: 0.9, provenance: { session_id: run, role: 'evaluate' }, source: { valid: true } })
const dispatch = (role, run, start, end, extra = {}) => ({ id: `dispatch_${run}`, project_id: 'p', role, run_id: run, label: `${role} task`, status: 'completed', started_at: start, ended_at: end, parent_session_id: 'main-1', ...extra })

test('ORCHESTRATOR\'s call that starts a dispatch belongs to that dispatch\'s round even though it was made just before the dispatch began', () => {
  const dispatches = [
    dispatch('idea', 'a', at(1), at(2)), dispatch('evaluate', 'b', at(3), at(4)),
    dispatch('idea', 'c', at(10, 1), at(11), { parent_call_id: 'call-round-two' }),
  ]
  const events = [
    human(at(0), 'first request'),
    reply(at(5), 'main-1', 'ORCHESTRATOR', 'round one summary', { inputTokens: 10, outputTokens: 5 }),
    human(at(10), 'second request'),
    // The step that issued the call is recorded a moment before the dispatch's own start time.
    event('assistant/message', at(10, 0), 'main-1', 'ORCHESTRATOR', { message: { content: [{ type: 'tool-call', id: 'call-round-two', name: 'qsar_idea', arguments: '{}' }] }, usage: { inputTokens: 100, outputTokens: 50 } }),
    event('tool/call', at(10, 0), 'main-1', 'ORCHESTRATOR', { name: 'qsar_idea', callId: 'call-round-two' }, { call_id: 'call-round-two' }),
  ]
  const { rounds } = buildAgentActivity({ dispatches, events })
  assert.deepEqual(rounds.map(round => round.main.tool_calls), [0, 1])
  assert.deepEqual(rounds.map(round => round.main.tokens.output), [5, 50], 'Round two gets the step that opened it; round one keeps only its own reply')
})

test('what ORCHESTRATOR does after a new request stays with the round that request starts, not the finished one before it', () => {
  const dispatches = [dispatch('idea', 'a', at(1), at(2)), dispatch('evaluate', 'b', at(3), at(4)), dispatch('idea', 'c', at(20), at(21))]
  const events = [
    human(at(0), 'one'), reply(at(5), 'main-1', 'ORCHESTRATOR', 'summary of one', { inputTokens: 1, outputTokens: 1 }),
    human(at(10), 'two'), reply(at(12), 'main-1', 'ORCHESTRATOR', 'planning for two', { inputTokens: 1, outputTokens: 7 }),
  ]
  const { rounds } = buildAgentActivity({ dispatches, events })
  assert.equal(rounds[0].main.last_reply.text, 'summary of one')
  assert.deepEqual(rounds[1].main.requests.map(item => item.text), ['two'])
  assert.equal(rounds[1].main.last_reply.text, 'planning for two')
  assert.equal(rounds[1].main.tokens.output, 7)
})

test('requests made after the last round are reported separately and never added to a finished round', () => {
  const dispatches = [dispatch('idea', 'a', at(1), at(2)), dispatch('evaluate', 'b', at(3), at(4))]
  const events = [
    human(at(0), 'run a round'), reply(at(5), 'main-1', 'ORCHESTRATOR', 'round done', { inputTokens: 1, outputTokens: 2 }),
    human(at(30), 'what is RMSE?'), reply(at(31), 'main-1', 'ORCHESTRATOR', 'RMSE is the root mean squared error', { inputTokens: 1, outputTokens: 9 }),
  ]
  const activity = buildAgentActivity({ dispatches, events })
  assert.deepEqual(activity.rounds[0].main.requests.map(item => item.text), ['run a round'])
  assert.equal(activity.rounds[0].main.last_reply.text, 'round done')
  assert.equal(activity.rounds[0].main.tokens.output, 2)
  assert.deepEqual(activity.after_last_round.requests.map(item => item.text), ['what is RMSE?'])
  assert.equal(activity.after_last_round.last_reply.text, 'RMSE is the root mean squared error')
  assert.equal(activity.roles[0].tokens.output, 11, 'ORCHESTRATOR\'s own totals still include everything')
  const html = renderAgents({ data: activity, language: 'en' })
  assert.match(html, /After the latest round/)
  assert.match(html, /what is RMSE\?/)
})

test('a request made while the last round is still running stays with that round', () => {
  const dispatches = [dispatch('idea', 'a', at(1), at(9))]
  const { rounds, after_last_round: after } = buildAgentActivity({ dispatches, events: [human(at(0), 'start'), human(at(5), 'a question while it runs')] })
  assert.deepEqual(rounds[0].main.requests.map(item => item.text), ['start', 'a question while it runs'])
  assert.equal(after.requests_total, 0)
})

test('only the first few requests of a round are listed, with the true total', () => {
  const dispatches = [dispatch('idea', 'a', at(20), at(21))]
  const events = Array.from({ length: 8 }, (_value, index) => human(at(index), `request ${index}`))
  const activity = buildAgentActivity({ dispatches, events })
  assert.equal(activity.rounds[0].main.requests.length, 5)
  assert.equal(activity.rounds[0].main.requests_total, 8)
  assert.match(renderAgents({ data: activity, language: 'en', open: { 'r:1': true } }), /3 more requests are not shown/)
})

test('a shell command that ended with a non-zero exit code is counted as a failed tool, a zero exit is not', () => {
  const result = (when, body, extra = {}) => event('tool/result', when, 'child', 'specialist', { message: { content: [{ type: 'tool-result', toolCallId: 'c', content: [{ type: 'text', text: body }], ...extra }] } })
  const events = [
    event('user/message', at(1), 'child', 'specialist', text('do it'), { source: 'user' }),
    result(at(2), '[stderr] EEXIST: file already exists\n[exit code: 1]'),
    result(at(2, 5), 'fine output'),
    result(at(2, 6), 'something', { isError: true }),
    result(at(2, 7), 'the text mentions [exit code: 0]'),
    reply(at(3), 'child', 'specialist', 'The run failed because the output folder already existed.'),
  ]
  const { rounds, totals } = buildAgentActivity({ dispatches: [dispatch('execute', 'child', at(1), at(3))], events })
  assert.equal(rounds[0].steps[0].tool_errors, 2)
  assert.equal(totals.tool_errors, 2)
  const html = renderAgents({ data: buildAgentActivity({ dispatches: [dispatch('execute', 'child', at(1), at(3))], events }), language: 'en' })
  assert.match(html, /2 errors/)
  assert.match(html, /2 of them failed/)
})

test('a failed or cancelled run shows what it had written as unfinished output and does not count as returned to ORCHESTRATOR', () => {
  const events = [
    event('user/message', at(1), 'child', 'specialist', text('train it'), { source: 'user' }),
    reply(at(2), 'child', 'specialist', 'half a plan before it stopped'),
  ]
  const activity = buildAgentActivity({ dispatches: [dispatch('execute', 'child', at(1), at(2), { status: 'failed', error: 'stopped' })], events })
  const [step] = activity.rounds[0].steps
  assert.equal(step.output.partial, true)
  assert.deepEqual(step.messages, { in: 1, out: 0 })
  assert.deepEqual(activity.roles.find(row => row.role === 'execute').messages, { in: 1, out: 0 })
  const html = renderAgents({ data: activity, language: 'en' })
  assert.match(html, /Unfinished output \(never handed to ORCHESTRATOR\)/)
  assert.doesNotMatch(html, /Result returned/)
})

test('a halted failed evaluation is an incomplete round, with program-maintained completed count in both languages', () => {
  for (const status of ['failed', 'cancelled']) {
    const activity = buildAgentActivity({ dispatches: [
      dispatch('execute', 'a', at(1), at(2)), dispatch('evaluate', 'b', at(3), at(4)),
      dispatch('execute', 'c', at(5), at(6)), dispatch('evaluate', 'd', at(7), at(8), { status }),
    ], points: [measured('b', 3)] })
    const data = { ...activity, loop: { status: { enabled: true, should_continue: false, stop_reason: 'specialist_limit', rounds_completed: 1 } } }
    const en = renderAgents({ data, language: 'en' })
    const zh = renderAgents({ data, language: 'zh' })
    assert.match(en, /1 complete · 0 in progress · 1 incomplete/)
    assert.match(en, /This automatic run stopped: the specialist reached its work limit/)
    assert.match(en, /Completed rounds in this run: 1/)
    assert.match(en, /agent-round incomplete/)
    assert.match(zh, /已完成 1 · 进行中 0 · 未完成 1/)
    assert.match(zh, /本次已完成 1 轮/)
    assert.match(zh, /本轮尚无完成评价所需的有效测量证据/)
    assert.doesNotMatch(en, /data-loop-panel|data-action="loop-/)
    assert.equal(activity.rounds[1].state, 'incomplete', 'Rendering does not rewrite the underlying dispatch ledger')
  }
})

test('completed execution awaiting evaluation stays in progress while a live run can continue, and a later evaluation starts a measured recovery attempt', () => {
  const dispatches = [dispatch('execute', 'a', at(1), at(2))]
  const active = { status: { enabled: true, should_continue: true, stop_reason: null } }
  let activity = buildAgentActivity({ dispatches })
  assert.match(renderAgents({ data: { ...activity, loop: active }, language: 'en' }), /0 complete · 1 in progress/)
  assert.doesNotMatch(renderAgents({ data: { ...activity, loop: active }, language: 'en' }), /agent-round incomplete/)
  const stopped = renderAgents({ data: { ...activity, loop: { status: { enabled: false, should_continue: false, stop_reason: 'user_stopped', rounds_completed: 0 } } }, language: 'en' })
  assert.match(stopped, /0 complete · 0 in progress · 1 incomplete/)
  dispatches.push(dispatch('evaluate', 'b', at(3), at(4), { status: 'failed' }))
  activity = buildAgentActivity({ dispatches })
  assert.match(renderAgents({ data: activity, language: 'en' }), /0 complete · 0 in progress · 1 incomplete/)
  dispatches.push(dispatch('evaluate', 'c', at(5), at(6)))
  activity = buildAgentActivity({ dispatches, points: [measured('c', 5)] })
  assert.match(renderAgents({ data: activity, language: 'en' }), /1 complete · 0 in progress/)
  assert.match(renderAgents({ data: activity, language: 'en' }), /agent-round incomplete/, 'The prior failed attempt stays visible after recovery')
})

test('a specialist\'s task is its own plain user message; context added by plugins is never taken for it', () => {
  const events = [
    event('user/message', at(1), 'child', 'specialist', text('Current runtime context: none yet'), { source: 'plugin' }),
    event('user/message', at(1, 1), 'child', 'specialist', text('Current runtime context: workspace is /tmp'), { source: 'user' }),
    event('user/message', at(1, 2), 'child', 'specialist', text('THE REAL ASSIGNMENT'), { source: 'user' }),
    reply(at(2), 'child', 'specialist', 'done'),
  ]
  const [step] = buildAgentActivity({ dispatches: [dispatch('idea', 'child', at(1), at(2))], events }).rounds[0].steps
  assert.equal(step.input.text, 'THE REAL ASSIGNMENT')
  assert.equal(step.messages.in, 1)
})

test('the ledger keeps the ORCHESTRATOR call that started a dispatch', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-ledger-call-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const store = new ResearchStore({ home: path.join(root, 'home') })
  fs.mkdirSync(path.join(root, 'work'))
  const project = store.ensureProject(path.join(root, 'work'))
  store.recordDispatch(project.id, { role: 'idea', run_id: 'r1', label: 'IDEA: x', status: 'completed' }, { session_id: 'main-1', call_id: 'call-77' })
  store.recordDispatch(project.id, { role: 'idea', run_id: 'r2', label: 'IDEA: y', status: 'completed' }, { session_id: 'main-1' })
  assert.deepEqual(store.listDispatches(project.id).map(item => item.parent_call_id), ['call-77', undefined])
})

test('large projects are summarized in linear time and equal timestamps do not matter', () => {
  const dispatches = Array.from({ length: 250 }, (_value, index) => dispatch(index % 2 ? 'evaluate' : 'idea', `run-${index}`, at(0, index % 60), at(0, index % 60)))
  const events = []
  for (let index = 0; index < 40_000; index++) events.push(index % 500 === 0 ? human(at(0, index % 60), `request ${index}`) : reply(at(0, index % 60), 'main-1', 'ORCHESTRATOR', `step ${index}`, { inputTokens: 1, outputTokens: 1 }))
  const started = performance.now()
  const activity = buildAgentActivity({ dispatches, events })
  const elapsed = performance.now() - started
  assert.ok(elapsed < 2_000, `40,000 ORCHESTRATOR events across ${activity.rounds.length} rounds took ${Math.round(elapsed)} ms`)
  assert.equal(activity.roles[0].messages.out, 40_000 - 80)
})

test('only the newest rounds carry ORCHESTRATOR text, so the response stays small on long projects', () => {
  const dispatches = Array.from({ length: 60 }, (_value, index) => dispatch(index % 2 ? 'evaluate' : 'idea', `run-${index}`, at(index), at(index, 30)))
  const events = Array.from({ length: 60 }, (_value, index) => human(at(index), `request ${index}`))
  const { rounds } = buildAgentActivity({ dispatches, events })
  assert.equal(rounds.length, 30)
  assert.equal(rounds[0].main.requests[0].text, undefined)
  assert.equal(rounds[0].main.requests[0].chars, 'request 0'.length)
  // Request 57 arrives after the previous round started and before the next one does, so it opens the last round.
  assert.deepEqual(rounds.at(-1).main.requests.map(item => item.text), ['request 57', 'request 58', 'request 59'])
})

test('an unreadable timestamp shows a dash instead of breaking the whole page', () => {
  const activity = buildAgentActivity({ dispatches: [dispatch('idea', 'a', 'not a time', 'also not')], events: [] })
  let html
  assert.doesNotThrow(() => { html = renderAgents({ data: activity, language: 'en' }) })
  assert.match(html, /—/)
})

test('headings, hidden decoration and a text alternative for failures keep the page usable with a screen reader', () => {
  const data = buildAgentActivity({ dispatches: [dispatch('idea', 'a', at(1), at(2)), dispatch('execute', 'b', at(3), at(4), { status: 'failed' })], events: [] })
  const html = renderAgents({ data, language: 'en', open: { 'r:1': true } })
  assert.match(html, /<h3 class="agent-heading"><button type="button" class="agent-round-head"/)
  assert.match(html, /<h4 class="agent-heading"><button type="button" class="agent-step-head"/)
  assert.doesNotMatch(html, /role="img"/, 'The bars repeat the neighbouring number and are hidden from assistive technology')
  assert.match(html, /<svg class="agent-bar"[^>]*aria-hidden="true"/)
  assert.match(html, /EXECUTE<span class="agent-sr"> \(Failed\)<\/span>/)
  assert.match(html, /<span class="agent-toggle-label" aria-hidden="true">/, 'The expand label is not announced twice next to aria-expanded')
})
