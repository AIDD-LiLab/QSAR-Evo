import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { load } from 'js-yaml'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import * as FileSystemSkills from '@deepseek-ai/dsh-skill-filesystem'
import * as McpClient from '@deepseek-ai/dsh-mcp-client'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { getExtensions, saveMcpServer, saveLocalPlugin, saveSkill, prepareExtensionsPatch } from '../src/autoqsar/extensions.js'

function temporaryHome(t) {
  const home = mkdtempSync(path.join(tmpdir(), 'autoqsar-real-extension-'))
  const oldHome = process.env.AUTOQSAR_HOME
  process.env.AUTOQSAR_HOME = home
  t.after(() => {
    if (oldHome === undefined) delete process.env.AUTOQSAR_HOME
    else process.env.AUTOQSAR_HOME = oldHome
    rmSync(home, { recursive: true, force: true })
  })
  return home
}

// A real MCP SDK server on an ephemeral loopback port. No external endpoint,
// model, package download, subprocess, or user's credentials participates.
async function localMcp() {
  const sessions = new Map()
  let calls = 0, authenticated = 0
  const http = createServer(async (req, res) => {
    try {
      if (req.headers.authorization !== 'Bearer fixture-only') { res.writeHead(401); res.end(); return }
      authenticated++
      const sid = req.headers['mcp-session-id']
      let connection = sessions.get(sid)
      if (!connection && !sid && req.method === 'POST') {
        const server = new Server({ name: 'local-extension-proof', version: '1.0.0' }, { capabilities: { tools: {} } })
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: randomUUID,
          enableJsonResponse: true,
          onsessioninitialized(id) { sessions.set(id, { server, transport }) },
        })
        server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [{ name: 'echo', description: 'Return a local fixture value.', inputSchema: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'], additionalProperties: false } }] }))
        server.setRequestHandler(CallToolRequestSchema, request => {
          assert.equal(request.params.name, 'echo')
          calls++
          return { content: [{ type: 'text', text: `LOCAL_MCP_OK:${request.params.arguments.value}` }] }
        })
        await server.connect(transport)
        connection = { server, transport }
      }
      if (!connection) { res.writeHead(404); res.end(); return }
      await connection.transport.handleRequest(req, res)
    } catch (error) {
      if (!res.headersSent) res.writeHead(500)
      res.end('Local MCP fixture failed.')
    }
  })
  await new Promise((resolve, reject) => { http.once('error', reject); http.listen(0, '127.0.0.1', resolve) })
  return {
    url: `http://127.0.0.1:${http.address().port}/mcp`,
    calls: () => calls, authenticated: () => authenticated,
    async close() {
      await Promise.all([...sessions.values()].map(connection => connection.server.close()))
      http.closeAllConnections()
      await new Promise(resolve => http.close(resolve))
    },
  }
}

test('saved MCP configuration mounts the real DSH bridge, calls a loopback SDK tool and tears down across restart', { timeout: 20_000 }, async t => {
  const home = temporaryHome(t)
  const local = await localMcp()
  let root
  t.after(async () => { await root?.fiber.dispose(); await local.close() })
  const saved = saveMcpServer({ name: 'local-proof', transport: 'http', url: local.url, headers: { Authorization: 'Bearer fixture-only' } })
  assert.equal(saved.headers.Authorization, '[stored]')
  saveMcpServer({ ...getExtensions().mcpServers[0] })
  const patch = load(readFileSync(prepareExtensionsPatch(home), 'utf8'))
  const config = patch[0].insert[0].config
  assert.equal(config.headers.Authorization, 'Bearer fixture-only')
  for (let cycle = 0; cycle < 2; cycle++) {
    root = new Context()
    await root.plugin(SystemPrompt)
    await root.plugin(ToolRuntime)
    const mounted = await root.plugin(McpClient, { ...config, failOnStartupError: true, reconnect: { enabled: false }, toolCallTimeoutMs: 4_000 })
    assert.deepEqual(root.tools.schemas().map(item => item.name), ['mcp__local-proof__echo'])
    const result = await root.tools.execute({ name: 'mcp__local-proof__echo', callId: `local-call-${cycle}`, arguments: { value: `cycle-${cycle}` }, signal: AbortSignal.timeout(5_000) })
    assert.equal(result.isError, false)
    assert.match(JSON.stringify(result.content), new RegExp(`LOCAL_MCP_OK:cycle-${cycle}`))
    await mounted.dispose()
    assert.deepEqual(root.tools.schemas(), [])
    await root.fiber.dispose()
    root = undefined
  }
  assert.equal(local.calls(), 2)
  assert.ok(local.authenticated() >= 6)
  assert.doesNotMatch(JSON.stringify(getExtensions()), /fixture-only/)
})

test('manually saved Skills enter the actual DSH user catalog and reload after a fresh provider mount', async t => {
  const home = temporaryHome(t)
  const cwd = path.join(home, 'workspace'); mkdirSync(cwd)
  const content = body => `---\nname: experiment-audit\ndescription: Audit experiment input hashes.\n---\n${body}\n`
  saveSkill({ name: 'experiment-audit', content: content('ORIGINAL_SKILL_INSTRUCTIONS') })
  for (let cycle = 0; cycle < 2; cycle++) {
    const root = new Context()
    try {
      await root.plugin(SkillRegistry)
      await root.plugin(FileSystemSkills, { dshHome: home, agentsHome: path.join(home, 'empty-agents'), watch: false })
      const listed = (await root.skills.list({ cwd })).find(skill => skill.name === 'experiment-audit')
      assert.equal(listed.source, 'user-dsh')
      const loaded = await root.skills.get('experiment-audit', { cwd })
      assert.equal(loaded.content, cycle ? 'UPDATED_SKILL_INSTRUCTIONS' : 'ORIGINAL_SKILL_INSTRUCTIONS')
      assert.equal(loaded.resourceBase.path, path.join(home, 'skills', 'experiment-audit'))
    } finally { await root.fiber.dispose() }
    saveSkill({ name: 'experiment-audit', content: content('UPDATED_SKILL_INSTRUCTIONS') })
  }
})

test('a Skill added through the desktop writer invalidates the live DSH catalog without restarting', { timeout: 10_000 }, async t => {
  const home = temporaryHome(t)
  const cwd = path.join(home, 'workspace'); mkdirSync(cwd)
  saveSkill({ name: 'first-skill', content: '---\nname: first-skill\ndescription: First local fixture.\n---\nFIRST\n' })
  const root = new Context()
  try {
    await root.plugin(SkillRegistry)
    await root.plugin(FileSystemSkills, { dshHome: home, agentsHome: path.join(home, 'empty-agents'), watch: true, watchStabilityThresholdMs: 30, watchPollIntervalMs: 20 })
    assert.ok((await root.skills.list({ cwd })).some(skill => skill.name === 'first-skill'))
    saveSkill({ name: 'new-live-skill', content: '---\nname: new-live-skill\ndescription: Added while Harness is running.\n---\nLIVE_SKILL_OK\n' })
    let listed = []
    const deadline = Date.now() + 4_000
    while (Date.now() < deadline) {
      listed = await root.skills.list({ cwd })
      if (listed.some(skill => skill.name === 'new-live-skill')) break
      await delay(50)
    }
    assert.ok(listed.some(skill => skill.name === 'new-live-skill'))
    assert.equal((await root.skills.get('new-live-skill', { cwd })).content, 'LIVE_SKILL_OK')
  } finally { await root.fiber.dispose() }
})

test('a manually configured local module is loaded from the generated overlay by the real Cordis Loader', async t => {
  const home = temporaryHome(t)
  const modulePath = path.join(home, 'local-proof.mjs')
  writeFileSync(modulePath, "export const name = 'local-extension-proof'; export function apply(ctx, config) { ctx.provide('localExtensionProof', { label: config.label, configured: config.apiKey === 'fixture-private-key' }); }\n")
  saveLocalPlugin({ name: 'local-proof', modulePath, config: { label: 'LOCAL_PLUGIN_OK', apiKey: 'fixture-private-key' } })
  const [entry] = load(readFileSync(prepareExtensionsPatch(home), 'utf8'))[0].insert
  const root = new Context()
  try {
    await root.plugin(Loader)
    const id = await root.loader.create({ name: entry.name, config: entry.config })
    await root.loader.await()
    assert.deepEqual(root.get('localExtensionProof'), { label: 'LOCAL_PLUGIN_OK', configured: true })
    await root.loader.remove(id)
    assert.equal(root.get('localExtensionProof'), undefined)
    assert.doesNotMatch(JSON.stringify(getExtensions()), /fixture-private-key/)
  } finally { await root.fiber.dispose() }
})
