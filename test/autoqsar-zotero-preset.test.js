import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { load } from 'js-yaml'
import { Context } from '@deepseek-ai/cordis'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as McpClient from '@deepseek-ai/dsh-mcp-client'
import { MCP_PRESETS, getExtensions, prepareExtensionsPatch, saveMcpServer } from '../src/autoqsar/extensions.js'
import { literatureNote, literatureStatus, visibleToolNames } from '../src/autoqsar/literature.js'

const FAKE_ZOTERO = fileURLToPath(new URL('./fixtures/fake-zotero-mcp.mjs', import.meta.url))

// Paper: IDEA "retrieves literature through the Zotero library tool interface (Zotero MCP)". The application
// cannot ship a Zotero server, so it offers a one-click preset for the standard one and reports whether it
// is actually connected.
test('the Zotero preset is offered as data, is immutable, and saves nothing by itself', () => {
  const home = mkdtempSync(path.join(tmpdir(), 'autoqsar-zotero-'))
  const previous = process.env.AUTOQSAR_HOME
  process.env.AUTOQSAR_HOME = home
  try {
    const { presets, mcpServers } = getExtensions()
    assert.deepEqual(mcpServers, [], 'Listing presets stores nothing')
    assert.deepEqual(presets.map(preset => preset.id), ['zotero'])
    const [zotero] = presets
    assert.deepEqual({ name: zotero.name, transport: zotero.transport, command: zotero.command, args: zotero.args, env: zotero.env }, { name: 'zotero', transport: 'stdio', command: 'zotero-mcp', args: ['serve'], env: { ZOTERO_LOCAL: 'true' } })
    zotero.args.push('--tamper'); zotero.env.INJECTED = '1'
    assert.deepEqual(getExtensions().presets[0].args, ['serve'], 'A caller cannot change the shared preset')
    assert.ok(Object.isFrozen(MCP_PRESETS[0]))
  } finally {
    if (previous === undefined) delete process.env.AUTOQSAR_HOME; else process.env.AUTOQSAR_HOME = previous
    rmSync(home, { recursive: true, force: true })
  }
})

test('saving the preset yields a real stdio MCP server whose tools IDEA recognizes as the Zotero library', () => {
  const home = mkdtempSync(path.join(tmpdir(), 'autoqsar-zotero-save-'))
  const previous = process.env.AUTOQSAR_HOME
  process.env.AUTOQSAR_HOME = home
  try {
    // The form submits the preset's fields without its preset id, exactly as a hand-typed server would.
    const { id: _presetId, ...fields } = getExtensions().presets[0]
    const saved = saveMcpServer({ ...fields, enabled: true })
    assert.equal(saved.name, 'zotero')
    const patch = load(readFileSync(prepareExtensionsPatch(home), 'utf8'))
    assert.deepEqual(patch[0].insert[0].config, { serverName: 'zotero', transport: 'stdio', command: 'zotero-mcp', args: ['serve'], env: { ZOTERO_LOCAL: 'true' }, failOnStartupError: false })
    // The Harness MCP client publishes tools as mcp__<serverName>__<rawName>.
    const published = ['search_items', 'get_item_fulltext', 'search_collections'].map(name => `mcp__${saved.name}__${name}`)
    assert.deepEqual(literatureStatus([...published, 'web_search']).zotero, published.slice().sort())
    assert.throws(() => saveMcpServer({ ...fields, enabled: true }), /already exists/)
  } finally {
    if (previous === undefined) delete process.env.AUTOQSAR_HOME; else process.env.AUTOQSAR_HOME = previous
    rmSync(home, { recursive: true, force: true })
  }
})

test('a saved Zotero server mounts through the real MCP client and IDEA is told it is connected', { timeout: 30_000 }, async t => {
  const home = mkdtempSync(path.join(tmpdir(), 'autoqsar-zotero-live-'))
  const previous = process.env.AUTOQSAR_HOME
  process.env.AUTOQSAR_HOME = home
  let root
  t.after(async () => {
    await root?.fiber.dispose()
    if (previous === undefined) delete process.env.AUTOQSAR_HOME; else process.env.AUTOQSAR_HOME = previous
    rmSync(home, { recursive: true, force: true })
  })
  // The preset's name and transport, with the launch command swapped for a local stand-in server.
  const { id: _presetId, ...fields } = getExtensions().presets[0]
  saveMcpServer({ ...fields, command: process.execPath, args: [FAKE_ZOTERO], env: {}, enabled: true })
  const config = load(readFileSync(prepareExtensionsPatch(home), 'utf8'))[0].insert[0].config
  root = new Context()
  await root.plugin(SystemPrompt)
  await root.plugin(ToolRuntime)
  // Before the server is mounted nothing is claimed.
  assert.match(literatureNote(literatureStatus(visibleToolNames(root.tools))), /Zotero tools: none exposed to this dispatch/)
  await root.plugin(McpClient, { ...config, failOnStartupError: true, reconnect: { enabled: false }, toolCallTimeoutMs: 10_000 })
  const names = visibleToolNames(root.tools)
  assert.deepEqual(names, ['mcp__zotero__zotero_search_items'])
  assert.deepEqual(literatureStatus(names).zotero, names)
  assert.match(literatureNote(literatureStatus(names)), /Zotero tools: 1 exposed \(mcp__zotero__zotero_search_items\)\. For literature questions, search these library tools first\./)
  const result = await root.tools.execute({ name: names[0], callId: 'zotero-call', arguments: { query: 'pxr activity' }, signal: AbortSignal.timeout(10_000) })
  assert.equal(result.isError, false)
  assert.match(JSON.stringify(result.content), /ZOTERO_FIXTURE_ITEM:pxr activity/)
})
