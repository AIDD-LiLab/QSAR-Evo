const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]))
const words = {
  title: ['模型表现', 'Model performance'],
  subtitle: ['连接每轮实验与研究记录，观察模型表现如何变化。', 'Follow model results across experiments and their research records.'],
  add: ['记录模型表现', 'Record model result'],
  addShort: ['记录', 'Record'],
  empty: ['从第一个评估结果开始', 'Start with an evaluated result'],
  emptyHint: ['将实际测得的指标关联到一条研究记录。同一端点、评估方案与指标的结果会组成一条曲线。', 'Link a measured metric to a research record. Results with the same endpoint, evaluation protocol and metric form a curve.'],
  needsNode: ['先添加一条研究记录，再关联评估结果。', 'Add a research record first, then link an evaluated result.'],
  comparison: ['比较条件', 'Comparison conditions'],
  metrics: ['指标', 'Metric'],
  selectMetrics: ['选择一个指标查看结果。', 'Choose a metric to view results.'],
  configuredEmpty: ['该指标尚无评估记录。记录结果后将在这里显示。', 'No evaluated results for this metric yet. Recorded results will appear here.'],
  legacyMetric: ['历史指标', 'Historical metric'],
  legacyConditions: ['历史方向、单位或计算定义；保留记录时的比较条件。', 'Historical direction, unit or calculation definition; original comparison conditions are preserved.'],
  metricDefinition: ['方向与单位由项目指标定义。', 'Direction and unit follow the project metric definition.'],
  endpoint: ['预测端点', 'Prediction endpoint'],
  evaluation: ['评估方案', 'Evaluation protocol'],
  evaluationHint: ['注明数据版本、划分/测试集和汇总方式；只有相同方案的结果才能直接比较。', 'Include the data version, split/test set and aggregation method. Only matching protocols are compared.'],
  metric: ['指标', 'Metric'],
  unit: ['单位（可选）', 'Unit (optional)'],
  direction: ['优化方向', 'Direction'],
  minimize: ['越低越好', 'Lower is better'],
  maximize: ['越高越好', 'Higher is better'],
  observed: ['各轮结果', 'Each experiment'],
  best: ['迄今最佳', 'Best so far'],
  latest: ['最新结果', 'Latest result'],
  experiments: ['有效结果', 'Active results'],
  iteration: ['实验记录顺序', 'Experiment order'],
  one: ['已有 1 个结果；记录下一次实验后即可观察变化。', 'One result recorded. Add another experiment to see the change.'],
  details: ['查看数值与研究节点', 'Values and research nodes'],
  model: ['模型 / 实验名称', 'Model / experiment name'],
  value: ['实测数值', 'Measured value'],
  node: ['关联研究记录', 'Research record'],
  provenance: ['记录来源', 'Recorded by'],
  manual: ['手动录入', 'Manual entry'],
  linked: ['事件关联', 'Event linked'],
  provisional: ['评估尚未完成或未通过', 'Evaluation incomplete or unsuccessful'],
  sourceNote: ['来源关联用于追溯，不代表结果已通过独立验证。', 'Source links provide provenance; they do not independently validate a result.'],
  immutable: ['保存后保留原始数值和节点版本。录入有误时，撤回该点并重新记录。', 'The value and node version are preserved after saving. Retract an incorrect point and record a replacement.'],
  retract: ['撤回结果', 'Retract result'],
  retracted: ['已撤回', 'Retracted'],
  reason: ['撤回原因', 'Reason for retraction'],
  retractHint: ['该结果将退出曲线，原始记录和撤回原因仍会保留。', 'This result will leave the curve. Its original record and retraction reason remain available.'],
  unavailable: ['关联来源不可用', 'Linked source unavailable'],
  excluded: ['撤回、来源失效或评估未完成的结果不计入曲线。', 'Retracted results or results with an invalid source are excluded from the curve, as are incomplete evaluations.'],
  noActive: ['该组暂时没有有效的性能点。', 'No active points in this comparison yet.'],
  cancel: ['取消', 'Cancel'], save: ['保存结果', 'Save result'],
  historical: ['当时的研究记录', 'Research record at that time'],
  current: ['查看当前版本', 'View current version'],
  loadError: ['模型表现加载失败', 'Could not load model results'],
}
export const performanceText = (language, key) => words[key]?.[language === 'en' ? 1 : 0] ?? key
export const performanceGroupKey = point => JSON.stringify([point.endpoint, point.evaluation, point.metric, point.direction, point.unit ?? '', point.metric_definition?.description ?? ''])
const usable = point => Number.isFinite(point.value) && Number.isInteger(point.iteration) && point.iteration > 0 && ['minimize', 'maximize'].includes(point.direction)
export function performanceGroups(points) {
  const groups = new Map()
  for (const point of points.filter(usable)) {
    const key = performanceGroupKey(point)
    if (!groups.has(key)) groups.set(key, { key, ...point, points: [] })
    groups.get(key).points.push(point)
  }
  for (const group of groups.values()) group.points.sort((a, b) => a.iteration - b.iteration)
  return [...groups.values()]
}
export function performanceSeries(points) {
  const active = points.filter(point => usable(point) && !point.retracted && point.source?.valid !== false && point.performance_eligible !== false).sort((a, b) => a.iteration - b.iteration)
  let best
  return active.map(point => {
    best = best === undefined ? point.value : point.direction === 'minimize' ? Math.min(best, point.value) : Math.max(best, point.value)
    return { ...point, best }
  })
}
const format = value => Number(value).toLocaleString('en-US', { maximumSignificantDigits: 6, notation: Math.abs(value) >= 1e6 || (value !== 0 && Math.abs(value) < 1e-4) ? 'scientific' : 'standard' })
const attr = (name, value) => `${name}="${escape(value)}"`
const action = (text, name, extra = '', quiet = false) => `<button type="button" class="button ${quiet ? 'quiet small' : ''}" data-action="${name}" ${extra}>${escape(text)}</button>`
const metricDefinitions = metrics => (Array.isArray(metrics) ? metrics : []).filter(metric => typeof metric?.name === 'string' && metric.name.length && ['minimize', 'maximize'].includes(metric.direction)).filter((metric, index, all) => all.findIndex(item => item.name === metric.name) === index)

function chart(series, group, language) {
  const t = key => performanceText(language, key)
  // Normalize first so even valid, very large finite values cannot overflow SVG coordinates.
  const scale = Math.max(...series.map(p => Math.abs(p.value))) || 1
  const normalized = series.map(p => p.value / scale)
  const low = Math.min(...normalized), high = Math.max(...normalized)
  const pad = (high - low || Math.max(Math.abs(low) * 0.15, 0.1)) * 0.15
  const lower = low - pad, upper = high + pad
  const start = series[0].iteration, end = series.at(-1).iteration
  const x = value => end === start ? 256 : 106 + (value - start) / (end - start) * 300
  const y = value => 28 + (1 - (value / scale - lower) / (upper - lower)) * 138
  const coords = key => series.map(p => `${x(p.iteration).toFixed(2)},${y(p[key]).toFixed(2)}`).join(' ')
  const ticks = Array.from({ length: 5 }, (_, i) => high === low ? low : low + (high - low) * i / 4)
    .filter((v, i, list) => list.indexOf(v) === i)
  const offset = high !== low && high - low < Math.abs(low) * 0.001
  const tickLabel = v => format((offset ? v - low : v) * scale)
  const indices = [...new Set([0, Math.floor((series.length - 1) / 2), series.length - 1])]
  return `<svg class="performance-chart" viewBox="0 0 420 220" role="group" aria-label="${escape(`${group.metric}: ${t('iteration')}, ${t(group.direction)}`)}">
    ${offset ? `<text x="106" y="15" class="performance-axis">${escape(`${group.metric} = ${Math.min(...series.map(p => p.value))} + Δ`)}</text>` : ''}
    ${ticks.map(v => `<line x1="106" x2="406" y1="${y(v * scale)}" y2="${y(v * scale)}" class="performance-grid"/><text x="97" y="${y(v * scale) + 4}" text-anchor="end" class="performance-axis">${escape(tickLabel(v))}</text>`).join('')}
    ${indices.map(i => `<text x="${x(series[i].iteration)}" y="185" text-anchor="middle" class="performance-axis">${series[i].iteration}</text>`).join('')}
    <text x="256" y="212" text-anchor="middle" class="performance-axis">${escape(t('iteration'))}</text>
    <polyline points="${coords('best')}" class="performance-best-line"/>
    <polyline points="${coords('value')}" class="performance-result-line"/>
    ${series.map(p => { const description = `${p.iteration}. ${p.label} · ${p.metric} ${p.value}${p.unit ? ` ${p.unit}` : ''} · ${p.source?.node_snapshot?.title || p.node_id} v${p.node_revision}`; return `<g class="performance-point" role="button" tabindex="0" data-action="performance-node" data-id="${escape(p.id)}" aria-label="${escape(description)}"><title>${escape(description)}</title><circle cx="${x(p.iteration)}" cy="${y(p.value)}" r="15" class="performance-hit"/><circle cx="${x(p.iteration)}" cy="${y(p.value)}" r="5" class="performance-dot"/></g>` }).join('')}
  </svg>`
}

export function renderPerformancePanel({ points = [], metrics = [], selected, selectedGroup, language = 'zh', hasNodes = false, error = '', detailsOpen = false } = {}) {
  const t = key => performanceText(language, key)
  const heading = `<div class="performance-heading"><h2>${t('title')}</h2>${hasNodes ? action(t('addShort'), 'performance-new', attr('aria-label', t('add')), true) : ''}</div>`
  if (error) return `<section class="panel performance-panel">${heading}<p class="section-note" role="alert">${t('loadError')}: ${escape(error)}</p></section>`
  const groups = performanceGroups(points)
  const definitions = metricDefinitions(metrics)
  const names = [...new Set([...definitions.map(metric => metric.name), ...groups.map(group => group.metric)])]
  if (!names.length) return `<section class="panel performance-panel">${heading}<div class="performance-empty"><h3>${t('empty')}</h3><p>${t(hasNodes ? 'emptyHint' : 'needsNode')}</p></div></section>`
  // Migrate a previous multi-selection to its first metric. Explicitly empty
  // selections remain empty; project changes reset selection in the parent.
  const requested = Array.isArray(selected) ? selected[0] ?? '' : selected
  const legacyGroup = typeof requested === 'string' && !names.includes(requested) ? groups.find(group => group.key === requested) : undefined
  const requestedName = legacyGroup?.metric ?? requested
  const chosen = requestedName === '' ? '' : names.includes(requestedName) ? requestedName : names[0]
  const matching = groups.filter(group => group.metric === chosen)
  const definition = definitions.find(metric => metric.name === chosen)
  const group = matching.find(item => item.key === selectedGroup) ?? matching.find(item => item.key === legacyGroup?.key) ?? matching[0]
  const isHistorical = (item, current) => Boolean(current && (current.direction !== item.direction || (current.unit ?? '') !== (item.unit ?? '') || (current.description ?? '') !== (item.metric_definition?.description ?? '')))
  const plain = value => String(value ?? '').replace(/\*\*|__|`/g, '')
  const conditionLabel = item => `${plain(item.endpoint)} · ${plain(item.evaluation)} · ${t(item.direction)}${item.unit ? ` · ${item.unit}` : ''}${item.metric_definition?.description ? ` · ${item.metric_definition.description}` : ''}${isHistorical(item, definition) ? ` · ${t('legacyMetric')}` : ''}`
  const controls = `<div class="performance-controls"><label class="performance-metric-picker"><span>${t('metrics')}</span><select name="performance_metric_view" data-performance-metric-view>${chosen === '' ? `<option value="" selected>${t('selectMetrics')}</option>` : ''}${names.map(name => {
    const definition = definitions.find(metric => metric.name === name)
    return `<option value="${escape(name)}" ${name === chosen ? 'selected' : ''}>${escape(name)}${!definition && definitions.length ? ` · ${t('legacyMetric')}` : ''}</option>`
  }).join('')}</select></label>${matching.length > 1 ? `<label class="performance-group-picker"><span>${t('comparison')}</span><select name="performance_group" data-performance-group-view>${matching.map(item => `<option value="${escape(item.key)}" ${item.key === group.key ? 'selected' : ''}>${escape(conditionLabel(item))}</option>`).join('')}</select></label>` : ''}</div>`
  const nodeButton = p => (p.source?.valid === false ? `<span class="muted">${t('unavailable')}</span>` : action(`${p.source?.node_snapshot?.title || p.node_id} · v${p.node_revision}`, 'performance-node', attr('data-id', p.id), true)) + (p.performance_eligible === false ? `<p class="small-text muted">${t('provisional')}</p>` : '')
  const renderGroup = (group, definition) => {
    const series = performanceSeries(group.points)
    const recordedDescription = group.metric_definition?.description ?? ''
    const historical = isHistorical(group, definition)
    return `<article class="performance-comparison" data-performance-group="${escape(group.key)}"><div class="performance-comparison-heading"><p class="performance-protocol" title="${escape(conditionLabel(group))}">${escape(plain(group.endpoint))} <span>· ${escape(plain(group.evaluation))}</span></p><span class="performance-direction">${t(group.direction)}${group.unit ? ` · ${escape(group.unit)}` : ''}</span></div>
    ${series.length ? `<div class="performance-stats"><div><span>${t('best')}</span><strong>${escape(format(series.at(-1).best))}</strong></div><div><span>${t('latest')}</span><strong>${escape(format(series.at(-1).value))}</strong></div><div><span>${t('experiments')}</span><strong>${series.length}</strong></div></div><div class="performance-legend"><span class="observed">${t('observed')}</span><span class="best">${t('best')}</span></div>${chart(series, group, language)}` : `<p class="section-note">${t('noActive')}</p>`}
    <details class="performance-details" ${detailsOpen ? 'open' : ''}><summary>${t('details')} <span>${group.points.length}</span></summary><p class="small-text performance-definition">${escape(group.endpoint)} · ${escape(group.evaluation)}</p>${recordedDescription ? `<p class="small-text muted performance-definition">${escape(recordedDescription)}</p>` : ''}${historical ? `<p class="small-text muted">${t('legacyConditions')}</p>` : ''}${series.length === 1 ? `<p class="small-text muted">${t('one')}</p>` : ''}${group.points.length !== series.length ? `<p class="small-text muted">${t('excluded')}</p>` : ''}<div class="performance-table-scroll"><table><thead><tr><th>#</th><th>${t('model')}</th><th>${escape(group.metric)}</th><th>${t('node')}</th><th>${t('provenance')}</th><th>${t('retract')}</th></tr></thead><tbody>${group.points.map(p => `<tr class="${p.retracted ? 'is-retracted' : ''}"><td>${p.iteration}</td><td>${escape(p.label)}</td><td>${escape(p.value)} ${escape(p.unit)}</td><td>${nodeButton(p)}</td><td>${escape(t(p.provenance?.source === 'desktop-user' || !p.source?.source_event_ids?.length ? 'manual' : 'linked'))}</td><td>${p.retracted ? `<span>${t('retracted')}</span><p class="small-text">${escape(p.retraction?.reason || p.retraction_reason || '')}</p>` : action(t('retract'), 'performance-retract', attr('data-id', p.id), true)}</td></tr>`).join('')}</tbody></table></div><p class="small-text muted">${t('sourceNote')}</p></details>
    </article>`
  }
  const comparison = !chosen ? `<p class="section-note">${t('selectMetrics')}</p>` : group ? renderGroup(group, definition) : `<article class="performance-comparison performance-unrecorded">${definition ? `<p class="performance-direction">${t(definition.direction)}${definition.unit ? ` · ${escape(definition.unit)}` : ''}</p>` : ''}${definition?.description ? `<p class="small-text muted performance-definition">${escape(definition.description)}</p>` : ''}<p class="section-note">${t('configuredEmpty')}</p></article>`
  return `<section class="panel performance-panel">${heading}${controls}<div class="performance-comparisons">${comparison}</div></section>`
}

export function performanceFormMarkup({ nodes = [], node, group = {}, metrics = [], language = 'zh' } = {}) {
  const t = key => performanceText(language, key)
  const field = (key, value = '', extra = '') => `<div class="field"><label for="performance-${key}">${t(key)}</label><input id="performance-${key}" name="${key}" ${attr('value', value)} ${extra}></div>`
  const list = node ? [node] : nodes
  const definitions = metricDefinitions(metrics)
  const metric = definitions.find(item => item.name === group.metric) ?? definitions[0]
  const metricField = metric ? `<div class="field"><label for="performance-metric">${t('metric')}</label><select id="performance-metric" name="metric" data-performance-metric-select required>${definitions.map(item => `<option value="${escape(item.name)}" data-direction="${escape(item.direction)}" data-unit="${escape(item.unit ?? '')}" ${item.name === metric.name ? 'selected' : ''}>${escape(item.name)}</option>`).join('')}</select></div>` : field('metric', group.metric || '', 'required maxlength="80"')
  const directionField = metric ? `<div class="field"><label for="performance-direction-display">${t('direction')}</label><input name="direction" type="hidden" value="${escape(metric.direction)}"><input id="performance-direction-display" data-performance-direction-label readonly value="${escape(t(metric.direction))}"></div>` : `<div class="field"><label for="performance-direction">${t('direction')}</label><select id="performance-direction" name="direction" required><option value="">—</option>${['minimize', 'maximize'].map(d => `<option value="${d}" ${group.direction === d ? 'selected' : ''}>${t(d)}</option>`).join('')}</select></div>`
  return `<form data-form="performance"><div class="form-error" role="alert" tabindex="-1"></div>
    <div class="field"><label for="performance-node">${t('node')}</label><select id="performance-node" name="node_ref" required>${list.map(n => `<option value="${escape(JSON.stringify([n.id, n.revision]))}">${escape(n.title)} · v${n.revision}</option>`).join('')}</select></div>
    ${field('model', '', 'required maxlength="240"')}
    <div class="form-grid">${field('endpoint', group.endpoint || '', 'required maxlength="240"')}${metricField}</div>
    ${field('evaluation', group.evaluation || '', 'required maxlength="600" aria-describedby="performance-evaluation-hint"')}<p id="performance-evaluation-hint" class="small-text muted">${t('evaluationHint')}</p>
    <div class="form-grid">${field('value', '', 'required type="number" step="any"')}${directionField}${field('unit', metric ? metric.unit ?? '' : group.unit || '', `maxlength="80"${metric ? ' readonly' : ''}`)}</div>
    ${metric ? `<p class="small-text muted">${t('metricDefinition')}</p><p class="small-text muted" data-performance-metric-description>${escape(metric.description ?? '')}</p>` : ''}
    <p class="section-note">${t('immutable')}</p><div class="dialog-footer">${action(t('cancel'), 'close-dialog', '', true)}<button class="button primary" type="submit">${t('save')}</button></div></form>`
}
export function updatePerformanceMetricFields(form, metrics, language = 'zh') {
  if (!form?.elements || !form.querySelector('[data-performance-metric-select]')) return false
  const input = name => form.elements.namedItem(name)
  const metric = metricDefinitions(metrics).find(item => item.name === input('metric')?.value)
  if (!metric) return false
  if (input('direction')) input('direction').value = metric.direction
  if (input('unit')) input('unit').value = metric.unit ?? ''
  const direction = form.querySelector('[data-performance-direction-label]')
  if (direction) direction.value = performanceText(language, metric.direction)
  const description = form.querySelector('[data-performance-metric-description]')
  if (description) description.textContent = metric.description ?? ''
  return true
}
export function performanceRetractionForm(point, language) {
  const t = key => performanceText(language, key)
  return `<form data-form="performance-retract" data-id="${escape(point.id)}"><div class="form-error" role="alert" tabindex="-1"></div><p>${escape(point.label)} · ${escape(point.metric)} ${escape(point.value)}</p><p class="section-note">${t('retractHint')}</p><div class="field"><label for="performance-reason">${t('reason')}</label><textarea id="performance-reason" name="reason" required maxlength="2000"></textarea></div><div class="dialog-footer">${action(t('cancel'), 'close-dialog', '', true)}<button class="button primary" type="submit">${t('retract')}</button></div></form>`
}
