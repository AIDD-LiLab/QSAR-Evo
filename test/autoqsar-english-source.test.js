import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { AUTOQSAR_ROLES, MAIN_PERSONA } from '../src/autoqsar/roles.js'
import { createMemoryTools } from '../src/autoqsar/memory-plugin.js'
import { createKnowledgeTools } from '../src/autoqsar/knowledge-plugin.js'
import { translate } from '../src/autoqsar/ui/i18n.js'

// Code, comments and everything a model reads are English. Chinese appears only as interface text: the translation tables of
// the pages, the window menus and dialogs, and the dictionaries added to the embedded chat. The built-in knowledge library,
// the component catalog, role titles and generated record text have one language.
const root = fileURLToPath(new URL('../', import.meta.url))
import { fileURLToPath } from 'node:url'
const CJK = /[㐀-鿿＀-￯　-〿]/
const BILINGUAL_BY_DESIGN = new Set([
  'src/autoqsar/ui/i18n.js', 'src/autoqsar/ui/app.js', 'src/autoqsar/ui/agents.js', 'src/autoqsar/ui/performance.js', 'src/autoqsar/ui/research-graph.js',
  'src/autoqsar/ui/source-events.js', 'src/autoqsar/ui/node-view.js', 'src/autoqsar/ui/index.html', 'src/autoqsar/harness-brand-client.js',
  'src/autoqsar/ui/account-connections.js',
  'src/main.js', 'src/window-lifecycle.js', 'src/update-menu.js', 'src/update-service.js', 'src/startup.html',
  'scripts/prepare-branding.mjs',
])

function sources(directory, found = []) {
  for (const entry of fs.readdirSync(path.join(root, directory), { withFileTypes: true })) {
    const relative = `${directory}/${entry.name}`
    if (entry.isDirectory()) sources(relative, found)
    else if (/\.(js|mjs|json|html|css|yml|yaml|ps1|cmd)$/i.test(entry.name)) found.push(relative)
  }
  return found
}
const files = ['src', 'config', 'scripts'].flatMap(directory => sources(directory)).filter(file => !file.includes('node_modules'))
const read = file => fs.readFileSync(path.join(root, file), 'utf8')

test('there are no Chinese comments anywhere in the shipped code', () => {
  const offenders = []
  for (const file of files.filter(item => /\.(js|mjs|css|html|ps1)$/i.test(item))) {
    read(file).split(/\r?\n/).forEach((line, index) => {
      const trimmed = line.trim()
      const inComment = /^(\/\/|\/\*|\*|<!--)/.test(trimmed) || /\s\/\/\s.*[㐀-鿿]/.test(line.replace(/'[^']*'|"[^"]*"|`[^`]*`/g, ''))
      if (inComment && CJK.test(line)) offenders.push(`${file}:${index + 1}`)
    })
  }
  assert.deepEqual(offenders, [])
})

test('Chinese appears only in the files that are bilingual on purpose', () => {
  const offenders = files.filter(file => !BILINGUAL_BY_DESIGN.has(file) && CJK.test(read(file)))
  assert.deepEqual(offenders, [], 'Server messages, prompts, tools, built-in knowledge, catalogs, scripts and configuration are English')
})

test('the allowlist only names files that exist and still hold interface text in Chinese', () => {
  for (const file of BILINGUAL_BY_DESIGN) {
    assert.ok(files.includes(file), file)
    assert.match(read(file), CJK, `${file} no longer needs to be on the allowlist`)
  }
})

test('library text and the prompts the interface writes do not follow the interface language', () => {
  const app = read('src/autoqsar/ui/app.js')
  assert.match(app, /const local = \(object, key\) => object\?\.\[`\$\{key\}_en`\] \?\? object\?\.\[key\] \?\? ''/)
  assert.match(app, /data-edit-language="en"/)
  assert.doesNotMatch(app, /buildResearchPrompt\([^)]*\blanguage\b/)
  assert.doesNotMatch(app, /suggestedMetrics\([^)]*\blanguage\b/)
  assert.match(app, /agentsText\('en', 'loopGoalDefault'/)
  const starters = read('src/autoqsar/harness-brand-client.js').split(/\r?\n/).filter(line => /'tasks\.[a-z]+\.prompt':/.test(line))
  assert.equal(starters.length, 4, 'One English draft per starter, shared by both dictionaries')
  for (const line of starters) assert.doesNotMatch(line, CJK)
  // The fixed request does not name a reply language: the assistant follows the language the person writes in.
  for (const key of ['guidedPromptStart', 'guidedPromptClarify']) assert.doesNotMatch(translate('en', key), /in English|in Chinese/i, key)
})

test('every prompt and tool description a model reads is English', () => {
  const texts = [MAIN_PERSONA, ...AUTOQSAR_ROLES.flatMap(role => [role.persona, role.description, role.label])]
  for (const tool of [...createMemoryTools({ userQuestions: {} }, { store: {} }), ...createKnowledgeTools({ store: {} })]) texts.push(tool.description, JSON.stringify(tool.parameters))
  assert.ok(texts.length > 30)
  for (const text of texts) assert.doesNotMatch(String(text), CJK, String(text).slice(0, 80))
})

test('the page shell and the startup screen default to English', () => {
  assert.match(read('src/autoqsar/ui/index.html'), /<html lang="en">/)
  assert.match(read('src/startup.html'), /aria-label="Starting"/)
  assert.match(read('src/autoqsar/ui/app.js'), /let language = persisted\('autoqsar\.language'\) === 'zh' \? 'zh' : 'en'/)
})
