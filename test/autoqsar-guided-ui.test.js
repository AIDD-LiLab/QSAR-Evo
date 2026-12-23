import assert from 'node:assert/strict'
import test from 'node:test'
import { buildGuidedPrompt, guidedReady, guidedLoopMarkup, preferenceMarkup, readResearchForm, suggestedMetrics } from '../src/autoqsar/ui/research-mode.js'
import { agentsText, loopFieldsMarkup, loopButtonState, loopDialogMarkup } from '../src/autoqsar/ui/agents.js'
import { translate } from '../src/autoqsar/ui/i18n.js'

const project = {
  name: 'Aqueous assay', metrics: suggestedMetrics('regression'),
  research: { mode: 'guided', brief: { goal: 'Prioritize soluble compounds', data_location: 'C:/Study/measurements.csv', endpoint: 'Aqueous solubility', target_column: 'logS', measurement_context: 'log mol/L; common assay protocol', validation_goal: 'New chemical scaffolds', task_type: 'regression' } },
}

test('the visible guided request is localized study language with confirmed data, metrics and validation boundaries', () => {
  for (const language of ['zh', 'en']) {
    const prompt = buildGuidedPrompt(project, language)
    assert.ok(prompt.startsWith(translate(language, 'guidedPromptStart')))
    for (const [key, value] of Object.entries(project.research.brief)) if (key !== 'task_type') assert.ok(prompt.includes(value), value)
    assert.ok(prompt.includes(translate(language, 'researchContinuous')))
    assert.ok(prompt.includes(translate(language, 'guidedPromptValidation')))
    assert.ok(prompt.includes(`RMSE (${translate(language, 'guidedMetricLower')})`))
    assert.ok(prompt.includes(`MAE (${translate(language, 'guidedMetricLower')})`))
    assert.doesNotMatch(prompt, /research_brief|confirmed_metrics|ORCHESTRATOR|IDEA|EXECUTE|EVALUATE|JSON/)
    assert.ok(prompt.length < 1500, 'A short brief should not expand into a full technical instruction page')
  }
})

test('unknown readouts preserve unknowns and offer clarification without an automatic training action', () => {
  const pending = { ...project, metrics: [], research: { mode: 'guided', brief: { goal: 'Understand an assay', task_type: '' } } }
  assert.equal(guidedReady(pending), false)
  assert.deepEqual(suggestedMetrics(''), [])
  assert.deepEqual(suggestedMetrics('multiclass'), [])
  for (const language of ['zh', 'en']) {
    const prompt = buildGuidedPrompt(pending, language, { clarifyOnly: true })
    assert.ok(prompt.startsWith(translate(language, 'guidedPromptClarify')))
    assert.ok(prompt.includes(translate(language, 'guidedPromptUnknowns')))
    assert.ok(prompt.includes(translate(language, 'researchNotSpecified')))
    assert.doesNotMatch(prompt, /RMSE|MAE|ROC-AUC/)
  }
  const html = guidedLoopMarkup(pending, 'en', '<div>limits</div>')
  assert.match(html, /data-action="guided-clarify"/)
  assert.doesNotMatch(html, /data-action="loop-dialog-start"/)
  assert.doesNotMatch(html, /<div>limits<\/div>/)
})

test('guided confirmation shows the full scientific scope, bounded controls and an explicit start action', () => {
  assert.equal(guidedReady(project), true)
  const fields = loopFieldsMarkup({ max_rounds: 3, patience: 2, max_minutes: 30, max_dispatches: 30 }, ['RMSE', 'MAE'], key => agentsText('en', key))
  const html = guidedLoopMarkup({ ...project, research: { ...project.research, brief: { ...project.research.brief, goal: '<img onerror=1>' } } }, 'en', fields)
  assert.match(html, /&lt;img onerror=1&gt;/)
  assert.match(html, /Confirm and start research/)
  assert.match(html, /name="max_minutes"/)
  assert.match(html, /name="max_dispatches"/)
  assert.match(html, /name="max_rounds"/)
  assert.doesNotMatch(html, /<textarea[^>]*name="goal"/)
  assert.doesNotMatch(html, /<img onerror/)
})

test('experience selection remains a preference, not an instruction to start paid research', () => {
  const html = preferenceMarkup({ experience: 'new', default_mode: 'guided' }, 'en')
  assert.match(html, /name="experience" value="new" checked/)
  assert.match(html, /name="default_mode"/)
  assert.match(html, /does not call a model or start computation/)
  assert.match(html, /data-action="close-dialog"/)
  assert.doesNotMatch(html, /loop-dialog-start|guided-clarify|sendToChat/)
})

test('form serialization preserves the scientific brief in either mode and does not alter metrics', () => {
  const fields = new Map([['research_mode', 'expert'], ...Object.entries(project.research.brief).map(([key, value]) => [`research_${key}`, value])])
  assert.deepEqual(readResearchForm(fields), { mode: 'expert', brief: project.research.brief })
  assert.deepEqual(suggestedMetrics('regression').map(item => item.name), ['RMSE', 'MAE'])
  assert.deepEqual(suggestedMetrics('classification').map(item => item.name), ['ROC-AUC', 'PR-AUC'])
})

test('guided research starts through scope confirmation rather than a raw enable action', () => {
  const html = guidedLoopMarkup(project, 'en', loopFieldsMarkup({ max_rounds: 3, patience: 2 }, ['RMSE', 'MAE'], key => agentsText('en', key)))
  assert.match(html, /Confirm and start research/)
  assert.match(html, /data-action="loop-dialog-start"/)
  assert.match(html, /data-action="close-dialog"/)
  assert.doesNotMatch(html, /data-action="loop-toggle"/)
})

test('a prepared run is labelled pending until its exact research request reaches the owning conversation', () => {
  const status = { enabled: true, awaiting_start: true, should_continue: false, stop_reason: null, rounds_completed: 0, max_rounds: 3 }
  assert.deepEqual(loopButtonState(status, 'en', true), { state: 'pending', label: 'Waiting for the research request' })
  const html = loopDialogMarkup({ guided: true, language: 'en', settings: { enabled: true }, status, metrics: ['RMSE'] })
  assert.match(html, /Waiting for the research request/)
  assert.doesNotMatch(html, /On: 0 of at most/)
  const restarted = { ...status, stop_reason: 'app_restarted' }
  assert.equal(loopButtonState(restarted, 'en', true).state, 'stopped')
  const restored = loopDialogMarkup({ guided: true, language: 'en', settings: { enabled: true }, status: restarted, metrics: ['RMSE'] })
  assert.match(restored, /the app restarted; confirm the study scope before continuing/)
  assert.doesNotMatch(restored, /Waiting for the research request/)
})
