import dns from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { Readable } from 'node:stream'
import { WebError } from '@deepseek-ai/dsh-web'
import { timeoutOf } from '@deepseek-ai/dsh-timeout'
import { HttpFetchProvider } from '@deepseek-ai/dsh-web-fetch-http'

/**
 * web_fetch for research agents. The harness ships an anonymous HTTP fetch provider but deliberately leaves it unmounted:
 * it does no private-network (SSRF) protection and the model chooses the target. This plugin mounts that provider's
 * retrieval, caps and decoding behind a stricter transport: every hop is resolved first, every resolved address must be
 * public, and the connection is pinned to the addresses that were checked, so a hostname cannot re-resolve to a local
 * or internal address between the check and the connection.
 */
export const name = 'autoqsar-web-fetch'
export const inject = ['web']

const USER_AGENT = 'QSAR-Evo/0.4 (research assistant; public pages only)'
const LIMITS = Object.freeze({ maxUrlLength: 2048, maxResponseBytes: 5_000_000, maxBodyChars: 100_000, timeoutMs: 45_000, maxRedirects: 5, userAgent: USER_AGENT })

// Separate lists per family: Node also matches an IPv4 address against IPv4-mapped IPv6 rules, which would block every IPv4 address.
const blocked4 = new net.BlockList()
const blocked6 = new net.BlockList()
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked4.addSubnet(network, prefix, 'ipv4')
for (const [network, prefix] of [
  ['::', 128], ['::1', 128], ['::ffff:0:0', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 23], ['2001:db8::', 32], ['2002::', 16],
  ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
]) blocked6.addSubnet(network, prefix, 'ipv6')

/** True only for a globally routable unicast address; loopback, private, link-local, multicast, mapped and tunnel forms are refused. */
export function isPublicAddress(address) {
  if (typeof address !== 'string' || address.includes('%')) return false
  const family = net.isIP(address)
  return family === 4 ? !blocked4.check(address, 'ipv4') : family === 6 ? !blocked6.check(address, 'ipv6') : false
}

const PRIVATE_SUFFIXES = ['.localhost', '.local', '.localdomain', '.internal', '.lan', '.home.arpa']
const bareHost = url => url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
const hostnameIsPrivate = host => host === 'localhost' || PRIVATE_SUFFIXES.some(suffix => host.endsWith(suffix)) || !host.includes('.')
const blockedUrl = host => new WebError(`${host} is not a public internet address; web_fetch only reads public pages`, 'WEB_BLOCKED_URL')

function raceAbort(promise, signal) {
  if (!signal) return promise
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error('aborted'))
    const abort = () => reject(new Error('aborted'))
    signal.addEventListener('abort', abort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

/** Resolve the hosts a URL points at and return the addresses the connection may use, or throw when any of them is not public. */
export async function resolvePublicTarget(url, { lookup = dns.promises.lookup, isPublic = isPublicAddress, signal } = {}) {
  const host = bareHost(url)
  if (net.isIP(host)) {
    if (!isPublic(host)) throw blockedUrl(host)
    return [host]
  }
  if (hostnameIsPrivate(host)) throw blockedUrl(host)
  let records
  try { records = await raceAbort(lookup(host, { all: true, verbatim: true }), signal) } catch (error) {
    if (signal?.aborted) throw error
    throw new WebError(`could not resolve ${host}`, 'WEB_PROVIDER_ERROR', { cause: error })
  }
  const addresses = [...new Set((records ?? []).map(record => record?.address))]
  if (!addresses.length) throw new WebError(`could not resolve ${host}`, 'WEB_PROVIDER_ERROR')
  // One non-public answer is enough to refuse: a mixed answer set is how rebinding tricks are staged.
  if (!addresses.every(isPublic)) throw blockedUrl(host)
  return addresses
}

function fetchResponse(incoming) {
  const status = incoming.statusCode ?? 0
  if (status < 200 || status > 599) { incoming.destroy(); throw new WebError(`unexpected HTTP status ${status}`, 'WEB_PROVIDER_ERROR') }
  const encoding = String(incoming.headers['content-encoding'] ?? 'identity').toLowerCase()
  if (encoding !== 'identity' && encoding !== '') { incoming.destroy(); throw new WebError(`unsupported content encoding "${encoding}"`, 'WEB_UNSUPPORTED_CONTENT_TYPE') }
  const headers = new Headers()
  for (const [header, value] of Object.entries(incoming.headers)) {
    for (const item of Array.isArray(value) ? value : [value]) { try { if (item !== undefined) headers.append(header, item) } catch { /* a malformed header is dropped, not fatal */ } }
  }
  if ([204, 205, 304].includes(status)) { incoming.resume(); return new Response(null, { status, headers }) }
  return new Response(Readable.toWeb(incoming), { status, headers })
}

/** One GET to a URL whose host was already checked: the socket may only connect to `addresses`. */
function pinnedGet(url, addresses, userAgent, signal) {
  return new Promise((resolve, reject) => {
    const lookup = (_host, options, callback) => {
      const list = addresses.map(address => ({ address, family: net.isIP(address) }))
      if (options?.all) callback(null, list); else callback(null, list[0].address, list[0].family)
    }
    const transport = url.protocol === 'https:' ? https : http
    const request = transport.request(url, {
      method: 'GET', lookup, signal, agent: false,
      headers: { 'user-agent': userAgent, accept: 'text/html,application/xhtml+xml,text/*;q=0.9,application/json;q=0.8', 'accept-encoding': 'identity', connection: 'close' },
    }, incoming => { try { resolve(fetchResponse(incoming)) } catch (error) { reject(error) } })
    request.once('error', reject)
    request.end()
  })
}

function translate(error, signal) {
  if (error instanceof WebError && !signal?.aborted) return error
  const timeout = signal ? timeoutOf(signal, 'WEB_FETCH_TIMEOUT') : undefined
  if (timeout !== undefined) return new WebError('web fetch timed out', 'WEB_FETCH_TIMEOUT', { cause: timeout })
  if (signal?.aborted) return new WebError('web fetch aborted', 'WEB_ABORTED', { cause: error })
  return error instanceof WebError ? error : new WebError(`web fetch failed: ${String(error)}`, 'WEB_PROVIDER_ERROR', { cause: error })
}

/** The harness HTTP fetch provider with its transport replaced by a checked, address-pinned one (redirect hops are re-checked too). */
export class GuardedFetchProvider extends HttpFetchProvider {
  #lookup
  #isPublic
  constructor(limits = LIMITS, { lookup = dns.promises.lookup, isPublic = isPublicAddress } = {}) {
    super(limits)
    this.#lookup = lookup
    this.#isPublic = isPublic
  }

  async requestOnce(url, signal) {
    try {
      const addresses = await resolvePublicTarget(url, { lookup: this.#lookup, isPublic: this.#isPublic, signal })
      return await pinnedGet(url, addresses, this.limits.userAgent, signal)
    } catch (error) { throw translate(error, signal) }
  }
}

export function apply(ctx) {
  ctx.web.registerFetchProvider(new GuardedFetchProvider())
}
