import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { ClaudeCodeAdapter, probeClaude, resolveClaudeExecutable, runClaudeProcess } from '../src/autoqsar/claude-code-adapter.js'

const options = { provider: 'claude-code', model: 'sonnet', system: 'Use research roles and outbox.', messages: [{ role: 'user', content: [{ type: 'text', text: 'Run the next research step.' }] }], tools: [{ name: 'qsar_execute', description: 'Run the authorized research task.', parameters: { type: 'object', additionalProperties: false, required: ['prompt'], properties: { prompt: { type: 'string' } } } }] }
const config = () => ({ enabled: true, executable: process.execPath, model: 'sonnet', timeoutSeconds: 30 })
const response = (envelope = { text: 'Ready.', tool_calls: [] }, extra = {}) => ({ stdout: JSON.stringify({ type: 'result', subtype: 'success', is_error: false, structured_output: envelope, usage: { input_tokens: 4, output_tokens: 2, cache_read_input_tokens: 9, cache_creation_input_tokens: 1 }, ...extra }), stderr: '', code: 0 })
const collect = async iterable => { const items = []; for await (const item of iterable) items.push(item); return items }

test('Claude bridge preserves host context and results while disabling all CLI execution surfaces', async () => {
  let captured
  const adapter = new ClaudeCodeAdapter(config, { runner: async request => { captured = request; assert.equal(fs.existsSync(request.cwd), true); return response({ text: 'Dispatching the research role.', tool_calls: [{ name: 'qsar_execute', arguments: '{"prompt":"Fit the approved candidate."}' }] }) } })
  const full = { ...options, messages: [...options.messages, { role: 'assistant', content: [{ type: 'reasoning', text: 'Historical reasoning.' }, { type: 'tool-call', id: 'old-call', name: 'qsar_execute', arguments: '{"prompt":"Earlier task"}' }] }, { role: 'user', content: [{ type: 'tool-result', toolCallId: 'old-call', content: [{ type: 'text', text: 'Completed result.' }] }] }] }
  const chunks = await collect(adapter.stream(full))
  const input = JSON.parse(captured.input)
  assert.equal(input.host_system, options.system)
  assert.deepEqual(input.messages, full.messages)
  assert.deepEqual(input.tools, options.tools)
  assert.equal(captured.args.includes(full.system), false)
  assert.equal(captured.args[captured.args.indexOf('--tools') + 1], '')
  for (const flag of ['-p', '--safe-mode', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands', '--no-chrome', '--json-schema']) assert.ok(captured.args.includes(flag))
  assert.equal(captured.args[captured.args.indexOf('--mcp-config') + 1], '{"mcpServers":{}}')
  assert.equal(captured.args[captured.args.indexOf('--permission-mode') + 1], 'dontAsk')
  assert.equal(captured.args[captured.args.indexOf('--permission-prompts') + 1], 'none')
  assert.equal(captured.args.includes('--bare'), false)
  assert.equal(captured.args.some(value => /bypassPermissions|dangerously-skip/.test(value)), false)
  assert.equal(fs.existsSync(captured.cwd), false)
  const call = chunks.find(item => item.type === 'block-end' && item.block.type === 'tool-call').block
  assert.equal(call.name, 'qsar_execute')
  assert.deepEqual(JSON.parse(call.arguments), { prompt: 'Fit the approved candidate.' })
  assert.match(call.id, /^claude-/)
  assert.deepEqual(chunks.at(-2), { type: 'usage', usage: { inputTokens: 4, outputTokens: 2, cacheReadTokens: 9, cacheWriteTokens: 1 } })
  assert.deepEqual(chunks.at(-1), { type: 'finish', reason: { kind: 'tool-calls' } })
  assert.equal(adapter.providerRetryPolicy().maxRetries, 0)
})

test('all tool calls are checked before any text or calls are emitted', async () => {
  for (const badCall of [{ name: 'Bash', arguments: '{}' }, { name: 'qsar_execute', arguments: 'oops' }, { name: 'qsar_execute', arguments: '[]' }, { name: 'qsar_execute', arguments: '{"prompt":12}' }, { name: 'qsar_execute', arguments: '{"prompt":"ok","unexpected":true}' }]) {
    const adapter = new ClaudeCodeAdapter(config, { runner: async () => response({ text: 'No partial output.', tool_calls: [{ name: 'qsar_execute', arguments: '{"prompt":"valid"}' }, badCall] }) })
    const emitted = []
    await assert.rejects(async () => { for await (const item of adapter.stream(options)) emitted.push(item) }, /tool.*(available|arguments)/)
    assert.deepEqual(emitted, [])
  }
})

test('invalid result envelopes cannot become success or tool execution', async () => {
  for (const reply of [response(undefined, { subtype: 'error_max_turns' }), response(undefined, { is_error: true }), response(undefined, { structured_output: undefined, result: '{"text":"fake"}' }), response({ text: 'No tool field.' }), response({ text: '', tool_calls: [] }), { stdout: 'Bearer secret-account-value', stderr: 'secret-key', code: 1 }]) {
    const adapter = new ClaudeCodeAdapter(config, { runner: async () => reply })
    await assert.rejects(collect(adapter.stream(options)), cause => !cause.message.includes('secret') && /Claude Code/.test(cause.message))
  }
})

test('images, binary blocks and excessive inputs fail before starting Claude', async () => {
  let calls = 0
  const adapter = new ClaudeCodeAdapter(config, { runner: async () => { calls++; return response() } })
  for (const content of [[{ type: 'image', attachment: {} }], [{ type: 'tool-result', toolCallId: 'image-result', content: [{ type: 'image', attachment: {} }] }], [{ type: 'binary', data: '...' }], [{ type: 'text', text: 'x'.repeat(4 * 1024 * 1024) }]]) await assert.rejects(collect(adapter.stream({ ...options, messages: [{ role: 'user', content }] })), /text only|Unsupported|4 MiB/)
  assert.equal(calls, 0)
})

test('prepared calls capture configuration and stop on either generation or request cancellation', async () => {
  let current = config(), captured
  const adapter = new ClaudeCodeAdapter(() => current, { runner: async request => { captured = request; return response() } })
  const prepared = await adapter.prepareCall('claude-code', 'sonnet')
  current = { ...config(), executable: path.join(os.tmpdir(), 'replacement.exe'), model: 'opus', timeoutSeconds: 900 }
  await collect(prepared.stream(options))
  assert.equal(captured.executable, process.execPath)
  assert.equal(captured.timeoutMs, 30000)
  assert.equal(captured.args[captured.args.indexOf('--model') + 1], 'sonnet')
  for (const location of ['generation', 'request']) {
    const controller = new AbortController()
    let started = false
    current = { ...config(), ...(location === 'generation' ? { signal: controller.signal } : {}) }
    const blocked = new ClaudeCodeAdapter(() => current, { runner: async request => { started = true; await new Promise(resolve => request.signal.addEventListener('abort', resolve, { once: true })); return response() } })
    const running = collect(blocked.stream({ ...options, ...(location === 'request' ? { signal: controller.signal } : {}) }))
    assert.equal(started, true)
    controller.abort()
    await assert.rejects(running, { code: 'ABORT_ERR' })
  }
  current = { ...config(), enabled: false }
  await assert.rejects(adapter.listModels(), { code: 'CLAUDE_DISABLED' })
  await assert.rejects(collect(adapter.stream(options)), { code: 'CLAUDE_DISABLED' })
})

test('model metadata is text-only and selected models remain editable', async () => {
  const adapter = new ClaudeCodeAdapter(() => ({ ...config(), model: 'claude-sonnet-4-6' }))
  assert.equal((await adapter.listModels())[0].id, 'claude-sonnet-4-6')
  assert.deepEqual((await adapter.resolveModel('claude-code', 'opus')).inputModalities, ['text'])
  await assert.rejects(adapter.resolveModel('claude-code', '--dangerous-model'), { code: 'CLAUDE_MODEL' })
})

test('status probe returns only safe status, never account, raw errors, or secrets', async () => {
  const calls = []
  const runner = async request => { calls.push(request); return calls.length === 1 ? { stdout: '2.1.100 (Claude Code)', stderr: '', code: 0 } : { stdout: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'private@example.test', accessToken: 'private-token', apiProvider: 'firstParty' }), stderr: 'private-error', code: 0 } }
  assert.deepEqual(await probeClaude({ executable: process.execPath, runner }), { installed: true, authState: 'signed-in', version: '2.1.100', authMethod: 'claude.ai' })
  assert.deepEqual(calls.map(call => call.args), [['--version'], ['--safe-mode', 'auth', 'status', '--json']])
  assert.equal(calls.some(call => call.args.includes('-p')), false)
  assert.ok(calls.every(call => !fs.existsSync(call.cwd)))
  assert.deepEqual(await probeClaude({}), { installed: false, authState: 'unavailable' })
  assert.deepEqual(await probeClaude({ executable: process.execPath, runner: async request => request.args.includes('--version') ? { stdout: '2.1.100', code: 0 } : { stdout: '{"loggedIn":false}', code: 1 } }), { installed: true, authState: 'signed-out', version: '2.1.100' })
  assert.deepEqual(await probeClaude({ executable: process.execPath, runner: async request => request.args.includes('--version') ? { stdout: '2.1.100', code: 0 } : { stdout: '{"loggedIn":true}', code: 2 } }), { installed: true, authState: 'unavailable', version: '2.1.100' })
  assert.deepEqual(await probeClaude({ executable: process.execPath, runner: async () => { throw new Error('secret-token') } }), { installed: true, authState: 'unavailable' })
})

test('executable resolution rejects shell commands and shims', () => {
  assert.equal(resolveClaudeExecutable('claude -p'), null)
  assert.equal(resolveClaudeExecutable(path.join(os.tmpdir(), 'claude.cmd')), null)
  assert.equal(resolveClaudeExecutable(path.join(os.tmpdir(), 'claude.ps1')), null)
  assert.equal(resolveClaudeExecutable(process.execPath), fs.realpathSync(process.execPath))
})

test('subprocess uses stdin safely and preserves official auth without exposing its value', { timeout: 15000 }, async () => {
  const saved = process.env.ANTHROPIC_API_KEY
  process.env.ANTHROPIC_API_KEY = 'test-private-key'
  try {
    const result = await runClaudeProcess({ executable: process.execPath, args: ['-e', 'let data="";process.stdin.on("data",v=>data+=v);process.stdin.on("end",()=>console.log(JSON.stringify({data,hasApiKey:!!process.env.ANTHROPIC_API_KEY,safeMode:process.env.CLAUDE_CODE_SAFE_MODE})))'], input: 'Unicode \u7814\u7a76; $(must not execute)', timeoutMs: 5000 })
    assert.equal(result.code, 0)
    assert.deepEqual(JSON.parse(result.stdout), { data: 'Unicode \u7814\u7a76; $(must not execute)', hasApiKey: true, safeMode: '1' })
    assert.equal(result.stdout.includes('test-private-key'), false)
    await assert.rejects(runClaudeProcess({ executable: process.execPath, args: ['-e', 'process.stdout.write("x".repeat(5*1024*1024));setInterval(()=>{},1000)'], timeoutMs: 5000 }), { code: 'CLAUDE_OUTPUT_LIMIT' })
  } finally { if (saved === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = saved }
})

test('timeout and abort reap the subprocess and its child before returning', { timeout: 20000 }, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qsar-cli-cancel-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  for (const kind of ['timeout', 'abort']) {
    const marker = path.join(directory, `${kind}.json`)
    const controller = new AbortController()
    const fixture = 'const fs=require("node:fs"),{spawn}=require("node:child_process");const child=spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore",windowsHide:true});fs.writeFileSync(process.argv[1],JSON.stringify([process.pid,child.pid]));setInterval(()=>{},1000)'
    const pending = runClaudeProcess({ executable: process.execPath, args: ['-e', fixture, marker], signal: controller.signal, timeoutMs: kind === 'timeout' ? 700 : 7000 })
    // Attach the rejection assertion immediately, before the timer can fire.
    const rejected = assert.rejects(pending, { code: kind === 'timeout' ? 'CLAUDE_TIMEOUT' : 'ABORT_ERR' })
    const deadline = Date.now() + 5000
    while (!fs.existsSync(marker) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(fs.existsSync(marker), true)
    if (kind === 'abort') controller.abort()
    await rejected
    for (const pid of JSON.parse(fs.readFileSync(marker, 'utf8'))) assert.throws(() => process.kill(pid, 0), cause => cause.code === 'ESRCH')
  }
})
