# Model connection (API or OpenAI account)

Open **Settings → Models & preferences**. The page starts with one choice, **API** or **OpenAI account**, and shows only the controls of the selected connection. The choice is saved (`mode` in the `autoqsar-accounts` settings, default `api`) and is explicit: it never changes because a login happened. After the connection works, select its model in research chat. ORCHESTRATOR and specialist agents inherit the selected model through the existing QSAR-Evo runtime.

- **API**: the button opens the native model settings (API address, key, model name). The provider bills each request.
- **OpenAI account**: sign in with a ChatGPT / OpenAI account through the Codex flow described below. No API key is involved; requests count against the account's plan.

The Recorder follows the choice. With **OpenAI account** selected, signed in and enabled, the Recorder asks that account directly (default model `gpt-5.6-luna`, selectable under **Research recording**; a ChatGPT account accepts only some catalog models, and the account used for verification accepted `gpt-5.6-luna`, `gpt-5.6-terra` and `gpt-5.6-sol` but refused `gpt-5.3-codex-spark`, `gpt-5.4`, `gpt-5.4-mini` and `gpt-5.5`) and needs no API address, key or authentication of its own; the API fields are hidden. If the account is chosen but not signed in and enabled, the Recorder is not configured and research is blocked with a pointer to the sign-in, exactly as an unconfigured API would; it never falls back silently to another route. With **API** selected the Recorder keeps its own Chat Completions-compatible settings.

Web search follows the same choice (see [Web search through the OpenAI account](#web-search-through-the-openai-account)). With **API** it uses a search API key that you enter on the same page, in the API connection's *Web search API* box; the key is stored on its own, apart from the model keys, and the optional *Service options* (address, model) let it use any compatible search service (empty means the default service). A key saved by an earlier version keeps working until a new one is entered, and *Remove search key and options* returns to it. With **OpenAI account**, signed in and enabled, it searches through that account and there is nothing to enter. Reading a web page needs no key.

## Codex (OpenAI account)

1. Choose **OpenAI account**, then click **Sign in with OpenAI**, choose browser or device-code login, and open the official sign-in link shown in the card.
2. Complete the sign-in yourself. If asked, return the authorization code or redirect URL to the waiting form. The form is excluded from saved UI drafts.
3. When the sign-in finishes on this page, the account is enabled automatically (one request, only for a sign-in started from this page). A saved login that you did not just start is never enabled on its own; use **Enable for research**. Then select a model listed under `openai-codex` in research chat.

The installed runtime's `openai-codex` provider and OAuth flow manage this application's credential and refresh lifecycle. QSAR-Evo does not import the Codex CLI or desktop application's login files. Enabling preserves the native provider endpoint and removes any old custom API-key/endpoint override for this one route. Available models and usage limits depend on the signed-in account. Login alone does not start a model request.

## Web search through the OpenAI account

The model route for the account (`openai-codex`) can only send function tools, so OpenAI's hosted `web_search` tool cannot be attached to chat requests. Search therefore makes its own request: one streamed POST to `https://chatgpt.com/backend-api/codex/responses`, the endpoint the route already uses, with `tools: [{"type": "web_search"}]`, the model `gpt-5.4-mini` and low reasoning effort (a search has to finish inside the 60 s tool limit; the provider gives up at 55 s with its own message). The request carries the same account headers the chat route sends; the access token comes from the stored login through the runtime's own refresh (pi-ai's OAuth refresh inside the credential record's exclusive write), so a rotated refresh token is never lost or used twice. The answer's `url_citation` annotations (and any `web_search_call` source list) become the result's sources, with the model's short answer as its summary.

**Who answers a search.** One router (`src/autoqsar/web-search-plugin.js`, named in `config/autoqsar.patch.yml` as the web service's search provider) decides each time:

| Saved connection | Account state | Search goes through |
|---|---|---|
| API | any | the search API, exactly as before |
| OpenAI account | signed in and enabled | the OpenAI account |
| OpenAI account | not usable, search key stored | the search API (earlier behavior kept) |
| OpenAI account | not usable, no search key | an error that points to the sign-in |

A search that was sent through the account and failed is reported and never repeated on the search API. Failures name what the backend said and what to do: HTTP 401/403 asks for a new sign-in; 429 reports the usage limit; any other 4xx says the hosted `web_search` tool may not be available for this account, plan or model and quotes the backend's reason; a 200 answer that contains no search call is reported as "answered without running a web search". Tokens and keys are scrubbed from every message. The account is never signed out by search.

**What is and is not verified.** Offline tests (fake local backend, synthetic token, no real credential or network) cover the request body and headers, the SSE parsing, citation mapping, every failure above, cancellation and timeout, the token refresh and rotated-grant write, the routing table, and the shipped composition end to end. A real search through a real ChatGPT login has **not** been run: whether the ChatGPT backend accepts the hosted tool for a given account, plan and model, and which citation fields it returns, can only be confirmed with your sign-in. The request shape follows OpenAI's documented Responses API tool and the tool declaration the Codex CLI itself sends (`{"type": "web_search"}` with optional `external_web_access`); the Codex CLI offers web search under ChatGPT login. The first real search is therefore the test: if it fails, the message says why and search through your search API key remains available by choosing API.

The default client identity (`originator: pi`) and the cached-versus-live retrieval default are the backend's choices for this route, as for chat requests. Each search is one extra model request counted against the account's plan; there is no fee-ledger entry.

## Behavior and limits

- Opening settings does not launch authentication or probe the account. An enabled connection remains enabled after restart, visibly reflected in its card.
- **Disable** removes the research route; it does not sign out of the provider.
- The Recorder uses the OpenAI account only while **OpenAI account** is the saved choice, the account is signed in and enabled; otherwise it uses its own API configuration. An account request is one tool-less turn with no response-format switch, so its answer may arrive fenced or after a sentence; the Recorder accepts the single JSON object it contains and fails the batch for retry when there is none. Account use adds no API fee entry.

The implementation was checked with synthetic OAuth responses and packaged startup. A successful sign-in and paid model completion are not established by these offline tests; the user completes their own login.

## References

- [Codex authentication](https://developers.openai.com/codex/auth)
- [OpenAI web search tool (Responses API)](https://developers.openai.com/api/docs/guides/tools-web-search)
- [Codex config basics (web_search modes)](https://learn.chatgpt.com/docs/config-file/config-basic)
