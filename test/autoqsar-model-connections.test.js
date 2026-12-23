import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'node:http'
import test from 'node:test'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { supportedProtocols } from '@deepseek-ai/dsh-llm-pi-ai'
import { runAutoqsar } from './helpers/required-recorder.mjs'
import { getResearchStore } from '../src/autoqsar/research-store.js'
import { getRecorder } from '../src/autoqsar/recorder.js'

const protocols = ['openai-completions', 'openai-responses', 'anthropic-messages']
const pause = () => new Promise(resolve => setTimeout(resolve, 5))
async function until(predicate, description) {
  const end = Date.now() + 10_000
  while (!await predicate()) { if (Date.now() > end) throw new Error(`Timed out: ${description}`); await pause() }
}
function streamResponse(response, api, model, action, id) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
  const send = (type, value) => response.write(`${type ? `event: ${type}\n` : ''}data: ${JSON.stringify(value)}\n\n`)
  const tool = typeof action !== 'string'
  if (api === 'openai-completions') {
    const delta = tool ? { role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name: action.name, arguments: JSON.stringify(action.args) } }] } : { role: 'assistant', content: action }
    send('', { id: `chat_${id}`, object: 'chat.completion.chunk', model, created: 1, choices: [{ index: 0, delta, finish_reason: null }] })
    send('', { id: `chat_${id}`, object: 'chat.completion.chunk', model, created: 1, choices: [{ index: 0, delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })
    response.write('data: [DONE]\n\n')
  } else if (api === 'anthropic-messages') {
    send('message_start', { type: 'message_start', message: { id: `msg_${id}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } } })
    send('content_block_start', { type: 'content_block_start', index: 0, content_block: tool ? { type: 'tool_use', id, name: action.name, input: {} } : { type: 'text', text: '' } })
    send('content_block_delta', { type: 'content_block_delta', index: 0, delta: tool ? { type: 'input_json_delta', partial_json: JSON.stringify(action.args) } : { type: 'text_delta', text: action } })
    send('content_block_stop', { type: 'content_block_stop', index: 0 })
    send('message_delta', { type: 'message_delta', delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } })
    send('message_stop', { type: 'message_stop' })
  } else {
    const item = tool ? { id: `fc_${id}`, type: 'function_call', call_id: id, name: action.name, arguments: JSON.stringify(action.args), status: 'completed' } : { id: `msg_${id}`, type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: action, annotations: [] }] }
    send('response.created', { type: 'response.created', response: { id: `resp_${id}`, model, status: 'in_progress', output: [] } })
    send('response.output_item.added', { type: 'response.output_item.added', output_index: 0, item: tool ? { ...item, arguments: '', status: 'in_progress' } : { ...item, content: [], status: 'in_progress' } })
    send(tool ? 'response.function_call_arguments.delta' : 'response.output_text.delta', { type: tool ? 'response.function_call_arguments.delta' : 'response.output_text.delta', output_index: 0, item_id: item.id, content_index: 0, delta: tool ? item.arguments : action })
    send('response.output_item.done', { type: 'response.output_item.done', output_index: 0, item })
    send('response.completed', { type: 'response.completed', response: { id: `resp_${id}`, model, status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15, input_tokens_details: { cached_tokens: 0 } } } })
  }
  response.end()
}

test('shipped configurable adapters send exact custom addresses and models through real ORCHESTRATOR, child tools and independent Recorder', { timeout: 60_000 }, async t => {
  assert.deepEqual(supportedProtocols(), protocols)
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'autoqsar-model-connections-'))
  const home = path.join(directory, 'home'), workspace = path.join(directory, 'workspace')
  fs.mkdirSync(workspace)
  const envNames = ['DSH_HOME', 'AUTOQSAR_HOME', 'AUTOQSAR_DESKTOP_PLUGIN', 'AUTOQSAR_CAPTURE_PLUGIN', 'DSH_TELEMETRY_DISABLED']
  const originalEnv = new Map(envNames.map(name => [name, process.env[name]]))
  const originalFetch = globalThis.fetch
  const requests = [], errors = [], handles = []
  let runtime, recorder, blockedRequests = 0, count = 0
  const server = createServer(async (request, response) => {
    try {
      let raw = ''
      for await (const chunk of request) raw += chunk
      const body = JSON.parse(raw)
      requests.push({ url: request.url, body, authorization: request.headers.authorization, apiKey: request.headers['x-api-key'] })
      if (request.url === '/recorder/v1/chat/completions') {
        response.writeHead(200, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ status: 'skip', records: [] }) } }] }))
        return
      }
      const api = protocols.find(value => request.url.startsWith(`/${value}/`))
      assert.ok(api, 'Only explicitly configured mock paths are used')
      assert.equal(body.model, `fixture-${api}`)
      assert.equal(body.stream, true)
      const names = (body.tools ?? []).map(tool => tool.function?.name ?? tool.name)
      const main = names.includes('qsar_idea')
      const child = !main && names.includes('qsar_project_read')
      const messages = body.messages ?? body.input ?? []
      const hasResult = messages.some(message => message.role === 'tool' || message.type === 'function_call_output' || message.content?.some?.(block => block.type === 'tool_result'))
      let action = 'MODEL_CONNECTION_AUXILIARY'
      if (main) action = hasResult ? 'MODEL_CONNECTION_MAIN_DONE' : { name: 'qsar_idea', args: { description: 'Local protocol fixture', prompt: 'Read this project contract with qsar_project_read, then return MODEL_CONNECTION_CHILD_DONE. This is a local transport test; do not run research or commands.' } }
      else if (child) action = hasResult ? 'MODEL_CONNECTION_CHILD_DONE' : { name: 'qsar_project_read', args: {} }
      streamResponse(response, api, body.model, action, `local_${++count}`)
    } catch (error) { errors.push(error); response.writeHead(500); response.end('Local fixture rejected request') }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  globalThis.fetch = (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
    if (url.origin !== origin) { blockedRequests++; throw new Error('Non-local network is forbidden in this model fixture.') }
    return originalFetch(input, init)
  }
  t.after(async () => {
    try {
      recorder?.stop()
      for (const handle of handles.reverse()) await handle.dispose()
      await runtime?.shutdown.shutdown(0)
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
    } finally {
      globalThis.fetch = originalFetch
      for (const [key, value] of originalEnv) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
      fs.rmSync(directory, { recursive: true, force: true })
    }
  })
  const store = getResearchStore({ home }), project = store.ensureProject(workspace)
  recorder = getRecorder({ store })
  recorder.configure({ baseUrl: `${origin}/recorder/v1`, model: 'independent-recorder-model', apiKey: 'fixture-recorder-only', batchMinEvents: 1 })
  runtime = await runAutoqsar({ home })
  const { ctx } = runtime
  const childSessions = new Map()
  ctx.on('session/event', session => { if (session.header.parentSession) childSessions.set(session.id, session) })
  for (const api of protocols) {
    const route = `lab-${api}`, keyRef = `FIXTURE_${api.toUpperCase().replaceAll('-', '_')}_KEY`, model = `fixture-${api}`
    const namespace = ctx.settings.describe().find(item => item.ns === 'llm-pi-ai')
    const beforeConnection = ctx.agentDefaultModel.currentSelection()
    assert.ok(namespace, 'The shipped composition really mounts the multi-provider adapter')
    const baseURL = `${origin}/${api}${api === 'anthropic-messages' ? '' : '/v1'}`
    await ctx.settings.mutate('llm-pi-ai', [{ op: 'set', path: ['providers', route], value: { displayName: `Fixture ${api}`, api, baseURL, apiKeyEnv: keyRef, models: [{ id: model, contextWindow: 65_536, maxTokens: 512 }], retryPolicy: { mode: 'normal', maxRetries: 0 } } }], namespace.revision)
    await ctx.credentials.set(keyRef, `fixture-key-${api}`)
    await until(async () => { try { return (await ctx.llm.listModels(route)).some(item => item.id === model) } catch { return false } }, `registration of ${route}`)
    assert.deepEqual(ctx.agentDefaultModel.currentSelection(), beforeConnection, 'Saving a connection never switches the selected model implicitly')
    await ctx.agentDefaultModel.saveSelection({ provider: route, model })
    const selection = ctx.agentDefaultModel.currentSelection()
    assert.equal(selection.provider, route)
    assert.equal(selection.model, model)
    const handle = await ctx.agents.create({ sessionId: `main-${api}`, meta: { cwd: workspace, agentPreset: 'autoqsar-evo' }, agentOptions: { ...selection, maxTokens: 512 }, setup: agentCtx => ctx.agentPresets.mount(agentCtx, 'autoqsar-evo').then(() => undefined) })
    handles.push(handle)
    handle.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Run the local connection fixture through the IDEA child. Do not run any experiments.' }] }))
    await handle.agent.whenIdle()
    await recorder.checkpoint(project.id, { force: true })
    assert.equal(errors.length, 0, errors[0]?.stack)
    assert.match(JSON.stringify(handle.agent.session.events), /MODEL_CONNECTION_MAIN_DONE/, `${api} completed a real ORCHESTRATOR loop`)
    assert.match(JSON.stringify(handle.agent.session.events), /MODEL_CONNECTION_CHILD_DONE/, `${api} received the actual child result`)
    const calls = requests.filter(item => item.body.model === model && item.body.tools?.length)
    assert.equal(calls.length, 4, 'Two ORCHESTRATOR and two child model steps crossed the actual HTTP adapter')
    assert.ok(calls.every(item => item.authorization === `Bearer fixture-key-${api}` || item.apiKey === `fixture-key-${api}`))
    const endpoint = api === 'openai-completions' ? 'chat/completions' : api === 'openai-responses' ? 'responses' : 'messages'
    assert.ok(calls.every(item => item.url === `/${api}/v1/${endpoint}`), 'Each protocol appends its actual API path to the configured base URL')
    assert.ok(calls.some(item => JSON.stringify(item.body).includes(project.id)), 'A real child tool result was serialized back to the configured endpoint')
    assert.equal(JSON.stringify(ctx.settings.describe({ redactSecrets: true })).includes(`fixture-key-${api}`), false)
  }
  // Capture persisted child headers as well as wire calls: the official spawn
  // service must create distinct sessions in this same workspace.
  const researchEvents = store.listEvents(project.id, { limit: 0 })
  const childReads = researchEvents.filter(event => event.type === 'tool/call' && event.role === 'specialist' && JSON.stringify(event).includes('qsar_project_read'))
  assert.equal(childReads.length, 3)
  assert.equal(new Set(childReads.map(event => event.session_id)).size, 3)
  assert.ok(childReads.every(event => event.project_id === project.id))
  assert.equal(JSON.stringify(ctx.settings.describe()).includes('fixture-key-'), false)
  assert.match(fs.readFileSync(path.join(home, 'settings.yaml'), 'utf8'), /fixture-anthropic-messages/)
  assert.doesNotMatch(fs.readFileSync(path.join(home, 'settings.yaml'), 'utf8'), /fixture-key-/)
  assert.equal(childSessions.size, 3)
  for (const [index, handle] of handles.entries()) {
    assert.equal(handle.agent.options.provider, `lab-${protocols[index]}`)
    assert.equal(handle.agent.options.model, `fixture-${protocols[index]}`, 'Selecting a later default does not mutate an existing ORCHESTRATOR session')
  }
  for (const child of childSessions.values()) {
    assert.equal(child.header.cwd, workspace)
    const api = child.header.parentSession.replace('main-', '')
    assert.ok(protocols.includes(api))
    assert.match(JSON.stringify(child.events), new RegExp(`fixture-${api}`), 'Child request history records the selected custom model')
  }
  const result = await recorder.checkpoint(project.id, { force: true })
  assert.equal(result.lastError, null)
  const recorderCall = requests.find(item => item.url === '/recorder/v1/chat/completions')
  assert.equal(recorderCall.body.model, 'independent-recorder-model')
  assert.equal(recorderCall.authorization, 'Bearer fixture-recorder-only')
  assert.equal(recorderCall.body.tools, undefined)
  assert.equal(recorder.getSettings().apiKey, '********')
  assert.equal(ctx.agentDefaultModel.currentSelection().model, 'fixture-anthropic-messages')
  assert.equal(blockedRequests, 0)
})
