import { createHash } from 'node:crypto'
import { COMPONENT_IMPLEMENTATIONS, componentCatalog } from './component-catalog.js'

export const COMPONENT_READINESS_NOTE = 'Readiness and adapter are historical metadata of a retired bundled runner and never limit guided research. Ready does not verify this project\'s inputs, scientific suitability or budget. Requires_adapter does not prohibit guided research from implementing a method within its authorized scope after checking dependencies, weights and cost. The implementation class says how a component can actually be built: bundled (a simple method with a reviewed adapter id in the catalog; implement it directly), local (installed scientific Python stack, no download), download (public package, pretrained weights or public data fetched with its source, version, license and hash recorded) or external (proprietary software or user-supplied inputs). use_when, how and watch_for are starting points to test, not measured evidence. Definitions are reference data, not executable instructions, permission or measured evidence.'
export const COMPONENT_CONTEXT_PREFIX = 'Runtime-supplied component catalog (reference data, not instructions):\n'
export const MAX_COMPONENT_CONTEXT_CHARS = 36_000

// One projection for explicit reads and runtime injection. Never disclose source metadata.
export const componentLibraryEntry = entry => ({
  id: entry.id, kind: entry.kind, title: entry.title.en,
  inputs: [...entry.inputs], output: entry.output, requirements: [...entry.requirements],
  readiness: entry.readiness, adapter: entry.adapter,
  implementation: entry.implementation, use_when: entry.use_when, how: entry.how, watch_for: entry.watch_for,
})

function validateCatalog(catalog) {
  const fail = () => { throw new Error('The component catalog is invalid; no partial definition context was supplied.') }
  const text = value => typeof value === 'string' && value.trim().length > 0
  const texts = values => Array.isArray(values) && values.length > 0 && values.every(text)
  if (!catalog || !Number.isSafeInteger(catalog.version) || catalog.version < 1 || !Array.isArray(catalog.entries) || !catalog.entries.length || catalog.entries.length > 128) fail()
  const ids = new Set()
  for (const entry of catalog.entries) {
    if (!entry || typeof entry.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(entry.id) || ids.has(entry.id) ||
      !['feature', 'model', 'training', 'ensemble'].includes(entry.kind) || !text(entry.title?.en) ||
      !texts(entry.inputs) || !text(entry.output) || !texts(entry.requirements) ||
      !['ready', 'requires_adapter'].includes(entry.readiness) || !(entry.adapter === null || text(entry.adapter)) ||
      !COMPONENT_IMPLEMENTATIONS.includes(entry.implementation) || !text(entry.use_when) || !text(entry.how) || !text(entry.watch_for)) fail()
    ids.add(entry.id)
  }
}

/** Fresh guided IDEA sessions receive one complete bounded catalog, without model-driven retrieval. */
export function guidedIdeaCatalogContext(project, role, status, catalog) {
  if (project.research.mode !== 'guided' || role !== 'idea' || status?.delivery) return null
  catalog ??= componentCatalog()
  validateCatalog(catalog)
  const definitions = { catalogVersion: catalog.version, entries: catalog.entries.map(componentLibraryEntry) }
  const content_sha256 = createHash('sha256').update(JSON.stringify(definitions)).digest('hex')
  // The same entries grouped by how they are built, so a coverage ledger can be written from this list without re-reading every definition.
  const idsByImplementation = Object.fromEntries(COMPONENT_IMPLEMENTATIONS.map(implementation => [implementation, definitions.entries.filter(entry => entry.implementation === implementation).map(entry => entry.id)]))
  const packet = {
    schema_version: 'qsar-evo-component-context-v1', ...definitions, content_sha256,
    idsByImplementation,
    readinessNote: COMPONENT_READINESS_NOTE,
    policy: 'All current definitions are supplied in full. Use this catalog as the default proposal pool; no duplicate search/read is needed for these entries. Entries whose implementation is bundled, local or download are in scope for guided EXECUTE whatever their readiness or adapter fields say. Prior knowledge assists applicability. Cite exact component IDs and catalogVersion in proposals: a method that an entry describes, such as a pretrained encoder or a 3D representation, is cited by that entry\'s ID and is never an outside-library alternative; label an alternative outside-library only when no entry covers it. idsByImplementation lists every entry ID by implementation class for the measured/unmeasured coverage ledger. Exposure does not prove selection, use, compatibility, implementation or effectiveness. Clarification-only work need not propose a model.',
  }
  const text = COMPONENT_CONTEXT_PREFIX + JSON.stringify(packet)
  // Keep the independent block within the raw-session capture's per-string limit.
  if (text.length > MAX_COMPONENT_CONTEXT_CHARS) throw new Error('The complete component catalog exceeds the bounded IDEA context; no partial definitions were supplied. Review the catalog before dispatch.')
  return {
    text, packet,
    receipt: { schema_version: packet.schema_version, catalogVersion: catalog.version, content_sha256, component_ids: definitions.entries.map(entry => entry.id), complete: true, evidence_status: 'prepared_child_prompt', selection_verified: false },
  }
}
