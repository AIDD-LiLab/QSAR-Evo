import assert from 'node:assert/strict'
import { runAutoqsar as bootApplication } from '../../config/autoqsar-runtime.mjs'
import { getResearchStore } from '../../src/autoqsar/research-store.js'
import { getRecorder } from '../../src/autoqsar/recorder.js'

/** Explicit, separately configured Recorder for runtime regression fixtures.
 * This is not a production fallback or a way to disable required recording. */
export function configureFixtureRecorder(home) {
  const store = getResearchStore({ home })
  const recorder = getRecorder({ store, fetchImpl: async (_url, options) => {
    const request = JSON.parse(options.body)
    assert.equal(request.model, 'local-memory-fixture')
    assert.equal(request.tools, undefined)
    assert.deepEqual(request.messages.map(message => message.role), ['system', 'user'])
    const packet = JSON.parse(request.messages[1].content)
    assert.ok(packet.events.every(event => typeof event.id === 'string'))
    return { ok: true, text: async () => JSON.stringify({ choices: [{ message: { content: '{"status":"skip","records":[]}' } }] }) }
  } })
  if (!recorder.readiness().configured) recorder.configure({ baseUrl: 'http://fixture.invalid/v1', model: 'local-memory-fixture', authMode: 'none' })
  return recorder
}

export async function runAutoqsar(options) {
  configureFixtureRecorder(options.home)
  return bootApplication(options)
}
