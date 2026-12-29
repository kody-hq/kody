import { createServer } from 'node:http'
import {
	Client,
	StreamableHTTPClientTransport,
	type ClientOptions,
} from '@modelcontextprotocol/client'

/** Serves a fetch-style MCP handler on a local port for outbound tests. */
export async function startRemoteMcpServer(
	handle: (request: Request) => Promise<Response>,
) {
	const methods: Array<string> = []
	const server = createServer((req, res) => {
		void (async () => {
			const chunks: Array<Buffer> = []
			for await (const chunk of req) chunks.push(Buffer.from(chunk))
			const body = Buffer.concat(chunks)
			const headers = new Headers()
			for (const [key, value] of Object.entries(req.headers)) {
				if (typeof value === 'string') headers.set(key, value)
				else if (Array.isArray(value)) headers.set(key, value.join(', '))
			}
			if (body.length > 0) {
				try {
					const parsed = JSON.parse(body.toString()) as { method?: string }
					if (typeof parsed.method === 'string') methods.push(parsed.method)
				} catch {
					// Not a JSON-RPC body.
				}
			}
			const response = await handle(
				new Request(
					new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`),
					{
						method: req.method,
						headers,
						...(body.length > 0
							? ({ body, duplex: 'half' } satisfies RequestInit & {
									duplex: 'half'
								})
							: {}),
					},
				),
			)
			res.statusCode = response.status
			response.headers.forEach((value, key) => res.setHeader(key, value))
			res.flushHeaders()
			if (response.body) {
				try {
					for await (const chunk of response.body) res.write(chunk)
				} catch {
					// The client closed the stream.
				}
			}
			res.end()
		})().catch(() => {
			res.statusCode = 500
			res.end()
		})
	})
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	const address = server.address()
	if (!address || typeof address === 'string') {
		throw new Error('Test MCP server has no port.')
	}
	return {
		origin: `http://127.0.0.1:${address.port}`,
		methods,
		async [Symbol.asyncDispose]() {
			server.closeAllConnections()
			await new Promise<void>((resolve) => server.close(() => resolve()))
		},
	}
}

/** Connects a real SDK client the way the hub configures its connections. */
export async function connectRemoteMcpClient(
	origin: string,
	options: ClientOptions = {},
) {
	const client = new Client(
		{ name: 'Kody', version: '1.0.0' },
		{
			versionNegotiation: { mode: 'auto' },
			inputRequired: { autoFulfill: false },
			capabilities: { elicitation: { form: {}, url: {} } },
			...options,
		},
	)
	const transport = new StreamableHTTPClientTransport(new URL('/mcp', origin))
	await client.connect(transport)
	return {
		client,
		async [Symbol.asyncDispose]() {
			await client.close().catch(() => undefined)
			await transport.close().catch(() => undefined)
		},
	}
}
