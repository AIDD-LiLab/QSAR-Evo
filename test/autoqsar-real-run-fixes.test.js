import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { AUTOQSAR_ROLES, WINDOWS_SHELL_NOTE } from '../src/autoqsar/roles.js'
import { GUIDED_ROLE_POLICIES } from '../src/autoqsar/research-mode.js'
import { buildAgentActivity } from '../src/autoqsar/agent-activity.js'

// Findings from the first run with a real model (driving ORCHESTRATOR and the specialists in the packaged app).

test('no vendor connection ships: the model list holds only connections the person adds, and no output limit is preset', () => {
  const config = fs.readFileSync(new URL('../config/autoqsar.patch.yml', import.meta.url), 'utf8')
  assert.match(config, /- id: llm-deepseek\n  disabled: true\n/, 'The runtime\'s ready-made vendor connection is switched off')
  // A preset limit of 4096 once stopped the real IDEA and EVALUATE specialists with "max-tokens"; with no preset
  // connection there is no shipped limit to get wrong: each connection states its own.
  assert.doesNotMatch(config, /maxTokens|baseURL|apiKeyEnv/)
  assert.match(config, /- id: agent-default-model\n  config:\n    provider: unconfigured\n    model: select-a-model\n/)
})

test('on Windows specialists diagnose current shell evidence instead of assuming an old environment failure', t => {
  if (process.platform !== 'win32') return t.skip('The shell sandbox note is Windows-only')
  assert.match(WINDOWS_SHELL_NOTE, /current tool result, exit code and stderr/)
  assert.match(WINDOWS_SHELL_NOTE, /If output redirection or shell capture is confirmed to fail/)
  assert.doesNotMatch(WINDOWS_SHELL_NOTE, /does not start when its output is redirected or captured/)
  for (const role of AUTOQSAR_ROLES) assert.ok(role.persona.includes(WINDOWS_SHELL_NOTE), `${role.id} carries the note`)
})

test('elsewhere the note is absent so other platforms are not told something untrue', t => {
  if (process.platform === 'win32') return t.skip('Only meaningful off Windows')
  assert.equal(WINDOWS_SHELL_NOTE, '')
  for (const role of AUTOQSAR_ROLES) assert.doesNotMatch(role.persona, /Windows shell sandbox/)
})

test('a shell command that ended with a negative or very large Windows exit code counts as a failed tool', () => {
  const at = second => new Date(Date.UTC(2026, 9, 5, 4, 0, second)).toISOString()
  const result = (second, body) => ({ id: `r${second}`, created_at: at(second), type: 'tool/result', session_id: 'child', role: 'specialist', payload: { data: { message: { content: [{ type: 'tool-result', toolCallId: 'c', content: [{ type: 'text', text: body }] }] } } } })
  const events = [result(1, 'started\n[exit code: -1073741502]'), result(2, 'started\n[exit code: 3221225794]'), result(3, 'fine\n[exit code: 0]')]
  const { rounds } = buildAgentActivity({ dispatches: [{ id: 'd', role: 'execute', run_id: 'child', label: 'x', status: 'completed', started_at: at(0), ended_at: at(5) }], events })
  assert.equal(rounds[0].steps[0].tool_errors, 2)
})

test('evaluation contracts require independent algorithm semantics checks rather than same-code replay', () => {
  const skill = fs.readFileSync(new URL('../config/skills/qsar-evo-independent-evaluation/SKILL.md', import.meta.url), 'utf8')
  const expert = AUTOQSAR_ROLES.find(role => role.id === 'evaluate').instructions
  for (const contract of [expert, GUIDED_ROLE_POLICIES.evaluate, skill]) {
    assert.match(contract, /tiny independent|tiny independently/)
    assert.match(contract, /trusted (?:library|reference)|mathematical reference/)
    assert.match(contract, /same (?:implementation|function).*bug/)
    assert.match(contract, /disjoint/)
    assert.match(contract, /known.overlap|known overlap/)
    assert.match(contract, /Boolean/)
    assert.match(contract, /uint8/)
    assert.match(contract, /above 255|300-bit/)
  }
  assert.match(skill, /\[1,1,0\].*\[1,0,1\].*= 1\/3/)
  assert.match(skill, /empty-vector convention/)
  assert.match(expert, /failed invariant invalidates/)
  for (const contract of [GUIDED_ROLE_POLICIES.evaluate, skill]) {
    assert.match(contract, /registration below applies only to measurement assignments/)
    assert.match(contract, /evaluation_mode supplementary.*without duplicate performance points/)
  }
})

test('feature preflight contracts stop unsupported/all-NaN descriptors before full fitting', () => {
  const expert = AUTOQSAR_ROLES.find(role => role.id === 'execute').instructions
  const skill = fs.readFileSync(new URL('../config/skills/qsar-evo-independent-evaluation/SKILL.md', import.meta.url), 'utf8')
  for (const contract of [expert, GUIDED_ROLE_POLICIES.execute, skill]) {
    assert.match(contract, /representative/)
    assert.match(contract, /descriptor/)
    assert.match(contract, /finite/)
    assert.match(contract, /first .*exception|first exception/)
    assert.match(contract, /all-NaN/)
    assert.match(contract, /unsupported|unavailable functions/)
  }
  assert.match(expert, /Before building a full feature matrix or fitting/)
  assert.match(expert, /Never silently replace failed features with zeros, drop them, or impute a wholly unavailable feature/)
  assert.match(expert, /missing-value handling.*declared policy.*training folds/)
})

test('evaluation replay remains evidence-driven and small instead of automatically retraining to audit settings', () => {
  const skill = fs.readFileSync(new URL('../config/skills/qsar-evo-independent-evaluation/SKILL.md', import.meta.url), 'utf8')
  for (const contract of [AUTOQSAR_ROLES.find(role => role.id === 'evaluate').instructions, GUIDED_ROLE_POLICIES.evaluate, skill]) {
    assert.match(contract, /provenance/)
    assert.match(contract, /(?:Do not rerun|do not repeat|Do not repeat) full training (?:merely|solely) to (?:confirm|audit) settings/)
    assert.match(contract, /smallest informative/)
    assert.match(contract, /single-fold/)
    assert.match(contract, /recorded estimator, pipeline/)
    assert.match(contract, /preserv(?:ing|e) original/)
  }
})
