import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { WebError } from '@deepseek-ai/dsh-web'
import { GuardedFetchProvider, apply, isPublicAddress, resolvePublicTarget } from '../src/autoqsar/web-fetch-plugin.js'

const limits = { maxUrlLength: 2048, maxResponseBytes: 5_000_000, maxBodyChars: 100_000, timeoutMs: 5_000, maxRedirects: 3, userAgent: 'test-agent' }
const code = async promise => { try { await promise } catch (error) { return error instanceof WebError ? error.code : `not a WebError: ${error}` } return 'resolved' }

async function server(handler) {
  const requests = []
  const instance = http.createServer((request, response) => { requests.push({ url: request.url, host: request.headers.host, agent: request.headers['user-agent'], encoding: request.headers['accept-encoding'] }); handler(request, response, requests) })
  await new Promise(resolve => instance.listen(0, '127.0.0.1', resolve))
  return { requests, port: instance.address().port, close: () => new Promise(resolve => { instance.closeAllConnections?.(); instance.close(resolve) }) }
}

test('only globally routable addresses count as public, including every encoding of a local address', () => {
  for (const address of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '140.82.112.3', '172.32.0.1', '100.128.0.1', '11.0.0.1', '2606:4700:4700::1111', '2a00:1450:4001::200e']) assert.equal(isPublicAddress(address), true, address)
  for (const address of [
    '127.0.0.1', '127.1.2.3', '0.0.0.0', '10.0.0.1', '172.16.5.5', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '198.18.0.1', '224.0.0.1', '255.255.255.255',
    '::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::', '2001:db8::1', 'fe80::1%eth0',
  ]) assert.equal(isPublicAddress(address), false, address)
  for (const value of ['', 'localhost', 'example.com', '999.1.1.1', undefined, null, 42]) assert.equal(isPublicAddress(value), false, String(value))
})

test('URL host spellings that reach local services are refused before any lookup; public names must resolve to public addresses only', async () => {
  let lookups = 0
  const lookup = async host => {
    lookups++
    if (host === 'rebind.example') return [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.5', family: 4 }]
    if (host === 'internal.example') return [{ address: '192.168.0.10', family: 4 }]
    if (host === 'ok.example') return [{ address: '93.184.216.34', family: 4 }, { address: '93.184.216.34', family: 4 }]
    if (host === 'nowhere.example') throw new Error('ENOTFOUND')
    return []
  }
  for (const target of [
    'http://localhost/', 'http://LOCALHOST./', 'http://api.localhost:8080/', 'http://printer.local/', 'http://db.internal/', 'http://intranet/', 'http://127.0.0.1:60648/autoqsar/api/x',
    'http://2130706433/', 'http://0x7f.1/', 'http://0177.0.0.1/', 'http://[::1]/', 'http://[::ffff:7f00:1]/', 'http://169.254.169.254/latest/meta-data/', 'http://[fd00::1]:23119/',
  ]) assert.equal(await code(resolvePublicTarget(new URL(target), { lookup })), 'WEB_BLOCKED_URL', target)
  assert.equal(lookups, 0, 'literal and private-looking hosts never reach DNS')
  assert.equal(await code(resolvePublicTarget(new URL('http://rebind.example/'), { lookup })), 'WEB_BLOCKED_URL', 'one private answer refuses the whole name')
  assert.equal(await code(resolvePublicTarget(new URL('https://internal.example/'), { lookup })), 'WEB_BLOCKED_URL')
  assert.equal(await code(resolvePublicTarget(new URL('https://nowhere.example/'), { lookup })), 'WEB_PROVIDER_ERROR')
  assert.deepEqual(await resolvePublicTarget(new URL('https://ok.example/path?q=1'), { lookup }), ['93.184.216.34'])
  assert.deepEqual(await resolvePublicTarget(new URL('http://8.8.8.8/'), { lookup }), ['8.8.8.8'])
})

test('the default provider never contacts a local server, even by IP literal', async t => {
  const local = await server((_request, response) => { response.setHeader('content-type', 'text/plain'); response.end('secret') })
  t.after(local.close)
  const provider = new GuardedFetchProvider(limits)
  for (const url of [`http://127.0.0.1:${local.port}/`, `http://localhost:${local.port}/`, `http://[::1]:${local.port}/`, `http://2130706433:${local.port}/`]) {
    assert.equal(await code(provider.fetch({ url }, new AbortController().signal)), 'WEB_BLOCKED_URL', url)
  }
  assert.deepEqual(local.requests, [])
})

test('connections are pinned to the addresses that were checked, redirects are re-checked per hop, and bodies are decoded as bounded text', async t => {
  const local = await server((request, response) => {
    if (request.url === '/moved') { response.writeHead(302, { location: '/final' }); response.end(); return }
    if (request.url === '/final') { response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'x-note': 'kept' }); response.end('final page'); return }
    if (request.url === '/binary') { response.writeHead(200, { 'content-type': 'application/pdf' }); response.end('%PDF'); return }
    if (request.url === '/gzip') { response.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'gzip' }); response.end('x'); return }
    if (request.url === '/elsewhere') { response.writeHead(302, { location: 'http://other.test/' }); response.end(); return }
    response.writeHead(200, { 'content-type': 'application/json' }); response.end('{"ok":true}')
  })
  t.after(local.close)
  const lookups = []
  // Test seam only: treat loopback as public so a real socket can be exercised; DNS for the made-up name is answered by the stub.
  const provider = new GuardedFetchProvider(limits, { lookup: async host => { lookups.push(host); return [{ address: '127.0.0.1', family: 4 }] }, isPublic: () => true })
  const signal = () => new AbortController().signal
  const base = `http://pinned.test:${local.port}`

  const json = await provider.fetch({ url: `${base}/` }, signal())
  assert.equal(json.statusCode, 200)
  assert.deepEqual(json.body, { kind: 'text', content: '{"ok":true}' })
  assert.equal(local.requests[0].host, `pinned.test:${local.port}`, 'the Host header keeps the requested name')
  assert.equal(local.requests[0].agent, 'test-agent')
  assert.equal(local.requests[0].encoding, 'identity')

  lookups.length = 0
  const moved = await provider.fetch({ url: `${base}/moved` }, signal())
  assert.equal(moved.body.content, 'final page')
  assert.equal(moved.url, `${base}/final`)
  assert.deepEqual(lookups, ['pinned.test', 'pinned.test'], 'the redirect hop was resolved and checked again')

  assert.equal(await code(provider.fetch({ url: `${base}/binary` }, signal())), 'WEB_UNSUPPORTED_CONTENT_TYPE')
  assert.equal(await code(provider.fetch({ url: `${base}/gzip` }, signal())), 'WEB_UNSUPPORTED_CONTENT_TYPE')
  assert.equal(await code(provider.fetch({ url: `${base}/elsewhere` }, signal())), 'WEB_REDIRECT_BLOCKED', 'cross-origin redirects still need a fresh call')
  assert.equal(await code(provider.fetch({ url: 'ftp://pinned.test/x' }, signal())), 'WEB_INVALID_URL')
  assert.equal(await code(provider.fetch({ url: 'http://user:pw@pinned.test/' }, signal())), 'WEB_BLOCKED_URL')
})

test('a name that re-resolves to a private address is refused on the next hop, and cancellation is reported as cancellation', async t => {
  const local = await server((request, response) => {
    if (request.url === '/hop') { response.writeHead(302, { location: '/again' }); response.end(); return }
    if (request.url === '/slow') return
    response.writeHead(200, { 'content-type': 'text/plain' }); response.end('ok')
  })
  t.after(local.close)
  let answers = 0
  const provider = new GuardedFetchProvider(limits, {
    lookup: async () => [{ address: ++answers === 1 ? '127.0.0.1' : '10.1.2.3', family: 4 }],
    isPublic: address => address === '127.0.0.1',
  })
  assert.equal(await code(provider.fetch({ url: `http://rebinding.test:${local.port}/hop` }, new AbortController().signal)), 'WEB_BLOCKED_URL')
  assert.equal(answers, 2)

  const patient = new GuardedFetchProvider(limits, { lookup: async () => [{ address: '127.0.0.1', family: 4 }], isPublic: () => true })
  const controller = new AbortController()
  const pending = patient.fetch({ url: `http://slow.test:${local.port}/slow` }, controller.signal)
  const outcome = code(pending)
  setTimeout(() => controller.abort(new Error('stop')), 100)
  assert.equal(await outcome, 'WEB_ABORTED')
})

test('the plugin registers one fetch provider with the web service', () => {
  const providers = []
  apply({ web: { registerFetchProvider(provider) { providers.push(provider); return () => {} } } })
  assert.equal(providers.length, 1)
  assert.equal(providers[0].id, 'http')
  assert.equal(providers[0].available(), true)
  assert.ok(providers[0] instanceof GuardedFetchProvider)
})
