import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { ResearchStore, summarizeCycle } from '../src/autoqsar/research-store.js'
import { cycleNote, researchContextForAgent } from '../src/autoqsar/role-plugin.js'
import { isZoteroWriteTool, literatureNote, literatureStatus, visibleToolNames } from '../src/autoqsar/literature.js'
import { AUTOQSAR_ROLES, MAIN_PERSONA } from '../src/autoqsar/roles.js'

// Paper: ORCHESTRATOR "coordinates stage transitions" of IDEA -> EXECUTE -> EVALUATE, with REPRODUCE and CURATOR as
// needed. The runtime does not gate those transitions; it records what ORCHESTRATOR really dispatched so the cycle
// state is a fact ORCHESTRATOR is shown at every step, not a habit of the prompt.
const dispatch = (role, status = 'completed', run_id = `${role}-run`) => ({ role, status, run_id, parent_session_id: 'main', label: `${role.toUpperCase()}: fixture`, started_at: '2026-10-01T00:00:00Z', ended_at: role === 'evaluate' ? '2026-10-01T00:00:02Z' : '2026-10-01T00:00:00Z', ...(role === 'evaluate' ? { evaluated_run_ids: ['execute-run'] } : {}) })
const measured = (run_id = 'evaluate-run') => ({ id: 'point-fixture', value: 1, created_at: '2026-10-01T00:00:01Z', provenance: { session_id: run_id, role: 'EVALUATE' }, source: { valid: true } })
const role = id => AUTOQSAR_ROLES.find(item => item.id === id)

test('the cycle record knows when an execution still awaits independent evaluation', () => {
  assert.equal(summarizeCycle([]).awaiting_independent_evaluation, false)
  assert.match(summarizeCycle([]).next_expected, /IDEA/)
  const afterIdea = summarizeCycle([dispatch('idea')])
  assert.match(afterIdea.next_expected, /EXECUTE/)
  const executed = summarizeCycle([dispatch('idea'), dispatch('execute', 'completed', 'run-1')])
  assert.equal(executed.awaiting_independent_evaluation, true)
  assert.deepEqual(executed.executions_awaiting_evaluation.map(item => item.run_id), ['run-1'])
  assert.match(executed.next_expected, /^EVALUATE/)
  // REPRODUCE and CURATOR do not stand in for the independent evaluation.
  const stillWaiting = summarizeCycle([dispatch('execute'), dispatch('reproduce'), dispatch('curator')])
  assert.equal(stillWaiting.awaiting_independent_evaluation, true)
  const evaluated = summarizeCycle([dispatch('execute'), dispatch('evaluate')], [measured()])
  assert.equal(evaluated.awaiting_independent_evaluation, false)
  assert.equal(evaluated.completed_evaluations, 1)
  assert.match(evaluated.next_expected, /IDEA/)
  // A failed or cancelled specialist neither completes a stage nor clears the wait.
  const failed = summarizeCycle([dispatch('execute'), dispatch('evaluate', 'failed')])
  assert.equal(failed.awaiting_independent_evaluation, true)
  assert.equal(failed.completed_evaluations, 0)
  assert.deepEqual(failed.recent_failures.map(item => [item.role, item.status]), [['evaluate', 'failed']])
  assert.equal(summarizeCycle(Array.from({ length: 20 }, () => dispatch('idea'))).recent.length, 8)
})

test('dispatches are persisted per project, validated and capped; they never decide whether a role may run', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-cycle-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const workspace = path.join(root, 'workspace'); fs.mkdirSync(workspace)
  const store = new ResearchStore({ home: path.join(root, 'home') })
  const project = store.ensureProject(workspace)
  assert.throws(() => store.recordDispatch(project.id, { role: 'planner', status: 'completed', run_id: 'x' }), /Unknown specialist/)
  assert.throws(() => store.recordDispatch(project.id, { role: 'idea', status: 'maybe', run_id: 'x' }), /Unknown dispatch status/)
  store.recordDispatch(project.id, { role: 'execute', status: 'completed', run_id: 'run-1', label: 'EXECUTE: key sk-ABCDEFGHIJKLMNOPQRSTUV', started_at: 't0' }, { session_id: 'main' })
  assert.equal(store.listDispatches(project.id).length, 1)
  assert.doesNotMatch(JSON.stringify(store.listDispatches(project.id)), /ABCDEFGHIJKLMNOPQRSTUV/)
  assert.equal(store.listDispatches(project.id)[0].parent_session_id, 'main')
  assert.equal(new ResearchStore({ home: store.home }).cycle(project.id).awaiting_independent_evaluation, true)
  assert.equal(store.snapshot(project.id).dispatches.length, 1)
})

test('the per-step snapshot shows ORCHESTRATOR the cycle record and the literature tools that are really connected', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-cycle-context-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const workspace = path.join(root, 'workspace'); fs.mkdirSync(workspace)
  const store = new ResearchStore({ home: path.join(root, 'home') })
  const project = store.createProject({ name: 'Fixture', workspace, metrics: [{ name: 'Error', direction: 'minimize' }] })
  store.recordDispatch(project.id, { role: 'execute', status: 'completed', run_id: 'run-9', label: 'EXECUTE: one change' })
  const agent = { id: 'main', options: {}, session: { header: { cwd: workspace } } }
  const connected = { schemas: () => [{ name: 'web_search' }, { name: 'mcp__zotero__zotero_search_items' }, { name: 'read_file' }] }
  const withTools = JSON.parse(researchContextForAgent(agent, { store, tools: connected }))
  assert.equal(withTools.cycle.awaiting_independent_evaluation, true)
  assert.deepEqual(withTools.cycle.executions_awaiting_evaluation.map(item => item.run_id), ['run-9'])
  assert.deepEqual(withTools.literature, { zotero: ['mcp__zotero__zotero_search_items'], web_search: true, web_fetch: false })
  assert.equal(JSON.parse(researchContextForAgent(agent, { store })).literature, undefined, 'No registry, no claim about literature tools')
  const broken = JSON.parse(researchContextForAgent(agent, { store, tools: { schemas() { throw new Error('registry unavailable') } } }))
  assert.deepEqual(broken.literature, { zotero: [], web_search: false, web_fetch: false }, 'An unreadable registry reports nothing connected rather than guessing')
})

test('literature access is read from the tool registry and IDEA is told exactly what it has', () => {
  const none = literatureStatus(['read_file', 'web_search'])
  assert.deepEqual(none, { known: true, zotero: [], web_search: true, web_fetch: false })
  const note = literatureNote(none)
  assert.match(note, /Zotero tools: none exposed to this dispatch/)
  assert.match(note, /does not establish whether a server is configured, disabled or restricted/)
  assert.doesNotMatch(note, /Add Zotero library|restart/i)
  assert.match(note, /web_fetch: not exposed; retrieved snippets and URLs do not verify unopened page content/)
  const names = Array.from({ length: 15 }, (_, index) => `mcp__zotero__zotero_tool_${String(index).padStart(2, '0')}`)
  const connected = literatureNote(literatureStatus([...names, 'web_search', 'web_fetch', 'mcp__other__search']))
  assert.match(connected, /Zotero tools: 15 exposed/)
  assert.match(connected, /, …\)/, 'A long tool list is abbreviated')
  assert.doesNotMatch(connected, /mcp__other__search/)
  assert.match(connected, /web_fetch: exposed; service access is confirmed only by successful use/)
  assert.deepEqual(literatureStatus(['mcp__scholar__zotero-bridge']).zotero, ['mcp__scholar__zotero-bridge'], 'The server or the tool name may carry the Zotero label')
  assert.match(literatureNote(literatureStatus(null)), /could not be read/)
  assert.equal(visibleToolNames({ schemas() { throw new Error('x') } }, {}), null)
  assert.deepEqual(visibleToolNames({ schemas: agent => [{ name: `tool-for-${agent.id}` }] }, { id: 'a' }), ['tool-for-a'])
})

test('role prompts carry the literature protocol, artifact registration and cycle awareness', () => {
  const idea = role('idea').persona
  for (const phrase of [/search connected Zotero items and notes first/, /web_search/, /Batch independent retrieval calls/, /unopened sources and unavailable library evidence unverified/, /1–3 ranked/, /Never pad the set/]) assert.match(idea, phrase)
  assert.match(role('execute').persona, /registering consumed inputs and produced manifest\/prediction\/model files/)
  assert.match(role('evaluate').persona, /registering prediction inputs and your metric output/)
  assert.match(MAIN_PERSONA, /executions_awaiting_evaluation/)
  assert.match(MAIN_PERSONA, /literature field lists exposed tools, not verified account access or proof a search occurred/)
  assert.match(MAIN_PERSONA, /or delegate that retrieval to IDEA/)
  assert.match(MAIN_PERSONA, /do not have both roles repeat the full browse each round/)
  for (const specialist of AUTOQSAR_ROLES) assert.match(specialist.persona, /Register only files actually consumed or produced, as existing workspace-relative input\/output artifacts/)
})

test('the note returned with each specialist result carries the program-tracked cycle state', () => {
  const executed = summarizeCycle([dispatch('execute', 'completed', 'run-5')])
  const executionNote = cycleNote(role('execute'), 'run-5', executed)
  assert.match(executionNote, /EXECUTE run run-5 finished/)
  assert.match(executionNote, /supply this exact run ID in evaluated_run_ids/)
  assert.match(executionNote, /awaiting independent evaluation/)
  assert.match(executionNote, /completed dispatch, not scientific success/)
  assert.match(executionNote, /blocked or failed without evaluable results/)
  assert.match(executionNote, /instead of dispatching an empty evaluation or inventing a score/)
  const evaluated = summarizeCycle([dispatch('execute'), dispatch('evaluate')], [measured()])
  assert.match(cycleNote(role('evaluate'), 'evaluate-run', evaluated), /evidence outcome: measured \(1 measured evaluations so far\)/)
  assert.match(cycleNote(role('curator'), 'run-7', summarizeCycle([dispatch('execute'), dispatch('curator')])), /Executions are still awaiting independent evaluation/)
  assert.match(cycleNote(role('idea'), 'run-8', summarizeCycle([dispatch('idea')])), /IDEA completed\. Next: select a proposal/)
})

test('an evaluation covers only explicitly assigned finished runs, and the awaiting list stays bounded', () => {
  const at = second => `2026-10-01T00:00:${second}Z`
  const run = (role, id, started, ended) => ({ role, status: 'completed', run_id: id, parent_session_id: 'main', label: id, started_at: at(started), ended_at: at(ended), ...(role === 'evaluate' ? { evaluated_run_ids: ['run-a', 'run-b'] } : {}) })
  const point = { ...measured('eval-1'), created_at: at('04'), evaluated_run_ids: ['run-a', 'run-b'] }
  // Even a listed run finishing during evaluation cannot be silently closed.
  const overlapping = summarizeCycle([run('execute', 'run-a', '01', '02'), run('evaluate', 'eval-1', '03', '06'), run('execute', 'run-b', '04', '05')], [point])
  assert.deepEqual(overlapping.executions_awaiting_evaluation.map(item => item.run_id), ['run-b'])
  assert.equal(overlapping.awaiting_independent_evaluation, true)
  // Sequential dispatch (the normal case) leaves nothing outstanding.
  assert.equal(summarizeCycle([run('execute', 'run-a', '01', '02'), run('evaluate', 'eval-1', '03', '04')], [point]).awaiting_independent_evaluation, false)
  const many = summarizeCycle(Array.from({ length: 150 }, (_, index) => run('execute', `run-${index}`, String(index), String(index))))
  assert.equal(many.awaiting_count, 150)
  assert.deepEqual(many.executions_awaiting_evaluation.map(item => item.run_id), ['run-145', 'run-146', 'run-147', 'run-148', 'run-149'])
  assert.ok(JSON.stringify(many).length < 5_000, 'A long unevaluated streak cannot crowd the project contract out of the snapshot')
  const note = cycleNote(role('evaluate'), 'run-9', overlapping)
  assert.match(note, /1 execution\(s\) are still awaiting evaluation/)
  assert.match(note, /Only valid measured results close explicitly listed evaluated_run_ids/)
})

test('only Zotero tools that change the users library are classified as writers', () => {
  // The tool names published by a Zotero MCP server, as mcp__<server>__<tool>.
  const readers = ['search_items', 'get_item_fulltext', 'get_item_metadata', 'get_collections', 'get_collection_items', 'get_notes', 'get_tags', 'search_by_tag', 'search_notes', 'semantic_search', 'find_duplicates', 'get_annotations', 'get_pdf_outline', 'get_recent', 'get_search_database_status', 'list_libraries', 'list_feeds', 'scite_check_retractions', 'search_by_citation_key'].map(name => `mcp__zotero__zotero_${name}`)
  const writers = ['add_by_doi', 'add_by_url', 'add_from_file', 'batch_update_tags', 'create_annotation', 'create_area_annotation', 'create_collection', 'create_note', 'delete_note', 'manage_collections', 'merge_duplicates', 'switch_library', 'update_item', 'update_note', 'update_search_database'].map(name => `mcp__zotero__zotero_${name}`)
  for (const name of readers) assert.equal(isZoteroWriteTool(name), false, name)
  for (const name of writers) assert.equal(isZoteroWriteTool(name), true, name)
  assert.equal(isZoteroWriteTool('mcp__github__create_issue'), false, 'Only Zotero tools are in scope')
  assert.equal(isZoteroWriteTool('write_file'), false)
})
