import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { GUIDED_ROLE_POLICIES } from '../src/autoqsar/research-mode.js'
import { componentCatalog } from '../src/autoqsar/component-catalog.js'

// A live IDEA that was told to propose one "family with no measured result" satisfied it with a kernel on fingerprint bits,
// never considered a pretrained or 3D entry of the catalog, and called the one pretrained encoder it did mention outside-library.
// These checks pin the wording that closes that gap; they cannot prove how a model behaves.
const skill = fs.readFileSync(new URL('../config/skills/qsar-evo-propose-experiments/SKILL.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('the proposal skill carries the same ledger, download-class and cost rules as the role policy', () => {
  // Owner-approved tightening (B1b): plain substrings, so parentheses and quotes need no escaping.
  for (const text of [
    'When no `download` entry has a measured result in this project, the three proposals must include one, the best-fitting unmeasured `download` entry, unless a required input is missing for every one of them',
    'either ruled out on one ledger line or listed as open for later rounds, and a reason may only be (a) a required input that is missing, (b) weights or code that are unavailable or whose license forbids the use, established by opening the public model card or package page with `web_fetch` in this dispatch',
    'a page you did not open or could not open establishes nothing: mark it unverified and keep the entry in play',
    '(c) a figure taken from project records, cited by record ID',
    'A time, compute or cost claim without such a figure ("GPU-class compute", "does not fit the remaining time") is not a reason, and neither are "cheaper variants first", "no download required" or a recorded technical failure',
  ]) assert.ok(skill.includes(text), text.slice(0, 60))
  assert.doesNotMatch(skill, /a stated cost above the remaining budget|better-fitting download entry proposed instead/, 'the old escapes are gone')
  for (const pattern of [
    /Open the handoff with a coverage ledger/,
    /`idsByImplementation` lists every ID/,
    /variants of measured IDs, not new ones/,
    /At least one proposal must be built on an unmeasured ID/,
    /carries a feasibility line: package or model identifier and revision, weights size and license/,
    /what EXECUTE must do/,
    /is cited by that entry's ID and is never called outside-library/,
    /cost alone never places an unmeasured-family candidate below a variant of the current leader/,
    /within about 2,500 words/,
  ]) assert.match(skill, pattern)
  assert.doesNotMatch(skill, /\bPXR\b|NR1I2|OpenADMET/i, 'The skill stays generic')
})

test('the policy hard-codes no catalog entry ID, and the download-class entries its decision step targets still exist', () => {
  const catalog = componentCatalog()
  // The runtime block supplies the IDs (idsByImplementation); prose that named one could go stale when an entry is renamed.
  for (const entry of catalog.entries.filter(item => item.id.includes('-'))) {
    assert.equal(GUIDED_ROLE_POLICIES.idea.includes(entry.id), false, entry.id)
    assert.equal(skill.includes(entry.id), false, entry.id)
  }
  const download = catalog.entries.filter(entry => entry.implementation === 'download' && ['feature', 'model'].includes(entry.kind))
  assert.ok(download.some(entry => entry.requirements.join(' ').match(/weights/i)), 'the catalog still has a download entry that needs pretrained weights')
  assert.ok(download.some(entry => entry.inputs.includes('conformers')), 'the catalog still has a 3D entry')
})
