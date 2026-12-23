import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { DEEPSEEK_DEFAULT_BASE_URL, DEEPSEEK_DEFAULT_MODEL, WEB_SEARCH_DEEPSEEK_SETTINGS_NAMESPACE } from '@deepseek-ai/dsh-web-search-deepseek'

/**
 * The API connection's web search: one key entered on its own, apart from the model keys. The key lives in the
 * credential store under its own reference and the search provider is pointed at it; clearing it points the provider
 * back at the reference it used before, so keys saved by an earlier version keep working. With the OpenAI account
 * answering searches no key is involved. Status never carries a secret, and defaults are never reported as user input.
 */
export const SEARCH_KEY_REF = 'AUTOQSAR_SEARCH_API_KEY'
export const DEFAULT_SEARCH_KEY_REF = 'DEEPSEEK_API_KEY'
const NAMESPACE = WEB_SEARCH_DEEPSEEK_SETTINGS_NAMESPACE
const KEY_PATH = ['apiKeyEnv'], ADDRESS_PATH = ['baseURL'], MODEL_PATH = ['model']

function searchError(message, status = 400) { return Object.assign(new Error(message), { code: 'AUTOQSAR_SEARCH_CONNECTION', status }) }

/** The credential reference the search provider reads, as saved in its settings section. */
export function searchKeyRef(settings) {
  let section
  try { section = settings?.get?.(NAMESPACE) } catch { /* Unreadable settings mean the default reference. */ }
  return typeof section?.apiKeyEnv === 'string' && section.apiKeyEnv ? section.apiKeyEnv : DEFAULT_SEARCH_KEY_REF
}

/** Whether a search key is stored for the reference in effect: true, false, or null when that cannot be read. */
export async function searchKeyConfigured(credentials, settings) {
  try { return Boolean((await credentials?.describe(searchKeyRef(settings)))?.configured) } catch { return null }
}

export function normalizeSearchInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['apiKey', 'address', 'model'].includes(key))) throw searchError('Only a search API key, address and model can be saved here.')
  const result = {}
  if (input.apiKey !== undefined) {
    const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : ''
    if (apiKey.length < 8 || apiKey.length > 1024 || /[\s\x00-\x1f\x7f]/.test(apiKey)) throw searchError('Enter the search API key exactly as provided, without spaces or line breaks.')
    result.apiKey = apiKey
  }
  if (input.address !== undefined) {
    const address = typeof input.address === 'string' ? input.address.trim() : ''
    if (address) {
      let url
      try { url = new URL(address) } catch { throw searchError('Enter a valid search API address, or leave it empty for the default.') }
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || address.length > 512) throw searchError('The search API address must be an http(s) URL without credentials, query or fragment.')
      result.address = address.replace(/\/+$/, '')
    } else result.address = ''
  }
  if (input.model !== undefined) {
    const model = typeof input.model === 'string' ? input.model.trim() : ''
    if (model && !/^[A-Za-z0-9][A-Za-z0-9._:\/-]{0,127}$/.test(model)) throw searchError('Enter a valid search model name, or leave it empty for the default.')
    result.model = model
  }
  return result
}

export class SearchConnection {
  constructor(ctx) {
    this.ctx = ctx
    this.writes = Promise.resolve()
  }

  service(name) { return this.ctx.get?.(name) ?? this.ctx[name] }

  async status() {
    const settings = this.service('settings')
    let section = {}
    try { section = settings?.get?.(NAMESPACE) ?? {} } catch { /* Defaults are reported as unset. */ }
    const dedicated = section.apiKeyEnv === SEARCH_KEY_REF
    const configured = await searchKeyConfigured(this.service('credentials'), settings)
    return {
      configured,
      // The key entered on this page, as opposed to one saved by an earlier version under the provider's default reference.
      dedicated: dedicated && configured === true,
      address: typeof section.baseURL === 'string' && section.baseURL !== DEEPSEEK_DEFAULT_BASE_URL ? section.baseURL : '',
      model: typeof section.model === 'string' && section.model !== DEEPSEEK_DEFAULT_MODEL ? section.model : '',
    }
  }

  write(operation) {
    const result = this.writes.then(operation)
    this.writes = result.catch(() => {})
    return result
  }

  async save(input) {
    const next = normalizeSearchInput(input)
    return this.write(async () => {
      const credentials = this.service('credentials'), settings = this.service('settings')
      if (!credentials?.set || !settings?.mutate) throw searchError('Search settings are unavailable.', 503)
      const ops = []
      if (next.apiKey !== undefined) {
        try { await credentials.set(credentialRef(SEARCH_KEY_REF), next.apiKey) } catch { throw searchError('The search API key could not be saved. Try again.', 409) }
        ops.push({ op: 'set', path: KEY_PATH, value: SEARCH_KEY_REF })
      }
      if (next.address !== undefined) ops.push(next.address ? { op: 'set', path: ADDRESS_PATH, value: next.address } : { op: 'unset', path: ADDRESS_PATH })
      if (next.model !== undefined) ops.push(next.model ? { op: 'set', path: MODEL_PATH, value: next.model } : { op: 'unset', path: MODEL_PATH })
      if (ops.length) {
        try { await settings.mutate(NAMESPACE, ops) } catch { throw searchError('The search settings could not be saved. Try again.', 409) }
      }
      return this.status()
    })
  }

  /** Remove the key entered here and return the provider to its defaults. */
  async clear() {
    return this.write(async () => {
      const credentials = this.service('credentials'), settings = this.service('settings')
      if (!credentials?.unset || !settings?.mutate) throw searchError('Search settings are unavailable.', 503)
      try { await settings.mutate(NAMESPACE, [KEY_PATH, ADDRESS_PATH, MODEL_PATH].map(path => ({ op: 'unset', path }))) } catch { throw searchError('The search settings could not be cleared. Try again.', 409) }
      try { await credentials.unset(credentialRef(SEARCH_KEY_REF)) } catch { throw searchError('The search API key could not be removed. Try again.', 409) }
      return this.status()
    })
  }
}
