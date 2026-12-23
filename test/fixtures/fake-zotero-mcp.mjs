// A minimal stdio MCP server standing in for a Zotero library. It exists only for tests: it publishes one
// Zotero-named tool and answers with a fixed marker, so no Zotero installation or credential is involved.
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'

const server = new Server({ name: 'fixture-zotero', version: '1.0.0' }, { capabilities: { tools: {} } })
server.setRequestHandler(ListToolsRequestSchema, () => ({
  tools: [{ name: 'zotero_search_items', description: 'Search the fixture library.', inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false } }],
}))
server.setRequestHandler(CallToolRequestSchema, request => ({ content: [{ type: 'text', text: `ZOTERO_FIXTURE_ITEM:${request.params.arguments.query}` }] }))
await server.connect(new StdioServerTransport())
