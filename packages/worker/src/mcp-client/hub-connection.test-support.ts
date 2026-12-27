// Install the SDK doubles before any module imports its OAuth provider.
import {
	McpClientHub,
	currentHubManager,
	type StoredTokens,
	type FakeConnection,
	type FakeManager,
} from './hub-manager.test-support.ts'
import { listMemoryDurableObjectStorage } from '#worker/test-support/memory-do-storage.ts'
import {
	openMcpOAuthStorageValue,
	sealMcpOAuthStorageValue,
} from './sealed-oauth-storage.ts'
import { vi } from 'vitest'

export type Hub = InstanceType<typeof McpClientHub>

export const callbackUrl =
	'https://kody.codes/account/mcp-servers/oauth/callback'

const testHubOwner = 'owner-test'
const testHubEnv = {
	SECRET_STORE_KEY: 'hub-oauth-test-secret-store-key-32-chars',
}

/** Reads a stored value the way the hub sees it (sealed OAuth keys opened). */
export function opened(values: Map<string, unknown>, key: string) {
	return openMcpOAuthStorageValue({
		env: testHubEnv,
		ownerId: testHubOwner,
		key,
		value: values.get(key),
	})
}

/** Seeds a stored value the way the hub writes it (OAuth secrets sealed). */
export async function seal(
	values: Map<string, unknown>,
	key: string,
	value: unknown,
) {
	values.set(
		key,
		await sealMcpOAuthStorageValue({
			env: testHubEnv,
			ownerId: testHubOwner,
			key,
			value,
		}),
	)
}

export function createHub() {
	const values = new Map<string, unknown>()
	const state = {
		storage: {
			sql: { exec: vi.fn(() => []) },
			put: vi.fn(
				async (
					keyOrEntries: string | Record<string, unknown>,
					value?: unknown,
				) => {
					if (typeof keyOrEntries === 'string') {
						values.set(keyOrEntries, value)
						return
					}
					for (const [key, entryValue] of Object.entries(keyOrEntries)) {
						values.set(key, entryValue)
					}
				},
			),
			get: vi.fn(async (key: string | Array<string>) =>
				Array.isArray(key)
					? new Map(
							key
								.filter((item) => values.has(item))
								.map((item) => [item, values.get(item)]),
						)
					: values.get(key),
			),
			list: vi.fn(async (options?: DurableObjectListOptions) =>
				listMemoryDurableObjectStorage(values, options),
			),
			delete: vi.fn(async (keys: string | Array<string>) => {
				for (const key of Array.isArray(keys) ? keys : [keys]) {
					values.delete(key)
				}
			}),
		},
		id: { name: testHubOwner },
	} as unknown as DurableObjectState
	const hub = new McpClientHub(state, testHubEnv as Env)
	const manager = currentHubManager()
	return { state, values, hub, manager }
}

export function seedServer(
	manager: FakeManager,
	input: { callbackUrl?: string; clientId?: string; authUrl?: string } = {},
) {
	const redirectUrl = input.callbackUrl ?? callbackUrl
	const clientId = input.clientId ?? 'client-1'
	const authUrl =
		input.authUrl ?? 'https://auth.example/authorize?state=ok.server-1'
	const provider = {
		serverId: 'server-1',
		clientId,
		authUrl,
		redirectUrl,
		storedTokens: null as StoredTokens,
		storedDiscovery: undefined as unknown,
		async tokens() {
			return this.storedTokens ?? undefined
		},
		async discoveryState() {
			return this.storedDiscovery
		},
	}
	manager.rows = [
		{
			id: 'server-1',
			name: 'mediarss',
			server_url: 'https://mediarss.example/mcp',
			callback_url: redirectUrl,
			client_id: clientId,
			auth_url: authUrl,
			server_options: null,
		},
	]
	const connection: FakeConnection = {
		connectionState: 'authenticating',
		connectionError: null,
		instructions: null,
		tools: [],
		options: {
			client: {},
			transport: {
				type: 'auto',
				headers: { 'X-Test': 'preserved' },
				sessionId: 'stale-2025-session',
				protocolVersion: '2025-11-25',
				authProvider: provider,
			},
		},
	}
	manager.mcpConnections = { 'server-1': connection }
	return connection
}

export async function seedReadyHomeServer(hub: Hub, manager: FakeManager) {
	const connection = seedServer(manager)
	connection.connectionState = 'ready'
	manager.rows[0]!.name = 'home'
	await hub.getSnapshot()
	return connection
}

export function setTokens(connection: FakeConnection, tokens: StoredTokens) {
	connection.options.transport.authProvider.storedTokens = tokens
}

export function oauthCallback(hub: Hub, state: string) {
	return hub.handleOAuthCallback({
		url: `${callbackUrl}?code=abc&state=${state}.server-1`,
		callbackUrl,
	})
}

export function reconnect(hub: Hub) {
	return hub.reconnectServer({ serverId: 'server-1', callbackUrl })
}

export function addServer(
	hub: Hub,
	input: { name?: string; url?: string } = {},
) {
	return hub.addServer({
		serverId: 'server-1',
		name: input.name ?? 'analytics',
		url: input.url ?? 'https://analytics.example/mcp',
		callbackUrl,
	})
}
