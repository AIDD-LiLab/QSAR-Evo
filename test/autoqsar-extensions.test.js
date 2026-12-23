import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { load } from 'js-yaml'
import { getExtensions, saveMcpServer, removeMcpServer, saveLocalPlugin, removeLocalPlugin, saveSkill, readSkill, prepareExtensionsPatch } from '../src/autoqsar/extensions.js'

test('MCP configuration persists, masks secrets, produces a real transport patch and removes cleanly', () => {
  const home = mkdtempSync(path.join(tmpdir(), 'autoqsar-extension-'))
  const previous = process.env.AUTOQSAR_HOME
  process.env.AUTOQSAR_HOME = home
  try {
    const server = saveMcpServer({ name: 'literature', transport: 'http', url: 'https://example.test/mcp', headers: { Authorization: 'Bearer test-secret' } })
    assert.equal(server.headers.Authorization, '[stored]')
    assert.doesNotMatch(JSON.stringify(getExtensions()), /test-secret/)
    saveMcpServer({ ...server, headers: server.headers })
    const patch = load(readFileSync(prepareExtensionsPatch(home), 'utf8'))
    assert.equal(patch[0].insert[0].name, '@deepseek-ai/dsh-mcp-client')
    assert.equal(patch[0].insert[0].config.transport, 'streamable-http')
    assert.equal(patch[0].insert[0].config.headers.Authorization, 'Bearer test-secret')
    assert.throws(() => saveMcpServer({ name: 'literature', transport: 'stdio', command: 'node' }), /already exists/)
    assert.throws(() => saveMcpServer({ name: 'unsafe', transport: 'http', url: 'https://example.test/?token=secret' }), /headers/)
    assert.throws(() => saveMcpServer({ name: 'unsafe', transport: 'http', url: 'https://example.test/#secret' }), /fragment/)
    assert.throws(() => saveMcpServer({ ...server, enabled: 'false' }), /boolean/)
    assert.throws(() => saveMcpServer({ ...server, headers: { 'invalid header': 'fixture' } }), /header/)
    saveMcpServer({ ...server, enabled: false })
    assert.deepEqual(load(readFileSync(prepareExtensionsPatch(home), 'utf8')), [])
    assert.equal(getExtensions().mcpServers[0].enabled, false)
    saveMcpServer({ ...getExtensions().mcpServers[0], enabled: true })
    assert.equal(load(readFileSync(prepareExtensionsPatch(home), 'utf8'))[0].insert[0].config.headers.Authorization, 'Bearer test-secret')
    removeMcpServer(server.id)
    assert.equal(getExtensions().mcpServers.length, 0)
    assert.deepEqual(load(readFileSync(prepareExtensionsPatch(home), 'utf8')), [])
  } finally {
    if (previous === undefined) delete process.env.AUTOQSAR_HOME
    else process.env.AUTOQSAR_HOME = previous
    rmSync(home, { recursive: true, force: true })
  }
})

test('skill authoring round trips an actual DSH skill and refuses traversal and mismatched metadata', () => {
  const home = mkdtempSync(path.join(tmpdir(), 'autoqsar-skill-'))
  const previous = process.env.AUTOQSAR_HOME
  process.env.AUTOQSAR_HOME = home
  try {
    const content = '---\nname: experiment-audit\ndescription: Audit experiment inputs.\n---\nCheck input hashes.\n'
    saveSkill({ name: 'experiment-audit', content })
    assert.equal(readSkill('experiment-audit').content, content)
    assert.deepEqual(getExtensions().skills, [{ name: 'experiment-audit' }])
    assert.throws(() => readSkill('../credentials'))
    assert.throws(() => saveSkill({ name: 'mismatch', content }), /frontmatter/)
    for (const name of ['a--b', 'a-', 'a_b']) assert.throws(() => saveSkill({ name, content: content.replace('experiment-audit', name) }), /kebab/)
    assert.throws(() => saveSkill({ name: 'experiment-audit', content: content.replace('description:', 'userInvocable: true\ndescription:') }), /unsupported/)
    assert.throws(() => saveSkill({ name: 'experiment-audit', content: content.replace('description:', 'user-invocable: maybe\ndescription:') }), /boolean/)
  } finally {
    if (previous === undefined) delete process.env.AUTOQSAR_HOME
    else process.env.AUTOQSAR_HOME = previous
    rmSync(home, { recursive: true, force: true })
  }
})

test('stored MCP environment secrets survive masked edits, and malformed saved state is never activated', () => {
  const home = mkdtempSync(path.join(tmpdir(), 'autoqsar-extension-state-'))
  const previous = process.env.AUTOQSAR_HOME
  process.env.AUTOQSAR_HOME = home
  try {
    const first = saveMcpServer({ name: 'local-tool', transport: 'stdio', command: 'node', args: ['fixture.mjs'], env: { TOKEN: 'fixture-token' } })
    assert.equal(first.env.TOKEN, '[stored]')
    saveMcpServer({ ...first })
    const config = load(readFileSync(prepareExtensionsPatch(home), 'utf8'))[0].insert[0].config
    assert.equal(config.env.TOKEN, 'fixture-token')
    assert.deepEqual(config.args, ['fixture.mjs'])
    assert.throws(() => saveMcpServer({ name: 'another', transport: 'stdio', command: 'node', env: { TOKEN: '[stored]' } }), /requires a value/)
    assert.throws(() => saveMcpServer({ name: 'another', transport: 'stdio', command: 'node', env: { toString: '[stored]' } }), /requires a value/)
    assert.throws(() => saveMcpServer({ ...first, env: { 'A=B': 'fixture' } }), /environment/)
    const file = path.join(home, 'autoqsar', 'extensions.json')
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    writeFileSync(file, '{"TOKEN":"fixture-secret-IN-DAMAGED-JSON",broken}')
    assert.throws(() => getExtensions(), error => /cannot be read/.test(error.message) && !JSON.stringify(error).includes('fixture-secret') && !error.cause)
    writeFileSync(file, JSON.stringify({ ...saved, version: 2 }))
    assert.throws(() => prepareExtensionsPatch(home), /Unsupported/)
    writeFileSync(file, JSON.stringify({ ...saved, mcpServers: [{ ...saved.mcpServers[0], transport: 'unknown' }] }))
    assert.throws(() => prepareExtensionsPatch(home), /transport/)
    writeFileSync(file, JSON.stringify({ ...saved, mcpServers: [saved.mcpServers[0], saved.mcpServers[0]] }))
    assert.throws(() => prepareExtensionsPatch(home), /duplicate/)
    writeFileSync(file, JSON.stringify(saved))
    assert.equal(getExtensions().mcpServers[0].id, first.id)
    assert.doesNotMatch(JSON.stringify(getExtensions()), /fixture-token/)
  } finally {
    if (previous === undefined) delete process.env.AUTOQSAR_HOME
    else process.env.AUTOQSAR_HOME = previous
    rmSync(home, { recursive: true, force: true })
  }
})

test('local plugins preserve secret configuration through masked edits, coexist with MCP and require explicit existing local files', () => {
  const home = mkdtempSync(path.join(tmpdir(), 'autoqsar-local-plugin-'))
  const previous = process.env.AUTOQSAR_HOME
  process.env.AUTOQSAR_HOME = home
  try {
    const modulePath = path.join(home, 'fixture.mjs')
    writeFileSync(modulePath, 'export function apply() {}\n')
    saveMcpServer({ name: 'keep-mcp', transport: 'stdio', command: 'node', env: { TOKEN: 'mcp-fixture-secret' } })
    const plugin = saveLocalPlugin({ name: 'local-proof', modulePath, config: { label: 'visible', apiKeyEnv: 'PLUGIN_KEY', nested: { password: 'plugin-fixture-secret' }, env: { TOKEN: 'another-fixture-secret' } } })
    assert.equal(plugin.trustedLocalCode, true)
    assert.equal(plugin.config.nested.password, '[stored]')
    assert.equal(plugin.config.env, '[stored]')
    assert.equal(plugin.config.apiKeyEnv, 'PLUGIN_KEY')
    assert.doesNotMatch(JSON.stringify(getExtensions()), /fixture-secret/)
    saveLocalPlugin({ ...plugin, config: { ...plugin.config, label: 'edited' } })
    const rows = load(readFileSync(prepareExtensionsPatch(home), 'utf8'))[0].insert
    assert.equal(rows.length, 2)
    const row = rows.find(item => item.id.startsWith('autoqsar-local-'))
    assert.ok(row.name.startsWith('file:'))
    assert.equal(row.config.nested.password, 'plugin-fixture-secret')
    assert.equal(row.config.env.TOKEN, 'another-fixture-secret')
    assert.equal(row.config.label, 'edited')
    for (const invalid of ['https://example.test/plugin.js', '@deepseek-ai/dsh-agent-presets', 'relative.mjs', path.join(home, 'missing.mjs')]) assert.throws(() => saveLocalPlugin({ name: 'invalid', modulePath: invalid }), /local|exist/)
    assert.throws(() => saveLocalPlugin({ name: 'invalid', modulePath, config: { password: '[stored]' } }), /requires a value/)
    const blocked = path.join(home, 'blocked'); mkdirSync(blocked)
    writeFileSync(path.join(blocked, 'package.json'), JSON.stringify({ name: 'dshmarket' }))
    writeFileSync(path.join(blocked, 'index.js'), 'export function apply() {}\n')
    assert.throws(() => saveLocalPlugin({ name: 'blocked', modulePath: path.join(blocked, 'index.js') }), /Marketplace/)
    const reloaded = getExtensions().plugins[0]
    saveLocalPlugin({ ...reloaded, enabled: false })
    assert.equal(load(readFileSync(prepareExtensionsPatch(home), 'utf8'))[0].insert.length, 1)
    rmSync(modulePath)
    assert.equal(getExtensions().plugins[0].enabled, false, 'disabled missing files remain removable through the UI')
    removeLocalPlugin(plugin.id)
    assert.equal(getExtensions().plugins.length, 0)
    assert.equal(getExtensions().mcpServers.length, 1)
    // Safe recovery can inspect and remove an enabled missing or corrupted path;
    // the ordinary application overlay still refuses to activate it.
    writeFileSync(modulePath, 'export function apply() {}\n')
    const recovery = saveLocalPlugin({ name: 'recoverable', modulePath })
    rmSync(modulePath)
    assert.equal(getExtensions().plugins[0].enabled, true)
    assert.throws(() => prepareExtensionsPatch(home), /does not exist/)
    const file = path.join(home, 'autoqsar', 'extensions.json')
    const stored = JSON.parse(readFileSync(file, 'utf8'))
    stored.plugins[0].modulePath = 'invalid-relative-module.js'
    writeFileSync(file, JSON.stringify(stored))
    assert.equal(getExtensions().plugins[0].id, recovery.id)
    assert.throws(() => prepareExtensionsPatch(home), /absolute local/)
    removeLocalPlugin(recovery.id)
    assert.equal(getExtensions().plugins.length, 0)
  } finally {
    if (previous === undefined) delete process.env.AUTOQSAR_HOME
    else process.env.AUTOQSAR_HOME = previous
    rmSync(home, { recursive: true, force: true })
  }
})
