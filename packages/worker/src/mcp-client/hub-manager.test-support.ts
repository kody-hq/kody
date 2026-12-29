import { vi } from 'vitest'
import type * as CloudflareWorkers from 'cloudflare:workers'
import type { DurableObjectOAuthClientProvider } from 'agents/mcp/do-oauth-client-provider'

// Mock the Agents SDK client manager, lifecycle and Workers base class, then load
// the real hub against them. Each test brings its own Durable Object storage.
type FakeServerRow = {
	id: string
	name: string
	server_url: string
	callback_url: string
	client_id: string | null
	auth_url: string | null
	server_options: string | null
}

export type StoredTokens = {
	access_token?: string
	refresh_token?: string
} | null

export type FakeConnection = {
	connectionState: string
	connectionError: string | null
	instructions: string | null
	tools: Array<{ name: string; inputSchema: { type: 'object' } }>
	options: {
		client: Record<string, unknown>
		transport: {
			type: string
			fetch?: typeof fetch
			headers?: Record<string, string>
			sessionId?: string
			protocolVersion?: string
			authProvider: {
				serverId: string
				clientId?: string
				authUrl?: string
				redirectUrl: string
				coalesceFetch?: typeof fetch
				storedTokens?: StoredTokens
				storedDiscovery?: unknown
				tokens?: () => Promise<unknown>
				discoveryState?: () => Promise<unknown>
			}
		}
	}
}

type ConnectBehavior =
	| 'oauth'
	| 'ready'
	| 'disconnected'
	| 'connected'
	| 'authenticating-no-url'
	| 'probe-silent'

export type FakeManager = {
	waitForConnections: () => Promise<void>
	rows: Array<FakeServerRow>
	mcpConnections: Record<string, FakeConnection>
	connectCount: number
	connectModes: Array<string>
	registerCount: number
	discoverCount: number
	discoverSucceedsOn: 'never' | 'always' | 'legacy'
	connectBehavior: ConnectBehavior
	connectBehaviors: Array<ConnectBehavior>
	registerFailuresRemaining: number
	registerServer: (
		serverId: string,
		options: {
			url: string
			name: string
			callbackUrl: string
			transport: FakeConnection['options']['transport']
		},
	) => Promise<void>
	connectGate: Promise<void> | null
	callbackMatches: boolean
	callbackResult: {
		serverId?: string
		authSuccess: boolean
		authError?: string
	}
	callTool: (input: { serverId: string; name: string }) => Promise<unknown>
}

const mockModule = vi.hoisted(() => ({
	manager: null as FakeManager | null,
}))

vi.mock('@sentry/cloudflare', () => ({
	instrumentDurableObjectWithSentry: (
		_factory: unknown,
		durableObjectClass: new (...args: Array<never>) => unknown,
	) => durableObjectClass,
}))

vi.mock('cloudflare:workers', async (importOriginal) => {
	const actual = await importOriginal<typeof CloudflareWorkers>()
	return {
		...actual,
		DurableObject: class {
			protected readonly ctx: DurableObjectState
			protected readonly env: Env

			constructor(ctx: DurableObjectState, env: Env) {
				this.ctx = ctx
				this.env = env
			}
		},
	}
})

vi.mock('agents/mcp/do-oauth-client-provider', async (importOriginal) => {
	const actual = await importOriginal<{
		DurableObjectOAuthClientProvider: typeof DurableObjectOAuthClientProvider
	}>()
	return {
		DurableObjectOAuthClientProvider: class
			extends actual.DurableObjectOAuthClientProvider
		{
			override get authUrl() {
				return super.authUrl
			}

			set authUrl(value: string | undefined) {
				Reflect.set(this, '_authUrl_', value)
			}
		},
	}
})

vi.mock('agents/lifecycle', () => ({
	Lifecycle: class {
		static install() {
			return new this()
		}

		private capabilities: Array<{ onStart?: () => Promise<void> }> = []

		use(capability: { onStart?: () => Promise<void> }) {
			this.capabilities.push(capability)
			return this
		}

		async start() {
			for (const capability of this.capabilities) {
				await capability.onStart?.()
			}
		}
	},
}))

vi.mock('agents/mcp/client', () => ({
	MCPClientManager: class {
		rows: Array<FakeServerRow> = []
		mcpConnections: Record<string, FakeConnection> = {}
		connectCount = 0
		connectModes: Array<string> = []
		registerCount = 0
		discoverCount = 0
		discoverSucceedsOn: 'never' | 'always' | 'legacy' = 'never'
		connectBehavior: ConnectBehavior = 'oauth'
		connectBehaviors: Array<ConnectBehavior> = []
		registerFailuresRemaining = 0
		connectGate: Promise<void> | null = null
		callbackMatches = true
		callbackResult = {
			serverId: 'server-1',
			authSuccess: false,
			authError: 'State not found or already used',
		}

		constructor() {
			mockModule.manager = this
		}

		async onStart() {}

		saveServerToStorage() {}

		async waitForConnections() {}

		callTool = vi.fn<FakeManager['callTool']>()

		listServers() {
			return this.rows
		}

		async removeServer(serverId: string) {
			this.rows = this.rows.filter((row) => row.id !== serverId)
			delete this.mcpConnections[serverId]
		}

		async registerServer(
			serverId: string,
			options: {
				url: string
				name: string
				callbackUrl: string
				clientId?: string
				authUrl?: string
				client?: Record<string, unknown>
				transport: FakeConnection['options']['transport']
			},
		) {
			if (this.registerFailuresRemaining > 0) {
				this.registerFailuresRemaining -= 1
				throw new Error('Replacement registration failed.')
			}
			this.registerCount += 1
			this.rows.push({
				id: serverId,
				name: options.name,
				server_url: options.url,
				callback_url: options.callbackUrl,
				client_id: options.clientId ?? null,
				auth_url: options.authUrl ?? null,
				server_options: null,
			})
			this.mcpConnections[serverId] = {
				connectionState: 'disconnected',
				connectionError: null,
				instructions: null,
				tools: [],
				options: {
					client: options.client ?? {},
					transport: options.transport,
				},
			}
		}

		async establishConnection() {}

		async connectToServer(serverId: string) {
			this.connectCount += 1
			const connection = this.mcpConnections[serverId]
			if (!connection) {
				throw new Error(
					`Server ${serverId} is not registered. Call registerServer() first.`,
				)
			}
			await this.connectGate
			const provider = connection.options.transport.authProvider
			const connectBehavior =
				this.connectBehaviors.shift() ?? this.connectBehavior
			const mode =
				Reflect.get(
					Reflect.get(connection.options.client, 'versionNegotiation') ?? {},
					'mode',
				) ?? 'auto'
			this.connectModes.push(String(mode))
			if (connectBehavior === 'probe-silent') {
				if (mode === 'legacy') {
					connection.connectionState = 'connected'
					connection.connectionError = null
					return { state: 'connected' }
				}
				connection.connectionState = 'failed'
				return {
					state: 'failed',
					error: 'Version negotiation probe timed out after 10000ms',
				}
			}
			if (connectBehavior === 'ready') {
				connection.connectionState = 'ready'
				connection.connectionError = null
				return { state: 'connected' }
			}
			if (connectBehavior === 'connected') {
				connection.connectionState = 'connected'
				connection.connectionError = null
				return { state: 'connected' }
			}
			if (connectBehavior === 'disconnected') {
				connection.connectionState = 'disconnected'
				connection.connectionError = 'upstream closed'
				return { state: 'disconnected' }
			}
			if (connectBehavior === 'authenticating-no-url') {
				// Stuck authenticating with a grant but no authorize URL — remint
				// must keep leftover refresh tokens (read presence before remove).
				connection.connectionState = 'authenticating'
				connection.connectionError = null
				provider.authUrl = undefined
				const row = this.rows.find((item) => item.id === serverId)
				if (row) row.auth_url = null
				return { state: 'authenticating' }
			}
			if (provider.storedTokens) provider.storedTokens = null
			const row = this.rows.find((item) => item.id === serverId)
			if (!row) throw new Error('Missing fake server row.')
			provider.clientId = row.client_id ?? `client-${this.connectCount}`
			provider.authUrl = `https://auth.example/authorize?state=fresh-${this.connectCount}.${serverId}&redirect_uri=${encodeURIComponent(provider.redirectUrl)}`
			connection.connectionState = 'authenticating'
			row.client_id = provider.clientId
			row.auth_url = provider.authUrl
			return {
				state: 'authenticating',
				authUrl: provider.authUrl,
				clientId: provider.clientId,
			}
		}

		async discoverIfConnected(serverId: string) {
			this.discoverCount += 1
			const connection = this.mcpConnections[serverId]
			if (!connection) return
			const negotiation = Reflect.get(
				connection.options.client,
				'versionNegotiation',
			)
			const isLegacy =
				negotiation != null &&
				typeof negotiation === 'object' &&
				Reflect.get(negotiation, 'mode') === 'legacy'
			if (
				this.discoverSucceedsOn === 'always' ||
				(this.discoverSucceedsOn === 'legacy' && isLegacy)
			) {
				connection.connectionState = 'ready'
				connection.connectionError = null
			}
		}

		isCallbackRequest() {
			return this.callbackMatches
		}

		async handleCallbackRequest() {
			return this.callbackResult
		}
	},
}))

export const { McpClientHub } = await import('./hub.ts')

export function currentHubManager() {
	const manager = mockModule.manager
	if (!manager) throw new Error('Fake manager was not constructed.')
	return manager
}
