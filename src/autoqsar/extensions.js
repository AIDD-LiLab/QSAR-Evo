import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, readdirSync, lstatSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import { dump, load } from 'js-yaml'
import { isSkillName } from '@deepseek-ai/dsh-skill'
import { resolveAutoqsarHome } from './bootstrap.js'

const HIDDEN = '[stored]'
const SLUG = /^[a-z0-9][a-z0-9_-]{0,31}$/
const SECRET_CONFIG_KEY = /^(authorization|api[-_]?key|access[-_]?token|refresh[-_]?token|token|password|secret|client[-_]?secret|private[-_]?key|credentials|headers|env)$/i
const BLOCKED_PLUGINS = new Set(['dshmarket', '@deepseek-ai/dsh-agent-presets', '@deepseek-ai/dsh-client-ui-agent-preset', '@deepseek-ai/dsh-client-ui-settings-plugins'])
const blockedPluginName = name => BLOCKED_PLUGINS.has(name) || (typeof name === 'string' && name.startsWith('@deepseek-ai/dsh-client-ui-settings-'))
/**
 * Ready-made MCP connections. A preset only pre-fills the MCP form; nothing is installed, started
 * or stored until the user saves it, and the server still needs a restart to connect.
 */
export const MCP_PRESETS = Object.freeze([
  Object.freeze({ id: 'zotero', name: 'zotero', transport: 'stdio', command: 'zotero-mcp', args: Object.freeze(['serve']), env: Object.freeze({ ZOTERO_LOCAL: 'true' }) }),
])
function locations() {
  const home = resolveAutoqsarHome()
  const directory = path.join(home, 'autoqsar')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  return { directory, file: path.join(directory, 'extensions.json'), skills: path.join(home, 'skills') }
}
function readConfig(home) {
  const file = home ? path.join(home, 'autoqsar', 'extensions.json') : locations().file
  if (!existsSync(file)) return { version: 1, mcpServers: [], plugins: [] }
  let value
  // JSON parser diagnostics may quote a damaged credential-bearing line.
  try { value = JSON.parse(readFileSync(file, 'utf8')) } catch { throw new Error('Extensions configuration cannot be read; restore valid JSON before continuing.') }
  if (value?.version !== 1 || !Array.isArray(value.mcpServers) || (value.plugins !== undefined && !Array.isArray(value.plugins))) throw new Error('Unsupported extensions configuration.')
  const names = new Set(), ids = new Set()
  const servers = value.mcpServers.map(server => {
    if (!server || typeof server.id !== 'string' || !/^[a-f0-9-]{36}$/i.test(server.id) || ids.has(server.id) || names.has(server.name)) throw new Error('Invalid or duplicate stored MCP identity.')
    ids.add(server.id); names.add(server.name)
    return buildServer(server, server)
  })
  const pluginNames = new Set(), pluginIds = new Set()
  const plugins = (value.plugins ?? []).map(plugin => {
    if (!plugin || typeof plugin.id !== 'string' || !/^[a-f0-9-]{36}$/i.test(plugin.id) || pluginIds.has(plugin.id) || pluginNames.has(plugin.name)) throw new Error('Invalid or duplicate stored plugin identity.')
    pluginIds.add(plugin.id); pluginNames.add(plugin.name)
    return buildLocalPlugin(plugin, plugin, false)
  })
  return { version: 1, mcpServers: servers, plugins }
}
function writeAtomic(file, content) {
  const temporary = `${file}.${randomUUID()}.tmp`
  writeFileSync(temporary, content, { mode: 0o600 })
  renameSync(temporary, file)
}
function publicServer(server) {
  return { ...server, env: Object.fromEntries(Object.keys(server.env ?? {}).map(key => [key, HIDDEN])),
    headers: Object.fromEntries(Object.keys(server.headers ?? {}).map(key => [key, HIDDEN])),
    requiresRestart: true }
}
function secretMap(value, previous = {}) {
  if (value === undefined) return { ...previous }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Environment and headers must be objects.')
  const entries = Object.entries(value)
  if (entries.length > 50) throw new Error('Too many environment or header entries.')
  return Object.fromEntries(entries.map(([key, val]) => {
    if (!key || typeof val !== 'string' || val.length > 16000 || /[\r\n\0]/.test(key)) throw new Error('Invalid configuration value.')
    if (val === HIDDEN && !Object.hasOwn(previous, key)) throw new Error('A new secret requires a value.')
    return [key, val === HIDDEN ? previous[key] : val]
  }))
}

export function getExtensions() {
  const { skills } = locations()
  const items = existsSync(skills) ? readdirSync(skills, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && isSkillName(entry.name) && existsSync(path.join(skills, entry.name, 'SKILL.md')))
    .map(entry => ({ name: entry.name })) : []
  const config = readConfig()
  return { mcpServers: config.mcpServers.map(publicServer), plugins: config.plugins.map(publicPlugin), skills: items, presets: MCP_PRESETS.map(preset => ({ ...preset, args: [...preset.args], env: { ...preset.env } })) }
}

function buildServer(input, previous) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('MCP configuration must be an object.')
  if (!SLUG.test(input.name ?? '')) throw new Error('Use a server name of 1–32 lowercase letters, digits, hyphens or underscores.')
  const transport = input.transport === 'streamable-http' ? 'http' : input.transport
  if (!['http', 'stdio'].includes(transport)) throw new Error('Unsupported MCP transport.')
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean') throw new Error('MCP enabled must be a boolean.')
  const server = { id: previous?.id ?? randomUUID(), name: input.name, transport, enabled: input.enabled !== false }
  if (transport === 'http') {
    const url = new URL(input.url)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) throw new Error('MCP requires an HTTP(S) URL without embedded credentials or fragment.')
    for (const key of url.searchParams.keys()) if (/token|key|secret|password|auth/i.test(key)) throw new Error('Put MCP credentials in headers, not the URL.')
    server.url = url.href
    server.headers = secretMap(input.headers, previous?.headers)
    if (Object.values(server.headers).some(value => /[\r\n]/.test(value))) throw new Error('HTTP header values cannot contain newlines.')
    try { new Headers(server.headers) } catch { throw new Error('Invalid HTTP header names or values.') }
  } else {
    if (typeof input.command !== 'string' || !input.command.trim() || input.command.length > 1024 || /[\r\n\0]/.test(input.command)) throw new Error('A valid MCP command is required.')
    if (!Array.isArray(input.args ?? []) || (input.args ?? []).length > 64 || (input.args ?? []).some(arg => typeof arg !== 'string' || arg.length > 4096 || arg.includes('\0'))) throw new Error('MCP arguments must be a short array of strings.')
    server.command = input.command.trim()
    server.args = input.args ?? []
    server.env = secretMap(input.env, previous?.env)
    if (Object.entries(server.env).some(([key, value]) => key.includes('=') || value.includes('\0'))) throw new Error('Invalid MCP environment variable.')
  }
  return server
}

export function saveMcpServer(input) {
  const config = readConfig()
  const previous = input?.id ? config.mcpServers.find(item => item.id === input.id) : undefined
  if (input?.id && !previous) throw new Error('MCP server not found.')
  const server = buildServer(input, previous)
  if (config.mcpServers.some(item => item.name === server.name && item.id !== previous?.id)) throw new Error('MCP server name already exists.')
  config.mcpServers = config.mcpServers.filter(item => item.id !== server.id).concat(server)
  writeAtomic(locations().file, JSON.stringify(config, null, 2))
  return publicServer(server)
}

export function removeMcpServer(id) {
  const config = readConfig()
  if (!config.mcpServers.some(item => item.id === id)) throw new Error('MCP server not found.')
  config.mcpServers = config.mcpServers.filter(item => item.id !== id)
  writeAtomic(locations().file, JSON.stringify(config, null, 2))
  return { removed: id, requiresRestart: true }
}

function mapPluginConfig(value, previous, publicView = false, depth = 0) {
  if (depth > 20) throw new Error('Plugin configuration is nested too deeply.')
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return value
  if (Array.isArray(value)) return value.map((item, index) => mapPluginConfig(item, previous?.[index], publicView, depth + 1))
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new Error('Plugin configuration must contain JSON values only.')
  return Object.fromEntries(Object.entries(value).map(([key, item]) => {
    if (SECRET_CONFIG_KEY.test(key)) {
      // Validate secret values too rather than stringify custom objects.
      const checked = mapPluginConfig(item, undefined, false, depth + 1)
      if (publicView) return [key, HIDDEN]
      if (checked === HIDDEN) {
        if (!previous || !Object.hasOwn(previous, key)) throw new Error('A new plugin secret requires a value; prefer a process environment variable reference.')
        return [key, structuredClone(previous[key])]
      }
      return [key, checked]
    }
    return [key, mapPluginConfig(item, previous?.[key], publicView, depth + 1)]
  }))
}

function localPluginPath(modulePath, verifyFile) {
  // Recovery must still list/remove a stored plugin whose file moved or whose
  // manually edited path became invalid. Saving and activation always verify.
  if (!verifyFile && typeof modulePath === 'string') return modulePath
  if (typeof modulePath !== 'string' || !path.isAbsolute(modulePath) || !/\.m?js$/i.test(modulePath) || /[\r\n\0]/.test(modulePath)) throw new Error('Choose an absolute local .js or .mjs plugin file. Package names and remote URLs are not supported.')
  let resolved
  try { resolved = realpathSync(modulePath); if (!statSync(resolved).isFile()) throw new Error() } catch { throw new Error('The selected local plugin file does not exist or is not a regular file.') }
  if (!/\.m?js$/i.test(resolved)) throw new Error('The resolved local plugin must be a .js or .mjs file.')
  for (let directory = path.dirname(resolved);;) {
    const manifest = path.join(directory, 'package.json')
    if (existsSync(manifest)) {
      let metadata
      try { metadata = JSON.parse(readFileSync(manifest, 'utf8')) } catch { throw new Error('The selected plugin package has invalid metadata.') }
      if (blockedPluginName(metadata.name)) throw new Error('Marketplace and original agent-preset/settings plugins cannot be loaded as application extensions.')
      break
    }
    const parent = path.dirname(directory)
    if (parent === directory) break
    directory = parent
  }
  return resolved
}

function buildLocalPlugin(input, previous, verifyFile = true) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Plugin configuration must be an object.')
  if (!SLUG.test(input.name ?? '')) throw new Error('Use a plugin name of 1–32 lowercase letters, digits, hyphens or underscores.')
  if (blockedPluginName(input.name)) throw new Error('This original application plugin is not available as an extension.')
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean') throw new Error('Plugin enabled must be a boolean.')
  const suppliedConfig = input.config ?? previous?.config ?? {}
  if (!suppliedConfig || typeof suppliedConfig !== 'object' || Array.isArray(suppliedConfig)) throw new Error('Plugin config must be a JSON object; prefer environment variable references for credentials.')
  const config = mapPluginConfig(suppliedConfig, previous?.config)
  if (JSON.stringify(config).length > 64_000) throw new Error('Plugin config exceeds 64,000 characters.')
  return { id: previous?.id ?? randomUUID(), name: input.name, modulePath: localPluginPath(input.modulePath, verifyFile), enabled: input.enabled !== false, config }
}

function publicPlugin(plugin) {
  return { ...plugin, config: mapPluginConfig(plugin.config, undefined, true), trustedLocalCode: true, requiresRestart: true }
}

/** A local plugin is trusted code, executed by the official loader on restart. */
export function saveLocalPlugin(input) {
  const config = readConfig()
  const previous = input?.id ? config.plugins.find(item => item.id === input.id) : undefined
  if (input?.id && !previous) throw new Error('Local plugin not found.')
  const plugin = buildLocalPlugin(input, previous)
  if (config.plugins.some(item => item.name === plugin.name && item.id !== previous?.id)) throw new Error('Plugin name already exists.')
  config.plugins = config.plugins.filter(item => item.id !== plugin.id).concat(plugin)
  writeAtomic(locations().file, JSON.stringify(config, null, 2))
  return publicPlugin(plugin)
}

export function removeLocalPlugin(id) {
  const config = readConfig()
  if (!config.plugins.some(item => item.id === id)) throw new Error('Local plugin not found.')
  config.plugins = config.plugins.filter(item => item.id !== id)
  writeAtomic(locations().file, JSON.stringify(config, null, 2))
  return { removed: id, requiresRestart: true }
}

function skillFile(name, create = false) {
  if (typeof name !== 'string' || name.length > 100 || !isSkillName(name)) throw new Error('Use a lowercase kebab-case skill name.')
  const root = locations().skills
  if (create) mkdirSync(root, { recursive: true, mode: 0o700 })
  const directory = path.join(root, name)
  if (existsSync(directory) && lstatSync(directory).isSymbolicLink()) throw new Error('Editing linked skill directories is not supported.')
  if (create) mkdirSync(directory, { recursive: true, mode: 0o700 })
  if (existsSync(directory) && path.dirname(realpathSync(directory)) !== realpathSync(root)) throw new Error('Skill path escapes its root.')
  const file = path.join(directory, 'SKILL.md')
  if (existsSync(file) && lstatSync(file).isSymbolicLink()) throw new Error('Editing linked skill files is not supported.')
  return file
}
export function readSkill(name) {
  return { name, content: readFileSync(skillFile(name), 'utf8') }
}
export function saveSkill({ name, content }) {
  if (typeof content !== 'string' || content.length > 128000) throw new Error('A skill must contain at most 128,000 characters.')
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content)
  if (!match) throw new Error('Skill frontmatter with name and description is required.')
  const meta = load(match[1])
  if (meta?.name !== name || typeof meta?.description !== 'string' || !meta.description.trim()) throw new Error('Skill frontmatter must match its name and contain a description.')
  for (const [legacy, canonical] of [['disableModelInvocation', 'disable-model-invocation'], ['modelInvocable', 'disable-model-invocation'], ['userInvocable', 'user-invocable']]) {
    if (Object.hasOwn(meta, legacy)) throw new Error(`Skill frontmatter uses unsupported ${legacy}; use ${canonical}.`)
  }
  for (const key of ['disable-model-invocation', 'user-invocable']) {
    const value = meta[key]
    if (Object.hasOwn(meta, key) && typeof value !== 'boolean' && value !== 1 && value !== 0 && !(typeof value === 'string' && /^(true|false|yes|no|on|off|1|0)$/i.test(value))) throw new Error(`Skill frontmatter ${key} must be a boolean.`)
  }
  writeAtomic(skillFile(name, true), content)
  return { name, saved: true }
}

/** Produce the real DSH MCP overlay; server tools join the native Harness registry on restart. */
export function prepareExtensionsPatch(home) {
  const data = readConfig(home)
  const rows = data.mcpServers.filter(server => server.enabled).map(server => ({
    id: `autoqsar-mcp-${server.id}`,
    name: '@deepseek-ai/dsh-mcp-client',
    config: {
      serverName: server.name,
      transport: server.transport === 'http' ? 'streamable-http' : 'stdio',
      ...(server.transport === 'http' ? { url: server.url, headers: server.headers ?? {} } :
        { command: server.command, args: server.args, env: server.env ?? {} }),
      failOnStartupError: false,
    },
  }))
  rows.push(...data.plugins.filter(plugin => plugin.enabled).map(plugin => ({
    id: `autoqsar-local-${plugin.id}`,
    name: pathToFileURL(localPluginPath(plugin.modulePath, true)).href,
    config: plugin.config,
  })))
  const directory = path.join(home, 'autoqsar')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const patch = path.join(directory, 'mcp.patch.yml')
  writeAtomic(patch, dump(rows.length ? [{ insert: rows }] : []))
  return patch
}
