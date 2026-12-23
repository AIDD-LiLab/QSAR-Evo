const copy = {
  title: ['Model connection', '模型连接'],
  intro: ['Choose how QSAR-Evo reaches a model. Research chat, collaborators and the Recorder all follow this choice.', '选择 QSAR-Evo 通过哪种方式使用模型。研究对话、协作者和 Recorder 都遵循这个选择。'],
  choose: ['Choose an option', '请选择'],
  modeApi: ['API', 'API'],
  modeApiHint: ['Use an API key from your model provider (any compatible service). The provider bills each request.', '使用模型服务商提供的 API Key（任何兼容服务均可），由服务商按用量计费。'],
  modeOpenai: ['OpenAI account', 'OpenAI 账号'],
  modeOpenaiHint: ['Sign in with your ChatGPT / OpenAI account. No API key is needed and requests count against your plan.', '用你的 ChatGPT / OpenAI 账号登录，不需要 API Key，请求计入你的订阅额度。'],
  apiTitle: ['API connection', 'API 连接'],
  apiHint: ['Add the API address, key and model name. Research chat and collaborators use the model you select.', '填写 API 地址、Key 和模型名称，研究对话与协作者使用你选择的模型。'],
  apiRecorder: ['The Recorder keeps its own API settings under Recording.', 'Recorder 的 API 在“研究记录整理”中单独设置。'],
  configureApi: ['Configure API and models', '配置 API 与模型'],
  openaiTitle: ['OpenAI account', 'OpenAI 账号'],
  openaiHint: ['Sign in once in your browser. QSAR-Evo keeps this login to itself and never reads another application\'s login.', '在浏览器中登录一次。QSAR-Evo 单独保存此登录，不会读取其他应用的登录。'],
  openaiRecorderOn: ['The Recorder uses this account directly, so it needs no API of its own.', 'Recorder 直接使用此账号，不再需要单独的 API。'],
  openaiRecorderOff: ['After you sign in, the Recorder uses this account directly; no separate API is needed.', '登录后 Recorder 会直接使用此账号，不需要单独的 API。'],
  openaiModel: ['In research chat, pick a model listed under openai-codex (for example gpt-5.6-terra); a ChatGPT account accepts only some of them and the refusal names the ones it does not.', '在研究对话的模型选择里，选 openai-codex 下的模型（例如 gpt-5.6-terra）；ChatGPT 账号只接受其中一部分，不被接受的会在报错里指出。'],
  searchApi: ['Web search has its own API key, entered here and kept apart from your model keys. Reading a web page needs no key.', '联网搜索有自己的 API Key，在这里单独填写，与模型的 Key 分开。读取网页不需要 Key。'],
  searchOpenai: ['Web search runs through this account, so no search key is needed. Reading a web page needs no key.', '联网搜索通过此账号进行，不需要搜索 Key。读取网页不需要 Key。'],
  searchTitle: ['Web search API', '联网搜索 API'],
  searchHint: ['Used only for web search. Enter the key your search service gave you.', '只用于联网搜索。填写你的搜索服务提供的 Key。'],
  searchKey: ['Search API key', '搜索 API Key'],
  searchSaved: ['A search API key is saved.', '已保存搜索 API Key。'],
  searchMissing: ['No search API key yet; web search does not work until you add one.', '还没有搜索 API Key；添加之前联网搜索不可用。'],
  searchReplace: ['Saved. Enter a new key to replace it', '已保存。输入新 Key 可替换'],
  searchAdvanced: ['Service options', '服务选项'],
  searchAddress: ['Search API address', '搜索 API 地址'],
  searchModel: ['Search model', '搜索模型'],
  searchDefault: ['Leave empty to use the default service.', '留空则使用默认服务。'],
  searchSave: ['Save search settings', '保存搜索设置'],
  searchClear: ['Remove search key and options', '移除搜索 Key 与选项'],
  searchNothing: ['Enter a search API key first.', '请先填写搜索 API Key。'],
  openaiSearch: ['Search through this account uses the built-in web search of ChatGPT. If your account or plan does not allow it, the search says why; it does not switch to another provider.', '通过此账号搜索使用 ChatGPT 内置的联网搜索。若账号或套餐不支持，搜索会说明原因，不会悄悄改用其他服务。'],
  login: ['Sign in with OpenAI', '登录 OpenAI'],
  loginAgain: ['Sign in again', '重新登录'],
  cancel: ['Cancel login', '取消登录'],
  enable: ['Enable for research', '启用于研究'],
  disable: ['Disable in QSAR-Evo', '在 QSAR-Evo 中停用'],
  disableHint: ['Disabling stops new requests through this account; it does not sign you out of OpenAI.', '停用会停止通过此账号发起新的请求，不会退出 OpenAI 账号。'],
  refresh: ['Refresh status', '刷新状态'],
  loading: ['Loading account status…', '正在读取账户状态…'],
  working: ['Working…', '正在处理…'],
  failed: ['Could not load account status.', '无法读取账户状态。'],
  enabled: ['Signed in · in use', '已登录 · 使用中'],
  ready: ['Signed in · not enabled', '已登录 · 尚未启用'],
  pending: ['Waiting for you to sign in', '等待你完成登录'],
  error: ['Login needs attention', '登录需要处理'],
  idle: ['Not signed in', '尚未登录'],
  openLogin: ['Open official sign-in page', '打开官方登录页面'],
  waiting: ['A browser window opens for you to sign in. When you finish there, this page continues by itself; there is nothing to paste.', '会自动打开浏览器让你登录。在浏览器里完成后，本页会自己继续，不需要粘贴任何内容。'],
  manualTitle: ['The browser did not come back here? Paste the code or address instead', '浏览器没有自动跳回？改为手动粘贴验证码或地址'],
  deviceCode: ['Login code', '登录验证码'],
  answer: ['Login response', '登录答复'],
  submit: ['Continue login', '继续登录'],
  legacyClaude: ['A Claude Code connection from an earlier version is still enabled.', '此前启用的 Claude Code 连接仍然开启。'],
  readiness: ['Open Model connection in Settings, choose OpenAI account, sign in and enable it.', '请前往设置中的“模型连接”，选择 OpenAI 账号，登录并启用。'],
}
export const accountText = (language, key) => copy[key]?.[language === 'zh' ? 1 : 0] ?? key
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]))
export function officialSignInUrl(value) {
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && !url.username && !url.password && ['auth.openai.com', 'chatgpt.com', 'openai.com'].includes(url.hostname) && (!url.port || url.port === '443')) return url.href
  } catch {}
  return ''
}

export function accountConnectionsMarkup(snapshot, language = 'en', { busy = '', loading = false, error = '' } = {}) {
  const t = key => accountText(language, key)
  const button = (label, action, primary = false, disabled = false) => `<button type="button" class="button ${primary ? 'primary' : 'quiet'}" data-account-action="${action}" ${disabled || busy ? 'disabled' : ''}>${esc(busy === action ? t('working') : label)}</button>`
  const status = (text, enabled = false) => `<span class="account-status ${enabled ? 'account-enabled' : ''}" role="status">${esc(text)}</span>`
  const heading = `<div class="account-section-heading"><div><h2>${esc(t('title'))}</h2><p>${esc(t('intro'))}</p></div>${button(t('refresh'), 'refresh', false, loading)}</div>`
  if (!snapshot) return `<section class="account-connections" aria-label="${esc(t('title'))}">${heading}<p role="${error ? 'alert' : 'status'}" class="${error ? 'account-error' : 'section-note'}">${esc(error || t('loading'))}</p></section>`
  const codex = snapshot.codex ?? {}, mode = snapshot.mode === 'openai' ? 'openai' : 'api'
  const option = (value, label, hint) => `<button type="button" role="radio" class="connection-option" aria-checked="${mode === value}" data-account-action="mode/${value}" ${busy ? 'disabled' : ''}><strong>${esc(t(label))}</strong><span>${esc(t(hint))}</span></button>`
  const choice = `<div class="connection-choice" role="radiogroup" aria-label="${esc(t('title'))}">${option('api', 'modeApi', 'modeApiHint')}${option('openai', 'modeOpenai', 'modeOpenaiHint')}</div>`
  const search = snapshot.search ?? {}
  const field = (id, name, label, value, extra = '') => `<div class="field"><label for="${id}">${esc(label)}</label><input id="${id}" name="${name}" ${extra} value="${esc(value)}" autocomplete="off" spellcheck="false"></div>`
  const searchForm = `<div class="account-search"><h3>${esc(t('searchTitle'))}</h3><p class="small-text muted">${esc(t('searchHint'))}</p>${search.configured === true ? `<p class="small-text">${esc(t('searchSaved'))}</p>` : search.configured === false ? `<p class="small-text">${esc(t('searchMissing'))}</p>` : ''}<form data-account-search><div class="field"><label for="account-search-key">${esc(t('searchKey'))}</label><input id="account-search-key" name="apiKey" type="password" autocomplete="off" spellcheck="false" placeholder="${esc(search.configured === true ? t('searchReplace') : '')}"></div><details class="account-advanced"><summary>${esc(t('searchAdvanced'))}</summary>${field('account-search-address', 'address', t('searchAddress'), search.address ?? '', 'type="url" maxlength="512"')}${field('account-search-model', 'model', t('searchModel'), search.model ?? '', 'maxlength="128"')}<p class="small-text muted">${esc(t('searchDefault'))}</p></details><div class="actions"><button type="submit" class="button primary" ${busy ? 'disabled' : ''}>${esc(busy === 'search/save' ? t('working') : t('searchSave'))}</button>${search.dedicated || search.address || search.model ? button(t('searchClear'), 'search/clear') : ''}</div></form></div>`
  let panel
  if (mode === 'api') {
    panel = `<article class="panel account-card"><div class="account-card-heading"><h3>${esc(t('apiTitle'))}</h3></div><p>${esc(t('apiHint'))}</p><div class="actions"><button type="button" class="button primary" data-action="native-settings-models" ${busy ? 'disabled' : ''}>${esc(t('configureApi'))}</button></div><p class="small-text muted">${esc(t('apiRecorder'))}</p>${searchForm}</article>`
  } else {
    const pending = codex.state === 'pending'
    const label = pending ? 'pending' : codex.state === 'error' ? 'error' : codex.enabled ? 'enabled' : codex.configured ? 'ready' : 'idle'
    const interaction = codex.interaction
    let prompt = ''
    if (pending && interaction) {
      const url = officialSignInUrl(interaction.url)
      const response = ['text', 'secret', 'select'].includes(interaction.kind)
      const responseField = interaction.kind === 'select' ? `<select id="account-login-response" name="value" required><option value="">${esc(t('choose'))}</option>${(interaction.options ?? []).map((item, index) => `<option value="${esc(typeof item === 'string' ? item : item.id ?? item.value ?? index)}">${esc(typeof item === 'string' ? item : item.label ?? item.id ?? item.value ?? index)}</option>`).join('')}</select>` : `<input id="account-login-response" name="value" type="${interaction.kind === 'secret' ? 'password' : 'text'}" autocomplete="off" spellcheck="false" required>`
      const form = response ? `<form data-account-answer><div class="field"><label for="account-login-response">${esc(t('answer'))}</label>${responseField}</div><button type="submit" class="button primary" ${busy ? 'disabled' : ''}>${esc(t('submit'))}</button></form>` : ''
      // The browser returns to the application by itself; pasting the code is only a fallback, so it stays folded away
      // while an official sign-in link exists. A method choice is not a fallback and stays visible.
      const fallback = Boolean(url) && ['text', 'secret'].includes(interaction.kind)
      prompt = `<div class="account-login-prompt"><p>${esc(fallback ? t('waiting') : interaction.message)}</p>${url ? `<a class="button" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(t('openLogin'))}</a>` : ''}${interaction.code ? `<p>${esc(t('deviceCode'))}: <code>${esc(interaction.code)}</code></p>` : ''}${fallback ? `<details class="account-manual"><summary>${esc(t('manualTitle'))}</summary><p class="small-text muted">${esc(interaction.message)}</p>${form}</details>` : form}</div>`
    }
    const actions = pending ? button(t('cancel'), 'codex/cancel')
      : !codex.configured ? button(t('login'), 'codex/login', true)
      : !codex.enabled ? `${button(t('enable'), 'codex/enable', true)}${button(t('loginAgain'), 'codex/login')}`
      : `${button(t('disable'), 'codex/disable')}${button(t('loginAgain'), 'codex/login')}`
    panel = `<article class="panel account-card"><div class="account-card-heading"><h3>${esc(t('openaiTitle'))}</h3>${status(t(label), codex.enabled)}</div><p>${esc(t('openaiHint'))}</p>${codex.error ? `<p class="account-error" role="alert">${esc(codex.error)}</p>` : ''}${prompt}<div class="actions">${actions}</div><p class="small-text muted">${esc(t(codex.enabled ? 'openaiRecorderOn' : 'openaiRecorderOff'))} ${esc(t('openaiModel'))} ${esc(t('openaiSearch'))}</p></article>`
  }
  // A Claude Code connection enabled by an earlier version stays switchable off; it can no longer be set up from here.
  const legacy = snapshot.claude?.enabled ? `<p class="small-text muted">${esc(t('legacyClaude'))} ${button(t('disable'), 'claude/disable')}</p>` : ''
  return `<section class="account-connections" aria-label="${esc(t('title'))}">${heading}${error ? `<p class="account-error" role="alert">${esc(error)}</p>` : ''}${choice}${panel}${legacy}<p class="section-note">${esc(t(mode === 'openai' ? 'searchOpenai' : 'searchApi'))}${mode === 'openai' ? ` ${esc(t('disableHint'))}` : ''}</p></section>`
}

export function createAccountConnections({ api, getLanguage = () => 'en', schedule = setTimeout, unschedule = clearTimeout, onConnectionChanged = () => {}, openLink = () => {} }) {
  let snapshot = null, element = null, busy = '', loading = false, error = '', timer = null, revision = 0, enableAfterLogin = false, openAfterLogin = false
  const markup = () => accountConnectionsMarkup(snapshot, getLanguage(), { busy, loading, error })
  function paint() {
    if (!element) return
    const open = element.querySelector?.('details')?.open
    element.innerHTML = markup()
    if (open) { const details = element.querySelector?.('details'); if (details) details.open = true }
  }
  // A sign-in the user just started on this page opens its official link once, so they do not have to find the button.
  function openSignIn() {
    if (!openAfterLogin) return
    const codex = snapshot?.codex
    if (codex?.state !== 'pending') { openAfterLogin = false; return }
    const url = officialSignInUrl(codex.interaction?.url)
    if (!url) return
    openAfterLogin = false
    try { openLink(url) } catch { /* The visible sign-in button still works. */ }
  }
  function poll() {
    unschedule(timer); timer = null
    if (element && snapshot?.codex?.state === 'pending' && !busy) timer = schedule(() => refresh({ quiet: true }), 1500)
  }
  function update(value) {
    const previous = JSON.stringify(snapshot)
    snapshot = value
    openSignIn()
    return previous !== JSON.stringify(snapshot)
  }
  async function refresh({ quiet = false } = {}) {
    if (!element || busy || loading) return
    const request = ++revision
    loading = true
    if (!quiet) { error = ''; paint() }
    try {
      const next = await api('accounts')
      if (request !== revision || !element) return
      const changed = update(next)
      const hadError = Boolean(error)
      error = ''; loading = false
      if (changed || hadError || !quiet) paint()
    } catch (failure) {
      if (request !== revision || !element) return
      error = failure.message || accountText(getLanguage(), 'failed'); loading = false; paint()
    } finally {
      if (request === revision) {
        loading = false; poll()
        // The user asked to sign in on this page: once the login finishes, switch the account on without a second click.
        const codex = snapshot?.codex
        if (enableAfterLogin && snapshot?.mode === 'openai' && codex?.configured && !codex.enabled && codex.state === 'ready' && !busy && element) { enableAfterLogin = false; void act('codex/enable') }
        else if (enableAfterLogin && (codex?.state === 'error' || (codex?.state === 'idle' && !codex.configured))) enableAfterLogin = false
      }
    }
  }
  async function act(action, value) {
    if (!element || busy) return
    if (action === 'refresh') return refresh()
    if (!/^(codex\/(login|answer|cancel|enable|disable)|claude\/disable|mode\/(api|openai)|search\/(save|clear))$/.test(action)) return
    let path = `accounts/${action}`, body = {}
    if (action === 'codex/answer') body = { value }
    if (action === 'search/save') body = value
    if (action.startsWith('mode/')) { path = 'accounts/mode/set'; body = { mode: action.slice(5) } }
    if (action === 'codex/login') { enableAfterLogin = true; openAfterLogin = true }
    if (action === 'codex/cancel' || action === 'codex/disable') { enableAfterLogin = false; openAfterLogin = false }
    const request = ++revision
    busy = action; loading = false; error = ''; unschedule(timer); timer = null; paint()
    try {
      const next = await api(path, body)
      if (request !== revision || !element) return
      update(next)
      if (/(enable|disable)$/.test(action) || /^(mode|search)\//.test(action)) onConnectionChanged()
    } catch (failure) {
      if (request !== revision || !element) return
      error = failure.message || accountText(getLanguage(), 'failed')
      if (action === 'codex/login') { enableAfterLogin = false; openAfterLogin = false }
    } finally {
      if (request === revision) { busy = ''; paint(); poll() }
    }
  }
  function click(event) {
    const target = event.target.closest?.('[data-account-action]')
    if (target && !target.disabled) void act(target.dataset.accountAction)
  }
  function submit(event) {
    if (event.target.matches?.('[data-account-search]')) {
      event.preventDefault()
      const read = name => String(event.target.querySelector(`[name="${name}"]`)?.value ?? '')
      const apiKey = read('apiKey').trim(), address = read('address').trim(), model = read('model').trim()
      // The key is sent only when one was typed; empty address and model mean "use the default".
      if (!apiKey && snapshot?.search?.configured !== true && !address && !model) { error = accountText(getLanguage(), 'searchNothing'); paint(); return }
      void act('search/save', { ...(apiKey ? { apiKey } : {}), address, model })
      return
    }
    if (!event.target.matches?.('[data-account-answer]')) return
    event.preventDefault()
    const value = event.target.querySelector('[name="value"]')?.value
    if (typeof value === 'string' && value.trim()) void act('codex/answer', value)
  }
  function detach() {
    element?.removeEventListener('click', click); element?.removeEventListener('submit', submit)
    element = null
  }
  function mount(next) {
    if (element === next) return
    const entering = !element
    detach()
    element = next
    if (!element) { revision++; loading = false; busy = ''; unschedule(timer); timer = null; return }
    element.addEventListener('click', click); element.addEventListener('submit', submit)
    if (entering) void refresh()
    else poll()
  }
  return { markup, mount, refresh, act }
}
