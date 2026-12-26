import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { PromiseLruCache } from '#worker/package-registry/published-package-cache.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { mcpClientHubDurableObjectName } from '#worker/user-scoped-durable-object-name.ts'
import type { McpServerConnectionEvent } from './connection-episodes.ts'
import type { McpOAuthAttemptActor } from './oauth-attempt.ts'
import type { SealedMcpPreRegisteredOAuthClient } from './preregistered-oauth-client.ts'
import type {
	McpClientHubSnapshot,
	McpHubConnectResult,
	McpClientHubReadSnapshot,
	McpHubServerSnapshot,
	McpServerConnectResult,
	McpServerOAuthCallbackOutcome,
	McpServerOAuthClientChange,
	McpServerPendingAuthorization,
	McpServerSnapshot,
} from './types.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

const mcpClientHubSnapshotCacheTtlMs = 30_000
const mcpClientHubSnapshotCacheLimit = 100

type McpClientHubClientInput = {
	env: Env
	userId: OwnerId
	waitUntil?: (promise: Promise<unknown>) => void
}

/** Cache/DO key alias for {@link mcpClientHubDurableObjectName}. */
export function mcpClientHubKey(userId: OwnerId) {
	return mcpClientHubDurableObjectName(userId)
}

function getMcpClientHubStub(input: { env: Env; userId: OwnerId }) {
	const key = mcpClientHubDurableObjectName(input.userId)
	return input.env.MCP_CLIENT_HUB.get(input.env.MCP_CLIENT_HUB.idFromName(key))
}

async function emitMcpServerConnectionEvents(input: {
	env: Env
	userId: string
	events: Array<McpServerConnectionEvent>
}): Promise<boolean> {
	if (input.events.length === 0) return true
	const { emitMcpServerConnectionEventsIfNeeded } =
		await import('./package-subscriptions.ts')
	// Await fan-out here, then ack. Do not hand `waitUntil` to the emitter:
	// that would schedule invoke and return true before packages run, and the
	// caller would ack a notice that never reached subscribers.
	return await emitMcpServerConnectionEventsIfNeeded({
		env: input.env,
		userId: input.userId,
		events: input.events,
	})
}

export type McpClientHubClient = {
	addServer(input: {
		serverId: string
		name: string
		url: string
		callbackUrl: string
		actor?: McpOAuthAttemptActor | null
		headers?: Record<string, string>
	}): Promise<McpServerConnectResult>
	reconnectServer(input: {
		serverId: string
		callbackUrl: string
		actor?: McpOAuthAttemptActor | null
	}): Promise<McpServerConnectResult>
	refreshServer(input: { serverId: string }): Promise<McpServerConnectResult>
	removeServer(input: { serverId: string }): Promise<void>
	renameServer(input: { serverId: string; name: string }): Promise<void>
	setPreRegisteredOAuthClient(input: {
		serverId: string
		callbackUrl: string
		client: SealedMcpPreRegisteredOAuthClient | null
		actor?: McpOAuthAttemptActor | null
	}): Promise<McpServerOAuthClientChange>
	handleOAuthCallback(input: {
		url: string
		callbackUrl: string
		actor?: McpOAuthAttemptActor | null
	}): Promise<McpServerOAuthCallbackOutcome>
	bindOAuthAttemptActor(input: {
		serverId: string
		actor: McpOAuthAttemptActor
	}): Promise<{ ok: boolean }>
	getSnapshot(): Promise<McpClientHubSnapshot>
	readPendingAuthorization(input: {
		serverId: string
	}): Promise<McpServerPendingAuthorization | null>
}

/**
 * Call a tool with the org's stored MCP OAuth credentials. Only
 * `resolveCredential` may call this (credential-storage-boundary test).
 * The mcp-connection handle audits each invocation; this function does not,
 * and it must not grow an audit of arguments or return values.
 */
export async function callMcpServerTool(
	input: McpClientHubClientInput & {
		serverId: string
		toolName: string
		args: Record<string, unknown>
	},
): Promise<CallToolResult> {
	const stub = getMcpClientHubStub(input)
	let result: CallToolResult
	try {
		result = (await withDeadline(
			{
				label: 'stub.call_tool',
				timeoutMs: outboundTimeoutMs.durableObjectLongWork,
			},
			() =>
				stub.callTool({
					serverId: input.serverId,
					toolName: input.toolName,
					args: input.args,
				}),
		)) as CallToolResult
	} catch (error) {
		invalidateMcpClientHubSnapshotCache(input)
		await saveReadSnapshot(input, stub)
		await emitConnectionEventsAfterToolCall(input, stub)
		throw error
	}
	// The save may finish after this returns. Until then a status read must ask
	// the hub, not reuse what this isolate cached before the call.
	mcpReadSnapshotCache.delete(mcpClientHubKey(input.userId))
	// `waitUntil` holds the whole follow-up, so delivery does not take it again.
	const { waitUntil, ...followUpInput } = input
	const followUps = Promise.all([
		saveReadSnapshot(followUpInput, stub),
		emitConnectionEventsAfterToolCall(followUpInput, stub),
	])
	if (waitUntil) waitUntil(followUps)
	else await followUps
	return result
}

/**
 * A failure here must not replace the call's own result or error: a caller told
 * that a finished call failed could repeat its side effect. Undelivered events
 * stay pending in the hub, and the next peek delivers them.
 */
async function emitConnectionEventsAfterToolCall(
	input: McpClientHubClientInput,
	stub: ReturnType<typeof getMcpClientHubStub>,
) {
	try {
		await emitPendingConnectionEvents(input, stub)
	} catch (error) {
		reportHandledError('mcp-tool-call-connection-events', error)
	}
}

async function saveReadSnapshot(
	input: McpClientHubClientInput,
	stub: ReturnType<typeof getMcpClientHubStub>,
) {
	try {
		await withDeadline(
			{
				label: 'stub.save_read_snapshot',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() => stub.saveReadSnapshot(),
		)
	} catch (error) {
		console.warn('mcp-read-snapshot-save-failed', error)
	} finally {
		mcpReadSnapshotCache.delete(mcpClientHubKey(input.userId))
	}
}

export function createMcpClientHubClient(
	input: McpClientHubClientInput,
): McpClientHubClient {
	const stub = getMcpClientHubStub(input)
	async function operation<T>(run: () => Promise<T>): Promise<T> {
		invalidateMcpClientHubSnapshotCache(input)
		try {
			return await run()
		} finally {
			await saveReadSnapshot(input, stub)
			invalidateMcpClientHubSnapshotCache(input)
		}
	}
	return {
		async addServer(addInput) {
			const result = await operation(() =>
				withDeadline(
					{
						label: 'stub.add_server',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() => stub.addServer(addInput),
				),
			)
			await emitPendingConnectionEvents(input, stub)
			return toMcpServerConnectResult(result)
		},
		async reconnectServer(reconnectInput) {
			const result = await operation(() =>
				withDeadline(
					{
						label: 'stub.reconnect_server',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() => stub.reconnectServer(reconnectInput),
				),
			)
			await emitPendingConnectionEvents(input, stub)
			return toMcpServerConnectResult(result)
		},
		async refreshServer(refreshInput) {
			const result = await operation(() =>
				withDeadline(
					{
						label: 'stub.refresh_server',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() => stub.refreshServer(refreshInput),
				),
			)
			await emitPendingConnectionEvents(input, stub)
			return toMcpServerConnectResult(result)
		},
		async removeServer(removeInput) {
			await operation(() =>
				withDeadline(
					{
						label: 'stub.remove_server',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() => stub.removeServer(removeInput),
				),
			)
		},
		async renameServer(renameInput) {
			await operation(() =>
				withDeadline(
					{
						label: 'stub.rename_server',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() => stub.renameServer(renameInput),
				),
			)
		},
		async setPreRegisteredOAuthClient(clientInput) {
			const change = await operation(() =>
				withDeadline(
					{
						label: 'stub.set_pre_registered_oauth_client',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() => stub.setPreRegisteredOAuthClient(clientInput),
				),
			)
			await emitPendingConnectionEvents(input, stub)
			return {
				...change,
				connection: toMcpServerConnectResult(change.connection),
			}
		},
		async handleOAuthCallback(callbackInput) {
			const result = await operation(() =>
				withDeadline(
					{
						label: 'stub.handle_oauth_callback',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() => stub.handleOAuthCallback(callbackInput),
				),
			)
			await emitPendingConnectionEvents(input, stub)
			return result
		},
		async bindOAuthAttemptActor(bindInput) {
			return await withDeadline(
				{
					label: 'stub.bind_oauth_attempt_actor',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() => stub.bindOAuthAttemptActor(bindInput),
			)
		},
		async getSnapshot() {
			return getCachedMcpClientHubSnapshot(input)
		},
		async readPendingAuthorization(readInput) {
			return await withDeadline(
				{
					label: 'stub.read_pending_authorization',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() => stub.readPendingAuthorization(readInput),
			)
		},
	}
}

/**
 * The provider authorization URL stays in the hub. Callers learn that
 * approval is pending and link the Kody consent page instead.
 */
export function isAuthorizationPending(result: {
	state: McpHubConnectResult['state']
	authUrl: string | null
}) {
	return result.state === 'authenticating' && Boolean(result.authUrl)
}

function toMcpServerConnectResult(
	result: McpHubConnectResult,
): McpServerConnectResult {
	const { authUrl: _authUrl, ...rest } = result
	return { ...rest, authorizationPending: isAuthorizationPending(result) }
}

function toMcpServerSnapshot(server: McpHubServerSnapshot): McpServerSnapshot {
	const { authUrl: _authUrl, ...rest } = server
	return { ...rest, authorizationPending: isAuthorizationPending(server) }
}

async function emitPendingConnectionEvents(
	input: McpClientHubClientInput,
	stub: ReturnType<typeof getMcpClientHubStub>,
	events?: Array<McpServerConnectionEvent>,
) {
	const pending =
		events ??
		((await withDeadline(
			{
				label: 'stub.peek_connection_events',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() => stub.peekConnectionEvents(),
		)) as Array<McpServerConnectionEvent>)
	if (pending.length === 0) return
	const work = (async () => {
		const emitted = await emitMcpServerConnectionEvents({
			env: input.env,
			userId: input.userId,
			events: pending,
		})
		if (emitted) {
			await withDeadline(
				{
					label: 'stub.ack_connection_events',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() => stub.ackConnectionEvents(pending.map((event) => event.eventId)),
			)
		}
	})()
	if (input.waitUntil) {
		input.waitUntil(work)
		return
	}
	await work
}

function createMcpClientHubSnapshotCache() {
	return new PromiseLruCache<McpClientHubSnapshot>({
		ttlMs: mcpClientHubSnapshotCacheTtlMs,
		limit: mcpClientHubSnapshotCacheLimit,
	})
}

const mcpClientHubSnapshotCache = createMcpClientHubSnapshotCache()

export function getCachedMcpClientHubSnapshot(
	input: McpClientHubClientInput,
): Promise<McpClientHubSnapshot> {
	const cacheKey = mcpClientHubKey(input.userId)
	return mcpClientHubSnapshotCache.getOrCreate({
		cacheKey,
		create: async () => {
			const stub = getMcpClientHubStub(input)
			const snapshot = await withDeadline(
				{
					label: 'stub.get_snapshot',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() => stub.getSnapshot(),
			)
			mcpReadSnapshotCache.delete(mcpClientHubKey(input.userId))
			await emitPendingConnectionEvents(
				input,
				stub,
				snapshot.connectionEvents ?? [],
			)
			return { servers: snapshot.servers.map(toMcpServerSnapshot) }
		},
	})
}

function mcpClientHubServersCacheKey(userId: OwnerId) {
	return `${mcpClientHubKey(userId)}:servers`
}

/**
 * Server cards for waiting/search. Does not observe or reconnect. A
 * token-recovery park may queue `mcp.server.disconnected`; this path
 * dispatches those pending events so subscriber packages (not a platform
 * Discord post) get the notice without waiting for an account snapshot.
 */
export function getCachedMcpClientHubServers(
	input: Pick<McpClientHubClientInput, 'env' | 'userId' | 'waitUntil'>,
): Promise<Pick<McpClientHubSnapshot, 'servers'>> {
	const cacheKey = mcpClientHubServersCacheKey(input.userId)
	return mcpClientHubSnapshotCache.getOrCreate({
		cacheKey,
		create: async () => {
			const stub = getMcpClientHubStub(input)
			const peeked = await withDeadline(
				{
					label: 'stub.peek_servers',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() => stub.peekServers(),
			)
			await saveReadSnapshot(input, stub)
			await emitPendingConnectionEvents(input, stub)
			return { servers: peeked.servers.map(toMcpServerSnapshot) }
		},
	})
}

const mcpReadSnapshotCache = new PromiseLruCache<McpClientHubReadSnapshot>({
	ttlMs: mcpClientHubSnapshotCacheTtlMs,
	limit: mcpClientHubSnapshotCacheLimit,
})

export function getCachedMcpClientHubReadSnapshot(
	input: Pick<McpClientHubClientInput, 'env' | 'userId'>,
): Promise<McpClientHubReadSnapshot> {
	return mcpReadSnapshotCache.getOrCreate({
		cacheKey: mcpClientHubKey(input.userId),
		create: () =>
			withDeadline(
				{
					label: 'mcp_client_hub.read_snapshot',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() => getMcpClientHubStub(input).readSnapshot(),
			),
	})
}

export function invalidateMcpClientHubSnapshotCache(input: {
	userId: OwnerId
}) {
	const key = mcpClientHubKey(input.userId)
	mcpReadSnapshotCache.delete(key)
	mcpClientHubSnapshotCache.delete(key)
	mcpClientHubSnapshotCache.delete(mcpClientHubServersCacheKey(input.userId))
}
