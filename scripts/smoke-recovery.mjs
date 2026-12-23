import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const sourceRoot = fileURLToPath(new URL('../', import.meta.url))
const appRoot = process.env.AUTOQSAR_APP_ROOT || sourceRoot
const work = path.resolve(sourceRoot, '../../work')
mkdirSync(work, { recursive: true })
const home = mkdtempSync(path.join(work, 'recovery-'))
const workspace = path.join(home, 'tiny-project')
mkdirSync(workspace)
const { startDshService } = await import(pathToFileURL(path.join(appRoot, 'src/dsh-service.js')).href)
const { ResearchStore } = await import(pathToFileURL(path.join(appRoot, 'src/autoqsar/research-store.js')).href)
let service, origin
async function start() {
  service = startDshService({ electronExecutable: process.execPath,
    environment: { ...process.env, AUTOQSAR_HOME: home, DEEPSEEK_API_KEY: '', NODE_OPTIONS: '' } })
  origin = await service.ready
}
async function stop() {
  if (!service) return
  const exited = service.child.exitCode === null ? once(service.child, 'exit') : Promise.resolve()
  service.stop(); await exited; service = null
}
async function request(route, value) {
  const response = await fetch(`${origin}/autoqsar/api/${route}`, value === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Autoqsar-Request': '1', Origin: origin }, body: JSON.stringify(value),
  })
  const result = await response.json()
  assert.equal(response.status, 200, JSON.stringify(result))
  return value === undefined ? result : result.result
}
try {
  await start()
  const firstProcessId = service.child.pid
  assert.ok(Number.isInteger(firstProcessId) && firstProcessId > 0, 'First real service process has started')
  const project = await request('projects', { workspace })
  const node = await request('nodes', { projectId: project.id, title: 'Synthetic restart check', body: 'This is software test data.', kind: 'finding' })
  await request('nodes/review', { projectId: project.id, id: node.id, expect_revision: 1, action: 'correct', body: 'Human correction retained after restart.', note: 'Synthetic software test.' })
  const store = new ResearchStore({ home })
  // Deliberately synthetic software-test measurements in this isolated home.
  // The artifact exists and is fingerprinted; no training or model is invoked.
  const performanceArtifact = JSON.stringify({ softwareTestOnly: true, baseline: 0.8, candidate: 0.7, external: 0.9 })
  writeFileSync(path.join(workspace, 'performance-fixture.json'), performanceArtifact)
  const performanceEvidence = store.appendEvent(project.id, {
    type: 'evidence/file', summary: 'Synthetic performance fixture for application restart testing; not a scientific measurement.',
    payload: { relative_path: 'performance-fixture.json', sha256: createHash('sha256').update(performanceArtifact).digest('hex') },
  })
  const performanceNode = store.saveNode(project.id, {
    title: 'Synthetic performance source v1', body: 'Software-only baseline fixture: RMSE 0.8.', kind: 'finding', source_event_ids: [performanceEvidence.id],
  }, { source: 'software-test' })
  const performanceInput = {
    projectId: project.id, node_id: performanceNode.id, node_revision: 1,
    label: 'Synthetic baseline', metric: 'RMSE', value: 0.8, direction: 'minimize',
    endpoint: 'Software-test endpoint', evaluation: 'Synthetic fixture v1 / frozen split', unit: 'fixture units',
  }
  const baselinePoint = await request('performance', performanceInput)
  assert.equal(baselinePoint.source.node_revision_hash, createHash('sha256').update(JSON.stringify(performanceNode)).digest('hex'))
  await request('nodes/review', {
    projectId: project.id, id: performanceNode.id, expect_revision: 1, action: 'correct',
    title: 'Synthetic performance source v2', body: 'Software-only candidate fixture: RMSE 0.7; external fixture: RMSE 0.9.',
  })
  const candidatePoint = await request('performance', { ...performanceInput, node_revision: 2, label: 'Synthetic candidate', value: 0.7 })
  const externalPoint = await request('performance', { ...performanceInput, node_revision: 2, label: 'Synthetic external candidate', evaluation: 'Synthetic fixture v2 / external split', value: 0.9 })
  assert.equal(candidatePoint.group_id, baselinePoint.group_id)
  assert.equal(candidatePoint.iteration, 2)
  assert.notEqual(externalPoint.group_id, candidatePoint.group_id)
  assert.equal(externalPoint.iteration, 1)
  const retractedPoint = await request('performance/retract', { projectId: project.id, id: baselinePoint.id, reason: 'Synthetic correction check; retain the original value and source.' })
  const performanceBeforeRestart = await request(`performance?projectId=${encodeURIComponent(project.id)}&includeRetracted=true`)
  assert.equal(performanceBeforeRestart.points.length, 3)
  const decision = store.createDecision(project.id, { category: 'marginal_benefit', question: 'Continue this software-only restart check?', options: [{ label: 'Continue' }] }, { source: 'software-test' })
  await request('decisions/resolve', { projectId: project.id, id: decision.id, selected: ['Continue'] })
  await request('extensions/skill', { name: 'recovery-proof', content: '---\nname: recovery-proof\ndescription: Synthetic restart check only.\n---\nNever run a research experiment.\n' })
  await request('extensions/mcp', { name: 'recovery-proof', transport: 'stdio', command: 'node', args: ['-v'], env: { TEST_ONLY_VALUE: 'not-a-real-secret' }, enabled: false })
  const knowledge = await request('knowledge/save', { kind: 'recipe', title: 'Synthetic restart recipe', summary: 'Software persistence check only.', whenToUse: ['Application testing'], limitations: ['Not a scientific result'], tags: ['software-test'], sources: [{ projectId: project.id, nodeId: node.id, revision: 2 }], recipe: { steps: ['Inspect synthetic test data'], inputs: [], outputs: [] } })
  await request('knowledge/save', { ...knowledge, expect_revision: knowledge.revision, summary: 'Edited recipe retained after restart.' })
  const builtin = (await request('knowledge')).items.find(item => item.origin === 'builtin' && item.body && !item.tags.includes('model-candidate'))
  assert.ok(builtin, 'A shipped article is available for the editable built-in persistence check')
  await request('knowledge/save', { id: builtin.id, expect_revision: 0, title: 'Synthetic built-in edit retained after restart.', body: 'First paragraph of the entry.\n\nStill readable after restart.', body_en: 'Article paragraph one.\n\nRetained after restart.' })
  const candidatePool = await request('knowledge?collection=model-candidates')
  assert.ok(candidatePool.items.length > 1, 'The shipped candidate pool is available in the packaged application')
  const editedCandidate = candidatePool.items[0]
  await request('knowledge/save', { id: editedCandidate.id, expect_revision: 0, summary: 'Synthetic candidate correction, retained across restart.' })
  const removedCandidate = candidatePool.items[1]
  await request('knowledge/save', { id: removedCandidate.id, expect_revision: 0, tags: removedCandidate.tags.filter(tag => tag !== 'model-candidate') })
  await stop()
  await start()
  assert.notEqual(service.child.pid, firstProcessId, 'Recovery runs in a newly started service process')
  const state = await request(`state?projectId=${encodeURIComponent(project.id)}`)
  const recovered = state.nodes.find(item => item.id === node.id)
  assert.equal(recovered.body, 'Human correction retained after restart.')
  assert.equal(recovered.human_protected, true)
  assert.equal(recovered.revision, 2)
  assert.equal(state.decisions.find(item => item.id === decision.id).status, 'answered')
  assert.equal(state.recorder.settings.required, true)
  assert.equal(state.recorder.settings.enabled, true)
  assert.equal(state.recorder.readiness.configured, false, 'Recovery keeps mandatory Recorder awaiting explicit configuration')
  const history = await request(`node?projectId=${encodeURIComponent(project.id)}&id=${encodeURIComponent(node.id)}`)
  assert.equal(history.revisions.length, 2)
  const performanceAfterRestart = await request(`performance?projectId=${encodeURIComponent(project.id)}&includeRetracted=true`)
  assert.deepEqual(performanceAfterRestart, performanceBeforeRestart, 'All values, exact revisions, source hashes, groups and audit fields survive the real process restart')
  assert.deepEqual(performanceAfterRestart.points.map(point => point.value), [0.8, 0.7, 0.9])
  assert.deepEqual(performanceAfterRestart.points.map(point => point.node_revision), [1, 2, 2])
  assert.equal(performanceAfterRestart.groups.length, 2)
  for (const point of performanceAfterRestart.points) {
    assert.equal(point.source.valid, true)
    assert.equal(point.source.hashMatches, true)
    assert.equal(point.source.evidenceExists, true)
    assert.deepEqual(point.source.source_event_ids, [performanceEvidence.id])
  }
  const recoveredRetracted = performanceAfterRestart.points.find(point => point.id === baselinePoint.id)
  assert.equal(recoveredRetracted.retracted, true)
  assert.equal(recoveredRetracted.retraction.reason, retractedPoint.retraction.reason)
  assert.equal(recoveredRetracted.retraction.created_at, retractedPoint.retraction.created_at)
  assert.equal(recoveredRetracted.retraction.provenance.role, 'HUMAN')
  const performanceActive = await request(`performance?projectId=${encodeURIComponent(project.id)}`)
  assert.deepEqual(performanceActive.points.map(point => point.id), [candidatePoint.id, externalPoint.id])
  const performanceHistory = await request(`node?projectId=${encodeURIComponent(project.id)}&id=${encodeURIComponent(performanceNode.id)}&revision=1`)
  assert.equal(performanceHistory.historical, true)
  assert.equal(performanceHistory.selected_revision, 1)
  assert.equal(performanceHistory.current_revision, 2)
  assert.equal(performanceHistory.node.title, 'Synthetic performance source v1')
  assert.equal(createHash('sha256').update(JSON.stringify(performanceHistory.node)).digest('hex'), baselinePoint.source.node_revision_hash)
  const extensions = await request('extensions')
  assert.ok(extensions.skills.some(item => item.name === 'recovery-proof'))
  assert.equal(extensions.mcpServers.find(item => item.name === 'recovery-proof').enabled, false)
  assert.equal(extensions.mcpServers[0].env.TEST_ONLY_VALUE, '[stored]')
  const library = await request('knowledge')
  assert.ok(library.items.some(item => item.id === knowledge.id), 'Manual knowledge appears without a project filter')
  const knowledgeHistory = await request(`knowledge/item?id=${encodeURIComponent(knowledge.id)}`)
  assert.equal(knowledgeHistory.item.summary, 'Edited recipe retained after restart.')
  assert.equal(knowledgeHistory.item.revision, 2)
  assert.equal(knowledgeHistory.revisions.length, 2)
  assert.deepEqual(knowledgeHistory.item.sources, [], 'Knowledge never stores supplied project provenance')
  assert.ok(knowledgeHistory.revisions.every(item => item.sources.length === 0))
  assert.equal(library.items.filter(item => item.id === builtin.id).length, 1, 'The edited built-in keeps one identity')
  const builtinHistory = await request(`knowledge/item?id=${encodeURIComponent(builtin.id)}`)
  assert.equal(builtinHistory.item.title, 'Synthetic built-in edit retained after restart.')
  assert.equal(builtinHistory.item.origin, 'builtin')
  assert.equal(builtinHistory.item.modified, true)
  assert.equal(builtinHistory.item.readOnly, false)
  assert.equal(builtinHistory.item.body, 'First paragraph of the entry.\n\nStill readable after restart.')
  assert.equal(builtinHistory.item.body_en, 'Article paragraph one.\n\nRetained after restart.')
  assert.deepEqual(builtinHistory.item.sources, builtin.sources)
  assert.deepEqual(builtinHistory.item.recipe, builtin.recipe)
  assert.deepEqual(builtinHistory.revisions.map(item => item.revision), [0, 1])
  assert.equal(builtinHistory.revisions[0].title, builtin.title)
  assert.deepEqual(builtinHistory.revisions[0].sources, builtin.sources)
  const recoveredPool = await request('knowledge?collection=model-candidates')
  assert.equal(recoveredPool.items.length, candidatePool.items.length - 1)
  assert.ok(!recoveredPool.items.some(item => item.id === removedCandidate.id), 'Removed membership does not reappear on restart')
  const candidateHistory = await request(`knowledge/item?id=${encodeURIComponent(editedCandidate.id)}`)
  assert.equal(candidateHistory.item.summary, 'Synthetic candidate correction, retained across restart.')
  assert.deepEqual(candidateHistory.item.sources, editedCandidate.sources)
  assert.deepEqual(candidateHistory.item.recipe, editedCandidate.recipe)
  assert.equal(candidateHistory.revisions[0].summary, editedCandidate.summary)
  assert.equal((await request(`knowledge/item?id=${encodeURIComponent(removedCandidate.id)}`)).item.id, removedCandidate.id, 'Removing from the pool does not delete knowledge')
  assert.equal(state.events.filter(event => event.type === 'assistant/message').length, 0, 'Restart never auto-started a paid experiment')
  console.log(JSON.stringify({ smoke: 'two-process-restart', passed: true, protectedMemory: true, decision: 'answered', extensions: true, sharedKnowledge: true, editableBuiltins: true, privateProvenanceRemoved: true, modelCandidates: { count: candidatePool.items.length, editedContentPreserved: true, removedMembershipPreserved: true }, performance: { points: 3, active: 2, groups: 2, exactVersions: true, sourceHashes: true, auditedRetraction: true }, noAutomaticModelCall: true }))
} finally { await stop() }
