import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'node:http'
import test from 'node:test'
import { ResearchStore, composeNodeBody, NODE_FIELDS, readableText, FIELD_SCAN_LIMITS } from '../src/autoqsar/research-store.js'
import { createMemoryTools } from '../src/autoqsar/memory-plugin.js'
import { AUTOQSAR_ROLES, MAIN_PERSONA } from '../src/autoqsar/roles.js'
import { validateRecorderPlan } from '../src/autoqsar/recorder.js'
import { createRecorder } from '../src/autoqsar/recorder.js'
import { createDesktopHandler } from '../src/autoqsar/desktop-plugin.js'
import { renderMarkdownLite } from '../src/autoqsar/ui/markdown-lite.js'
import { nodeContentMarkup, versionStrip, isStructuredNode, nodeFieldLabel } from '../src/autoqsar/ui/node-view.js'

// A memory node reads like the card in the paper's Figure 2: question, finding, decision, rationale (plus source events,
// related files, parent link, version history and human revision). Older nodes only have a free-text body.
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-node-structure-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const workspace = path.join(root, 'workspace')
  fs.mkdirSync(workspace)
  const store = new ResearchStore({ home: path.join(root, 'home') })
  return { root, workspace, store, project: store.ensureProject(workspace) }
}
const card = { title: 'Ridge beats the baselines', question: 'Which model predicts better?', finding: 'Ridge: MAE 0.957.', decision: 'Do not tune alpha yet.', rationale: 'Only 24 test molecules.' }

test('a node saved with the four fields keeps them and reads as one text everywhere else', t => {
  const f = fixture(t)
  const node = f.store.saveNode(f.project.id, card)
  for (const name of NODE_FIELDS) assert.equal(node[name], card[name])
  assert.equal(node.body, composeNodeBody(card))
  assert.match(node.body, /^Question: Which model predicts better\?\n\nFinding: Ridge: MAE 0\.957\.\n\nDecision: Do not tune alpha yet\.\n\nRationale: Only 24 test molecules\.$/)
  assert.deepEqual(f.store.searchNodes(f.project.id, { query: 'tune alpha' }).map(item => item.id), [node.id], 'Search reaches the fields through the plain text')
})

test('a node saved with only a body is unchanged, so existing records and callers keep working', t => {
  const f = fixture(t)
  const node = f.store.saveNode(f.project.id, { title: 'Old style', body: 'Free text that predates the fields.' })
  assert.equal(node.body, 'Free text that predates the fields.')
  for (const name of [...NODE_FIELDS, 'details']) assert.equal(Object.hasOwn(node, name), false)
  assert.equal(isStructuredNode(node), false)
})

test('free text sent together with the fields becomes the details, shown after them', t => {
  const f = fixture(t)
  const node = f.store.saveNode(f.project.id, { ...card, body: 'Command: node compute.mjs' })
  assert.equal(node.details, 'Command: node compute.mjs')
  assert.match(node.body, /Rationale: Only 24 test molecules\.\n\nDetails: Command: node compute\.mjs$/)
})

test('a record needs a finding or a body, and no field may be oversized or carry a credential', t => {
  const f = fixture(t)
  assert.throws(() => f.store.saveNode(f.project.id, { title: 'Nothing' }), /memory body must be non-empty text/)
  assert.throws(() => f.store.saveNode(f.project.id, { title: 'Too long', finding: 'x'.repeat(8_001) }), /exceeds 8000/)
  const node = f.store.saveNode(f.project.id, { title: 'Key', finding: 'api_key: sk-abcdefghijklmnop1234 was in the log' })
  assert.doesNotMatch(node.finding, /sk-abcdefghijklmnop1234/)
  assert.doesNotMatch(node.body, /sk-abcdefghijklmnop1234/)
})

test('updating a node keeps the fields that are not sent and replaces the ones that are', t => {
  const f = fixture(t)
  const first = f.store.saveNode(f.project.id, card)
  const second = f.store.saveNode(f.project.id, { id: first.id, expect_revision: 1, title: card.title, decision: 'Tune alpha after building an uncertainty band.' })
  assert.equal(second.finding, card.finding)
  assert.equal(second.decision, 'Tune alpha after building an uncertainty band.')
  assert.match(second.body, /Decision: Tune alpha after building an uncertainty band\./)
  assert.equal(f.store.nodeHistory(f.project.id, first.id).length, 2, 'Both versions are kept')
})

test('a human review edits the fields, recomposes the text and keeps the earlier version', t => {
  const f = fixture(t)
  const node = f.store.saveNode(f.project.id, card)
  const reviewed = f.store.reviewNode(f.project.id, node.id, { action: 'correct', expect_revision: 1, finding: 'Ridge: MAE 0.957 (independently recomputed).', rationale: '', note: 'Added the check.' })
  assert.equal(reviewed.finding, 'Ridge: MAE 0.957 (independently recomputed).')
  assert.equal(Object.hasOwn(reviewed, 'rationale'), false, 'An emptied field is dropped')
  assert.equal(reviewed.question, card.question)
  assert.doesNotMatch(reviewed.body, /Rationale:/)
  assert.equal(reviewed.review_state, 'corrected')
  assert.equal(f.store.readNode(f.project.id, node.id, { revision: 1 }).finding, card.finding)
})

test('clearing every field of a structured node leaves an ordinary node with its text', t => {
  const f = fixture(t)
  const node = f.store.saveNode(f.project.id, card)
  const reviewed = f.store.reviewNode(f.project.id, node.id, { action: 'correct', expect_revision: 1, question: '', finding: '', decision: '', rationale: '', details: '' })
  assert.equal(isStructuredNode(reviewed), false)
  assert.equal(reviewed.body, node.body)
})

test('the agent tool offers the four fields, and only a finding or a body is required', async t => {
  const f = fixture(t)
  const tool = createMemoryTools({ userQuestions: {} }, { store: f.store }).find(item => item.name === 'qsar_memory_save')
  const { properties, required = [] } = tool.parameters
  for (const name of ['title', ...NODE_FIELDS, 'details', 'body']) assert.ok(name in properties, `${name} is a parameter`)
  assert.equal(required.includes('body'), false, 'body is no longer required')
  assert.ok(required.includes('title'))
  const agent = { id: 'session-one', session: { header: { cwd: f.workspace }, events: [] } }
  const saved = await tool.execute({ ...card, kind: 'finding' }, { agent, callId: 'call-1', signal: new AbortController().signal })
  assert.equal(saved.question, card.question)
  assert.equal(saved.provenance.role, 'ORCHESTRATOR')
})

test('the Recorder may return cards or, as before, plain records, and an empty one is rejected', () => {
  const sources = ['dsh:s:1']
  const packet = { events: [{ id: 'dsh:s:1', type: 'assistant/message', summary: 'x' }], memory: [], chapters: [] }
  const plan = records => ({ status: 'records', records })
  const base = { source_event_ids: sources, kind: 'finding' }
  const cards = validateRecorderPlan(plan([{ ...base, title: 'Card', question: 'Q?', finding: 'F.', decision: 'D.', rationale: 'R.' }]), packet, process.cwd())
  assert.deepEqual([cards.records[0].question, cards.records[0].finding, cards.records[0].decision, cards.records[0].rationale], ['Q?', 'F.', 'D.', 'R.'])
  assert.equal(Object.hasOwn(cards.records[0], 'body'), false)
  const legacy = validateRecorderPlan(plan([{ ...base, title: 'Plain', body: 'Plain text.' }]), packet, process.cwd())
  assert.equal(legacy.records[0].body, 'Plain text.')
  assert.throws(() => validateRecorderPlan(plan([{ ...base, title: 'Only a question', question: 'Q?' }]), packet, process.cwd()), /empty or oversized/)
  assert.throws(() => validateRecorderPlan(plan([{ ...base, title: 'Huge', finding: 'x'.repeat(8_001) }]), packet, process.cwd()), /empty or oversized/)
})

test('the desktop API creates and reviews records with the fields', async t => {
  const f = fixture(t)
  const recorder = createRecorder({ store: f.store, fetchImpl: async () => { throw new Error('No model call is allowed in this test.') } })
  const handler = createDesktopHandler({ store: f.store, recorder, settings: { get: () => ({ preference: 'en' }) }, catalog: { items: [] } })
  const server = createServer((req, res) => { void handler(req, res) })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const origin = `http://127.0.0.1:${server.address().port}`
  t.after(async () => { recorder.stop(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) })
  const post = (route, value) => fetch(origin + route, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-AutoQSAR-Request': '1', Origin: origin }, body: JSON.stringify(value) }).then(async response => ({ status: response.status, body: await response.json() }))
  const created = await post('/autoqsar/api/nodes', { projectId: f.project.id, ...card, kind: 'finding' })
  assert.equal(created.status, 200)
  assert.equal(created.body.result.decision, card.decision)
  const reviewed = await post('/autoqsar/api/nodes/review', { projectId: f.project.id, id: created.body.result.id, action: 'correct', expect_revision: 1, decision: 'Tune alpha later.', note: 'ok' })
  assert.equal(reviewed.body.result.decision, 'Tune alpha later.')
  assert.equal(reviewed.body.result.finding, card.finding)
  const bare = await post('/autoqsar/api/nodes', { projectId: f.project.id, title: 'Nothing to say' })
  assert.equal(bare.status >= 400, true, 'A record with no content is refused')
})

// ---- presentation ----

test('the Markdown subset renders tables, lists, code and emphasis, and nothing else', () => {
  const html = renderMarkdownLite('Intro with **bold** and `code`.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n- one\n- two\n\n1. first\n2. second\n\n```\nraw <tag>\n```\n\n## Heading')
  assert.match(html, /<strong>bold<\/strong> and <code>code<\/code>/)
  assert.match(html, /<table><thead><tr><th>a<\/th><th>b<\/th><\/tr><\/thead><tbody><tr><td>1<\/td><td>2<\/td><\/tr><\/tbody><\/table>/)
  assert.match(html, /<ul><li>one<\/li><li>two<\/li><\/ul>/)
  assert.match(html, /<ol><li>first<\/li><li>second<\/li><\/ol>/)
  assert.match(html, /<pre class="md-code"><code>raw &lt;tag&gt;<\/code><\/pre>/)
  assert.match(html, /<p class="md-heading">Heading<\/p>/)
})

test('rendered Markdown never produces markup of its own: HTML, links, images and handlers stay as text', () => {
  const html = renderMarkdownLite('<img src=x onerror=alert(1)> [click](javascript:alert(1)) ![x](http://e/x.png) **<b>x</b>** `<script>`')
  assert.doesNotMatch(html, /<(?:img|script|a)\b/)
  assert.deepEqual([...new Set([...html.matchAll(/<\/?([a-z0-9]+)/g)].map(match => match[1]))].sort(), ['code', 'div', 'p', 'strong'], 'Only the renderer\'s own elements appear')
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/)
  assert.match(html, /\[click\]\(javascript:alert\(1\)\)/)
  assert.equal(renderMarkdownLite(''), '<div class="md"></div>')
  assert.equal(renderMarkdownLite(null), '<div class="md"></div>')
})

test('a structured node is shown as labelled blocks in order and an older node as one block of content', () => {
  const structured = nodeContentMarkup({ ...card, details: 'Command: `node x`' }, 'en')
  const order = ['Question', 'Finding', 'Decision', 'Rationale', 'Details'].map(label => structured.indexOf(`<h4>${label}</h4>`))
  assert.ok(order.every(position => position >= 0) && [...order].sort((a, b) => a - b).join() === order.join(), 'All five blocks, in the figure\'s order')
  assert.match(structured, /<code>node x<\/code>/)
  const partial = nodeContentMarkup({ finding: 'Only this.' }, 'en')
  assert.doesNotMatch(partial, /Question|Decision|Rationale/)
  const legacy = nodeContentMarkup({ body: '- a\n- b' }, 'zh')
  assert.match(legacy, /class="node-card legacy"/)
  assert.match(legacy, /<h4>内容<\/h4>/)
  assert.match(legacy, /<ul><li>a<\/li><li>b<\/li><\/ul>/)
  assert.equal(nodeFieldLabel('rationale', 'zh'), '依据')
})

test('the version strip lists every version and marks the human revisions', () => {
  assert.equal(versionStrip([{ revision: 1 }], 'en'), '', 'One version needs no strip')
  const html = versionStrip([{ revision: 1, review_state: 'pending_review' }, { revision: 2, review_state: 'corrected' }], 'en')
  assert.match(html, /v1<\/span><span class="version-arrow"[^>]*>→<\/span><span class="version-chip corrected latest"[^>]*>v2 · Corrected/)
})

// ---- what people read must not contain internal identifiers ----

const NODE_ID = 'node_6c94acd9530b412184f159429d012e8f'
const known = id => id === NODE_ID ? 'Independent evaluation of the three models' : undefined

test('internal identifiers are replaced by what they stand for', () => {
  assert.equal(readableText(`Builds on ${NODE_ID} rev 1 and confirms it.`, known), 'Builds on “Independent evaluation of the three models” and confirms it.')
  assert.equal(readableText(`Relative to the parent ${NODE_ID}, nothing new`, known), 'Relative to the parent “Independent evaluation of the three models”, nothing new')
  assert.equal(readableText('See node_00000000000000000000000000000000 (revision 3).', known), 'See (another record).')
  assert.equal(readableText('Wait until decision_572618170694412a8579ccc9997e8d44 is answered', known), 'Wait until (a pending decision) is answered')
  assert.equal(readableText('Point performance_26039e2d23f34b73a8f5fde63c316b5a of project_61704b3dfbde70d3a97c3a49', known), 'Point (a performance point) of (this project)')
  assert.equal(readableText('run a0dcf8fb-1f21-4538-a880-ce5a3a4426a7 finished', known), 'run (a run) finished')
  assert.equal(readableText('sha256 993e00246cefbf682388e487e3cfebdb5d1edb031240cbf8712f432049b0c801 matches', known), 'sha256 993e0024… matches')
})

test('ordinary text, short hashes and non-text values are left alone', () => {
  const plain = 'Ridge reaches MAE 0.957 (sha 993e0024…, 24 held-out molecules) in node-based pipelines and project plans.'
  assert.equal(readableText(plain, known), plain)
  assert.equal(readableText(undefined), undefined)
  assert.equal(readableText(42), 42)
})

test('what an agent saves is made readable in the title and the four fields, and the details keep the exact references', t => {
  const f = fixture(t)
  const earlier = f.store.saveNode(f.project.id, { title: 'Independent evaluation of the three models', finding: 'All nine values reproduced.' })
  const saved = f.store.saveNode(f.project.id, {
    title: `Synthesis (supersedes ${earlier.id} rev 1)`, parent_id: earlier.id,
    question: `What changed relative to ${earlier.id}?`, finding: `Nothing beyond ${earlier.id}.`, decision: 'Wait for decision_572618170694412a8579ccc9997e8d44.', rationale: 'Hash 993e00246cefbf682388e487e3cfebdb5d1edb031240cbf8712f432049b0c801 unchanged.',
    details: `Exact reference: ${earlier.id}`,
  })
  assert.doesNotMatch(JSON.stringify([saved.title, saved.question, saved.finding, saved.decision, saved.rationale]), /node_[0-9a-f]{12}|decision_[0-9a-f]{12}|[0-9a-f]{64}/)
  assert.match(saved.title, /“Independent evaluation of the three models”/)
  assert.match(saved.rationale, /993e0024…/)
  assert.equal(saved.parent_id, earlier.id, 'The exact link is kept as a link')
  assert.match(saved.details, new RegExp(earlier.id), 'Details are the place for exact references')
  assert.doesNotMatch(saved.body.split('Details:')[0], /node_[0-9a-f]{12}/, 'The plain text read by search and the Recorder is clean too')
})

test('the Recorder is held to the same rule, and a researcher\'s own text is never rewritten', t => {
  const f = fixture(t)
  const recorded = f.store.saveNode(f.project.id, { title: 'About node_00000000000000000000000000000001', finding: 'See node_00000000000000000000000000000001.' }, { source: 'independent-recorder' })
  assert.doesNotMatch(recorded.title + recorded.finding, /node_0{10}/)
  const typed = f.store.saveNode(f.project.id, { title: 'My note about node_00000000000000000000000000000001', finding: 'Keep node_00000000000000000000000000000001 as typed.' }, { source: 'desktop-user' })
  assert.match(typed.title, /node_0{31}1/)
  assert.match(typed.finding, /node_0{31}1/)
})

test('a decision filed by an agent is readable by the person who has to answer it', t => {
  const f = fixture(t)
  const decision = f.store.createDecision(f.project.id, {
    category: 'marginal_benefit', question: 'Tune alpha for project_61704b3dfbde70d3a97c3a49?', detail: 'Context: performance_26039e2d23f34b73a8f5fde63c316b5a shows ridge best; sha 993e00246cefbf682388e487e3cfebdb5d1edb031240cbf8712f432049b0c801.',
    options: [{ label: 'Tune alpha' }, { label: 'Stop' }], urgency: 'normal',
  }, { source: 'dsh-agent', role: 'ORCHESTRATOR' })
  assert.equal(decision.question, 'Tune alpha for (this project)?')
  assert.match(decision.detail, /\(a performance point\) shows ridge best; sha 993e0024…\./)
})

test('the prompts tell the writer to use plain titles and no internal identifiers', () => {
  const tool = createMemoryTools({ userQuestions: {} }, { store: {} })
  const save = tool.find(item => item.name === 'qsar_memory_save')
  assert.match(save.parameters.properties.title.description, /at most about 60 characters, with no date, version or "supersedes" wording and no IDs/)
  assert.match(save.description, /never put internal identifiers \(node_\.\.\., decision_\.\.\./)
  assert.match(tool.find(item => item.name === 'qsar_request_decision').description, /no internal IDs, project IDs or file hashes/)
  for (const role of AUTOQSAR_ROLES) assert.match(role.persona, /Keep IDs, workspace paths, dates, hashes, commands and long tables in details or metadata, not the title or four readable fields/, `${role.id} keeps readable fields free of internal metadata`)
  const curator = AUTOQSAR_ROLES.find(role => role.id === 'curator').persona
  assert.doesNotMatch(curator, /Cite supporting IDs/)
  assert.match(curator, /Tell ORCHESTRATOR the saved title and ID, or explicitly say it was not saved/)
  assert.ok(MAIN_PERSONA.length > 0)
})

// ---- cards stay scannable ----

test('an over-long finding written by an agent is cut at a paragraph and the rest moves to the details', t => {
  const f = fixture(t)
  const paragraphs = Array.from({ length: 12 }, (_value, index) => `Point ${index + 1}: ${'evidence '.repeat(20).trim()}.`)
  const node = f.store.saveNode(f.project.id, { title: 'Long', question: 'Q?', finding: paragraphs.join('\n\n') })
  assert.ok(node.finding.length <= FIELD_SCAN_LIMITS.finding + 2, `finding is ${node.finding.length} characters`)
  assert.match(node.finding, / …$/)
  assert.doesNotMatch(node.finding, /Point 12/)
  assert.match(node.finding, /Point 1:/)
  assert.ok(node.finding.endsWith('evidence. …'), 'It ends at the end of a paragraph, not in the middle of one')
  assert.match(node.details, /^Finding \(continued\):\nPoint \d+:/)
  assert.match(node.details, /Point 12:/, 'Nothing is lost')
  assert.match(node.body, /Point 12:/, 'The plain text read by search keeps everything')
})

test('text written with ideographic punctuation is cut after its full stop (U+3002) and the continuation keeps the usual label', t => {
  const f = fixture(t)
  // Non-ASCII robustness data: one sentence with a fullwidth comma (U+FF0C) that ends in an ideographic full stop (U+3002).
  const sentence = '\u8fd9\u4e00\u7ed3\u8bba\u53ea\u9002\u7528\u4e8e\u672c\u5212\u5206\u7684\u4e8c\u5341\u56db\u4e2a\u7559\u51fa\u5206\u5b50\uff0c\u4e0d\u80fd\u63a8\u5e7f\u5230\u5176\u4ed6\u6570\u636e\u3002'
  const node = f.store.saveNode(f.project.id, { title: '\u957f', finding: sentence.repeat(60), rationale: sentence.repeat(40) })
  assert.ok(node.finding.length <= FIELD_SCAN_LIMITS.finding + 2)
  assert.match(node.finding, /\u3002 …$/)
  assert.match(node.details, /Finding \(continued\):\n/)
  assert.match(node.details, /Rationale \(continued\):\n/)
  assert.ok(node.rationale.length <= FIELD_SCAN_LIMITS.rationale + 2)
})

test('text with no boundary is cut at the limit, and short fields are untouched', t => {
  const f = fixture(t)
  const node = f.store.saveNode(f.project.id, { title: 'No boundary', question: 'q'.repeat(2_000), finding: 'Short finding.', decision: 'd'.repeat(900) })
  assert.equal(node.question.length, FIELD_SCAN_LIMITS.question + 2)
  assert.equal(node.decision.length, FIELD_SCAN_LIMITS.decision + 2)
  assert.equal(node.finding, 'Short finding.')
  assert.match(node.details, /Question \(continued\):/)
  assert.match(node.details, /Decision \(continued\):/)
})

test('the Recorder is held to the same limits, while a researcher is never cut', t => {
  const f = fixture(t)
  const long = 'A reasonable sentence about the result. '.repeat(60)
  const recorded = f.store.saveNode(f.project.id, { title: 'Recorded', finding: long }, { source: 'independent-recorder' })
  assert.ok(recorded.finding.length <= FIELD_SCAN_LIMITS.finding + 2)
  assert.ok(recorded.details.length > 0)
  const typed = f.store.saveNode(f.project.id, { title: 'Typed', finding: long }, { source: 'desktop-user' })
  assert.equal(typed.finding, long.trim())
  assert.equal(Object.hasOwn(typed, 'details'), false)
  const reviewed = f.store.reviewNode(f.project.id, recorded.id, { action: 'correct', expect_revision: 1, finding: long })
  assert.equal(reviewed.finding, long.trim(), 'A human correction restores the full text')
})

test('the tool text states the limits so the model can respect them', () => {
  const save = createMemoryTools({ userQuestions: {} }, { store: {} }).find(item => item.name === 'qsar_memory_save')
  assert.match(save.parameters.properties.question.description, /about 300 characters/)
  assert.match(save.parameters.properties.question.description, /finding about 1,000 characters at most, decision 500, rationale 800/)
})
