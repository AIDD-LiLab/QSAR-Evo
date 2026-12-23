import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { ResearchStore } from '../src/autoqsar/research-store.js'
import { RESEARCH_MODES, isAssistedMode, migrateStoredResearch, normalizePreferences, normalizeResearch, researchModeContext } from '../src/autoqsar/research-mode.js'
import { loopForContext } from '../src/autoqsar/role-plugin.js'
import { componentCatalog } from '../src/autoqsar/component-catalog.js'
import { guidedIdeaCatalogContext } from '../src/autoqsar/component-library-context.js'
import { createComponentLibraryTools } from '../src/autoqsar/component-library-tools.js'
import { createMemoryTools } from '../src/autoqsar/memory-plugin.js'
import { preferenceMarkup, readResearchForm, researchFormMarkup, researchMode } from '../src/autoqsar/ui/research-mode.js'
import { agentsText } from '../src/autoqsar/ui/agents.js'
import { strings, translate } from '../src/autoqsar/ui/i18n.js'

const brief = { goal: 'Prioritize soluble compounds', data_location: 'data.csv', endpoint: 'Solubility', target_column: 'logS', measurement_context: 'log10 mol/L', validation_goal: 'Fixed folds', task_type: 'regression' }
const library = { library_text: 'Models: ridge, extra trees. Features: descriptors.', selection_tolerance: 0.05, max_candidates: 3, ensemble_policy: 'all_pairs', plan: { candidates: [{ modelId: 'ridge-head' }] } }

// A project saved while component-library modeling existed: component research settings, a finished workflow, one enabled run.
function legacyProject(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'component-removal-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const workspace = path.join(root, 'workspace'); fs.mkdirSync(workspace)
  const home = path.join(root, 'home')
  const first = new ResearchStore({ home })
  const project = first.createProject({ name: 'Legacy component project', workspace, metrics: [{ name: 'RMSE', direction: 'minimize' }], research: { mode: 'guided', brief } })
  const file = path.join(home, 'autoqsar', 'projects', project.id, 'project.json')
  const state = JSON.parse(fs.readFileSync(file, 'utf8'))
  state.project.research = { mode: 'component', brief, component: library }
  state.project.loop = { enabled: true, max_rounds: 1, patience: 1, max_minutes: 30, max_dispatches: 10, started_at: new Date().toISOString(), run_id: 'loop_legacy', owner_session_id: 'main', halt_reason: null }
  state.component_workflow = { runId: 'loop_legacy', configRevision: 1, phase: 'completed', plan: library.plan, candidates: [], selection: { selectedId: 'ridge-head' }, export: { status: 'verified' }, error: null }
  state.component_history = [{ runId: 'older', phase: 'completed' }]
  fs.writeFileSync(file, JSON.stringify(state, null, 2))
  fs.writeFileSync(path.join(home, 'autoqsar', 'preferences.json'), JSON.stringify({ onboarding_completed: true, experience: 'new', default_mode: 'component' }))
  return { store: new ResearchStore({ home }), project, file }
}

test('only guided and expert remain, and a new request for the removed mode is rejected', () => {
  assert.deepEqual([...RESEARCH_MODES], ['guided', 'expert'])
  assert.equal(isAssistedMode('guided'), true)
  assert.equal(isAssistedMode('expert'), false)
  assert.equal(isAssistedMode('component'), false)
  assert.throws(() => normalizeResearch({ mode: 'component' }), /guided or expert/)
  assert.throws(() => normalizePreferences({ default_mode: 'component' }), /Invalid research preferences/)
  assert.deepEqual(Object.keys(normalizeResearch({ mode: 'guided' })), ['mode', 'brief'])
  assert.equal(normalizeResearch({ mode: 'guided', legacy_component: library }).legacy_component, undefined, 'a request can never write the archived records')
  assert.equal(normalizeResearch({ mode: 'guided', brief, component: library }).component, undefined)
})

test('stored component settings migrate to guided mode with every record kept verbatim', () => {
  const migrated = migrateStoredResearch({ mode: 'component', brief, component: library })
  assert.equal(migrated.mode, 'guided')
  assert.equal(migrated.component, undefined)
  assert.deepEqual(migrated.legacy_component, library)
  const expert = migrateStoredResearch({ mode: 'expert', brief, component: library })
  assert.equal(expert.mode, 'expert', 'a leftover component block does not change another mode')
  assert.deepEqual(expert.legacy_component, library)
  assert.deepEqual(normalizeResearch({ mode: 'component', brief, component: library }, undefined, { stored: true }).legacy_component, library)
  const untouched = { mode: 'guided', brief }
  assert.equal(migrateStoredResearch(untouched), untouched)
  // Archived text is context for people, never part of the policy a model receives.
  const context = researchModeContext({ mode: 'component', brief, component: library })
  assert.equal(context.mode, 'guided')
  assert.match(context.policy, /Guided research mode/)
  assert.equal(JSON.stringify(context).includes('Models: ridge'), false)
})

test('an existing component project opens as guided, keeps its records through later edits, and its old run stays stopped', t => {
  const { store, project, file } = legacyProject(t)
  const view = store.getProject(project.id)
  assert.equal(view.research.mode, 'guided')
  assert.deepEqual(view.research.legacy_component, library)
  assert.equal(view.research.component, undefined)
  assert.equal(store.getPreferences().default_mode, 'guided')
  // The enabled component run never resumes under guided rules by itself.
  const status = store.loopStatus(project.id)
  assert.equal(status.stop_reason, 'component_mode_removed')
  assert.equal(status.should_continue, false)
  assert.match(loopForContext(status).instruction, /component-library modeling was removed/)
  assert.match(agentsText('en', 'stop_component_mode_removed'), /removed/)
  assert.match(agentsText('zh', 'stop_component_mode_removed'), /已移除/)
  // The file is untouched until the next real change, and that change keeps everything that was stored.
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).project.research.mode, 'component')
  const saved = store.updateProject(project.id, { research: { mode: 'guided', brief: { ...brief, goal: 'Prioritize soluble compounds, edited' } }, expect_revision: view.config_revision })
  assert.equal(saved.research.mode, 'guided')
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(raw.project.research.mode, 'guided')
  assert.equal(raw.project.research.component, undefined)
  assert.deepEqual(raw.project.research.legacy_component, library)
  assert.equal(raw.component_workflow.phase, 'completed', 'the finished workflow record is kept')
  assert.deepEqual(raw.component_history, [{ runId: 'older', phase: 'completed' }])
  assert.equal('component_status' in store.snapshot(project.id), false)
  // A new confirmed run is an ordinary guided run.
  store.setLoop(project.id, { enabled: true, restart: true, owner_session_id: 'main', initial_prompt: 'Start guided research', max_rounds: 2 })
  const next = store.getProject(project.id).loop
  assert.equal(next.halt_reason, null)
  assert.equal(next.max_rounds, 2)
  assert.equal(store.loopStatus(project.id).stop_reason, null)
})

test('the 35-definition catalog is unchanged and still feeds guided IDEA; the finite component tools are gone', () => {
  const catalog = componentCatalog()
  assert.equal(catalog.version, 2)
  assert.equal(catalog.entries.length, 35)
  const context = guidedIdeaCatalogContext({ research: { mode: 'guided' }, config_revision: 1 }, 'idea', undefined)
  assert.equal(context.packet.catalogVersion, 2)
  assert.equal(context.packet.entries.length, 35)
  assert.deepEqual(context.packet.entries.map(entry => entry.id), catalog.entries.map(entry => entry.id))
  assert.equal(guidedIdeaCatalogContext({ research: { mode: 'expert' } }, 'idea', undefined), null, 'expert mode receives no injected catalog')
  assert.deepEqual(createComponentLibraryTools().map(tool => tool.name).sort(), ['qsar_component_library_read', 'qsar_component_library_search'])
  const names = createMemoryTools({ userQuestions: {} }, { store: {} }).map(tool => tool.name)
  assert.equal(names.some(name => /^qsar_component_(plan|run|evaluate|status|inspect|export)$/.test(name)), false)
})

test('the interface offers guided and expert only, shows archived component text read-only, and has no component strings', () => {
  for (const language of ['en', 'zh']) {
    const preferences = preferenceMarkup({ default_mode: 'component', experience: 'new' }, language)
    assert.ok(preferences.includes('<option value="guided" selected>'), 'a stored component default opens as guided')
    assert.ok(preferences.includes('<option value="expert"'))
    assert.equal(preferences.includes('value="component"'), false)
    const form = researchFormMarkup({ mode: 'component', brief, legacy_component: library }, language)
    assert.ok(form.includes('<option value="guided" selected>'))
    assert.ok(form.includes('<option value="expert"'))
    assert.equal(form.includes('value="component"'), false)
    assert.equal(form.includes('research_library_text'), false)
    assert.ok(form.includes('legacy-component') && form.includes('Models: ridge, extra trees.'))
    assert.equal(researchFormMarkup({ mode: 'guided', brief }, language).includes('legacy-component'), false, 'nothing archived, nothing shown')
    assert.notEqual(translate(language, 'researchLegacyLibraryTitle'), 'researchLegacyLibraryTitle')
  }
  const values = new Map([['research_mode', 'component'], ['research_goal', 'Goal']])
  const read = readResearchForm({ get: key => values.get(key) ?? null })
  assert.equal(read.mode, 'guided')
  assert.equal(read.component, undefined)
  assert.equal(researchMode({ research: { mode: 'component' } }), 'guided')
  assert.deepEqual(Object.keys(strings).filter(key => /^component|^researchComponent/.test(key)), [])
})
