import { translate } from './i18n.js'

const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]))
// The removed component mode reads as guided, the same way the server opens stored projects that used it.
export const normalizeResearchMode = (mode, fallback = 'expert') => mode === 'component' ? 'guided' : ['guided', 'expert'].includes(mode) ? mode : fallback
export const researchMode = project => normalizeResearchMode(project?.research?.mode)
export const assistedResearch = project => researchMode(project) === 'guided'
export const researchModeLabel = mode => ({ guided: 'researchGuided', expert: 'researchExpert' })[normalizeResearchMode(mode)]
export const briefKeys = ['goal', 'data_location', 'endpoint', 'target_column', 'measurement_context', 'validation_goal', 'task_type']
export function readResearchForm(values) {
  const mode = normalizeResearchMode(values.get('research_mode'))
  return { mode, brief: Object.fromEntries(briefKeys.map(key => [key, String(values.get(`research_${key}`) ?? '').trim()])) }
}
export function suggestedMetrics(task, language = 'en') {
  const t = key => translate(language, key)
  if (task === 'regression') return [{ name: 'RMSE', direction: 'minimize', unit: '', description: t('suggestedRmseDefinition') }, { name: 'MAE', direction: 'minimize', unit: '', description: t('suggestedMaeDefinition') }]
  if (task === 'classification') return [{ name: 'ROC-AUC', direction: 'maximize', unit: '', description: t('suggestedRocDefinition') }, { name: 'PR-AUC', direction: 'maximize', unit: '', description: t('suggestedPrDefinition') }]
  return []
}
export function guidedReady(project) {
  const brief = project?.research?.brief ?? {}
  return Boolean(brief.goal?.trim() && brief.data_location?.trim() && brief.endpoint?.trim() && brief.target_column?.trim() && brief.measurement_context?.trim() && brief.validation_goal?.trim() && ['regression', 'classification'].includes(brief.task_type) && project?.metrics?.length)
}
export const researchReady = project => guidedReady(project)
export function buildGuidedPrompt(project, language = 'en', { clarifyOnly = false } = {}) {
  const t = (key, ...values) => translate(language, key, ...values)
  const brief = project?.research?.brief ?? {}
  const rows = [['researchGoal', brief.goal], ['researchData', brief.data_location], ['researchEndpoint', brief.endpoint], ['researchTargetColumn', brief.target_column], ['researchMeasurement', brief.measurement_context], ['researchUse', brief.validation_goal]]
  const task = brief.task_type === 'regression' ? t('researchContinuous') : brief.task_type === 'classification' ? t('researchBinary') : t('researchUnknown')
  const metrics = (project?.metrics ?? []).map(metric => `${metric.name}${metric.unit ? ` (${metric.unit})` : ''} (${t(metric.direction === 'maximize' ? 'guidedMetricHigher' : 'guidedMetricLower')})`).join(', ')
  return [
    t(clarifyOnly ? 'guidedPromptClarify' : 'guidedPromptStart'),
    [`${t('projectName')}: ${project?.name ?? t('researchNotSpecified')}`, ...rows.filter(([, value]) => value?.trim()).map(([label, value]) => `- ${t(label)}: ${value}`), `- ${t('researchReadoutType')}: ${task}`, `- ${t('projectMetrics')}: ${metrics || t('researchNotSpecified')}`].join('\n'),
    t(clarifyOnly ? 'guidedPromptUnknowns' : 'guidedPromptValidation'),
  ].join('\n\n')
}

export const buildResearchPrompt = (project, language = 'en', options = {}) => buildGuidedPrompt(project, language, options)

export function preferenceMarkup(preferences = {}, language = 'en') {
  const t = key => translate(language, key)
  const mode = normalizeResearchMode(preferences.default_mode, 'guided')
  const experience = preferences.experience ?? (mode === 'expert' ? 'experienced' : 'new')
  return `<form data-form="research-preferences"><div class="form-error" role="alert" tabindex="-1"></div><p class="research-intro">${escape(t('researchExperienceIntro'))}</p><fieldset class="research-experience"><legend>${escape(t('researchExperienceQuestion'))}</legend><div class="research-mode-cards">${[['new', 'researchExperienceNew', 'researchGuidedDescription'], ['experienced', 'researchExperienceExperienced', 'researchExpertDescription']].map(([value, title, body]) => `<label class="research-mode-card"><input type="radio" name="experience" value="${value}" ${experience === value ? 'checked' : ''}><span><strong>${escape(t(title))}</strong><small>${escape(t(body))}</small></span></label>`).join('')}</div></fieldset><div class="field"><label for="preference-mode">${escape(t('researchModeDefault'))}</label><select id="preference-mode" name="default_mode">${modeOptions(mode, t)}</select><small>${escape(t('researchModeEditable'))}</small></div><p class="section-note">${escape(t('researchNoAutomaticRun'))}</p><div class="dialog-footer"><button type="button" class="button quiet" data-action="close-dialog">${escape(t('researchChooseLater'))}</button><button type="submit" class="button primary">${escape(t('save'))}</button></div></form>`
}

const modeOptions = (mode, t) => ['guided', 'expert'].map(value => `<option value="${value}" ${mode === value ? 'selected' : ''}>${escape(t(researchModeLabel(value)))}</option>`).join('')

export function researchFormMarkup(research = {}, language = 'en') {
  const t = key => translate(language, key)
  const mode = normalizeResearchMode(research.mode)
  const brief = research.brief ?? {}
  const archived = typeof research.legacy_component?.library_text === 'string' && research.legacy_component.library_text.trim() ? `<details class="advanced-fields legacy-component"><summary>${escape(t('researchLegacyLibraryTitle'))}</summary><p class="section-note">${escape(t('researchLegacyLibraryHint'))}</p><p class="prose">${escape(research.legacy_component.library_text)}</p></details>` : ''
  const field = (key, label, hint) => `<div class="field full"><label for="research-${key}">${escape(t(label))}</label><textarea id="research-${key}" name="research_${key}" rows="2" maxlength="4000">${escape(brief[key] ?? '')}</textarea><small>${escape(t(hint))}</small></div>`
  return `<div class="field"><label for="research-mode">${escape(t('researchMode'))}</label><select id="research-mode" name="research_mode">${modeOptions(mode, t)}</select></div><div data-research-brief ${mode === 'expert' ? 'hidden' : ''}><p class="section-note">${escape(t('researchBriefIntro'))}</p>${field('goal', 'researchGoal', 'researchGoalHint')}${field('data_location', 'researchData', 'researchDataHint')}${field('endpoint', 'researchEndpoint', 'researchEndpointHint')}${field('target_column', 'researchTargetColumn', 'researchTargetColumnHint')}${field('measurement_context', 'researchMeasurement', 'researchMeasurementHint')}${field('validation_goal', 'researchUse', 'researchUseHint')}<div class="field"><label for="research-task">${escape(t('researchReadoutType'))}</label><select id="research-task" name="research_task_type"><option value="" ${!brief.task_type ? 'selected' : ''}>${escape(t('researchUnknown'))}</option><option value="regression" ${brief.task_type === 'regression' ? 'selected' : ''}>${escape(t('researchContinuous'))}</option><option value="classification" ${brief.task_type === 'classification' ? 'selected' : ''}>${escape(t('researchBinary'))}</option></select><small>${escape(t('researchTaskHint'))}</small></div></div>${archived}`
}

export function guidedLoopMarkup(project, language = 'en', loopFields) {
  const t = key => translate(language, key)
  const brief = project?.research?.brief ?? {}
  const ready = guidedReady(project)
  const task = brief.task_type === 'regression' ? t('researchContinuous') : brief.task_type === 'classification' ? t('researchBinary') : t('researchUnknown')
  const metrics = (project?.metrics ?? []).map(metric => `${metric.name}${metric.unit ? ` (${metric.unit})` : ''}`).join(', ')
  const rows = [['researchGoal', brief.goal], ['researchData', brief.data_location], ['researchEndpoint', brief.endpoint], ['researchTargetColumn', brief.target_column], ['researchMeasurement', brief.measurement_context], ['researchUse', brief.validation_goal], ['researchReadoutType', task], ['projectMetrics', metrics]]
  return `<div data-loop-dialog data-guided-loop><p class="research-intro">${escape(t('guidedStartIntro'))}</p><dl class="research-brief-summary">${rows.map(([label, value]) => `<div><dt>${escape(t(label))}</dt><dd>${escape(value || t('researchNotSpecified'))}</dd></div>`).join('')}</dl><p class="section-note">${escape(t('guidedValidationPolicy'))}</p>${ready ? loopFields : `<p class="section-note">${escape(t('guidedClarifyFirst'))}</p>`}<div class="dialog-footer"><button type="button" class="button quiet" data-action="close-dialog">${escape(t('cancel'))}</button><button type="button" class="button quiet" data-action="project-settings">${escape(t('researchEditBrief'))}</button><button type="button" class="button primary" data-action="${ready ? 'loop-dialog-start' : 'guided-clarify'}">${escape(t(ready ? 'guidedConfirmStart' : 'guidedClarifyAction'))}</button></div></div>`
}
