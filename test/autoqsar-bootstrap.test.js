import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { load } from 'js-yaml'
import AutoqsarComposition from '../config/autoqsar-composition.js'
import { AUTOQSAR_AGENT_ID, autoqsarEnvironment, prepareAutoqsarHome, resolveAutoqsarHome } from '../src/autoqsar/bootstrap.js'
import { SEARCH_ROUTER_ID } from '../src/autoqsar/web-search-plugin.js'

const root = fileURLToPath(new URL('../', import.meta.url))
function temporary(t) {
  const directory = mkdtempSync(path.join(tmpdir(), 'autoqsar-runtime-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

test('QSAR-Evo ignores unrelated inherited DSH_HOME and honors its own explicit override', () => {
  assert.equal(resolveAutoqsarHome({ DSH_HOME: '/original-harness' }, '/own-harness'), path.resolve('/own-harness'))
  assert.equal(resolveAutoqsarHome({ AUTOQSAR_HOME: '/portable-data' }, '/own-harness'), path.resolve('/portable-data'))
  const env = autoqsarEnvironment({ DSH_HOME: '/original', EXTRA: 'keep' }, '/own')
  assert.equal(env.DSH_HOME, '/own')
  assert.equal(env.EXTRA, 'keep')
  assert.equal(env.DSH_TELEMETRY_DISABLED, '1')
})

test('app-owned composition regenerates stale edits, keeps user extension files, and materializes every host plugin URL', t => {
  const home = temporary(t)
  const { composition, hostPatch, compositionRoot } = prepareAutoqsarHome(home)
  const source = readFileSync(composition, 'utf8')
  assert.match(source, /role-plugin\.js/)
  assert.match(source, /memory-plugin\.js/)
  assert.match(source, /knowledge-plugin\.js/)
  assert.match(source, /customSkillDirs/)
  assert.doesNotMatch(source, /AUTOQSAR_ROLE_PLUGIN|id: persona\r?\n|id: tool-subagent\r?\n/)
  assert.equal(composition, path.join(compositionRoot, AUTOQSAR_AGENT_ID, 'agent.cordis.yml'))
  const custom = path.join(home, 'autoqsar', 'extensions.json')
  writeFileSync(custom, '{"userExtension":"keep"}')
  writeFileSync(composition, 'old absolute path and custom mode')
  prepareAutoqsarHome(home)
  assert.equal(readFileSync(composition, 'utf8'), source)
  assert.equal(readFileSync(custom, 'utf8'), '{"userExtension":"keep"}')
  const patch = load(readFileSync(hostPatch, 'utf8'))
  for (const id of ['agent-presets', 'ui-agent-preset', 'ui-settings-plugins']) assert.equal(patch.find(row => row.id === id).disabled, true)
  const rows = patch.flatMap(row => row.insert ?? [])
  assert.equal(rows.find(row => row.id === 'autoqsar-authorization').name, '@deepseek-ai/dsh-authorization')
  const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
  assert.equal(manifest.dependencies['@deepseek-ai/dsh-authorization'], '0.1.1-rc.2', 'Electron packaging must include the explicitly mounted authorization service')
  assert.ok(rows.filter(row => row.id !== 'autoqsar-authorization').every(row => row.name.startsWith('file:')))
  assert.equal(rows.find(row => row.id === 'autoqsar-composition').config.includeUserRoot, false)
  // web_fetch exists only through the guarded provider: the harness one is unmounted because it does no private-network protection.
  assert.equal(rows.find(row => row.id === 'autoqsar-web-fetch').name, pathToFileURL(path.join(root, 'src/autoqsar/web-fetch-plugin.js')).href)
  // web_search is one named router: the OpenAI account when chosen and signed in, otherwise the DeepSeek provider mounted beside it.
  assert.equal(rows.find(row => row.id === 'autoqsar-web-search').name, pathToFileURL(path.join(root, 'src/autoqsar/web-search-plugin.js')).href)
  assert.equal(patch.find(row => row.id === 'web').config.searchProvider, SEARCH_ROUTER_ID)
  assert.match(source, /id: tool-web[\s\S]*?fetch: true/)
  assert.doesNotMatch(readFileSync(hostPatch, 'utf8'), /@deepseek-ai\/dsh-web-fetch-http/)
  for (const name of ['@deepseek-ai/dsh-web', '@deepseek-ai/dsh-web-fetch-http', '@deepseek-ai/dsh-timeout', '@deepseek-ai/dsh-web-search-deepseek']) assert.equal(manifest.dependencies[name], '0.1.1-rc.2', name + ' is imported by the web providers and must ship with the app')
  assert.equal(manifest.dependencies['@earendil-works/pi-ai'], '0.82.1', 'the search provider refreshes the account token through pi-ai and must ship with the app')
})

test('relocating the application rewrites all generated plugin and skill paths', t => {
  const home = temporary(t)
  const relocated = path.join(temporary(t), 'moved application \u4e2d\u6587')
  mkdirSync(path.join(relocated, 'config'), { recursive: true })
  for (const name of ['autoqsar-agent.cordis.yml', 'autoqsar.patch.yml']) copyFileSync(path.join(root, 'config', name), path.join(relocated, 'config', name))
  const before = prepareAutoqsarHome(home)
  const oldText = readFileSync(before.composition, 'utf8')
  const after = prepareAutoqsarHome(home, relocated)
  const agentText = readFileSync(after.composition, 'utf8')
  const hostText = readFileSync(after.hostPatch, 'utf8')
  assert.notEqual(agentText, oldText)
  assert.ok(agentText.includes(pathToFileURL(path.join(relocated, 'src/autoqsar/role-plugin.js')).href))
  assert.ok(agentText.includes(pathToFileURL(path.join(relocated, 'src/autoqsar/knowledge-plugin.js')).href))
  assert.ok(hostText.includes(pathToFileURL(path.join(relocated, 'config/autoqsar-composition.js')).href))
  assert.ok(hostText.includes(pathToFileURL(path.join(relocated, 'src/autoqsar/capture-plugin.js')).href))
  assert.ok(hostText.includes(pathToFileURL(path.join(relocated, 'src/autoqsar/web-fetch-plugin.js')).href))
  assert.ok(hostText.includes(pathToFileURL(path.join(relocated, 'src/autoqsar/web-search-plugin.js')).href))
  assert.doesNotMatch(hostText, /AUTOQSAR_[A-Z_]+/)
})

test('real official registry has only application mode, rejects authoring and ignores stale user default', async t => {
  const home = temporary(t)
  const { compositionRoot } = prepareAutoqsarHome(home)
  // Even an alternate directory in the generated root is excluded from discovery.
  const extra = path.join(compositionRoot, 'standard')
  mkdirSync(extra)
  writeFileSync(path.join(extra, 'agent.cordis.yml'), '[]')
  const ctx = new Context().extend({ baseUrl: pathToFileURL(root).href })
  t.after(() => ctx.fiber.dispose())
  await ctx.plugin({ apply(ctx) { ctx.provide('loader', {}) } })
  await ctx.plugin(AutoqsarComposition, { default: 'standard', roots: [{ path: compositionRoot, trust: 'user' }], includeUserRoot: true })
  const registry = ctx.agentPresets
  registry.settings = { get: () => ({ default: 'standard' }) }
  assert.equal(registry.defaultId, AUTOQSAR_AGENT_ID)
  assert.equal(registry.authorable, false)
  assert.deepEqual((await registry.list()).map(row => row.id), [AUTOQSAR_AGENT_ID])
  assert.equal((await registry.resolve()).id, AUTOQSAR_AGENT_ID)
  for (const name of ['standard', 'code', 'cordis']) await assert.rejects(registry.resolve(name), /not found/)
  await assert.rejects(registry.copy(AUTOQSAR_AGENT_ID, 'custom'), /no user-writable/)
  await assert.rejects(registry.remove(AUTOQSAR_AGENT_ID), /ships with/)
})
