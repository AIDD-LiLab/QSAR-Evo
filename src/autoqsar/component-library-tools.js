import { defineTool } from '@deepseek-ai/dsh-tools'
import { componentCatalog } from './component-catalog.js'
import { componentLibraryEntry as modelEntry, COMPONENT_READINESS_NOTE as readinessNote } from './component-library-context.js'

const output = { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] }
const kinds = ['feature', 'model', 'training', 'ensemble']
function checkArguments(args, allowed) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Component library arguments must be an object.')
  if (Object.keys(args).some(key => !allowed.includes(key))) throw new Error('Unexpected component library argument; these tools only read the built-in definitions.')
}

/** Read-only catalog access independent of project files, workflow phase and model execution. */
export function createComponentLibraryTools() {
  return [
    defineTool({
      name: 'qsar_component_library_search',
      description: 'Search the supplied molecular architecture and component library: feature modalities, model families, training mechanisms and ensembles. This is the concrete component catalog, separate from the editable prior knowledge articles. Use a few literal keywords; all words must match. Chinese and English titles are searchable. An empty query browses entries in stable catalog order; follow nextOffset to avoid missing later entries, then read selected IDs. Inspect input compatibility, prerequisites, readiness and the implementation class (bundled, local, download or external) before proposing a bounded comparison. This tool never reads project data, trains, installs or changes anything.',
      parameters: {
        query: { type: 'string', description: 'At most 200 characters of literal, whitespace-separated keywords; empty or omitted browses the catalog. All words must match. Shorten an unsuccessful query; no regular expressions or semantic search.' },
        kind: { type: 'string', enum: kinds, description: 'Optional category filter; omit to include features, models, training mechanisms and ensembles.' },
        limit: { type: 'integer', description: 'Page size from 1 to 32; default 10.' },
        offset: { type: 'integer', description: 'Zero-based offset into the matching entries; default 0. Use nextOffset returned by the preceding page.' },
      },
      output,
      isConcurrencySafe: () => true,
      async execute(args, exec) {
        exec.signal?.throwIfAborted()
        checkArguments(args, ['query', 'kind', 'limit', 'offset'])
        const { query = '', kind, limit = 10, offset = 0 } = args
        if (typeof query !== 'string' || query.length > 200) throw new Error('query must be text of at most 200 characters.')
        if (kind !== undefined && !kinds.includes(kind)) throw new Error('Unknown component library kind.')
        if (!Number.isInteger(limit) || limit < 1 || limit > 32) throw new Error('limit must be an integer from 1 to 32.')
        if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('offset must be a non-negative safe integer.')
        const catalog = componentCatalog()
        const words = query.trim().toLowerCase().split(/\s+/u).filter(Boolean)
        const matches = catalog.entries.filter(entry => {
          if (kind !== undefined && entry.kind !== kind) return false
          const text = [entry.id, entry.kind, entry.title.en, ...entry.inputs, entry.output, ...entry.requirements, entry.implementation, entry.use_when, entry.how, entry.watch_for].join(' ').toLowerCase()
          return words.every(word => text.includes(word))
        })
        const entries = matches.slice(offset, offset + limit).map(modelEntry)
        return {
          catalogVersion: catalog.version, total: catalog.entries.length, matches: matches.length,
          offset, limit, nextOffset: offset + entries.length < matches.length ? offset + entries.length : null,
          readinessNote, entries,
        }
      },
    }),
    defineTool({
      name: 'qsar_component_library_read',
      description: 'Read one supplied architecture/component definition by its search result ID, including input and output contracts, prerequisites, historical readiness and adapter metadata, implementation class and practical use_when/how/watch_for hints. Cite its ID and catalogVersion in a proposal. Unlike a prior knowledge article, this describes a candidate component; it does not prove effectiveness on the current endpoint. Requires_adapter means the finite runner lacks an adapter, not that guided research may never implement the method. No project data is accessed and no training or code is executed.',
      parameters: { id: { type: 'string', required: true, description: 'Exact component ID returned by qsar_component_library_search.' } },
      output,
      isConcurrencySafe: () => true,
      async execute(args, exec) {
        exec.signal?.throwIfAborted()
        checkArguments(args, ['id'])
        if (typeof args.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(args.id)) throw new Error('id must be an exact component identifier returned by search.')
        const catalog = componentCatalog()
        const entry = catalog.entries.find(item => item.id === args.id)
        if (!entry) throw new Error('Unknown component library entry; search the current catalog for a valid ID.')
        return { catalogVersion: catalog.version, readinessNote, entry: modelEntry(entry) }
      },
    }),
  ]
}
