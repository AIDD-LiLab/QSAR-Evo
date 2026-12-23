const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]))
const words = {
  title: ['多 Agent 协作', 'Multi-agent collaboration'],
  subtitle: ['按轮次查看每个 Agent 角色收到了什么任务、返回了什么结果。', 'See, round by round, what each agent role was asked to do and what it returned.'],
  loading: ['正在读取协作记录…', 'Loading collaboration records…'],
  loadError: ['无法读取协作记录', 'Could not load collaboration records'],
  noProject: ['先选择一个研究项目', 'Choose a research project first'],
  noProjectHint: ['协作记录按项目保存。选择项目后，这里会显示它的各轮研究。', 'Collaboration records are kept per project. Choose a project to see its rounds.'],
  empty: ['还没有派遣过专家 Agent', 'No specialist agent has been dispatched yet'],
  emptyHint: ['在研究对话里让 ORCHESTRATOR 提出方案、做实验或评价结果后，这里会按轮次显示每个角色的任务和结果，并汇总统计。', 'Once ORCHESTRATOR has an agent propose, run or evaluate something in research chat, each role\'s task and result appear here by round, with statistics.'],
  startResearch: ['去研究对话', 'Go to research chat'],
  statistics: ['统计', 'Statistics'],
  rounds: ['研究轮次', 'Research rounds'],
  roundsCaption: ['已完成 {0} · 进行中 {1}', '{0} complete · {1} in progress'],
  roundsStoppedCaption: ['已完成 {0} · 进行中 {1} · 未完成 {2}', '{0} complete · {1} in progress · {2} incomplete'],
  dispatches: ['专家派遣', 'Specialist runs'],
  dispatchesCaption: ['成功 {0} · 失败或取消 {1}', '{0} succeeded · {1} failed or cancelled'],
  evaluations: ['独立评价', 'Independent evaluations'],
  evaluationsCaption: ['有有效测量证据的评价次数', 'Evaluations with valid measured evidence'],
  toolCalls: ['工具调用', 'Tool calls'],
  toolCallsCaption: ['ORCHESTRATOR 与专家合计', 'ORCHESTRATOR and specialists combined'],
  tokens: ['Token 用量', 'Token usage'],
  tokensCaption: ['输入 {0} · 输出 {1}', 'In {0} · out {1}'],
  tokensUnreported: ['所用模型没有返回用量', 'The model reported no usage'],
  roles: ['角色统计', 'By role'],
  rolesHint: ['ORCHESTRATOR 的“收到”是你发给它的请求，“返回”是它的回复；专家的“收到”是 ORCHESTRATOR 派给它的任务，“返回”是它交回的结果。', 'For ORCHESTRATOR, "received" is what you asked and "returned" its replies; for a specialist, "received" is the task ORCHESTRATOR gave it and "returned" the result it handed back.'],
  role: ['角色', 'Role'],
  runs: ['派遣', 'Runs'],
  okFail: ['成功 / 失败', 'OK / failed'],
  received: ['收到', 'Received'],
  returned: ['返回', 'Returned'],
  tools: ['工具', 'Tools'],
  tokensIn: ['输入 Token', 'Tokens in'],
  tokensOut: ['输出 Token', 'Tokens out'],
  totalTime: ['总耗时', 'Total time'],
  avgTime: ['平均', 'Average'],
  lastActive: ['最近活动', 'Last active'],
  byRound: ['按轮次', 'By round'],
  roundRule: ['每次独立评价记录一次研究尝试；只有有效测量证据才计为完成。失败尝试会保留，随后复现或整理仍归于前一轮。', 'Each independent evaluation marks a research attempt; valid measured evidence is required for completion. Failed attempts remain visible, and later reproduction or curation stays with the preceding round.'],
  round: ['第 {0} 轮', 'Round {0}'],
  complete: ['已完成', 'Complete'],
  open: ['进行中', 'In progress'],
  incomplete: ['未完成', 'Incomplete'],
  openHint: ['尚未完成独立评价', 'No independent evaluation has completed yet'],
  incompleteHint: ['本轮尚无完成评价所需的有效测量证据', 'This attempt has no valid measured evidence for a completed evaluation'],
  stoppedRunSummary: ['本次自动研究已停止：{0}。本次已完成 {1} 轮。', 'This automatic run stopped: {0}. Completed rounds in this run: {1}.'],
  stop_unknown: ['已达到运行限制', 'a run limit was reached'],
  roundSummary: ['{0} 次派遣 · {1} 次工具调用 · 输入 {2} / 输出 {3} Token · 耗时 {4}', '{0} runs · {1} tool calls · {2} in / {3} out tokens · {4}'],
  yourRequests: ['你的请求', 'Your requests'],
  mainReply: ['ORCHESTRATOR 的回复（共 {0} 条，显示最后一条）', 'ORCHESTRATOR reply ({0} in total, showing the last)'],
  task: ['收到的任务', 'Task received'],
  result: ['返回的结果', 'Result returned'],
  noTask: ['没有记录到任务内容', 'No task content was recorded'],
  noResult: ['没有记录到结果内容', 'No result content was recorded'],
  completed: ['完成', 'Completed'],
  failed: ['失败', 'Failed'],
  cancelled: ['已取消', 'Cancelled'],
  expand: ['展开', 'Expand'],
  collapse: ['收起', 'Collapse'],
  truncated: ['内容较长，只显示前 {0} 个字符（共 {1} 个）。完整内容在“研究记录 → 事件”。', 'Long content: showing the first {0} of {1} characters. The full text is in Research memory → events.'],
  moreOlder: ['更早的 {0} 次派遣只保留统计，没有逐条内容。', 'The {0} oldest runs keep their statistics only, without per-message content.'],
  stepMeta: ['{0} 次工具调用', '{0} tool calls'],
  toolErrors: ['{0} 次出错', '{0} errors'],
  model: ['模型', 'Model'],
  note: ['这里只汇总已经记录的会话事件，不影响任何 Agent 的行为。', 'This only summarizes recorded session events; it does not affect how any agent behaves.'],
  charsOnly: ['{0} 个字符（未保留全文）', '{0} characters (text not kept)'],
  partialResult: ['未完成的输出（没有交给 ORCHESTRATOR）', 'Unfinished output (never handed to ORCHESTRATOR)'],
  requestsMore: ['另有 {0} 条请求未显示。', '{0} more requests are not shown.'],
  afterLast: ['最近一轮之后的对话', 'After the latest round'],
  afterLastHint: ['这些请求还没有触发新的一轮，所以不计入上面任何一轮。', 'These requests have not started a new round yet, so they are not counted in any round above.'],
  roundErrors: [' · {0} 次出错', ' · {0} errors'],
  toolCallsErrors: ['其中 {0} 次出错', '{0} of them failed'],
  cappedAtCapture: ['内容很长：记录时就已被截断，这里显示前 {0} 个字符。', 'Very long content: it was already cut when recorded; showing the first {0} characters.'],
  none: ['—', '—'],
  loopTitle: ['自动迭代', 'Automatic iteration'],
  loopIntro: ['开启后，ORCHESTRATOR 会自己接着做下一轮（方案、实验、独立评价），直到达到下面的限制。属于你的选择（泛化、许可、不可逆操作）它仍会先来问你。', 'When on, ORCHESTRATOR keeps the research going by itself: the next round of proposal, experiment and independent evaluation, until a limit below is reached. It still asks you first about choices that are yours (generalization, licensing, irreversible steps).'],
  loopOffLine: ['已关闭：ORCHESTRATOR 完成你的请求后等待你的下一步指示。', 'Off: ORCHESTRATOR does what you ask and then waits for you.'],
  loopRunning: ['已开启：已完成 {0} 轮，最多 {1} 轮', 'On: {0} of at most {1} rounds done'],
  loopStopped: ['已停止：{0}', 'Stopped: {0}'],
  loopBest: ['{0} 目前最好 {1}', 'best {0} so far {1}'],
  stop_max_rounds: ['已达到最大轮数', 'the maximum number of rounds was reached'],
  stop_target_reached: ['已达到目标值', 'the target value was reached'],
  stop_no_improvement: ['连续多轮没有改进', 'no improvement for the allowed number of rounds'],
  loopDelivery: ['结束后保存最终模型，并为已提供的无标签数据生成预测（沿用当前研究范围与总预算）', 'Save the final model and predict provided unlabeled data when finished (within the confirmed scope and total budget)'],
  loopIdeaInterval: ['IDEA 提案间隔（每隔几轮强制重新提案；0 为不强制）', 'IDEA proposal interval (a fresh proposal is required every this many rounds; 0 = not required)'],
  loopFixed: ['必须跑满设定的轮数，不提前结束（用于固定轮数的实验）', 'Use every configured round and do not finish early (for fixed-budget experiments)'],
  loopDelivering: ['正在交付最终模型', 'Delivering the final model'],
  stop_delivery_completed: ['最终模型已交付并通过独立检查', 'final delivery independently verified'],
  stop_delivery_failed: ['最终交付未通过检查', 'final delivery did not pass verification'],
  stop_delivery_invalidated: ['交付文件或所选结果已变化，需要重新核查', 'delivery files or selected evidence changed; verification is no longer current'],
  stop_delivery_budget: ['剩余调用额度不足以完成交付与独立检查', 'insufficient dispatch budget for delivery and independent verification'],
  loopMaxRounds: ['最大轮数', 'Maximum rounds'],
  loopMaxMinutes: ['最长运行时间（分钟）', 'Maximum running time (minutes)'],
  loopMaxDispatches: ['助手调用次数上限', 'Maximum specialist dispatches'],
  loopAdvanced: ['更多运行限制', 'More run limits'],
  loopGuidedIntro: ['研究助手会在确认的研究范围内继续实验与独立评价。需要修改目标或数据时，请先停止并更新项目设置。', 'The assistant continues experiments and independent evaluation within the confirmed study scope. Stop and update Project settings before changing the goal or data.'],
  loopGuidedOpen: ['查看研究范围与运行限制', 'Review study scope and run limits'],
  stop_time_limit: ['已达到最长运行时间', 'the maximum running time was reached'],
  stop_dispatch_limit: ['已达到助手调用次数上限', 'the specialist dispatch limit was reached'],
  stop_dispatch_failed: ['助手执行失败，需要先处理问题', 'a specialist failed; resolve the issue before restarting'],
  stop_specialist_limit: ['单个任务已达到工作上限，已保留现有记录', 'the specialist reached its work limit; existing records were preserved'],
  stop_evaluation_missing_result: ['独立评价重派一次后仍未产生可比较结果', 'independent evaluation, even after one re-dispatch, did not produce a comparable result'],
  stop_project_changed: ['项目研究范围已修改', 'the project study scope changed'],
  stop_no_progress: ['连续多次未能推进研究', 'repeated attempts made no research progress'],
  stop_storage_unavailable: ['研究记录暂时无法保存', 'research records could not be saved'],
  stop_recorder_required: ['请先在设置中配置或修复必需的 Recorder，再确认重新开始', 'configure or repair the required Recorder in Settings, then confirm a new start'],
  stop_recorder_failed: ['Recorder 整理失败，请在设置中重试批次后确认重新开始', 'Recorder could not organize research memory; retry the batch in Settings, then confirm a new start'],
  stop_main_failed: ['模型请求未完成，研究已停止。检查模型连接后重新开始', 'the model request did not complete. Check the model connection before restarting'],
  stop_user_stopped: ['你已取消本次研究', 'you cancelled this research run'],
  stop_main_blocked: ['需要先处理当前问题，再继续研究', 'resolve the current issue before continuing research'],
  stop_app_restarted: ['应用已重启，请确认后继续研究', 'the app restarted; confirm the study scope before continuing'],
  stop_component_mode_removed: ['组件库建模模式已移除；这次旧运行保持停止，请开始引导或专家研究', 'component-library modeling was removed; this earlier run stays stopped, so start a guided or expert run'],
  pendingExperiments: ['仍有 {0} 个实验待独立评价', '{0} experiment(s) still await independent evaluation'],
  measuredAttempt: ['已有有效评价', 'Valid evaluation recorded'],
  evaluation_measured: ['已有有效测量', 'Valid measurement recorded'],
  evaluation_provisional: ['测量证据未通过核验', 'Measurement evidence is not verified'],
  evaluation_missing_result: ['尚无有效测量结果', 'No valid measurement recorded'],
  evaluation_failed: ['评价未完成', 'Evaluation did not finish'],
  evaluation_unknown_coverage: ['未声明覆盖哪些实验', 'Covered experiments were not declared'],
  loopPatience: ['连续几轮无改进就停止', 'Stop after rounds without improvement'],
  loopMetric: ['要改进的指标', 'Metric to improve'],
  loopFirstMetric: ['项目的第一个指标', 'The first project metric'],
  loopTarget: ['目标值（可选）', 'Target value (optional)'],
  loopTurnOn: ['开启自动迭代', 'Turn on'],
  loopTurnOff: ['关闭', 'Turn off'],
  loopSave: ['保存设置', 'Save settings'],
  loopRestart: ['重新开始计数', 'Restart the count'],
  loopSaved: ['自动迭代设置已保存。', 'Automatic iteration settings saved.'],
  loopButton: ['自动迭代', 'Auto-iterate'],
  loopGuidedButton: ['开始引导研究', 'Start guided research'],
  loopGuidedButtonOn: ['研究中 · {0}/{1}', 'Research running · {0}/{1}'],
  loopGuidedButtonStopped: ['研究已停止', 'Research stopped'],
  loopAwaitingStart: ['等待研究请求发送', 'Waiting for the research request'],
  loopButtonOn: ['自动迭代中 · {0}/{1}', 'Auto-iterating · {0}/{1}'],
  loopButtonStopped: ['自动迭代已停止', 'Auto-iterate stopped'],
  loopDialogIntro: ['说明想让 ORCHESTRATOR 做什么，设好限制，点开始：它会在对话里发出这条请求，并自己一轮一轮做下去，直到达到限制。', 'Say what ORCHESTRATOR should work on, set the limits and press Start: the request goes into the chat and ORCHESTRATOR keeps going round by round until a limit is reached.'],
  loopGoal: ['让 ORCHESTRATOR 做什么', 'What should ORCHESTRATOR work on?'],
  loopGoalDefault: ['请基于项目里已有的记录和结果，继续改进开发验证集上的 {0}，最终测试集留到结束评估。每一轮：提出信息量最大的一个改动，运行，独立评价并登记结果。仅在有明确依据且预算允许时继续；达到停止条件、遇到阻塞或没有值得继续的实验时，停止并总结已有结果，不必用完轮数。', 'Continue improving development-validation {0} on the recorded results in this project, retaining a final test set for final evaluation. In each round, propose the single most informative change, run it, evaluate it independently and record the result. Continue only while evidence supports a useful next action within the confirmed budget. Stop and summarize measured results when a stop condition, blocker or lack of a worthwhile experiment applies; do not use rounds merely to exhaust the limit.'],
  loopStart: ['开始', 'Start'],
  loopStartAgain: ['再开始一次', 'Start again'],
  loopStop: ['停止自动迭代', 'Stop automatic iteration'],
  loopGoalRequired: ['请先写下想让 ORCHESTRATOR 做什么。', 'Write what ORCHESTRATOR should work on first.'],
  loopStarted: ['研究请求已发送，正在启动。实际进度会显示在对话中。', 'Research request sent; starting up. Follow the actual progress in the chat.'],
  loopStartFallback: ['无法确认研究请求已发送，自动迭代已暂停。检查对话后，请重新确认研究范围再开始。', 'The research request could not be confirmed as sent, so automatic iteration was paused. Check the chat, then confirm the study scope again to start.'],
  loopStoppedNotice: ['自动迭代已关闭。', 'Automatic iteration is off.'],
}
export const agentsText = (language, key, ...values) => {
  let result = words[key]?.[language === 'en' ? 1 : 0] ?? key
  values.forEach((value, index) => { result = result.replaceAll(`{${index}}`, String(value)) })
  return result
}
const roleNames = {
  main: ['ORCHESTRATOR', '主研究员', 'Lead'], idea: ['IDEA', '方案研究', 'Proposals'], execute: ['EXECUTE', '实验执行', 'Execution'],
  evaluate: ['EVALUATE', '独立评价', 'Evaluation'], reproduce: ['REPRODUCE', '复现检查', 'Reproduction'], curator: ['CURATOR', '知识整理', 'Curation'],
}
export const agentRoleLabel = (role, language) => { const entry = roleNames[role]; return entry ? `${entry[0]} · ${entry[language === 'en' ? 2 : 1]}` : String(role) }
const CAPTURE_LIMIT = 12_000
const roleCode = role => roleNames[role]?.[0] ?? String(role).toUpperCase()

export function formatTokens(value) {
  const count = Number(value) || 0
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(count >= 10_000_000 ? 0 : 1)}M`
  if (count >= 10_000) return `${(count / 1_000).toFixed(count >= 100_000 ? 0 : 1)}k`
  return String(count)
}
export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  if (ms < 1_000) return '<1s'
  const seconds = Math.round(ms / 1_000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`
}
const inputTotal = tokens => (tokens?.input ?? 0) + (tokens?.cached ?? 0)
const clock = (value, language) => {
  const at = value ? new Date(value) : null
  return at && !Number.isNaN(at.getTime()) ? new Intl.DateTimeFormat(language === 'en' ? 'en-US' : 'zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(at) : '—'
}
const preview = (text, max = 150) => { const value = String(text ?? '').replace(/\s+/g, ' ').trim(); return value.length > max ? `${value.slice(0, max)}…` : value }
const count = value => escape(Number.isFinite(value) ? value : 0)

// Decorative: the number beside it carries the value.
function bar(value, max) {
  const width = max > 0 ? Math.max(value > 0 ? 3 : 0, Math.round((value / max) * 100)) : 0
  return `<svg class="agent-bar" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true" focusable="false"><rect class="track" width="100" height="6" rx="3"/><rect class="fill" width="${width}" height="6" rx="3"/></svg>`
}

function statCards(totals, t) {
  const reported = totals.tokens.reported
  const incomplete = totals.incomplete_rounds ?? 0
  const cards = [
    ['rounds', totals.rounds, t(incomplete ? 'roundsStoppedCaption' : 'roundsCaption', totals.completed_rounds, totals.rounds - totals.completed_rounds - incomplete, incomplete)],
    ['dispatches', totals.dispatches, t('dispatchesCaption', totals.completed, totals.failed + totals.cancelled)],
    ['evaluations', totals.evaluations, t('evaluationsCaption')],
    ['toolCalls', totals.tool_calls, totals.tool_errors ? t('toolCallsErrors', totals.tool_errors) : t('toolCallsCaption')],
    ['tokens', reported ? formatTokens(inputTotal(totals.tokens) + totals.tokens.output) : '—', reported ? t('tokensCaption', formatTokens(inputTotal(totals.tokens)), formatTokens(totals.tokens.output)) : t('tokensUnreported')],
  ]
  return `<div class="agent-stats" role="group" aria-label="${escape(t('statistics'))}">${cards.map(([label, value, caption]) => `<div class="stat"><div class="stat-label">${escape(t(label))}</div><div class="stat-value">${escape(value)}</div><div class="stat-caption">${escape(caption)}</div></div>`).join('')}</div>`
}

function roleTable(roles, language, t) {
  const maxRuns = Math.max(0, ...roles.filter(row => row.dispatches !== null).map(row => row.dispatches))
  const maxTime = Math.max(0, ...roles.map(row => row.ms ?? 0))
  const cell = value => `<td class="num">${escape(value)}</td>`
  const none = `<td class="num muted">${escape(t('none'))}</td>`
  const rows = roles.map(row => {
    const specialist = row.dispatches !== null
    const used = row.tokens.reported
    return `<tr class="agent-row role-${escape(row.role)}"><th scope="row"><span class="agent-role-chip role-${escape(row.role)}">${escape(roleCode(row.role))}</span><span class="agent-role-name">${escape(agentRoleLabel(row.role, language).split(' · ')[1] ?? '')}</span></th>` +
      (specialist ? `<td class="num">${bar(row.dispatches, maxRuns)}<span>${count(row.dispatches)}</span></td><td class="num">${count(row.completed)} / ${count(row.failed + row.cancelled)}</td>` : none + none) +
      cell(row.messages.in) + cell(row.messages.out) + cell(row.tool_calls) +
      cell(used ? formatTokens(inputTotal(row.tokens)) : '—') + cell(used ? formatTokens(row.tokens.output) : '—') +
      (specialist ? `<td class="num">${bar(row.ms ?? 0, maxTime)}<span>${escape(formatDuration(row.ms))}</span></td><td class="num">${escape(formatDuration(row.avg_ms))}</td>` : none + none) +
      `<td class="num">${escape(clock(row.last_active, language))}</td></tr>`
  }).join('')
  const head = ['role', 'runs', 'okFail', 'received', 'returned', 'tools', 'tokensIn', 'tokensOut', 'totalTime', 'avgTime', 'lastActive']
  return `<section class="panel agent-panel"><div class="panel-heading"><h2>${escape(t('roles'))}</h2></div><p class="agent-hint">${escape(t('rolesHint'))}</p><div class="agent-table-wrap" role="region" tabindex="0" aria-label="${escape(t('roles'))}"><table class="agent-table"><thead><tr>${head.map(key => `<th scope="col" class="${key === 'role' ? '' : 'num'}">${escape(t(key))}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div></section>`
}

const statusLabel = (status, t) => t(['completed', 'failed', 'cancelled'].includes(status) ? status : 'failed')
function excerptBlock(kind, value, t, open) {
  const title = escape(t(kind === 'in' ? 'task' : value?.partial ? 'partialResult' : 'result'))
  if (!value) return `<div class="agent-io ${kind}"><p class="agent-io-title">${title}</p><p class="agent-empty">${escape(t(kind === 'in' ? 'noTask' : 'noResult'))}</p></div>`
  if (value.text === undefined) return `<div class="agent-io ${kind}"><p class="agent-io-title">${title}</p><p class="agent-empty">${escape(t('charsOnly', value.chars))}</p></div>`
  const note = value.truncated ? `<p class="agent-hint">${escape(t(value.chars >= CAPTURE_LIMIT ? 'cappedAtCapture' : 'truncated', value.text.length, value.chars))}</p>` : ''
  return `<div class="agent-io ${kind}"><p class="agent-io-title">${title}</p>${open ? `<div class="agent-text">${escape(value.text)}</div>${note}` : `<p class="agent-preview">${escape(preview(value.text))}</p>`}</div>`
}

function stepCard(step, language, t, isOpen) {
  const key = `s:${step.id}`
  const open = isOpen(key)
  const evaluationUnverified = step.status === 'completed' && step.evaluation && !step.evaluation.measured
  const displayStatus = evaluationUnverified ? 'provisional' : step.status
  const displayLabel = evaluationUnverified ? t(`evaluation_${step.evaluation.outcome}`) : statusLabel(step.status, t)
  const tokens = step.tokens.reported ? `${formatTokens(inputTotal(step.tokens))} → ${formatTokens(step.tokens.output)}` : ''
  const meta = [formatDuration(step.ms), t('stepMeta', step.tool_calls), step.tool_errors ? t('toolErrors', step.tool_errors) : '', tokens, step.model ? `${t('model')} ${step.model}` : ''].filter(Boolean)
  const evaluation = step.evaluation ? `<p class="agent-hint">${escape(t(`evaluation_${step.evaluation.outcome}`))}${step.evaluation.coverage === 'unknown' ? ` · ${escape(t('evaluation_unknown_coverage'))}` : ''}</p>` : ''
  const tools = step.tools.length ? `<p class="agent-tools">${step.tools.map(tool => `<code>${escape(tool.name)}</code>${tool.count > 1 ? `×${count(tool.count)}` : ''}`).join(' ')}</p>` : ''
  return `<article class="agent-step status-${escape(step.status)} role-${escape(step.role)}"><h4 class="agent-heading"><button type="button" class="agent-step-head" data-action="agent-toggle" data-key="${escape(key)}" aria-expanded="${open}"><span class="agent-role-chip role-${escape(step.role)}">${escape(roleCode(step.role))}</span><span class="agent-step-title">${escape(step.label || roleCode(step.role))}</span><span class="agent-status ${escape(displayStatus)}">${escape(displayLabel)}</span><span class="agent-toggle-label" aria-hidden="true">${escape(t(open ? 'collapse' : 'expand'))}</span></button></h4>` +
    `<p class="agent-meta">${meta.map(escape).join(' · ')} · ${escape(clock(step.started_at, language))}</p>` +
    evaluation + (step.error ? `<p class="agent-error" role="status">${escape(step.error)}</p>` : '') +
    `<div class="agent-io-grid">${excerptBlock('in', step.input, t, open)}${excerptBlock('out', step.output, t, open)}</div>${open ? tools : ''}</article>`
}

function mainBlocks(main, t) {
  const shown = main.requests.length
  const more = main.requests_total > shown ? `<p class="agent-hint">${escape(t('requestsMore', main.requests_total - shown))}</p>` : ''
  const requests = shown ? `<div class="agent-main-block"><p class="agent-io-title">${escape(t('yourRequests'))}</p>${main.requests.map(request => `<div class="agent-text compact">${escape(request.text ?? t('charsOnly', request.chars))}</div>`).join('')}${more}</div>` : ''
  const answer = main.last_reply ? `<div class="agent-main-block"><p class="agent-io-title">${escape(t('mainReply', main.replies))}</p><div class="agent-text compact">${escape(main.last_reply.text ?? t('charsOnly', main.last_reply.chars))}</div></div>` : ''
  return requests + answer
}

function roundCard(round, language, t, isOpen) {
  const key = `r:${round.index}`
  const open = isOpen(key)
  const flow = round.steps.map(step => {
    const bad = step.status !== 'completed'
    return `<span class="agent-flow-chip role-${escape(step.role)} status-${escape(step.status)}">${escape(roleCode(step.role))}${bad ? `<span class="agent-sr"> (${escape(statusLabel(step.status, t))})</span>` : ''}</span>`
  }).join('<span class="agent-flow-arrow" aria-hidden="true">→</span>')
  const pending = round.pending_execution_ids?.length ?? 0
  const label = round.state === 'complete' && pending ? 'measuredAttempt' : round.state
  const summary = t('roundSummary', round.counts.steps, round.counts.tool_calls + round.main.tool_calls, formatTokens(inputTotal(round.tokens)), formatTokens(round.tokens.output), formatDuration(round.ms)) + (round.counts.tool_errors ? t('roundErrors', round.counts.tool_errors) : '')
  const body = open ? `<div class="agent-round-body">${mainBlocks(round.main, t)}<div class="agent-steps">${round.steps.map(step => stepCard(step, language, t, isOpen)).join('')}</div></div>` : ''
  return `<section class="agent-round ${escape(round.state)}"><h3 class="agent-heading"><button type="button" class="agent-round-head" data-action="agent-toggle" data-key="${escape(key)}" aria-expanded="${open}"><span class="agent-round-title">${escape(t('round', round.index))}</span><span class="badge ${round.state === 'complete' ? 'green' : 'gold'}">${escape(t(label))}</span><span class="agent-flow">${flow}</span><span class="agent-round-time">${escape(clock(round.started_at, language))}</span><span class="agent-toggle-label" aria-hidden="true">${escape(t(open ? 'collapse' : 'expand'))}</span></button></h3><p class="agent-round-summary">${escape(summary)}${round.state !== 'complete' ? ` · ${escape(t(round.state === 'incomplete' ? 'incompleteHint' : 'openHint'))}` : ''}</p>${pending ? `<p class="agent-hint">${escape(t('pendingExperiments', pending))}</p>` : ''}${body}</section>`
}

const formatValue = value => Number(value).toLocaleString('en-US', { maximumSignificantDigits: 4 })
/** Automatic iteration limits in the research chat's start dialog. */
export function loopFieldsMarkup(settings, metrics = [], t, mode = 'expert') {
  const input = (name, label, value, attrs) => `<label class="loop-field"><span>${escape(t(label))}</span><input name="${name}" type="number" ${attrs} value="${escape(value ?? '')}"></label>`
  const options = [`<option value="">${escape(t('loopFirstMetric'))}</option>`, ...metrics.map(name => `<option value="${escape(name)}"${settings.metric === name ? ' selected' : ''}>${escape(name)}</option>`)].join('')
  return (mode === 'guided' ? `<label class="field"><span><input type="checkbox" name="delivery_requested"${settings.delivery_requested === true ? ' checked' : ''}> ${escape(t('loopDelivery'))}</span></label>` : '') + `<label class="field"><span><input type="checkbox" name="fixed_rounds"${settings.fixed_rounds === true ? ' checked' : ''}> ${escape(t('loopFixed'))}</span></label>` + `<div class="loop-fields">${input('max_rounds', 'loopMaxRounds', settings.max_rounds, 'min="1" max="20" step="1"')}${input('patience', 'loopPatience', settings.patience, 'min="1" max="10" step="1"')}${mode === 'guided' ? input('idea_interval', 'loopIdeaInterval', settings.idea_interval ?? 0, 'min="0" max="10" step="1"') : ''}` +
    `${input('max_minutes', 'loopMaxMinutes', settings.max_minutes ?? 30, 'min="1" max="1440" step="1"')}<label class="loop-field"><span>${escape(t('loopMetric'))}</span><select name="metric">${options}</select></label>${input('target', 'loopTarget', settings.target, 'step="any"')}</div><details class="advanced-fields"><summary>${escape(t('loopAdvanced'))}</summary><div class="loop-fields">${input('max_dispatches', 'loopMaxDispatches', settings.max_dispatches ?? 30, 'min="1" max="200" step="1"')}</div></details>`
}
/** Label and state of the chat action: off, running (with the round count) or stopped. */
export function loopButtonState(status, language, mode = 'expert') {
  const t = (key, ...values) => agentsText(language, key, ...values)
  // Retain compatibility with callers from older desktop bundles.
  if (typeof mode === 'boolean') mode = mode ? 'guided' : 'expert'
  const prefix = ({ guided: 'loopGuidedButton' })[mode] ?? 'loopButton'
  if (!status?.enabled) return { state: 'off', label: t(prefix) }
  if (status.delivery && status.should_continue) return { state: 'on', label: t('loopDelivering') }
  if (status.stop_reason) return { state: 'stopped', label: t(`${prefix}Stopped`) }
  if (status.awaiting_start) return { state: 'pending', label: t('loopAwaitingStart') }
  return { state: 'on', label: t(`${prefix}On`, status.rounds_completed ?? 0, status.max_rounds) }
}
/** The start dialog: what to work on, the limits and the buttons that fit the current state. */
export function loopDialogMarkup({ settings, status, metrics = [], goal = '', language = 'en', mode, guided = false } = {}) {
  mode ??= guided ? 'guided' : 'expert'
  const t = (key, ...values) => agentsText(language, key, ...values)
  const on = Boolean(settings?.enabled)
  const stopped = on && Boolean(status?.stop_reason)
  const line = !on ? t('loopOffLine') : stopped ? t('loopStopped', t(`stop_${status.stop_reason}`)) : status?.awaiting_start ? t('loopAwaitingStart') : t('loopRunning', status.rounds_completed, status.max_rounds)
  const action = (name, label, primary = false) => `<button type="button" class="button ${primary ? 'primary' : 'quiet'}" data-action="${name}">${escape(t(label))}</button>`
  const buttons = (on && !stopped ? action('loop-dialog-stop', 'loopStop') + action('loop-dialog-save', 'loopSave') : action('loop-dialog-start', stopped ? 'loopStartAgain' : 'loopStart', true))
  return `<div data-loop-dialog><p class="section-note">${escape(t(({ guided: 'loopGuidedIntro' })[mode] ?? 'loopDialogIntro'))}</p>` +
    (mode !== 'expert' ? '' : `<div class="field full"><label for="loop-goal">${escape(t('loopGoal'))}</label><textarea id="loop-goal" name="goal" rows="5" maxlength="4000">${escape(goal)}</textarea></div>`) +
    loopFieldsMarkup(settings ?? {}, metrics, t, mode) +
    `<p class="loop-dialog-status" role="status">${escape(line)}</p><div class="dialog-footer">${buttons}</div></div>`
}

/** The newest round is open until the user chooses otherwise; everything else starts folded. */
export function agentIsOpen(data, open, key) {
  if (key in open) return open[key] === true
  return key === `r:${data?.rounds?.at(-1)?.index}`
}

/** Page content for the multi-agent view. `open` holds the user's explicit expand/collapse choices. */
export function renderAgents({ data, language = 'zh', open = {}, error = '', hasProject = true, action = '' } = {}) {
  const t = (key, ...values) => agentsText(language, key, ...values)
  const header = `<div class="page-header"><div><h1>${escape(t('title'))}</h1><p>${escape(t('subtitle'))}</p></div></div>`
  const state = (title, hint, extra = '') => `${header}<div class="panel"><div class="empty"><h3>${escape(t(title))}</h3><p>${escape(hint)}</p>${extra}</div></div>`
  if (!hasProject) return state('noProject', t('noProjectHint'))
  if (error) return state('loadError', error)
  if (!data) return `${header}<div class="initial-loading" role="status">${escape(t('loading'))}</div>`
  if (!data.totals.dispatches) return state('empty', t('emptyHint'), action)
  const loop = data.loop?.status
  const rounds = data.rounds.map(round => round.state === 'open' && (loop?.stop_reason || (loop?.should_continue !== true && ['failed', 'cancelled'].includes(round.steps.at(-1)?.status))) ? { ...round, state: 'incomplete' } : round)
  const totals = { ...data.totals, incomplete_rounds: rounds.filter(round => round.state === 'incomplete').length }
  const stopReason = loop?.stop_reason && t(words[`stop_${loop.stop_reason}`] ? `stop_${loop.stop_reason}` : 'stop_unknown')
  const stopNotice = stopReason ? `<p class="section-note" role="status">${escape(Number.isInteger(loop.rounds_completed) ? t('stoppedRunSummary', stopReason, loop.rounds_completed) : t('loopStopped', stopReason))}</p>` : ''
  const isOpen = key => agentIsOpen(data, open, key)
  const hidden = data.rounds.flatMap(round => round.steps).filter(step => step.input?.text === undefined && step.output?.text === undefined && (step.input || step.output)).length
  const after = data.after_last_round?.requests_total ? `<section class="panel agent-panel"><div class="panel-heading"><h2>${escape(t('afterLast'))}</h2></div><p class="agent-hint">${escape(t('afterLastHint'))}</p><div class="agent-rounds">${mainBlocks(data.after_last_round, t)}</div></section>` : ''
  return `${header}${stopNotice}${statCards(totals, t)}${roleTable(data.roles, language, t)}` +
    `<section class="panel agent-panel"><div class="panel-heading"><h2>${escape(t('byRound'))}</h2></div><p class="agent-hint">${escape(t('roundRule'))}</p><div class="agent-rounds">${[...rounds].reverse().map(round => roundCard(round, language, t, isOpen)).join('')}</div>${hidden ? `<p class="agent-hint">${escape(t('moreOlder', hidden))}</p>` : ''}</section>` +
    after + `<p class="agent-note">${escape(t('note'))}</p>`
}
