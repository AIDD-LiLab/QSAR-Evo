import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'node:http'
import test from 'node:test'
import { createDesktopHandler } from '../src/autoqsar/desktop-plugin.js'
import { ResearchStore } from '../src/autoqsar/research-store.js'
import { createRecorder } from '../src/autoqsar/recorder.js'
import { buildAgentActivity, AGENT_ROLES } from '../src/autoqsar/agent-activity.js'
import { renderAgents, formatDuration, formatTokens, agentRoleLabel, agentsText } from '../src/autoqsar/ui/agents.js'

const at = minute => new Date(Date.UTC(2026, 9, 4, 12, minute, 0)).toISOString()
let counter = 0
const event = (type, minute, session, role, data, extra = {}) => ({
  id: `dsh:${session}:${++counter}`, project_id: 'p', created_at: at(minute), type, summary: '', session_id: session, role,
  payload: { source: 'qsar-evo-runtime', message_source: extra.source ?? null, data },
})
const user = (minute, session, role, text, source) => event('user/message', minute, session, role, { message: { content: [{ type: 'text', text }] } }, { source })
const reply = (minute, session, role, text, usage, model = 'model-x') => event('assistant/message', minute, session, role, { message: { content: [{ type: 'text', text }], source: { model } }, ...(usage ? { usage } : {}) })
const calling = (minute, session, role, name, usage) => [
  event('assistant/message', minute, session, role, { message: { content: [{ type: 'tool-call', id: `c${counter}`, name, arguments: '{}' }], source: { model: 'model-x' } }, ...(usage ? { usage } : {}) }),
  event('tool/call', minute, session, role, { name, callId: `c${counter}` }),
]
const failedResult = (minute, session, role) => event('tool/result', minute, session, role, { message: { content: [{ type: 'tool-result', toolCallId: 'c', isError: true, content: [] }] } })
const dispatch = (role, run, start, end, status = 'completed', label = `${role} task`, error) => ({ id: `dispatch_${run}`, project_id: 'p', role, run_id: run, label, status, started_at: at(start), ended_at: at(end), parent_session_id: 'main-1', ...(error ? { error } : {}) })

const measured = (run, minute) => ({ id: `point_${run}`, project_id: 'p', created_at: at(minute), metric: 'RMSE', value: 0.9, provenance: { session_id: run, role: 'evaluate' }, source: { valid: true } })

function fixture() {
  const events = [
    user(0, 'main-1', 'ORCHESTRATOR', 'Improve the solubility model.', 'user'),
    user(0, 'main-1', 'ORCHESTRATOR', 'Current runtime context. {"project":"p"}', 'user'),
    ...calling(1, 'main-1', 'ORCHESTRATOR', 'qsar_idea', { inputTokens: 100, outputTokens: 10 }),
    // IDEA child: an injected context message, the real assignment, work, a failing tool call, then the report
    user(2, 'child-idea', 'specialist', '<system-reminder>ignored</system-reminder>', 'plugin'),
    user(2, 'child-idea', 'specialist', 'ASSIGNMENT-IDEA: propose two featurizations.', 'user'),
    ...calling(2, 'child-idea', 'specialist', 'qsar_memory_search', { inputTokens: 200, outputTokens: 20, cacheReadTokens: 50 }),
    failedResult(2, 'child-idea', 'specialist'),
    ...calling(3, 'child-idea', 'specialist', 'qsar_memory_search'),
    reply(4, 'child-idea', 'specialist', 'IDEA-REPORT: ECFP and descriptors.', { inputTokens: 300, outputTokens: 40 }),
    reply(5, 'main-1', 'ORCHESTRATOR', 'ORCHESTRATOR: IDEA proposed ECFP.', { inputTokens: 120, outputTokens: 30 }),
    user(6, 'child-exec', 'specialist', 'ASSIGNMENT-EXEC: run ECFP.', 'user'),
    reply(8, 'child-exec', 'specialist', 'EXEC-REPORT: RMSE 0.9.', { inputTokens: 500, outputTokens: 60 }),
    user(10, 'child-eval', 'specialist', 'ASSIGNMENT-EVAL: evaluate run.', 'user'),
    reply(11, 'child-eval', 'specialist', 'EVAL-REPORT: confirmed.', { inputTokens: 100, outputTokens: 10 }),
    reply(12, 'main-1', 'ORCHESTRATOR', 'ORCHESTRATOR: round one is done.', { inputTokens: 50, outputTokens: 5 }),
    // The next request, sent after the evaluation and before the next dispatch, is the input of round two
    user(13, 'main-1', 'ORCHESTRATOR', 'Now try a graph neural network.', 'user'),
    user(15, 'child-idea2', 'specialist', 'ASSIGNMENT-IDEA2: GNN options.', 'user'),
    reply(16, 'child-idea2', 'specialist', 'IDEA2-REPORT: use a message-passing network.', { inputTokens: 10, outputTokens: 1 }),
    user(17, 'child-exec2', 'specialist', 'ASSIGNMENT-EXEC2: train it.', 'user'),
  ]
  const dispatches = [
    dispatch('idea', 'child-idea', 2, 4),
    dispatch('execute', 'child-exec', 6, 8),
    dispatch('evaluate', 'child-eval', 10, 11),
    dispatch('reproduce', 'child-repro', 11.5, 11.9, 'completed'),
    dispatch('idea', 'child-idea2', 15, 16),
    dispatch('execute', 'child-exec2', 17, 18, 'failed', 'execute task', 'The model service refused the request.'),
  ]
  return { events, dispatches, points: [measured('child-eval', 10)] }
}

test('rounds close at a completed independent evaluation and later specialists join the round they follow', () => {
  const activity = buildAgentActivity(fixture())
  assert.deepEqual(activity.rounds.map(round => [round.index, round.state, round.steps.map(step => step.role)]), [
    [1, 'complete', ['idea', 'execute', 'evaluate', 'reproduce']],
    [2, 'open', ['idea', 'execute']],
  ])
  assert.deepEqual(activity.totals, { ...activity.totals, rounds: 2, completed_rounds: 1, dispatches: 6, completed: 5, failed: 1, cancelled: 0, evaluations: 1 })
  assert.deepEqual(activity.roles.map(row => row.role), AGENT_ROLES)
})

test('a failed EVALUATE remains an incomplete attempt before the next experiment', () => {
  const failed = buildAgentActivity({ dispatches: [dispatch('idea', 'a', 1, 2), dispatch('evaluate', 'b', 3, 4, 'failed'), dispatch('execute', 'c', 5, 6), dispatch('evaluate', 'd', 7, 8), dispatch('execute', 'e', 9, 10)], events: [], points: [measured('d', 7)] })
  assert.deepEqual(failed.rounds.map(round => round.steps.map(step => step.role)), [['idea', 'evaluate'], ['execute', 'evaluate'], ['execute']])
  assert.deepEqual(failed.rounds.map(round => round.state), ['incomplete', 'complete', 'open'])
})

test('each step shows the task it received and the result it returned, ignoring injected context', () => {
  const [idea, execute] = buildAgentActivity(fixture()).rounds[0].steps
  assert.equal(idea.input.text, 'ASSIGNMENT-IDEA: propose two featurizations.')
  assert.equal(idea.output.text, 'IDEA-REPORT: ECFP and descriptors.')
  assert.deepEqual(idea.messages, { in: 1, out: 1 })
  assert.equal(execute.input.text, 'ASSIGNMENT-EXEC: run ECFP.')
  assert.equal(execute.output.text, 'EXEC-REPORT: RMSE 0.9.')
  assert.equal(idea.input.event_id.startsWith('dsh:child-idea:'), true, 'Each excerpt points at the recorded source event')
})

test('tool calls, tool errors, tokens, models and durations are counted per step', () => {
  const [idea] = buildAgentActivity(fixture()).rounds[0].steps
  assert.equal(idea.tool_calls, 2)
  assert.equal(idea.tool_errors, 1)
  assert.deepEqual(idea.tools, [{ name: 'qsar_memory_search', count: 2 }])
  assert.deepEqual(idea.tokens, { input: 500, cached: 50, output: 60, reported: true })
  assert.equal(idea.model, 'model-x')
  assert.equal(idea.ms, 2 * 60_000)
  const [, , , repro] = buildAgentActivity(fixture()).rounds[0].steps
  assert.deepEqual(repro.tokens, { input: 0, cached: 0, output: 0, reported: false }, 'Missing usage is reported as unreported, not as zero use')
  assert.equal(repro.input, null)
})

test('ORCHESTRATOR requests belong to the round that starts after them and replies to the round already running', () => {
  const { rounds, roles } = buildAgentActivity(fixture())
  assert.deepEqual(rounds[0].main.requests.map(item => item.text), ['Improve the solubility model.'], 'Injected runtime context is not a request')
  assert.deepEqual(rounds[1].main.requests.map(item => item.text), ['Now try a graph neural network.'])
  assert.equal(rounds[0].main.last_reply.text, 'ORCHESTRATOR: round one is done.')
  assert.equal(rounds[0].main.replies, 2)
  assert.equal(rounds[1].main.replies, 0)
  const main = roles.find(row => row.role === 'main')
  assert.deepEqual(main.messages, { in: 2, out: 2 })
  assert.equal(main.tool_calls, 1)
  assert.deepEqual(main.tokens, { input: 270, cached: 0, output: 45, reported: true })
})

test('activity captured under the earlier lead-agent role name MAIN is read the same way', () => {
  const current = fixture()
  const legacy = { ...current, events: current.events.map(item => item.role === 'ORCHESTRATOR' ? { ...item, role: 'MAIN' } : item) }
  assert.ok(legacy.events.some(item => item.role === 'MAIN'))
  assert.deepEqual(JSON.parse(JSON.stringify(buildAgentActivity(legacy))), JSON.parse(JSON.stringify(buildAgentActivity(current))))
})

test('role rows and totals add up across the whole ledger', () => {
  const { roles, totals } = buildAgentActivity(fixture())
  const row = name => roles.find(item => item.role === name)
  assert.deepEqual([row('idea').dispatches, row('idea').completed, row('idea').failed], [2, 2, 0])
  assert.deepEqual([row('execute').dispatches, row('execute').completed, row('execute').failed], [2, 1, 1])
  assert.equal(row('execute').avg_ms, 2 * 60_000, 'The average only counts completed runs')
  assert.equal(row('curator').dispatches, 0)
  assert.equal(totals.tool_calls, roles.reduce((sum, item) => sum + item.tool_calls, 0))
  assert.equal(totals.tokens.output, roles.reduce((sum, item) => sum + item.tokens.output, 0))
  assert.equal(totals.tokens.reported, true)
})

test('only the newest runs carry message text; older runs keep statistics and character counts', () => {
  const dispatches = Array.from({ length: 70 }, (_value, index) => dispatch(index % 2 ? 'execute' : 'idea', `run-${index}`, index * 2, index * 2 + 1))
  const events = dispatches.flatMap(item => [user(0, item.run_id, 'specialist', `task ${item.run_id}`, 'user'), reply(1, item.run_id, 'specialist', `result ${item.run_id}`)])
  const { rounds } = buildAgentActivity({ dispatches, events })
  const steps = rounds.flatMap(round => round.steps)
  assert.equal(steps.length, 70)
  assert.equal(steps[0].input.text, undefined)
  assert.equal(steps[0].input.chars, 'task run-0'.length)
  assert.equal(steps.at(-1).input.text, 'task run-69')
  assert.equal(steps.filter(step => step.input.text !== undefined).length, 60)
})

test('long messages are cut for the page but keep their full length', () => {
  const long = 'x'.repeat(5_000)
  const { rounds } = buildAgentActivity({ dispatches: [dispatch('idea', 'long', 1, 2)], events: [user(1, 'long', 'specialist', long, 'user'), reply(2, 'long', 'specialist', long)] })
  const [step] = rounds[0].steps
  assert.equal(step.input.text.length, 1_200)
  assert.equal(step.input.truncated, true)
  assert.equal(step.input.chars, 5_000)
})

test('an empty project and a project that only chatted produce well-formed empty results', () => {
  const none = buildAgentActivity()
  assert.equal(none.totals.dispatches, 0)
  assert.deepEqual(none.rounds, [])
  const chatOnly = buildAgentActivity({ dispatches: [], events: [user(0, 'main-1', 'ORCHESTRATOR', 'hello', 'user'), reply(1, 'main-1', 'ORCHESTRATOR', 'hi', { inputTokens: 5, outputTokens: 2 })] })
  assert.equal(chatOnly.rounds.length, 0)
  assert.deepEqual(chatOnly.roles[0].messages, { in: 1, out: 1 })
  assert.equal(chatOnly.totals.tokens.output, 2)
})

test('the summary is plain JSON data with no live objects', () => {
  const activity = buildAgentActivity(fixture())
  assert.deepEqual(JSON.parse(JSON.stringify(activity)), activity)
})

// ---- page rendering ----

test('number and time formatting stays compact and safe', () => {
  assert.deepEqual([0, 999, 12_345, 123_456, 1_500_000, 25_000_000].map(formatTokens), ['0', '999', '12.3k', '123k', '1.5M', '25M'])
  assert.deepEqual([null, -1, 400, 45_000, 83_000, 3_725_000].map(formatDuration), ['—', '—', '<1s', '45s', '1m 23s', '1h 02m'])
  assert.equal(agentRoleLabel('idea', 'zh'), 'IDEA · 方案研究')
  assert.equal(agentRoleLabel('evaluate', 'en'), 'EVALUATE · Evaluation')
  assert.equal(agentsText('en', 'round', 3), 'Round 3')
})

test('the page shows statistics, the role table and rounds with the newest round open', () => {
  const html = renderAgents({ data: buildAgentActivity(fixture()), language: 'en' })
  assert.match(html, /Multi-agent collaboration/)
  assert.match(html, /Research rounds/)
  assert.match(html, /1 complete · 0 in progress · 1 incomplete/)
  assert.match(html, /5 succeeded · 1 failed or cancelled/)
  assert.match(html, /Round 2/)
  assert.match(html, /Round 1/)
  assert.ok(html.indexOf('Round 2') < html.indexOf('Round 1'), 'The newest round is listed first')
  assert.match(html, /ASSIGNMENT-IDEA2: GNN options\./, 'The open round shows its tasks')
  assert.match(html, /Now try a graph neural network\./)
  assert.doesNotMatch(html, /ASSIGNMENT-IDEA: propose/, 'A folded round does not render its steps')
  assert.match(html, /aria-expanded="true"[^>]*>(?:(?!<\/button>).)*Round 2/s)
  assert.match(html, /data-action="agent-toggle" data-key="r:1" aria-expanded="false"/)
  assert.match(html, /The model service refused the request\./)
  assert.match(html, /<th scope="col" class="num">Runs<\/th>/)
})

test('explicit open and folded choices override the defaults, and a step expands to its full text', () => {
  const data = buildAgentActivity(fixture())
  const html = renderAgents({ data, language: 'en', open: { 'r:1': true, 'r:2': false, 's:dispatch_child-idea': true } })
  assert.match(html, /ASSIGNMENT-IDEA: propose two featurizations\./)
  assert.match(html, /<div class="agent-text">ASSIGNMENT-IDEA: propose two featurizations\.<\/div>/, 'The expanded step shows the full task')
  assert.match(html, /<p class="agent-preview">ASSIGNMENT-EXEC: run ECFP\.<\/p>/, 'A folded step shows a short preview')
  assert.doesNotMatch(html, /ASSIGNMENT-IDEA2/, 'The folded round is not rendered')
  assert.match(html, /<code>qsar_memory_search<\/code>×2/)
})

test('all recorded text is escaped', () => {
  const evil = '<img src=x onerror=alert(1)> & "quotes"'
  const data = buildAgentActivity({ dispatches: [dispatch('idea', 'e', 1, 2, 'failed', '<b>label</b>', '<script>x</script>')], events: [user(1, 'e', 'specialist', evil, 'user'), reply(2, 'e', 'specialist', evil), user(0, 'main-1', 'ORCHESTRATOR', evil, 'user')] })
  const html = renderAgents({ data, language: 'en', open: { 'r:1': true, 's:dispatch_e': true } })
  assert.doesNotMatch(html, /<img |<script>|<b>label/)
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt; &amp; &quot;quotes&quot;/)
})

test('empty, missing-project, loading and error states say what to do instead of showing blank tables', () => {
  assert.match(renderAgents({ hasProject: false, language: 'en' }), /Choose a research project first/)
  assert.match(renderAgents({ data: buildAgentActivity(), language: 'en', action: '<button>go</button>' }), /No specialist agent has been dispatched yet[\s\S]*<button>go<\/button>/)
  assert.match(renderAgents({ data: null, language: 'zh' }), /正在读取协作记录/)
  assert.match(renderAgents({ data: null, error: 'boom', language: 'en' }), /Could not load collaboration records[\s\S]*boom/)
})

test('both languages cover every text the page can show', () => {
  const data = buildAgentActivity(fixture())
  for (const language of ['zh', 'en']) {
    const html = renderAgents({ data, language, open: { 'r:1': true, 's:dispatch_child-idea': true } })
    assert.doesNotMatch(html, /\{\d\}/, 'No placeholder is left unfilled')
    for (const key of ['title', 'roles', 'byRound', 'task', 'result']) assert.notEqual(agentsText(language, key), key)
  }
  assert.match(renderAgents({ data, language: 'zh' }), /研究轮次/)
})

test('the page uses no inline styles, which the application policy forbids', () => {
  const html = renderAgents({ data: buildAgentActivity(fixture()), language: 'en', open: { 'r:1': true, 'r:2': true } })
  assert.doesNotMatch(html, /\sstyle=/)
})

// ---- HTTP route ----

test('the agents route summarizes the stored dispatches and session events of the requested project only', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-agents-api-'))
  const store = new ResearchStore({ home: path.join(root, 'home') })
  const recorder = createRecorder({ store, fetchImpl: async () => { throw new Error('No model call is allowed in this test.') } })
  const work = name => { const directory = path.join(root, name); fs.mkdirSync(directory); return directory }
  const project = store.ensureProject(work('one')), other = store.ensureProject(work('two'))
  store.recordDispatch(project.id, { role: 'idea', run_id: 'child-1', label: 'IDEA: demo', status: 'completed', started_at: at(1), ended_at: at(2) }, { session_id: 'main-1' })
  store.recordDispatch(other.id, { role: 'execute', run_id: 'child-2', label: 'EXECUTE: other', status: 'completed', started_at: at(1), ended_at: at(2) }, { session_id: 'main-2' })
  const append = (projectId, session, seq, type, role, data, source) => store.appendEvent(projectId, { type, summary: type, session_id: session, role, payload: { source: 'qsar-evo-runtime', source_event_id: 'dsh:' + session + ':' + seq, message_source: source, data } })
  const text = value => ({ message: { content: [{ type: 'text', text: value }] } })
  append(project.id, 'child-1', 1, 'user/message', 'specialist', text('TASK-API'), 'user')
  append(project.id, 'child-1', 2, 'assistant/message', 'specialist', { ...text('RESULT-API'), usage: { inputTokens: 7, outputTokens: 3 } })
  append(other.id, 'child-2', 1, 'user/message', 'specialist', text('TASK-OTHER'), 'user')
  const handler = createDesktopHandler({ store, recorder, settings: { get: () => ({ preference: 'en' }) }, catalog: { items: [] } })
  const server = createServer((req, res) => { void handler(req, res) })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const origin = 'http://127.0.0.1:' + server.address().port
  t.after(async () => { recorder.stop(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); fs.rmSync(root, { recursive: true, force: true }) })

  const response = await fetch(origin + '/autoqsar/api/agents?projectId=' + project.id)
  assert.equal(response.status, 200)
  const body = await response.json()
  const [step] = body.rounds[0].steps
  assert.equal(body.totals.dispatches, 1)
  assert.equal(step.input.text, 'TASK-API')
  assert.equal(step.output.text, 'RESULT-API')
  assert.deepEqual(step.tokens, { input: 7, cached: 0, output: 3, reported: true })
  assert.doesNotMatch(JSON.stringify(body), /TASK-OTHER|EXECUTE: other/, 'Another project is never mixed in')
  assert.equal((await fetch(origin + '/autoqsar/api/agents')).status, 400, 'A project is required')
  assert.ok((await fetch(origin + '/autoqsar/api/agents?projectId=project_000000000000000000000000')).status >= 400)
  assert.equal((await fetch(origin + '/autoqsar/api/agents?projectId=' + project.id, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-AutoQSAR-Request': '1', Origin: origin }, body: '{}' })).status, 404, 'The summary is read-only')
  for (const [asset, type] of [['agents.js', 'text/javascript'], ['agents.css', 'text/css']]) {
    const served = await fetch(origin + '/autoqsar/' + asset)
    assert.equal(served.status, 200, asset)
    assert.ok(served.headers.get('content-type').startsWith(type), asset)
  }
})


test('transport success without a valid measurement never completes the UI research attempt', () => {
  const d = dispatch('evaluate', 'e', 10, 11)
  const good = measured('e', 10)
  for (const points of [[], [{ ...good, retracted: true }], [{ ...good, source: { valid: false } }], [{ ...good, created_at: at(12) }], [{ ...good, provenance: { session_id: 'e', role: 'specialist' } }]]) {
    const data = buildAgentActivity({ dispatches: [d], points })
    assert.equal(data.totals.completed, 1, 'Transport completion remains visible separately')
    assert.equal(data.totals.completed_rounds, 0)
    assert.equal(data.totals.evaluations, 0)
    assert.equal(data.totals.evaluation_attempts, 1)
    assert.equal(data.rounds[0].state, 'incomplete')
    const html = renderAgents({ data, language: 'en' })
    assert.match(html, /agent-status provisional/)
    assert.doesNotMatch(html, /agent-status completed/)
  }
  assert.equal(buildAgentActivity({ dispatches: [d], points: [good] }).totals.completed_rounds, 1)
})

test('activity uses the same primary metric and revision as the active loop', () => {
  const d = { ...dispatch('evaluate', 'e', 10, 11), loop_run_id: 'loop', evaluation_contract: { config_revision: 2 } }
  const good = { ...measured('e', 10), project_config_revision: 2, group_id: 'g', direction: 'minimize', unit: '', metric_definition: { description: '' } }
  const loop = { enabled: true, run_id: 'loop', metric: 'RMSE', config_revision: 2, group_id: 'g' }
  const metrics = [{ name: 'RMSE', direction: 'minimize', unit: '', description: '' }]
  for (const points of [[{ ...good, metric: 'MAE' }], [{ ...good, project_config_revision: 1 }], [{ ...good, group_id: 'other' }]]) {
    assert.equal(buildAgentActivity({ dispatches: [d], points, loop, metrics }).totals.completed_rounds, 0)
  }
  assert.equal(buildAgentActivity({ dispatches: [d], points: [good], loop, metrics }).totals.completed_rounds, 1)
})


test('a measured attempt does not hide other executions awaiting independent evaluation', () => {
  const a = dispatch('execute', 'a', 1, 2), b = dispatch('execute', 'b', 3, 4)
  const e = { ...dispatch('evaluate', 'e', 5, 6), evaluated_run_ids: ['a'] }
  const data = buildAgentActivity({ dispatches: [a, b, e], points: [{ ...measured('e', 5), evaluated_run_ids: ['a'] }] })
  assert.equal(data.totals.completed_rounds, 1, 'One valid measurement remains one measured evaluation')
  assert.deepEqual(data.rounds[0].pending_execution_ids, ['b'])
  const html = renderAgents({ data, language: 'en' })
  assert.match(html, /1 experiment\(s\) still await independent evaluation/)
  assert.match(html, /Valid evaluation recorded/)
})


test('editing project metrics does not reinterpret measurements from a disabled previous loop', () => {
  const metric = { name: 'RMSE', direction: 'minimize', unit: '', description: 'Root mean square error' }
  const d = { ...dispatch('evaluate', 'e', 10, 11), loop_run_id: 'old', evaluation_contract: { config_revision: 1, metric: 'RMSE', metric_definition: metric } }
  const point = { ...measured('e', 10), project_config_revision: 1, direction: 'minimize', unit: '', metric_definition: metric }
  const data = buildAgentActivity({ dispatches: [d], points: [point], loop: { enabled: false, run_id: 'old', metric: 'MAE', config_revision: 1, stop_reason: 'project_changed' }, metrics: [{ ...metric, name: 'MAE', description: 'Mean absolute error' }] })
  assert.equal(data.totals.completed_rounds, 1)
  assert.equal(data.rounds[0].steps[0].evaluation.outcome, 'measured')
})
