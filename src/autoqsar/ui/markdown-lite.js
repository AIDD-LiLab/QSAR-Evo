const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]))

// Inline: `code` and **bold** only. Everything is escaped first; links, images and raw HTML are never produced.
function inline(text) {
  return escape(text).split(/(`[^`\n]+`)/).map(part => part.startsWith('`') && part.endsWith('`') && part.length > 2
    ? `<code>${part.slice(1, -1)}</code>`
    : part.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')).join('')
}

const fence = /^\s*```/
const heading = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/
const bullet = /^\s*[-*•]\s+(.*)$/
const numbered = /^\s*\d{1,3}[.)]\s+(.*)$/
const tableRow = /^\s*\|.*\|\s*$/
const tableRule = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/
const cells = line => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim())

/**
 * A small, safe renderer for the Markdown that models write into records: paragraphs, headings, bullet and numbered
 * lists, pipe tables, fenced code, `code` and **bold**. It returns HTML in which all text is escaped.
 */
export function renderMarkdownLite(source) {
  const lines = String(source ?? '').replace(/\r\n/g, '\n').split('\n')
  const out = []
  let paragraph = []
  const flush = () => { if (paragraph.length) { out.push(`<p>${paragraph.map(inline).join('<br>')}</p>`); paragraph = [] } }
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    if (fence.test(line)) {
      flush()
      const code = []
      for (index++; index < lines.length && !fence.test(lines[index]); index++) code.push(lines[index])
      out.push(`<pre class="md-code"><code>${escape(code.join('\n'))}</code></pre>`)
    } else if (!line.trim()) flush()
    else if (heading.test(line)) { flush(); out.push(`<p class="md-heading">${inline(line.match(heading)[1])}</p>`) }
    else if (tableRow.test(line) && index + 1 < lines.length && tableRule.test(lines[index + 1])) {
      flush()
      const head = cells(line), rows = []
      for (index += 2; index < lines.length && tableRow.test(lines[index]); index++) rows.push(cells(lines[index]))
      index--
      out.push(`<div class="md-table"><table><thead><tr>${head.map(cell => `<th>${inline(cell)}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${head.map((_cell, column) => `<td>${inline(row[column] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`)
    } else if (bullet.test(line) || numbered.test(line)) {
      flush()
      const ordered = numbered.test(line) && !bullet.test(line)
      const items = []
      for (; index < lines.length && (ordered ? numbered : bullet).test(lines[index]); index++) items.push(lines[index].match(ordered ? numbered : bullet)[1])
      index--
      out.push(`<${ordered ? 'ol' : 'ul'}>${items.map(item => `<li>${inline(item)}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`)
    } else paragraph.push(line.trim())
  }
  flush()
  return `<div class="md">${out.join('')}</div>`
}
