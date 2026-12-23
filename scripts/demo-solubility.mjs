import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { ResearchStore } from '../src/autoqsar/research-store.js'
import { PLAN, FEATURES, runExperiments } from '../recipes/demo/solubility/compute.mjs'

const appRoot = fileURLToPath(new URL('../', import.meta.url))
const dataRoot = path.join(appRoot, 'recipes', 'demo', 'solubility')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const json = value => `${JSON.stringify(value, null, 2)}\n`
const csv = (headers, rows) => `${[headers, ...rows].map(row => row.map(value => `"${String(value).replaceAll('"', '""')}"`).join(',')).join('\n')}\n`
const endpoint = 'ESOL aqueous solubility / log10(mol/L)'
export const DEMO_METRICS = [
  { name: 'MAE', direction: 'minimize', unit: 'log10(mol/L)', description: 'Mean absolute error over the same 24 held-out molecules.' },
  { name: 'RMSE', direction: 'minimize', unit: 'log10(mol/L)', description: 'Root mean squared error over the same 24 held-out molecules.' },
  { name: 'R2', direction: 'maximize', unit: '', description: '1 - SSE / SST, using the held-out target mean in SST; negative values are retained.' },
]

function retainFile(file, bytes) {
  if (fs.existsSync(file)) {
    if (!fs.readFileSync(file).equals(Buffer.from(bytes))) throw new Error(`Existing demo artifact differs; use a fresh workspace: ${path.basename(file)}`)
    return
  }
  fs.writeFileSync(file, bytes, { flag: 'wx' })
}

export function runDemo({ home, workspace } = {}) {
  // Never inherit AUTOQSAR_HOME, DSH_HOME, APPDATA or the user's normal settings.
  const isolated = path.resolve(appRoot, '../../work/solubility-demo')
  home = path.resolve(home ?? path.join(isolated, 'home'))
  workspace = path.resolve(workspace ?? path.join(isolated, 'ESOL-small-demo'))
  fs.mkdirSync(workspace, { recursive: true })
  workspace = fs.realpathSync.native(workspace)
  const inputBytes = fs.readFileSync(path.join(dataRoot, 'esol-96.json'))
  const source = JSON.parse(fs.readFileSync(path.join(dataRoot, 'source.json'), 'utf8'))
  if (hash(inputBytes) !== source.subset_sha256) throw new Error('Bundled public subset failed its fingerprint check.')
  const rows = JSON.parse(inputBytes), program = fs.readFileSync(path.join(dataRoot, 'compute.mjs'))
  const split = csv(['id', 'split', 'smiles'], rows.map(row => [row.id, row.split, row.smiles]))
  const runKey = `esol-demo-v1-${hash(`${hash(inputBytes)}:${hash(program)}:${process.version}`).slice(0, 16)}`
  const directory = path.join(workspace, runKey)
  fs.mkdirSync(directory, { recursive: true })
  const lock = path.join(directory, '.demo-import.lock')
  let fd
  try { fd = fs.openSync(lock, 'wx') } catch (error) {
    if (error.code === 'EEXIST') throw new Error('This demo run is busy or was interrupted; inspect its .demo-import.lock before retrying.')
    throw error
  }
  try {
    fs.writeFileSync(fd, String(process.pid))
    const results = runExperiments(rows)
    const artifacts = new Map([
      ['input.json', inputBytes], ['split.csv', split], ['compute.mjs', program],
      ['source.json', json(source)], ['plan.json', json({ endpoint, models: PLAN, metrics: DEMO_METRICS, selection: source.selection, no_test_tuning: true })],
      ['input.csv', csv(['id', 'smiles', 'split', 'measured_logS', ...FEATURES], rows.map(row => [row.id, row.smiles, row.split, row.target, ...FEATURES.map(key => row.features[key])]))],
      ['metrics.json', json(results.map(({ id, label, train_count, test_count, metrics }) => ({ id, label, train_count, test_count, metrics })))],
    ])
    for (const result of results) {
      artifacts.set(`${result.id}-model.json`, json(result.model))
      artifacts.set(`${result.id}-predictions.csv`, csv(['id', 'smiles', 'measured_logS', 'predicted_logS'], result.predictions.map(row => [row.id, row.smiles, row.measured, row.predicted])))
      artifacts.set(`${result.id}-metrics.json`, json(result.metrics))
    }
    const manifest = { schema: 1, demo: true, run_id: runKey, endpoint, runtime: { node: process.version, platform: process.platform, architecture: process.arch },
      counts: { train: rows.filter(row => row.split === 'train').length, test: rows.filter(row => row.split === 'test').length },
      evaluation: 'Fixed molecular-SMILES hash split; no scaffold independence claim; all three models declared before reading test scores.',
      metric_definitions: DEMO_METRICS, inputs: ['input.json', 'split.csv'], program: 'compute.mjs',
      reproduce: 'node compute.mjs input.json fresh-output-directory',
      artifacts: [...artifacts].map(([file, bytes]) => ({ file, sha256: hash(bytes), bytes: Buffer.byteLength(bytes) })),
      limitations: ['Small public-data demonstration, not a validated solubility predictor.', 'Exact SMILES identity only; no chemical canonicalization, scaffold or temporal split.', 'No hyperparameter search, uncertainty interval or prospective external evaluation.'] }
    artifacts.set('manifest.json', json(manifest))
    for (const [name, bytes] of artifacts) retainFile(path.join(directory, name), bytes)

    const store = new ResearchStore({ home })
    let project = store.ensureProject(workspace)
    if (!project.config_revision) project = store.createProject({ name: 'ESOL small solubility demo', workspace, metrics: DEMO_METRICS })
    const configured = project.metrics ?? []
    if (DEMO_METRICS.some(metric => !configured.some(item => item.name === metric.name && item.direction === metric.direction && (item.unit ?? '') === metric.unit && (item.description ?? '') === metric.description))) throw new Error('This project has a different metric contract; use a separate demo workspace.')
    const provenance = { source: 'local-demo-script', role: 'DEMO', session_id: null }
    const evidence = new Map()
    for (const [name, bytes] of artifacts) {
      const key = `${runKey}:${name}`
      let event = store.listEvents(project.id, { limit: 0 }).find(item => item.payload?.demo_key === key)
      if (!event) event = store.appendEvent(project.id, { type: 'evidence/file', summary: `Public ESOL demo artifact: ${name}; computed locally without a model API.`, role: 'DEMO',
        payload: { demo_key: key, source: 'local-demo-script', relative_path: `${runKey}/${name}`, sha256: hash(bytes), bytes: Buffer.byteLength(bytes) } })
      if (event.payload.sha256 !== hash(bytes)) throw new Error('Existing demo evidence differs from the actual file.')
      evidence.set(name, event.id)
    }
    const chapter = (title, summary) => store.snapshot(project.id).chapters.find(item => item.title === `${title} [${runKey}]`) ?? store.createChapter(project.id, { title: `${title} [${runKey}]`, summary })
    const setup = chapter('01 Data and plan', 'Public molecular data, immutable split and predeclared comparisons.')
    const iterations = chapter('02 Model iterations', 'Three actual CPU fits; each evaluation uses the same held-out molecules.')
    const audit = chapter('03 Results and reproduction', 'Recomputable files and limits of this small demonstration.')
    const node = (key, title, body, kind, chapterId, files, parent) => {
      const current = store.saveNode(project.id, { capture_key: `${runKey}:${key}`, title, body, kind, chapter_id: chapterId,
        source_event_ids: files.map(file => evidence.get(file)), ...(parent ? { parent_id: parent.id } : {}) }, provenance)
      // User edits after the first import must not change the original result link.
      return store.readNode(project.id, current.id, { revision: 1 })
    }
    const preparation = node('preparation', 'Public data and fixed split',
      `96 public ESOL molecules; 72 train and 24 test. ${source.selection}\nEndpoint: ${endpoint}. Only five supplied descriptors are used; the source ESOL predicted-solubility column is excluded. Exact SMILES strings define identity; this is not a scaffold split.`, 'procedure', setup.id, ['input.json', 'split.csv', 'source.json'])
    const hypothesis = node('hypothesis', 'Modeling hypothesis',
      'Compare a training-mean baseline, molecular-weight linear regression, and five-descriptor ridge (alpha=1). Descriptors may explain some variation; more descriptors are not assumed to improve all metrics. Fit preprocessing on training molecules only. Keep every result without selecting on test scores.', 'hypothesis', setup.id, ['plan.json'], preparation)
    let previous = hypothesis
    const points = []
    for (const result of results) {
      const procedure = node(`${result.id}:procedure`, `${result.label} · Fit`,
        `Actual local CPU fit on ${result.train_count} molecules. Features: ${result.model.features.join(', ') || 'none; training target mean only'}. Ridge alpha=${result.model.alpha}. Training means and scales are stored in ${result.id}-model.json.`, 'procedure', iterations.id, ['compute.mjs', `${result.id}-model.json`, 'plan.json'], previous)
      const evaluation = node(`${result.id}:evaluation`, `${result.label} · Evaluation`,
        `Measured against the same ${result.test_count} held-out labels. MAE=${result.metrics.MAE}; RMSE=${result.metrics.RMSE}; R2=${result.metrics.R2}. Values are computed from saved paired predictions, without rounding before storage. This demonstration does not establish scientific validity or generalization.`, 'finding', iterations.id, [`${result.id}-predictions.csv`, `${result.id}-metrics.json`, 'split.csv'], procedure)
      for (const metric of DEMO_METRICS) {
        // A human retraction remains retracted on re-import; do not resurrect it.
        const old = store.listPerformance(project.id, { includeRetracted: true }).find(point => point.node_id === evaluation.id && point.node_revision === evaluation.revision && point.label === result.label && point.metric === metric.name)
        points.push(old ?? store.appendPerformance(project.id, { label: result.label, metric: metric.name, value: result.metrics[metric.name], direction: metric.direction, unit: metric.unit,
          endpoint, evaluation: `ESOL demo96 / hash-split-v1 / same 24 test molecules / ${runKey}`, node_id: evaluation.id, node_revision: evaluation.revision, expect_config_revision: project.config_revision }, provenance))
      }
      previous = evaluation
    }
    node('conclusion', 'Complete results and reproduction',
      `All three predeclared model results are retained in metrics.json, with MAE/RMSE minimized and R2 maximized. No result was discarded to create a monotonic curve. Recompute from this run directory: node compute.mjs input.json fresh-output-directory. Compare output metrics and predictions with the saved files. A 24-molecule split does not establish generalization; there was no hyperparameter search or model API call.`, 'finding', audit.id, ['metrics.json', 'manifest.json', 'compute.mjs'], previous)
    return { demo: true, home, workspace, artifact_directory: directory, project_id: project.id, run_id: runKey,
      counts: manifest.counts, chapters: 3, nodes: 9, performance_points: points.length, metric_groups: DEMO_METRICS.map(item => item.name),
      results: results.map(({ label, metrics }) => ({ label, ...metrics })), no_model_api_calls: true }
  } finally { fs.closeSync(fd); fs.unlinkSync(lock) }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = {}
    for (let i = 2; i < process.argv.length; i += 2) {
      const name = process.argv[i]?.slice(2), value = process.argv[i + 1]
      if (!['home', 'workspace'].includes(name) || !process.argv[i].startsWith('--') || !value || value.startsWith('--') || Object.hasOwn(options, name)) throw new Error('Usage: node scripts/demo-solubility.mjs [--home DIRECTORY] [--workspace DIRECTORY]')
      options[name] = value
    }
    process.stdout.write(json(runDemo(options)))
  } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1 }
}
