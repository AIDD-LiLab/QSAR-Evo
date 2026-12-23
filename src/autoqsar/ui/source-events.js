// Presentation only: stored evidence, IDs and Recorder inputs remain unchanged.
const words = {
  request: ['研究请求', 'Research request'], reply: ['研究回复', 'Research response'],
  context: ['系统上下文', 'System context'], start: ['开始一轮研究', 'Research turn started'],
  end: ['本轮研究结束', 'Research turn ended'], interrupted: ['本轮研究中断', 'Research turn interrupted'],
  artifact: ['研究文件', 'Research artifact'], tool: ['工具操作', 'Tool operation'],
  result: ['返回结果', 'Result received'], failed: ['操作失败', 'Operation failed'],
  called: ['已发起', 'Requested'], returned: ['已返回', 'Returned'],
  technical: ['运行记录', 'Runtime event'], recorded: ['记录已保存', 'Record saved'],
  decision: ['人工决策', 'Human decision'], rawHint: ['展开技术详情查看原始内容', 'Expand technical details for the original content'],
  count: ['条结果', 'results'], empty: ['未返回匹配项', 'No matching entries returned'],
}
const tools = {
  qsar_project_read: ['读取项目目标与指标', 'Read project goals and metrics'],
  qsar_knowledge_search: ['检索先验知识', 'Search prior knowledge'],
  qsar_knowledge_read: ['读取先验知识', 'Read prior knowledge'],
  qsar_component_library_search: ['检索模型组件库', 'Search model components'],
  qsar_component_library_read: ['读取模型组件', 'Read model component'],
  qsar_performance_list: ['读取模型表现', 'Read model performance'],
  qsar_performance_record: ['登记模型表现', 'Record model performance'],
  qsar_memory_read: ['读取研究记忆', 'Read research memory'],
  qsar_memory_search: ['检索研究记忆', 'Search research memory'],
  qsar_memory_write: ['保存研究记忆', 'Save research memory'],
  qsar_memory_save: ['保存研究记忆', 'Save research memory'],
  qsar_request_decision: ['提交人工决策', 'Request a human decision'],
  qsar_decisions_read: ['读取人工决策', 'Read human decisions'],
  qsar_idea: ['提出建模方案', 'Develop modeling proposals'],
  qsar_execute: ['执行研究实验', 'Run research experiment'],
  qsar_evaluate: ['独立评价结果', 'Evaluate results independently'],
  qsar_reproduce: ['复现检查', 'Check reproducibility'],
  qsar_curator: ['整理研究知识', 'Curate research knowledge'],
  qsar_decision_request: ['提交人工决策', 'Request a human decision'],
  qsar_decision_list: ['读取人工决策', 'Read human decisions'],
  qsar_delegate: ['委派研究任务', 'Delegate research task'],
  qsar_collaborate: ['启动研究协作', 'Start research collaboration'],
}
// MAIN is the role name stored by earlier versions.
const roles = { ORCHESTRATOR: ['主研究员', 'Lead researcher'], MAIN: ['主研究员', 'Lead researcher'], IDEA: ['方案研究员', 'Idea specialist'], EXECUTE: ['实验执行', 'Execution specialist'], EVALUATE: ['独立评价', 'Evaluation specialist'], REPRODUCE: ['复现检查', 'Reproduction specialist'], CURATOR: ['知识整理', 'Knowledge curator'], RECORDER: ['记录整理', 'Recorder'], specialist: ['协作研究员', 'Research collaborator'], DEMO: ['演示', 'Demo'] }
const label = (table, key, language) => table[key]?.[language === 'en' ? 1 : 0] ?? key
const parsed = value => { if (typeof value !== 'string') return value; try { return JSON.parse(value) } catch { return null } }
const dataOf = event => event.payload?.data ?? parsed(event.summary) ?? {}
const compact = (value, max = 160) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
function textContent(content, depth = 0) {
  if (depth > 5) return ''
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map(block => block?.type === 'text' ? block.text : block?.type === 'tool-result' ? textContent(block.content, depth + 1) : '').filter(Boolean).join('\n')
}
function resultBlock(event) { return dataOf(event)?.message?.content?.find?.(part => part?.type === 'tool-result') }
function callKey(event) {
  const data = dataOf(event), id = event.call_id || data.callId || data.message?.source?.callId || resultBlock(event)?.toolCallId
  return id && event.session_id ? JSON.stringify([event.session_id, id]) : null
}
function pairCalls(events) {
  const pending = new Map(), pairs = new Map(), consumed = new Set()
  for (const event of events) {
    const key = callKey(event)
    if (!key) continue
    if (event.type === 'tool/call') { const list = pending.get(key) || []; list.push(event); pending.set(key, list) }
    else if (event.type === 'tool/result') {
      const list = pending.get(key) || [], result = dataOf(event)
      const index = list.findLastIndex(call => {
        const data = dataOf(call)
        return ['turn', 'step'].every(field => data[field] === undefined || result[field] === undefined || data[field] === result[field])
          && !(event.created_at && call.created_at && call.created_at > event.created_at)
      })
      if (index >= 0) { const [call] = list.splice(index, 1); pairs.set(event, call); consumed.add(call) }
    }
  }
  return { pairs, consumed }
}
export function eventRole(event, language = 'zh') { return label(roles, event.role || '', language) }
export function presentEvent(event, events = [], language = 'zh', paired) {
  const t = key => label(words, key, language), data = dataOf(event), type = String(event.type || '')
  const base = { event, title: t('technical'), summary: '', technical: false, error: false, role: eventRole(event, language), related: [] }
  if (type === 'user/message' || type === 'assistant/message') {
    const source = event.payload?.message_source ?? data.message?.source?.kind ?? data.source?.kind
    const message = data.message ?? data
    const visible = textContent(message.content)
    if (type === 'assistant/message' && Array.isArray(message.content) && !visible) return { ...base, title: t(message.content.some(block => block?.type === 'tool-call') ? 'tool' : 'technical'), technical: true }
    const text = visible || event.summary || ''
    const injected = type === 'user/message' && ((source && source !== 'user') || /^(?:Current runtime context\.|<system-reminder>)/.test(text))
    return { ...base, title: t(injected ? 'context' : type === 'user/message' ? 'request' : 'reply'), summary: injected ? '' : compact(text), technical: Boolean(injected) }
  }
  if (type === 'tool/call' || type === 'tool/result') {
    const recorded = events.find(item => item === event || (event.id && item.id === event.id))
    const call = type === 'tool/call' ? event : (paired ?? pairCalls(recorded ? events : [...events, event]).pairs).get(recorded || event)
    const toolName = dataOf(call || {}).name
    const block = resultBlock(event)
    const error = type === 'tool/result' && (block?.isError === true || data.isError === true)
    const text = textContent(block?.content) || event.summary || ''
    const value = parsed(text)
    let summary = type === 'tool/call' ? t('called') : t(error ? 'failed' : 'returned')
    if (type === 'tool/result') {
      if (Array.isArray(value)) summary = value.length ? `${value.length} ${t('count')}` : t('empty')
      else if (value && typeof value === 'object') summary = compact(value.title_en || value.title || value.name || (typeof value.error === 'string' ? value.error : '') || (typeof value.summary === 'string' ? value.summary : '')) || summary
      else if (!/^[\s]*[\[{]/.test(text)) summary = compact(text) || summary
    }
    const title = toolName ? tools[toolName] ? label(tools, toolName, language) : `${t('tool')} · ${compact(toolName, 64)}` : t('result')
    return { ...base, title, summary, error, related: call && call !== event ? [call] : [] }
  }
  if (type === 'turn/start' || type === 'turn/end') {
    const reason = data.reason?.kind
    const error = type === 'turn/end' && reason && reason !== 'completed'
    return { ...base, title: t(error ? 'interrupted' : type === 'turn/start' ? 'start' : 'end'), summary: error ? compact(reason) : '', technical: !error, error: Boolean(error) }
  }
  if (type === 'evidence/file') return { ...base, title: t('artifact'), summary: event.payload?.relative_path ? compact(String(event.payload.relative_path).split(/[\\/]/).pop()) : compact(event.summary) }
  if (/decision/.test(type)) return { ...base, title: t('decision'), summary: compact(event.summary) }
  if (/node|memory/.test(type)) return { ...base, title: t('recorded'), summary: compact(event.summary) }
  const summary = String(event.summary || '')
  return { ...base, summary: /^[\s]*[\[{]/.test(summary) ? t('rawHint') : compact(summary), technical: true }
}

export function sourceEventFeed(events = [], language = 'zh', query = '') {
  const { pairs, consumed } = pairCalls(events)
  const needle = query.trim().toLowerCase()
  return [...events].reverse().filter(event => !consumed.has(event))
    .map(event => presentEvent(event, events, language, pairs))
    .filter(item => !needle || `${item.title} ${item.summary} ${item.role} ${item.event.type}`.toLowerCase().includes(needle))
}

const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]))
export function sourceEventDetails(event, events = [], language = 'zh', date = value => value || '') {
  const item = presentEvent(event, events, language), en = language === 'en'
  const raw = evidence => `<p class="small-text muted">${escape(evidence.type)} · ${escape(evidence.id)}<br>${escape(evidence.session_id || '')}</p><pre class="code-block">${escape(JSON.stringify({ summary: evidence.summary, payload: evidence.payload }, null, 2))}</pre>`
  return `<details class="source-card"><summary>${escape(item.title)}${item.summary ? ` · ${escape(item.summary)}` : ''}</summary><p class="small-text muted">${escape(item.role)} · ${escape(date(event.created_at))}</p><details class="source-technical"><summary>${en ? 'Technical details · original evidence' : '技术详情 · 原始证据'}</summary>${[...item.related, event].map(raw).join('')}</details></details>`
}
