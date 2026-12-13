import { once } from 'node:events'
import { createServer } from 'node:http'
import { json } from 'node:stream/consumers'

export async function startMcpToolsMock() {
	const tools = {
		'/many': Array.from({ length: 54 }, (_, index) => `tool_${index + 1}`),
		'/few': ['list_items', 'get_item'],
	}
	const server = createServer(async (request, response) => {
		const names = tools[request.url as keyof typeof tools]
		if (request.method !== 'POST' || !names) {
			response.writeHead(404).end()
			return
		}
		const { id, method } = (await json(request)) as {
			id?: number | string
			method: string
		}
		if (id === undefined) {
			response.writeHead(202).end()
			return
		}
		const payload =
			method === 'initialize'
				? {
						result: {
							protocolVersion: '2025-11-25',
							capabilities: { tools: {} },
							serverInfo: { name: 'Tool catalog', version: '1.0.0' },
						},
					}
				: method === 'tools/list'
					? {
							result: {
								tools: names.map((name) => ({
									name,
									inputSchema: { type: 'object' },
								})),
							},
						}
					: { error: { code: -32601, message: 'Method not found' } }
		response
			.writeHead(200, { 'content-type': 'application/json' })
			.end(JSON.stringify({ jsonrpc: '2.0', id, ...payload }))
	})
	server.listen(0, '127.0.0.1')
	await once(server, 'listening')
	const address = server.address()
	if (!address || typeof address === 'string') throw new Error('No MCP port')
	return {
		origin: `http://127.0.0.1:${address.port}`,
		tools,
		close: () => new Promise<void>((resolve) => server.close(() => resolve())),
	}
}
