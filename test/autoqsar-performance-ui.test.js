import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  performanceFormMarkup,
  performanceGroupKey,
  performanceGroups,
  performanceRetractionForm,
  performanceSeries,
  performanceText,
  renderPerformancePanel,
  updatePerformanceMetricFields,
} from '../src/autoqsar/ui/performance.js'

// These are synthetic UI fixtures, not measurements or research claims.
const point = (iteration, value, extra = {}) => ({
  id: `point-${iteration}`, iteration, value,
  label: `Synthetic model ${iteration}`, endpoint: 'Solubility',
  evaluation: 'Fixture v1 / fixed test set / mean', metric: 'RMSE', direction: 'minimize', unit: '',
  node_id: `node-${iteration}`, node_revision: 2,
  provenance: { source: 'dsh-runtime' },
  source: { valid: true, source_event_ids: [`event-${iteration}`], node_snapshot: { title: `Evaluation ${iteration}` } },
  ...extra,
})
const polyline = (html, className) => {
  const match = html.match(new RegExp(`<polyline points="([^"]+)" class="${className}"`))
  assert.ok(match, `Missing ${className}`)
  return match[1].split(' ').map(pair => pair.split(',').map(Number))
}
const tableRow = (html, label) => [...html.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/g)].map(match => match[0]).find(row => row.includes(`<td>${label}</td>`))
const svgMarkup = html => {
  const svg = html.match(/<svg\b[\s\S]*?<\/svg>/)?.[0]
  assert.ok(svg, 'An active measured result must produce a chart')
  return svg
}
const yAxisLabels = html => [...svgMarkup(html).matchAll(/<text x="97"[^>]*>([^<]*)<\/text>/g)].map(match => match[1])
function finiteGeometry(html) {
  const svg = svgMarkup(html)
  assert.doesNotMatch(svg, /NaN|Infinity|undefined/)
  for (const match of svg.matchAll(/\b(x|x1|x2|cx|y|y1|y2|cy|r)="([^"]+)"/g)) {
    const value = Number(match[2])
    assert.ok(Number.isFinite(value), `${match[1]} must be finite: ${match[2]}`)
    assert.ok(value >= 0 && value <= (match[1].startsWith('y') || match[1] === 'cy' ? 220 : 420), `Geometry escaped the chart: ${match[0]}`)
  }
  for (const className of ['performance-best-line', 'performance-result-line']) {
    for (const [x, y] of polyline(html, className)) {
      assert.ok(Number.isFinite(x) && x >= 0 && x <= 420)
      assert.ok(Number.isFinite(y) && y >= 0 && y <= 220)
    }
  }
  return svg
}

test('performance comparison groups require the same endpoint, protocol, metric, direction and unit', () => {
  const first = point(3, 0.8)
  const changes = [{ endpoint: 'Permeability' }, { evaluation: 'Fixture v2 / scaffold split / median' }, { metric: 'MAE' }, { direction: 'maximize' }, { unit: 'log mol/L' }]
  const points = [first, point(1, 1.1, { label: 'Different model, same comparison', node_revision: 9 }), ...changes.map((change, i) => point(1, i, { ...change, id: `split-${i}` }))]
  const before = structuredClone(points)
  const groups = performanceGroups(points)
  assert.equal(groups.length, 6)
  assert.equal(new Set(groups.map(group => group.key)).size, 6)
  assert.deepEqual(groups.find(group => group.key === performanceGroupKey(first)).points.map(p => p.iteration), [1, 3])
  assert.equal(performanceGroupKey(first), performanceGroupKey({ ...first, unit: undefined }))
  assert.notEqual(performanceGroupKey(point(1, 1, { endpoint: 'a|b', evaluation: 'c' })), performanceGroupKey(point(1, 1, { endpoint: 'a', evaluation: 'b|c' })))
  assert.deepEqual(points, before, 'Sorting comparisons must not reorder or modify stored input')
  const selected = groups.find(group => group.metric === 'MAE')
  const rendered = renderPerformancePanel({ points, selected: selected.key, language: 'en' })
  assert.match(rendered, /<select name="performance_metric_view" data-performance-metric-view>/)
  assert.equal([...rendered.matchAll(/<option /g)].length, 2)
  assert.match(rendered, /aria-label="MAE: Experiment order, Lower is better"/)
  assert.equal(polyline(rendered, 'performance-result-line').length, 1)
})

for (const [direction, values, expectedBest] of [
  ['minimize', [9, 4, 7], [9, 4, 4]],
  ['maximize', [-0.4, -0.1, -0.6], [-0.4, -0.1, -0.1]],
]) {
  test(`${direction}: raw experimental values can worsen while best-so-far remains directional`, () => {
    const points = [point(3, values[2], { direction }), point(1, values[0], { direction }), point(2, values[1], { direction })]
    const before = structuredClone(points)
    const series = performanceSeries(points)
    assert.deepEqual(series.map(p => p.iteration), [1, 2, 3])
    assert.deepEqual(series.map(p => p.value), values)
    assert.deepEqual(series.map(p => p.best), expectedBest)
    assert.deepEqual(points, before)
    const html = renderPerformancePanel({ points, language: 'en' })
    const raw = polyline(html, 'performance-result-line'), best = polyline(html, 'performance-best-line')
    assert.deepEqual(raw.map(p => p[0]), best.map(p => p[0]))
    assert.equal(best[1][1], best[2][1], 'Best trace stays flat after a worse experiment')
    assert.notEqual(raw[1][1], raw[2][1], 'Raw trace must show the worse measured result')
    assert.equal(raw[2][1] > best[2][1], direction === 'maximize', 'Larger numerical values must be higher in the chart')
    assert.match(html, /Each experiment/)
    assert.match(html, /Best so far/)
    finiteGeometry(html)
  })
}

test('retracted and invalid-source points stay auditable but cannot improve curves, latest or active count', () => {
  const points = [point(1, 0.5), point(2, 0.1, { retracted: true, retraction: { reason: 'Wrong transcription' } }), point(3, 0.05, { source: { valid: false } }), point(4, 0.6)]
  assert.deepEqual(performanceSeries(points).map(({ iteration, value, best }) => ({ iteration, value, best })), [{ iteration: 1, value: 0.5, best: 0.5 }, { iteration: 4, value: 0.6, best: 0.5 }])
  const html = renderPerformancePanel({ points, language: 'en' })
  assert.equal(polyline(html, 'performance-result-line').length, 2)
  assert.match(html, /Active results<\/span><strong>2<\/strong>/)
  assert.match(html, /Latest result<\/span><strong>0\.6<\/strong>/)
  assert.match(html, /Best so far<\/span><strong>0\.5/)
  assert.match(tableRow(html, 'Synthetic model 2'), /is-retracted[\s\S]*Wrong transcription/)
  assert.doesNotMatch(tableRow(html, 'Synthetic model 2'), /data-action="performance-retract"/)
  assert.match(tableRow(html, 'Synthetic model 3'), /Linked source unavailable/)
  assert.doesNotMatch(tableRow(html, 'Synthetic model 3'), /data-action="performance-node"/)
  assert.match(html, /Retracted results or results with an invalid source are excluded/)
  const excludedOnly = renderPerformancePanel({ points: points.slice(1, 3), language: 'en' })
  assert.doesNotMatch(excludedOnly, /<svg|performance-stats/)
  assert.match(excludedOnly, /No active points/)
  assert.match(excludedOnly, /Wrong transcription/)
})

test('incomplete evaluator points remain visible in history but are excluded from performance summaries', () => {
  const points = [point(1, 0.8), point(2, 0.1, { performance_eligible: false, evaluation_status: 'failed' }), point(3, 0.2, { performance_eligible: false, evaluation_status: 'pending' })]
  assert.deepEqual(performanceSeries(points).map(p => p.value), [0.8])
  const html = renderPerformancePanel({ points, language: 'en' })
  assert.match(html, /Active results<\/span><strong>1<\/strong>/)
  assert.match(html, /Best so far<\/span><strong>0\.8/)
  assert.match(tableRow(html, 'Synthetic model 2'), /Evaluation incomplete or unsuccessful/)
  assert.match(tableRow(html, 'Synthetic model 3'), /Evaluation incomplete or unsuccessful/)
  assert.match(tableRow(html, 'Synthetic model 2'), /data-action="performance-node"/, 'The original research evidence remains accessible')
  assert.match(renderPerformancePanel({ points, language: 'zh' }), /评估尚未完成或未通过/)
})

test('zero, negative R2, a single point and finite numeric extremes produce finite, visible chart geometry', () => {
  const cases = [
    { name: 'single zero', values: [0] },
    { name: 'all zero', values: [0, 0, 0] },
    { name: 'negative R2', values: [-4, -1.5, -2], metric: 'R2', direction: 'maximize' },
    { name: 'single negative', values: [-0.8], metric: 'R2', direction: 'maximize' },
    { name: 'opposite finite extremes', values: [-Number.MAX_VALUE, 0, Number.MAX_VALUE] },
    { name: 'large finite magnitudes', values: [1e307, 7e307, 1.7e308] },
    { name: 'tiny finite magnitudes', values: [1e-300, 4e-300, 2e-300] },
  ]
  for (const fixture of cases) {
    const points = fixture.values.map((value, i) => point(i + 1, value, { metric: fixture.metric || 'RMSE', direction: fixture.direction || 'minimize' }))
    const html = renderPerformancePanel({ points, language: 'en' })
    const svg = finiteGeometry(html)
    assert.equal([...svg.matchAll(/class="performance-point"/g)].length, fixture.values.length, fixture.name)
    const ticks = yAxisLabels(html)
    assert.ok(ticks.length >= 1, fixture.name)
    assert.equal(new Set(ticks).size, ticks.length, `${fixture.name}: displayed tick labels must be distinguishable`)
    if (fixture.values.length === 1) {
      assert.match(html, /One result recorded/)
      assert.equal(polyline(html, 'performance-result-line')[0][0], 256)
    }
    if (fixture.name === 'negative R2') assert.match(html, /R2[\s\S]*-1\.5/)
  }
})

test('close results use an explicit baseline plus delta, with distinct labels and distinct points', () => {
  for (const values of [[0.912345678, 0.912345679, 0.912345680], [1e12, 1e12 + 0.25, 1e12 + 0.5], [-1000.000002, -1000.000001, -1000]]) {
    const html = renderPerformancePanel({ points: values.map((value, i) => point(i + 1, value)), language: 'en' })
    const svg = finiteGeometry(html)
    assert.match(svg, new RegExp(`RMSE = ${String(Math.min(...values)).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\+ Δ`))
    const labels = yAxisLabels(html)
    assert.equal(labels[0], '0', 'Delta labels are explicitly relative to the displayed baseline')
    assert.ok(labels.length > 1)
    assert.equal(new Set(labels).size, labels.length)
    assert.equal(new Set(polyline(html, 'performance-result-line').map(([, y]) => y)).size, values.length)
  }
})

test('empty or malformed input never invents example measurements or a curve', () => {
  const malformed = [point(1, NaN), point(2, Infinity), point(3, -Infinity), point(4, '0.4'), point(5, null), point(0, 0.5), point(-1, 0.5), point(1.5, 0.5), point(6, 0.5, { direction: 'higher' })]
  assert.deepEqual(performanceGroups(malformed), [])
  assert.deepEqual(performanceSeries(malformed), [])
  for (const language of ['zh', 'en']) for (const hasNodes of [false, true]) {
    const html = renderPerformancePanel({ points: malformed, language, hasNodes })
    assert.match(html, new RegExp(performanceText(language, 'empty')))
    assert.ok(html.includes(performanceText(language, hasNodes ? 'emptyHint' : 'needsNode')))
    assert.doesNotMatch(html, /<svg|<table|<polyline|performance-stats|Synthetic model/)
    assert.equal(html.includes('data-action="performance-new"'), hasNodes)
  }
  assert.doesNotMatch(renderPerformancePanel(), /<svg|<table|Synthetic model/)
})

test('desktop-user provenance remains manual even when its node has linked events', () => {
  const html = renderPerformancePanel({ language: 'en', points: [
    point(1, 0.8, { provenance: { source: 'desktop-user' } }),
    point(2, 0.7),
    point(3, 0.9, { source: { valid: true, source_event_ids: [] } }),
  ] })
  assert.match(tableRow(html, 'Synthetic model 1'), /<td>Manual entry<\/td>/)
  assert.match(tableRow(html, 'Synthetic model 2'), /<td>Event linked<\/td>/)
  assert.match(tableRow(html, 'Synthetic model 3'), /<td>Manual entry<\/td>/)
  assert.match(html, /Source links provide provenance; they do not independently validate a result/)
})

test('all user-controlled text and attributes are escaped in chart, table, entry and retraction forms', () => {
  const attack = '\"><img src=x onerror=alert(1)><script>bad()</script>&\' '
  const escaped = '&quot;&gt;&lt;img src=x onerror=alert(1)&gt;&lt;script&gt;bad()&lt;/script&gt;&amp;&#39; '
  const p = point(1, 0.8, { id: attack, label: attack, endpoint: attack, evaluation: attack, metric: attack, unit: attack, node_id: attack, source: { valid: true, source_event_ids: [], node_snapshot: { title: attack } } })
  const outputs = [
    renderPerformancePanel({ points: [p], language: 'en' }),
    renderPerformancePanel({ points: [{ ...p, retracted: true, retraction: { reason: attack } }], language: 'en' }),
    renderPerformancePanel({ error: attack, language: 'en' }),
    performanceFormMarkup({ node: { id: attack, revision: 2, title: attack }, group: p, language: 'en' }),
    performanceRetractionForm(p, 'en'),
  ]
  for (const html of outputs) {
    assert.doesNotMatch(html, /<img\b|<script\b|\bonerror\s*=[^&>]*>/)
    assert.ok(html.includes(escaped), 'Payload must remain visible as escaped text')
    assert.ok(!html.includes(attack), 'Raw payload cannot escape text or an attribute')
  }
  assert.ok(outputs[0].includes(`data-id="${escaped}"`))
  assert.ok(outputs[0].includes(`<title>1. ${escaped}`))
  assert.ok(outputs[3].includes(`value="${escaped}"`))
  assert.ok(outputs[4].includes(`data-id="${escaped}"`))
})

test('SVG result targets expose keyboard and accessible-name contracts without pointer-only behavior', () => {
  for (const language of ['zh', 'en']) {
    const html = renderPerformancePanel({ points: [point(1, 0), point(2, 0.2)], language })
    const svg = svgMarkup(html)
    assert.match(svg, /<svg[^>]*role="group"[^>]*aria-label="[^"]+"/)
    const targets = [...svg.matchAll(/<g class="performance-point"([^>]*)>([\s\S]*?)<\/g>/g)]
    assert.equal(targets.length, 2)
    for (const [i, target] of targets.entries()) {
      assert.match(target[1], /role="button"/)
      assert.match(target[1], /tabindex="0"/)
      assert.match(target[1], /data-action="performance-node"/)
      assert.ok(target[1].includes(`data-id="point-${i + 1}"`))
      assert.ok(target[1].includes(`aria-label="${i + 1}. Synthetic model ${i + 1} · RMSE`))
      assert.ok(target[2].includes(`Evaluation ${i + 1} v2</title>`))
      assert.match(target[2], /r="15" class="performance-hit"/)
    }
    assert.doesNotMatch(svg, /onclick=|onkeydown=|tabindex="-1"/)
  }
})

test('custom metrics switch a single chart with independent directions, axes and exact node-version targets', () => {
  const metrics = [
    { name: 'Binding error', direction: 'minimize', unit: 'custom units', description: 'A project-defined error' },
    { name: 'Useful coverage', direction: 'maximize', unit: '%', description: 'A different project metric' },
  ]
  const points = [
    point(1, 0.03, { id: 'error-a', metric: metrics[0].name, unit: metrics[0].unit }),
    point(2, 0.02, { id: 'error-b', metric: metrics[0].name, unit: metrics[0].unit, node_revision: 7 }),
    point(1, 75, { id: 'coverage-a', metric: metrics[1].name, direction: 'maximize', unit: '%' }),
    point(2, 90, { id: 'coverage-b', metric: metrics[1].name, direction: 'maximize', unit: '%', node_revision: 11 }),
  ]
  const before = structuredClone({ points, metrics })
  const html = renderPerformancePanel({ points, metrics, language: 'en' })
  const other = renderPerformancePanel({ points, metrics, selected: 'Useful coverage', language: 'en' })
  assert.equal([...html.matchAll(/<svg\b/g)].length, 1)
  assert.equal([...other.matchAll(/<svg\b/g)].length, 1)
  const charts = [svgMarkup(html), svgMarkup(other)]
  assert.match(charts[0], /Binding error: Experiment order, Lower is better/)
  assert.match(charts[1], /Useful coverage: Experiment order, Higher is better/)
  assert.match(charts[0], /data-id="error-b"[^>]*Evaluation 2 v7/)
  assert.match(charts[1], /data-id="coverage-b"[^>]*Evaluation 2 v11/)
  assert.doesNotMatch(charts[0], /coverage-a|coverage-b/)
  assert.doesNotMatch(charts[1], /error-a|error-b/)
  assert.ok(polyline(charts[0], 'performance-result-line')[0][1] < polyline(charts[0], 'performance-result-line')[1][1])
  assert.ok(polyline(charts[1], 'performance-result-line')[0][1] > polyline(charts[1], 'performance-result-line')[1][1])
  charts.forEach(finiteGeometry)
  assert.notDeepEqual(yAxisLabels(charts[0]), yAxisLabels(charts[1]))
  assert.match(html, /<label class="performance-metric-picker"><span>Metric<\/span><select name="performance_metric_view" data-performance-metric-view>/)
  assert.match(html, /<option value="Binding error" selected>/)
  assert.match(html, /<option value="Useful coverage" >Useful coverage<\/option>/)
  assert.doesNotMatch(html, /type="checkbox"|performance_metrics/)
  assert.doesNotMatch(html, /<details class="performance-details" open/)
  assert.match(renderPerformancePanel({ points, metrics, detailsOpen: true }), /<details class="performance-details" open/)
  assert.deepEqual({ points, metrics }, before)
})

test('conditions dropdown preserves separate comparisons while showing only the selected group', () => {
  const metrics = [{ name: 'Custom loss', direction: 'minimize', unit: 'u' }]
  const points = [point(1, 1, { metric: 'Custom loss', unit: 'u' }),
    point(1, 2, { id: 'endpoint', metric: 'Custom loss', unit: 'u', endpoint: 'Other endpoint' }),
    point(1, 3, { id: 'protocol', metric: 'Custom loss', unit: 'u', evaluation: 'Other protocol' }),
    point(1, 4, { id: 'direction', metric: 'Custom loss', unit: 'u', direction: 'maximize' }),
    point(1, 5, { id: 'unit', metric: 'Custom loss', unit: 'other unit' }),
    point(1, 6, { id: 'other-metric', metric: 'Other metric', unit: 'u' })]
  const html = renderPerformancePanel({ points, metrics, selected: ['Custom loss'], language: 'en' })
  assert.equal([...html.matchAll(/<svg\b/g)].length, 1)
  assert.equal([...html.matchAll(/data-performance-group=/g)].length, 1)
  assert.match(html, /<select name="performance_group" data-performance-group-view>/)
  const select = html.match(/<select name="performance_group"[^>]*>([\s\S]*?)<\/select>/)[1]
  assert.equal([...select.matchAll(/<option /g)].length, 5)
  for (const p of points.slice(0, 5)) {
    const selected = renderPerformancePanel({ points, metrics, selected: 'Custom loss', selectedGroup: performanceGroupKey(p), language: 'en' })
    assert.equal([...selected.matchAll(/<svg\b/g)].length, 1)
    assert.equal([...selected.matchAll(/class="performance-point"/g)].length, 1)
    assert.ok(svgMarkup(selected).includes(`data-id="${p.id}"`))
    assert.equal(selected.includes(performanceText('en', 'legacyConditions')), ['direction', 'unit'].includes(p.id))
  }
  assert.doesNotMatch(html, /data-id="other-metric"/)
  assert.equal([...html.matchAll(/class="performance-point"/g)].length, 1)
  assert.match(html, /Other endpoint/)
  assert.match(html, /Other protocol/)
  const stale = renderPerformancePanel({ points, metrics, selected: 'Custom loss', selectedGroup: performanceGroupKey(points.at(-1)), language: 'en' })
  assert.ok(svgMarkup(stale).includes('data-id="point-1"'))
  assert.doesNotMatch(svgMarkup(stale), /other-metric/)
})

test('first configured metric is the default, unrecorded metrics stay selectable and empty selection stays empty', () => {
  const metrics = [
    { name: 'Novel penalty', direction: 'minimize', unit: 'penalty', description: 'Defined before collecting results' },
    { name: 'Task utility', direction: 'maximize', unit: '' },
  ]
  for (const language of ['zh', 'en']) {
    const html = renderPerformancePanel({ metrics, language })
    assert.match(html, /Novel penalty/)
    assert.match(html, /Task utility/)
    assert.ok(html.includes(performanceText(language, 'minimize')))
    assert.equal(html.split(performanceText(language, 'configuredEmpty')).length - 1, 1)
    assert.doesNotMatch(html, /<svg|<table|performance-stats/)
    assert.match(html, /Defined before collecting results/)
    const second = renderPerformancePanel({ metrics, selected: 'Task utility', language })
    assert.ok(second.includes(performanceText(language, 'maximize')))
    assert.doesNotMatch(second, /Defined before collecting results/)
    const empty = renderPerformancePanel({ metrics, points: [point(1, 0.5, { metric: 'Novel penalty' })], selected: [], language })
    assert.ok(empty.includes(performanceText(language, 'selectMetrics')))
    assert.doesNotMatch(empty, /<svg|<table|performance-unrecorded/)
    assert.match(empty, /<option value="" selected>/)
    // The parent resets selection to undefined on a project switch; defaults then use only the new definitions.
    const nextProject = renderPerformancePanel({ metrics: [{ name: 'Next task objective', direction: 'maximize' }], language })
    assert.match(nextProject, /value="Next task objective" selected/)
    assert.doesNotMatch(nextProject, /Novel penalty|Task utility/)
  }
})

test('historical metrics remain selectable and legacy or array selections render only the first requested metric', () => {
  const points = [point(1, 2, { metric: 'Retired objective' }), point(1, 3, { id: 'current', metric: 'Current objective' })]
  const metrics = [{ name: 'Current objective', direction: 'minimize', unit: '' }]
  const initial = renderPerformancePanel({ points, metrics, language: 'en' })
  assert.match(initial, /value="Retired objective" >Retired objective · Historical metric/)
  assert.doesNotMatch(initial, /aria-label="Retired objective: Experiment/)
  assert.match(initial, /aria-label="Current objective: Experiment/)
  const both = renderPerformancePanel({ points, metrics, selected: metrics.map(m => m.name).concat('Retired objective'), language: 'en' })
  assert.equal([...both.matchAll(/<svg\b/g)].length, 1)
  assert.doesNotMatch(both, /aria-label="Retired objective: Experiment/)
  const old = renderPerformancePanel({ points, metrics, selected: 'Retired objective', language: 'en' })
  assert.match(old, /aria-label="Retired objective: Experiment/)
  const legacy = renderPerformancePanel({ points, metrics: [], language: 'en' })
  assert.equal([...legacy.matchAll(/<svg\b/g)].length, 1)
  assert.match(legacy, /aria-label="Retired objective: Experiment/)
  assert.doesNotMatch(legacy, /Historical metric/)
})

test('project-defined entry forms only offer the configured metric names and inherit direction and unit', () => {
  const metrics = [
    { name: 'Custom error / molecule', direction: 'minimize', unit: 'u', description: 'Project error definition' },
    { name: 'Custom value', direction: 'maximize', unit: 'score', description: 'Project value definition' },
  ]
  const node = { id: 'node-id', revision: 8, title: 'Evaluation record' }
  const html = performanceFormMarkup({ node, metrics, group: { metric: 'Custom value', direction: 'minimize', unit: 'outdated', endpoint: 'Endpoint' }, language: 'en' })
  assert.match(html, /<select id="performance-metric" name="metric" data-performance-metric-select required>/)
  assert.match(html, /<option value="Custom value" data-direction="maximize" data-unit="score" selected>/)
  assert.match(html, /name="direction" type="hidden" value="maximize"/)
  assert.match(html, /data-performance-direction-label readonly value="Higher is better"/)
  assert.match(html, /name="unit" value="score" maxlength="80" readonly/)
  assert.match(html, /Project value definition/)
  assert.doesNotMatch(html, /datalist|RMSE|MAE|R2|ROC-AUC|outdated|name="direction" required/)
  assert.match(html, /node-id/)
  assert.match(html, /v8/)
  const retired = performanceFormMarkup({ node, metrics, group: { metric: 'Removed metric', direction: 'maximize', unit: 'old' }, language: 'en' })
  assert.match(retired, /value="Custom error \/ molecule" data-direction="minimize" data-unit="u" selected/)
  assert.doesNotMatch(retired, /Removed metric/)
  const legacy = performanceFormMarkup({ node, metrics: [], group: { metric: 'Arbitrary metric', direction: 'maximize', unit: 'custom' }, language: 'en' })
  assert.match(legacy, /<input id="performance-metric" name="metric" value="Arbitrary metric"/)
  assert.match(legacy, /<select id="performance-direction" name="direction" required>/)
  assert.match(legacy, /name="unit" value="custom" maxlength="80"/)
  assert.doesNotMatch(legacy, /data-performance-metric-select|datalist|readonly/)
})

test('changing a project metric updates only its contract fields and writes description as text', () => {
  const attack = '<img src=x onerror=bad()>'
  const metrics = [
    { name: 'First', direction: 'minimize', unit: 'u', description: 'First description' },
    { name: 'Second', direction: 'maximize', unit: '', description: attack },
  ]
  const inputs = Object.fromEntries(Object.entries({ metric: 'Second', direction: 'minimize', unit: 'u', model: 'Draft model', value: '-0.35', endpoint: 'Endpoint', evaluation: 'Fixed test', node_ref: '["node",4]' }).map(([key, value]) => [key, { value }]))
  const directionLabel = { value: 'Lower is better' }, description = { textContent: '' }
  const form = { elements: { namedItem: name => inputs[name] }, querySelector: selector => ({ '[data-performance-metric-select]': inputs.metric, '[data-performance-direction-label]': directionLabel, '[data-performance-metric-description]': description })[selector] }
  const before = structuredClone(inputs)
  assert.equal(updatePerformanceMetricFields(form, metrics, 'en'), true)
  assert.equal(inputs.direction.value, 'maximize')
  assert.equal(inputs.unit.value, '')
  assert.equal(directionLabel.value, 'Higher is better')
  assert.equal(description.textContent, attack)
  assert.equal(Object.hasOwn(description, 'innerHTML'), false)
  for (const key of ['model', 'value', 'endpoint', 'evaluation', 'node_ref']) assert.deepEqual(inputs[key], before[key], `${key} draft must survive a metric change`)
  assert.equal(updatePerformanceMetricFields(form, metrics, 'zh'), true)
  assert.equal(directionLabel.value, '越高越好')
  inputs.metric.value = 'Removed while dialog was open'
  const unchanged = structuredClone(inputs)
  assert.equal(updatePerformanceMetricFields(form, metrics, 'en'), false)
  assert.deepEqual(inputs, unchanged)
  assert.equal(updatePerformanceMetricFields({ elements: form.elements, querySelector: () => null }, metrics), false)
})

test('custom definition names, units and descriptions cannot escape metric controls or empty-state markup', () => {
  const attack = '"><img src=x onerror=bad()>&\''
  const metrics = [{ name: attack, direction: 'maximize', unit: attack, description: attack }]
  const before = structuredClone(metrics)
  for (const language of ['zh', 'en']) for (const html of [renderPerformancePanel({ metrics, language }), performanceFormMarkup({ metrics, language })]) {
    assert.doesNotMatch(html, /<img\b|\bonerror\s*=[^&>]*>/)
    assert.ok(!html.includes(attack))
    assert.match(html, /&quot;&gt;&lt;img src=x onerror=bad\(\)&gt;&amp;&#39;/)
  }
  assert.deepEqual(metrics, before)
})

test('changed calculation definitions form separate curves using each point snapshot rather than the current definition', () => {
  const metrics = [{ name: 'Custom error', direction: 'minimize', unit: 'u', description: 'Current weighted calculation' }]
  const original = { ...metrics[0], description: 'Original unweighted calculation' }
  const points = [
    point(1, 0.2, { id: 'old', metric: metrics[0].name, unit: 'u', metric_definition: original, node_revision: 3 }),
    point(1, 0.1, { id: 'new', metric: metrics[0].name, unit: 'u', metric_definition: metrics[0], node_revision: 6 }),
    point(1, 0.3, { id: 'legacy', metric: metrics[0].name, unit: 'u' }),
  ]
  assert.equal(performanceGroups(points).length, 3)
  assert.notEqual(performanceGroupKey(points[0]), performanceGroupKey(points[1]))
  assert.equal(performanceGroupKey(points[2]), performanceGroupKey({ ...points[2], metric_definition: { description: '' } }))
  const articles = points.map(p => {
    const html = renderPerformancePanel({ points, metrics, selected: ['Custom error'], selectedGroup: performanceGroupKey(p), language: 'en' })
    assert.equal([...html.matchAll(/<svg\b/g)].length, 1)
    return html.match(/<article class="performance-comparison"[\s\S]*?<\/article>/)[0]
  })
  assert.equal(articles.length, 3)
  assert.match(articles[0], /Original unweighted calculation/)
  assert.doesNotMatch(articles[0], /Current weighted calculation/)
  assert.match(articles[0], /Historical direction, unit or calculation definition/)
  assert.match(articles[0], /data-id="old"[^>]*Evaluation 1 v3/)
  assert.match(articles[1], /Current weighted calculation/)
  assert.doesNotMatch(articles[1], /Original unweighted calculation|Historical direction, unit or calculation definition/)
  assert.match(articles[1], /data-id="new"[^>]*Evaluation 1 v6/)
  assert.doesNotMatch(articles[2], /Current weighted calculation|Original unweighted calculation/)
  assert.match(articles[2], /Historical direction, unit or calculation definition/)
  for (const article of articles) assert.equal(polyline(article, 'performance-result-line').length, 1)
  const malicious = renderPerformancePanel({ points: [{ ...points[0], metric_definition: { description: '<img src=x onerror=bad()>' } }], metrics })
  assert.doesNotMatch(malicious, /<img\b/)
  assert.match(malicious, /&lt;img src=x onerror=bad\(\)&gt;/)
})

test('an exact custom metric name wins over a coincidentally identical legacy group key', () => {
  const first = point(1, 0.5)
  const unusualName = performanceGroupKey(first)
  const unusual = point(1, 70, { id: 'json-metric', metric: unusualName, direction: 'maximize' })
  const metrics = [{ name: unusualName, direction: 'maximize', unit: '' }]
  const html = renderPerformancePanel({ points: [first, unusual], metrics, selected: unusualName, language: 'en' })
  assert.equal([...html.matchAll(/<svg\b/g)].length, 1)
  assert.match(svgMarkup(html), /data-id="json-metric"/)
  assert.doesNotMatch(svgMarkup(html), /data-id="point-1"/)
  const stale = renderPerformancePanel({ points: [first, unusual], metrics, selected: 'A removed selection', selectedGroup: performanceGroupKey(first), language: 'en' })
  assert.match(svgMarkup(stale), /data-id="json-metric"/)
})

test('compact card keeps one small chart, labelled native selectors and collapsed audit details', () => {
  const points = [point(1, 0.5), point(2, 0.4), point(1, 0.6, { evaluation: 'Another test set' })]
  for (const language of ['zh', 'en']) {
    const html = renderPerformancePanel({ points, language, hasNodes: true })
    assert.equal([...html.matchAll(/<svg\b/g)].length, 1)
    assert.match(html, /viewBox="0 0 420 220"/)
    assert.match(html, /<label class="performance-metric-picker"><span>[^<]+<\/span><select name="performance_metric_view"/)
    assert.match(html, /<label class="performance-group-picker"><span>[^<]+<\/span><select name="performance_group"/)
    assert.match(html, /data-action="performance-new" aria-label="[^"]+"/)
    assert.match(html, /<details class="performance-details" ><summary>/)
    assert.match(html, /data-action="performance-retract"/)
    assert.doesNotMatch(html, /performance-eyebrow|type="checkbox"/)
  }
  const css = readFileSync(new URL('../src/autoqsar/ui/performance.css', import.meta.url), 'utf8')
  assert.match(css, /\.performance-chart\s*\{[^}]*height: 180px;/)
  assert.match(css, /\.performance-axis\s*\{[^}]*font-size: 14px;/)
  assert.match(css, /\.performance-stats strong\s*\{[^}]*font-size: 17px;/)
  assert.match(css, /\.performance-controls select:focus-visible/)
  assert.match(css, /\.performance-table-scroll\s*\{[^}]*overflow-x: auto/)
  const extreme = renderPerformancePanel({ points: [point(1, -Number.MAX_VALUE), point(2, Number.MAX_VALUE)] })
  assert.ok(yAxisLabels(extreme).includes('-1.79769E308'), 'Six significant digits remain available for finite extremes')
  assert.match(svgMarkup(extreme), /<text x="97"[^>]*text-anchor="end"/)
  assert.equal(polyline(extreme, 'performance-result-line').at(-1)[0] - polyline(extreme, 'performance-result-line')[0][0], 300, 'A wider label gutter still leaves a 300-unit clickable plot')
})

test('an endpoint or protocol written with Markdown emphasis is summarized as plain text', () => {
  const points = [point(1, 1.4, { endpoint: '**Endpoint.** Potency (pIC50)', evaluation: '**Protocol.** `scaffold split`, fixed seed' }), point(2, 0.9, { endpoint: '**Endpoint.** Potency (pIC50)', evaluation: '**Protocol.** `scaffold split`, fixed seed' })]
  const html = renderPerformancePanel({ points, language: 'en' })
  assert.match(html, /<p class="performance-protocol" title="Endpoint\. Potency \(pIC50\) · Protocol\. scaffold split, fixed seed/)
  const summary = html.match(/<p class="performance-protocol"[^>]*>[\s\S]*?<\/p>/)[0]
  assert.doesNotMatch(summary, /\*\*|`/)
  assert.match(summary, /Endpoint\. Potency \(pIC50\) <span>· Protocol\. scaffold split, fixed seed<\/span>/)
})
