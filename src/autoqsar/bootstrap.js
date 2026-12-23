import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
// Internal composition identity, not a user-selectable operating mode.
export const AUTOQSAR_AGENT_ID = 'autoqsar-evo'

export function resolveAutoqsarHome(environment = process.env, configured) {
  const override = environment.AUTOQSAR_HOME?.trim()
  return path.resolve(override || configured || path.join(
    environment.LOCALAPPDATA || environment.APPDATA || path.join(homedir(), '.local', 'share'),
    'QSAR-Evo', 'harness',
  ))
}

/** Materialize the app-owned composition in its isolated home. */
export function prepareAutoqsarHome(home, appRoot = root) {
  const compositionRoot = path.join(home, 'autoqsar', 'runtime', 'agents')
  const presetDir = path.join(compositionRoot, AUTOQSAR_AGENT_ID)
  mkdirSync(presetDir, { recursive: true, mode: 0o700 })
  const template = readFileSync(path.join(appRoot, 'config', 'autoqsar-agent.cordis.yml'), 'utf8')
  const content = template
    .replaceAll('AUTOQSAR_ROLE_PLUGIN', JSON.stringify(pathToFileURL(path.join(appRoot, 'src', 'autoqsar', 'role-plugin.js')).href))
    .replaceAll('AUTOQSAR_MEMORY_PLUGIN', JSON.stringify(pathToFileURL(path.join(appRoot, 'src', 'autoqsar', 'memory-plugin.js')).href))
    .replaceAll('AUTOQSAR_KNOWLEDGE_PLUGIN', JSON.stringify(pathToFileURL(path.join(appRoot, 'src', 'autoqsar', 'knowledge-plugin.js')).href))
    .replaceAll('AUTOQSAR_SKILLS_ROOT', JSON.stringify(path.join(appRoot, 'config', 'skills')))
  const composition = path.join(presetDir, 'agent.cordis.yml')
  // Regenerate on each launch: upgrades and app relocation must never retain
  // stale absolute plugin URLs. Skills/MCP/manual extensions have separate stores.
  writeFileSync(composition, content, { mode: 0o600 })
  const metadata = path.join(presetDir, 'preset.yml')
  writeFileSync(metadata,
    'name: QSAR-Evo\ndescription: Built-in research workflow with ORCHESTRATOR coordination, independent specialists, decisions and research memory.\norder: 0\n',
    { mode: 0o600 })
  // Loader entry names do not evaluate !!js expressions. Materialize file URLs
  // before boot, including after installation into a different directory.
  const stateDir = path.join(home, 'autoqsar')
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  const hostPatch = path.join(stateDir, 'desktop.patch.yml')
  const patch = readFileSync(path.join(appRoot, 'config', 'autoqsar.patch.yml'), 'utf8')
    .replaceAll('AUTOQSAR_COMPOSITION_PLUGIN', JSON.stringify(pathToFileURL(path.join(appRoot, 'config', 'autoqsar-composition.js')).href))
    .replaceAll('AUTOQSAR_COMPOSITION_ROOT', JSON.stringify(compositionRoot))
    .replaceAll('AUTOQSAR_DESKTOP_PLUGIN', JSON.stringify(pathToFileURL(path.join(appRoot, 'src', 'autoqsar', 'desktop-plugin.js')).href))
    .replaceAll('AUTOQSAR_CAPTURE_PLUGIN', JSON.stringify(pathToFileURL(path.join(appRoot, 'src', 'autoqsar', 'capture-plugin.js')).href))
    .replaceAll('AUTOQSAR_WEB_FETCH_PLUGIN', JSON.stringify(pathToFileURL(path.join(appRoot, 'src', 'autoqsar', 'web-fetch-plugin.js')).href))
    .replaceAll('AUTOQSAR_WEB_SEARCH_PLUGIN', JSON.stringify(pathToFileURL(path.join(appRoot, 'src', 'autoqsar', 'web-search-plugin.js')).href))
  writeFileSync(hostPatch, patch, { mode: 0o600 })
  return { home, compositionRoot, presetDir, composition, hostPatch }
}

export function autoqsarEnvironment(environment, home, appRoot = root) {
  return {
    ...environment,
    DSH_HOME: home,
    AUTOQSAR_HOME: home,
    AUTOQSAR_DESKTOP_PLUGIN: pathToFileURL(path.join(appRoot, 'src', 'autoqsar', 'desktop-plugin.js')).href,
    AUTOQSAR_CAPTURE_PLUGIN: pathToFileURL(path.join(appRoot, 'src', 'autoqsar', 'capture-plugin.js')).href,
    // The app's local research log is separate from optional upstream telemetry.
    DSH_TELEMETRY_DISABLED: '1',
  }
}
