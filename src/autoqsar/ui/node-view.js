import { renderMarkdownLite } from './markdown-lite.js'

const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]))
const words = {
  question: ['问题', 'Question'], finding: ['发现', 'Finding'], decision: ['决策', 'Decision'], rationale: ['依据', 'Rationale'],
  details: ['补充细节', 'Details'], notes: ['内容', 'Content'],
  history: ['版本', 'Versions'], confirmed: ['已确认', 'Confirmed'], corrected: ['已修订', 'Corrected'], reviewed: ['已审核', 'Reviewed'],
  agent: ['自动整理', 'Automatic'], current: ['当前', 'current'],
}
export const NODE_FIELD_NAMES = ['question', 'finding', 'decision', 'rationale']
export const nodeFieldLabel = (name, language) => words[name]?.[language === 'en' ? 1 : 0] ?? name
/** A node written with the four fields (Figure 2's card); an older node only has a free-text body. */
export const isStructuredNode = node => NODE_FIELD_NAMES.some(name => typeof node?.[name] === 'string' && node[name].trim())

/**
 * The content of a memory node as a card: Question, Finding, Decision, Rationale (and any details) as labelled blocks,
 * or, for a node that predates the fields, its text laid out as Markdown. All text is escaped.
 */
export function nodeContentMarkup(node, language = 'zh') {
  const block = (name, text, extra = '') => `<section class="node-field node-field-${name}${extra}"><h4>${escape(nodeFieldLabel(name, language))}</h4>${renderMarkdownLite(text)}</section>`
  if (!isStructuredNode(node)) return `<div class="node-card legacy">${block('notes', node?.body ?? '')}</div>`
  return `<div class="node-card">${NODE_FIELD_NAMES.filter(name => typeof node[name] === 'string' && node[name].trim()).map(name => block(name, node[name])).join('')}${typeof node.details === 'string' && node.details.trim() ? block('details', node.details, ' quiet') : ''}</div>`
}

/** v1 → v2 → v3, newest last, each marked by who last changed it. */
export function versionStrip(revisions = [], language = 'zh') {
  if (revisions.length < 2) return ''
  const last = revisions.at(-1).revision
  const chip = revision => {
    const state = ['confirmed', 'corrected', 'reviewed'].includes(revision.review_state) ? revision.review_state : ''
    return `<span class="version-chip${state ? ` ${state}` : ''}${revision.revision === last ? ' latest' : ''}" title="${escape(state ? nodeFieldLabel(state, language) : nodeFieldLabel('agent', language))}">v${escape(revision.revision)}${state ? ` · ${escape(nodeFieldLabel(state, language))}` : ''}</span>`
  }
  return `<div class="version-strip" aria-label="${escape(nodeFieldLabel('history', language))}">${revisions.map(chip).join('<span class="version-arrow" aria-hidden="true">→</span>')}</div>`
}
