import { WebError } from '@deepseek-ai/dsh-web'
import { DEEPSEEK_PROVIDER_ID } from '@deepseek-ai/dsh-web-search-deepseek'
import { BLOCKED_MESSAGES, OpenAiAccountSearchProvider, codexAccountAuth, searchRoute } from './web-search-openai.js'

/**
 * web_search follows the Settings connection. The host composition names this router as the one search provider, so
 * the web seam never has two usable providers to choose between. With the OpenAI account chosen, signed in and enabled
 * a query goes through that account; in every other state it goes to the search-API provider that stays mounted beside
 * it, exactly as before. A failed account search is reported as such and never retried on the search API.
 */
export const name = 'autoqsar-web-search'
export const inject = ['web']
export const SEARCH_ROUTER_ID = 'autoqsar-search'

export class SearchRouter {
  id = SEARCH_ROUTER_ID
  constructor({ searchApi, openai, accounts, credentials, settings = () => undefined }) {
    this.searchApi = searchApi
    this.openai = openai
    this.accounts = accounts
    this.credentials = credentials
    this.settings = settings
  }

  available() { return Boolean(this.searchApi()?.available()) || this.accounts()?.mode() === 'openai' }

  async search(request, signal) {
    const decision = await searchRoute(this.accounts(), this.credentials(), this.settings())
    if (decision.route === 'openai') return this.openai.search(request, signal)
    if (decision.route === 'blocked') throw new WebError(BLOCKED_MESSAGES[decision.reason], 'WEB_PROVIDER_CREDENTIAL_MISSING')
    const searchApi = this.searchApi()
    if (!searchApi?.available()) throw new WebError('No web search is available. Enter a search API key, or choose the OpenAI account, in Settings → Models & preferences.', 'WEB_PROVIDER_UNAVAILABLE')
    try { return await searchApi.search(request, signal) } catch (error) { throw neutralError(error) }
  }
}

/** The search provider names its vendor in its errors; what reaches the user and the model stays provider-neutral. */
export function neutralError(error) {
  if (!(error instanceof WebError)) return error
  const message = /has no API key/i.test(error.message)
    ? 'Web search has no API key. Enter a search API key, or choose the OpenAI account, in Settings → Models & preferences.'
    : error.message.replace(/DeepSeek search/g, 'Search').replace(/DeepSeek API/g, 'Search API').replace(/DeepSeek/g, 'The search service')
  return message === error.message ? error : new WebError(message, error.code, { cause: error })
}

export function apply(ctx) {
  // The search-API provider registers itself in the same web service; it is found at search time because plugin order is not guaranteed.
  const searchApi = () => { const providers = ctx.web.searchProviders; return typeof providers?.get === 'function' ? providers.get(DEEPSEEK_PROVIDER_ID) : undefined }
  const credentials = () => ctx.get('credentials')
  const settings = () => ctx.get('settings')
  const openai = new OpenAiAccountSearchProvider({
    getAuth: codexAccountAuth(credentials),
    // The same session record the search-API provider writes, without any credential.
    recordRequest: request => { ctx.get('agents')?.currentInitiator()?.session.append('web/openai-account-search-request', request) },
  })
  ctx.web.registerSearchProvider(new SearchRouter({ searchApi, openai, accounts: () => ctx.get('autoqsarAccounts'), credentials, settings }))
}
