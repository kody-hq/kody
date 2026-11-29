// effect-edge: PromiseLruCache create callbacks and waitUntil background tasks require Promise
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { durableObject } from '@kody-internal/shared/effect/outbound.ts'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { PromiseLruCache } from '#worker/package-registry/published-package-cache.ts'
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

export const mcpClientHubSnapshotCacheTtlMs = 30_000
export const mcpClientHubSnapshotCacheLimit = 100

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

const emitMcpServerConnectionEvents = Effect.fn(
	'mcp-client.hub-client.emitMcpServerConnectionEvents',
)(function* (input: {
	env: Env
	userId: string
	events: Array<McpServerConnectionEvent>
}): Effect.fn.Return<boolean, unknown> {
	if (input.events.length === 0) return true
	const { emitMcpServerConnectionEventsIfNeeded } = yield* legacy(
		'mcp-client.hub-client.importPackageSubscriptions',
		() => import('./package-subscriptions.ts'),
	)
	// Await fan-out here, then ack. Do not hand `waitUntil` to the emitter:
	// that would schedule invoke and return true before packages run, and the
	// caller would ack a notice that never reached subscribers.
	return yield* emitMcpServerConnectionEventsIfNeeded({
		env: input.env,
		userId: input.userId,
		events: input.events,
	})
})

export type McpClientHubClient = {
	addServer(input: {
		serverId: string
		name: string
		url: string
		callbackUrl: string
		actor?: McpOAuthAttemptActor | null
		headers?: Record<string, string>
	}): Effect.Effect<McpServerConnectResult, unknown>
	reconnectServer(input: {
		serverId: string
		callbackUrl: string
		actor?: McpOAuthAttemptActor | null
	}): Effect.Effect<McpServerConnectResult, unknown>
	refreshServer(input: {
		serverId: string
	}): Effect.Effect<McpServerConnectResult, unknown>
	removeServer(input: { serverId: string }): Effect.Effect<void, unknown>
	renameServer(input: {
		serverId: string
		name: string
	}): Effect.Effect<void, unknown>
	setPreRegisteredOAuthClient(input: {
		serverId: string
		callbackUrl: string
		client: SealedMcpPreRegisteredOAuthClient | null
		actor?: McpOAuthAttemptActor | null
	}): Effect.Effect<McpServerOAuthClientChange, unknown>
	handleOAuthCallback(input: {
		url: string
		callbackUrl: string
		actor?: McpOAuthAttemptActor | null
	}): Effect.Effect<McpServerOAuthCallbackOutcome, unknown>
	bindOAuthAttemptActor(input: {
		serverId: string
		actor: McpOAuthAttemptActor
	}): Effect.Effect<{ ok: boolean }, unknown>
	getSnapshot(): Effect.Effect<McpClientHubSnapshot, unknown>
	readPendingAuthorization(input: {
		serverId: string
	}): Effect.Effect<McpServerPendingAuthorization | null, unknown>
}

/**
 * Call a tool with the org's stored MCP OAuth credentials. Only
 * `resolveCredential` may call this (credential-storage-boundary test).
 * The mcp-connection handle audits each invocation; this function does not,
 * and it must not grow an audit of arguments or return values.
 */
export const callMcpServerTool = Effect.fn(
	'mcp-client.hub-client.callMcpServerTool',
)(function* (
	input: McpClientHubClientInput & {
		serverId: string
		toolName: string
		args: Record<string, unknown>
	},
): Effect.fn.Return<CallToolResult, unknown> {
	const stub = getMcpClientHubStub(input)
	const exit = yield* Effect.exit(
		durableObject('mcp-client.hub.callTool', () =>
			stub.callTool({
				serverId: input.serverId,
				toolName: input.toolName,
				args: input.args,
			}),
		),
	)
	if (Exit.isFailure(exit)) {
		invalidateMcpClientHubSnapshotCache(input)
		yield* saveReadSnapshot(input, stub)
		yield* emitPendingConnectionEvents(input, stub)
		return yield* Effect.fail(Cause.squash(exit.cause))
	}
	yield* saveReadSnapshot(input, stub)
	yield* emitPendingConnectionEvents(input, stub)
	return exit.value as CallToolResult
})

const saveReadSnapshot = Effect.fn('mcp-client.hub-client.saveReadSnapshot')(
	function* (
		input: McpClientHubClientInput,
		stub: ReturnType<typeof getMcpClientHubStub>,
	) {
		const exit = yield* Effect.exit(
			durableObject('mcp-client.hub.saveReadSnapshot', () =>
				stub.saveReadSnapshot(),
			),
		)
		mcpReadSnapshotCache.delete(mcpClientHubKey(input.userId))
		if (Exit.isFailure(exit)) {
			console.warn('mcp-read-snapshot-save-failed', Cause.squash(exit.cause))
		}
	},
)

export function createMcpClientHubClient(
	input: McpClientHubClientInput,
): McpClientHubClient {
	const stub = getMcpClientHubStub(input)
	function operation<T>(
		label: string,
		run: () => Promise<T>,
	): Effect.Effect<T, unknown> {
		return Effect.gen(function* () {
			invalidateMcpClientHubSnapshotCache(input)
			return yield* durableObject(label, run).pipe(
				Effect.ensuring(
					Effect.gen(function* () {
						yield* saveReadSnapshot(input, stub)
						invalidateMcpClientHubSnapshotCache(input)
					}),
				),
			)
		})
	}
	return {
		addServer: Effect.fn('mcp-client.hub-client.addServer')(
			function* (addInput) {
				const result = yield* operation('mcp-client.hub.addServer', () =>
					stub.addServer(addInput),
				)
				yield* emitPendingConnectionEvents(input, stub)
				return toMcpServerConnectResult(result)
			},
		),
		reconnectServer: Effect.fn('mcp-client.hub-client.reconnectServer')(
			function* (reconnectInput) {
				const result = yield* operation('mcp-client.hub.reconnectServer', () =>
					stub.reconnectServer(reconnectInput),
				)
				yield* emitPendingConnectionEvents(input, stub)
				return toMcpServerConnectResult(result)
			},
		),
		refreshServer: Effect.fn('mcp-client.hub-client.refreshServer')(
			function* (refreshInput) {
				const result = yield* operation('mcp-client.hub.refreshServer', () =>
					stub.refreshServer(refreshInput),
				)
				yield* emitPendingConnectionEvents(input, stub)
				return toMcpServerConnectResult(result)
			},
		),
		removeServer: Effect.fn('mcp-client.hub-client.removeServer')(
			function* (removeInput) {
				yield* operation('mcp-client.hub.removeServer', () =>
					stub.removeServer(removeInput),
				)
			},
		),
		renameServer: Effect.fn('mcp-client.hub-client.renameServer')(
			function* (renameInput) {
				yield* operation('mcp-client.hub.renameServer', () =>
					stub.renameServer(renameInput),
				)
			},
		),
		setPreRegisteredOAuthClient: Effect.fn(
			'mcp-client.hub-client.setPreRegisteredOAuthClient',
		)(function* (clientInput) {
			const change = yield* operation(
				'mcp-client.hub.setPreRegisteredOAuthClient',
				() => stub.setPreRegisteredOAuthClient(clientInput),
			)
			yield* emitPendingConnectionEvents(input, stub)
			return {
				...change,
				connection: toMcpServerConnectResult(change.connection),
			}
		}),
		handleOAuthCallback: Effect.fn('mcp-client.hub-client.handleOAuthCallback')(
			function* (callbackInput) {
				const result = yield* operation(
					'mcp-client.hub.handleOAuthCallback',
					() => stub.handleOAuthCallback(callbackInput),
				)
				yield* emitPendingConnectionEvents(input, stub)
				return result
			},
		),
		bindOAuthAttemptActor: Effect.fn(
			'mcp-client.hub-client.bindOAuthAttemptActor',
		)(function* (bindInput) {
			return yield* durableObject('mcp-client.hub.bindOAuthAttemptActor', () =>
				stub.bindOAuthAttemptActor(bindInput),
			)
		}),
		getSnapshot: () => getCachedMcpClientHubSnapshot(input),
		readPendingAuthorization: Effect.fn(
			'mcp-client.hub-client.readPendingAuthorization',
		)(function* (readInput) {
			return yield* durableObject(
				'mcp-client.hub.readPendingAuthorization',
				() => stub.readPendingAuthorization(readInput),
			)
		}),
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

const emitPendingConnectionEvents = Effect.fn(
	'mcp-client.hub-client.emitPendingConnectionEvents',
)(function* (
	input: McpClientHubClientInput,
	stub: ReturnType<typeof getMcpClientHubStub>,
	events?: Array<McpServerConnectionEvent>,
) {
	const pending =
		events ??
		((yield* durableObject('mcp-client.hub.peekConnectionEvents', () =>
			stub.peekConnectionEvents(),
		)) as Array<McpServerConnectionEvent>)
	if (pending.length === 0) return
	const work = Effect.gen(function* () {
		const emitted = yield* emitMcpServerConnectionEvents({
			env: input.env,
			userId: input.userId,
			events: pending,
		})
		if (emitted) {
			yield* durableObject('mcp-client.hub.ackConnectionEvents', () =>
				stub.ackConnectionEvents(pending.map((event) => event.eventId)),
			)
		}
	})
	if (input.waitUntil) {
		input.waitUntil(runEdge(work))
		return
	}
	yield* work
})

function createMcpClientHubSnapshotCache() {
	return new PromiseLruCache<McpClientHubSnapshot>({
		ttlMs: mcpClientHubSnapshotCacheTtlMs,
		limit: mcpClientHubSnapshotCacheLimit,
	})
}

const mcpClientHubSnapshotCache = createMcpClientHubSnapshotCache()

export const getCachedMcpClientHubSnapshot = Effect.fn(
	'mcp-client.hub-client.getCachedMcpClientHubSnapshot',
)(function* (
	input: McpClientHubClientInput,
): Effect.fn.Return<McpClientHubSnapshot, unknown> {
	const cacheKey = mcpClientHubKey(input.userId)
	return yield* legacy('mcp-client.hubSnapshotCache.getOrCreate', () =>
		mcpClientHubSnapshotCache.getOrCreate({
			cacheKey,
			create: () =>
				runEdge(
					Effect.gen(function* () {
						const stub = getMcpClientHubStub(input)
						const snapshot = yield* durableObject(
							'mcp-client.hub.getSnapshot',
							() => stub.getSnapshot(),
						)
						mcpReadSnapshotCache.delete(mcpClientHubKey(input.userId))
						yield* emitPendingConnectionEvents(
							input,
							stub,
							snapshot.connectionEvents ?? [],
						)
						return { servers: snapshot.servers.map(toMcpServerSnapshot) }
					}),
				),
		}),
	)
})

function mcpClientHubServersCacheKey(userId: OwnerId) {
	return `${mcpClientHubKey(userId)}:servers`
}

/**
 * Server cards for waiting/search. Does not observe or reconnect. A
 * token-recovery park may queue `mcp.server.disconnected`; this path
 * dispatches those pending events so subscriber packages (not a platform
 * Discord post) get the notice without waiting for an account snapshot.
 */
export const getCachedMcpClientHubServers = Effect.fn(
	'mcp-client.hub-client.getCachedMcpClientHubServers',
)(function* (
	input: Pick<McpClientHubClientInput, 'env' | 'userId' | 'waitUntil'>,
): Effect.fn.Return<Pick<McpClientHubSnapshot, 'servers'>, unknown> {
	const cacheKey = mcpClientHubServersCacheKey(input.userId)
	return yield* legacy('mcp-client.hubServersCache.getOrCreate', () =>
		mcpClientHubSnapshotCache.getOrCreate({
			cacheKey,
			create: () =>
				runEdge(
					Effect.gen(function* () {
						const stub = getMcpClientHubStub(input)
						const peeked = yield* durableObject(
							'mcp-client.hub.peekServers',
							() => stub.peekServers(),
						)
						yield* saveReadSnapshot(input, stub)
						yield* emitPendingConnectionEvents(input, stub)
						return { servers: peeked.servers.map(toMcpServerSnapshot) }
					}),
				),
		}),
	)
})

const mcpReadSnapshotCache = new PromiseLruCache<McpClientHubReadSnapshot>({
	ttlMs: mcpClientHubSnapshotCacheTtlMs,
	limit: mcpClientHubSnapshotCacheLimit,
})

export const getCachedMcpClientHubReadSnapshot = Effect.fn(
	'mcp-client.hub-client.getCachedMcpClientHubReadSnapshot',
)(function* (
	input: Pick<McpClientHubClientInput, 'env' | 'userId'>,
): Effect.fn.Return<McpClientHubReadSnapshot, unknown> {
	return yield* legacy('mcp-client.hubReadSnapshotCache.getOrCreate', () =>
		mcpReadSnapshotCache.getOrCreate({
			cacheKey: mcpClientHubKey(input.userId),
			create: () => getMcpClientHubStub(input).readSnapshot(),
		}),
	)
})

export function invalidateMcpClientHubSnapshotCache(input: {
	userId: OwnerId
}) {
	const key = mcpClientHubKey(input.userId)
	mcpReadSnapshotCache.delete(key)
	mcpClientHubSnapshotCache.delete(key)
	mcpClientHubSnapshotCache.delete(mcpClientHubServersCacheKey(input.userId))
}
