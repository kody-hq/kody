// effect-edge: Durable Object RPC and Agent lifecycle methods must return Promise
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Deferred from 'effect/Deferred'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { durableObject } from '@kody-internal/shared/effect/outbound.ts'

const sdkCall = <A>(
	operation: string,
	evaluate: () => PromiseLike<A> | A,
): Effect.Effect<A, unknown> =>
	legacy(operation, () => Promise.resolve(evaluate()))
import {
	mcpReadSnapshotStorageKey,
	projectMcpReadSnapshot,
	coldMcpReadSnapshot,
} from './read-snapshot.ts'
import { AsyncLocalStorage } from 'node:async_hooks'
import * as Sentry from '@sentry/cloudflare'
import { DurableObject } from 'cloudflare:workers'
import { Lifecycle } from 'agents/lifecycle'
import { MCPClientManager } from 'agents/mcp/client'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import {
	decryptMcpServerOAuthClientSecret,
	mcpServerOAuthClientSecretContext,
} from '#mcp/secrets/crypto.ts'
import { PromiseLruCache } from '#worker/package-registry/published-package-cache.ts'
import { buildSentryOptions } from '#worker/sentry-options.ts'
import {
	createMcpClientOAuthProvider,
	mcpClientName,
	resolveMcpOAuthClientMode,
} from './client-id-metadata.ts'
import {
	isStuckMcpAuthenticatingWithoutAuthUrl,
	resolveMcpOAuthCallbackOutcome,
} from './oauth-callback-outcome.ts'
import {
	mcpLegacyHandshakeFallback,
	mcpLegacyHandshakeStorageKey,
	mcpLegacyHandshakeStoragePrefix,
	readMcpVersionNegotiationMode,
	shouldRetryLegacyHandshake,
} from './legacy-handshake.ts'
import {
	buildIncompleteDiscoverLastError,
	isFormattedMcpOAuthSettleMessage,
	isIncompleteDiscoverState,
	parseStoredMcpServerLastError,
	readAttemptIdFromSettleMessage,
	readOAuthDiscoveryUrls,
	sanitizePublicUrl,
} from './oauth-settle-error.ts'
import {
	buildMcpOAuthMissingRefreshGrantLastError,
	buildMcpOAuthTokenRecoveryLastError,
	isMcpOAuthGrantIssueLastError,
	isMcpOAuthMissingRefreshGrantLastError,
	isMcpOAuthTokenRecoveryLastError,
	mcpOAuthDiscoveryAdvertisesRefresh,
	mcpOAuthRefreshGrantOmittedStorageKey,
	mcpOAuthRefreshTokenStorageKey,
	mcpOAuthTokenRecoveryStorageKey,
	mcpOAuthTokenRecoveryStoragePrefix,
	readMcpOAuthTokenPresence,
	shouldAttemptMcpOAuthRefresh,
	shouldQueueMcpTokenRecoveryDisconnected,
	type McpOAuthTokenPresence,
} from './oauth-token-recovery.ts'
import {
	outboundMcpClientOptions,
	reconnectMcpServerOptions,
} from './reconnect.ts'
import {
	describeMcpOAuthClientRegistrationError,
	mcpPreRegisteredOAuthClientStorageKey,
	mcpPreRegisteredOAuthClientStoragePrefix,
	parseSealedMcpPreRegisteredOAuthClient,
	type McpPreRegisteredOAuthClientInformation,
	type SealedMcpPreRegisteredOAuthClient,
} from './preregistered-oauth-client.ts'
import {
	hasForeignTransferStorageKey,
	type McpHubServerImportResult,
	type McpHubServerTransfer,
	type McpHubStagedServer,
	mcpServerOAuthStoragePrefix,
	mcpServerSidecarStorageKeys,
	mcpTransferStagingStorageKey,
	mcpTransferStagingStoragePrefix,
} from './hub-transfer.ts'
import {
	parsePersistedMcpServerOptions,
	sanitizePersistedMcpServerOptions,
	sanitizeStoredMcpSessions,
} from './restore.ts'
import {
	mcpOAuthAttemptStorageKey,
	mcpOAuthAttemptVerifiedStorageKey,
	readMcpOAuthAttemptIdentity,
	writeMcpOAuthAttemptIdentity,
	type McpOAuthAttemptActor,
} from './oauth-attempt.ts'
import { assertCallbackIssuerMatchesDiscovery } from './oauth-issuer-endpoints.ts'
import { extractMcpServerIdFromOAuthState } from './oauth-state.ts'
import {
	createSealedMcpOAuthStorage,
	mcpStaticTransportHeadersStorageKey,
	mcpStaticTransportHeadersStoragePrefix,
} from './sealed-oauth-storage.ts'
import {
	splitPersistedStaticHeaders,
	withStaticTransportHeaders,
} from './transport-headers.ts'
import { clearLiveMcpTransportSession } from './transport-session.ts'
import {
	createInitialMcpConnectionEpisode,
	episodeAsPreviouslyReady,
	mcpConnectionEpisodeStorageKey,
	mcpConnectionEventsPendingStorageKey,
	mcpLightweightReconnectAttempts,
	mcpLightweightReconnectBackoffMs,
	mcpLightweightReconnectDiscoverTimeoutMs,
	observeMcpConnectionState,
	type McpConnectionEpisodeRecord,
	type McpServerConnectionEvent,
} from './connection-episodes.ts'
import type {
	McpHubConnectResult,
	McpHubOAuthClientChange,
	McpClientHubReadSnapshot,
	McpHubServerSnapshot,
	McpHubSnapshot,
	McpServerConnectionState,
	McpServerLastError,
	McpServerOAuthCallbackOutcome,
	McpServerPendingAuthorization,
	McpServerToolDescriptor,
} from './types.ts'

const mcpClientVersion = '1.0.0'
const connectionSettleTimeoutMs = 8_000
const discoverTimeoutMs = 15_000
const oauthRecoveryMessage =
	'Authorization needed. Reconnect the MCP server and approve access once more.'

function clientIdFromStoredAuthUrl(authUrl: string | null) {
	if (!authUrl || !URL.canParse(authUrl)) return null
	return new URL(authUrl).searchParams.get('client_id')
}

function isStringRecord(value: unknown): value is Record<string, string> {
	return (
		typeof value === 'object' &&
		value !== null &&
		!Array.isArray(value) &&
		Object.values(value).every((entry) => typeof entry === 'string')
	)
}

function withMcpOAuthTransportFetch<T extends Record<string, unknown>>(
	transport: T,
): T {
	const authProvider = transport['authProvider'] as
		| { coalesceFetch?: typeof fetch }
		| undefined
	const coalesceFetch = authProvider?.coalesceFetch
	if (!coalesceFetch || transport['fetch']) return transport
	return { ...transport, fetch: coalesceFetch }
}

export function isRecoverableMcpOAuthStateError(error: string | null) {
	if (!error) return false
	const normalized = error.toLowerCase()
	return (
		normalized.includes('state not found') ||
		normalized.includes('already used') ||
		normalized.includes('state expired') ||
		normalized.includes('invalid state') ||
		normalized.includes('no state provided')
	)
}

/**
 * Per-user Durable Object that owns the Agents SDK `MCPClientManager` for all
 * of that user's remote MCP servers. The DO id is derived from the stable MCP
 * `userId` (see `mcp-client-hub-key.ts` helpers in `hub-client.ts`), so
 * connections, OAuth client registrations, and tokens are isolated per user
 * inside this object's storage.
 */
class McpClientHubBase extends DurableObject<Env> {
	private readonly oauthStorage: DurableObjectStorage
	private readonly staticTransportHeaders = new Map<
		string,
		Record<string, string>
	>()
	private readonly manager: MCPClientManager
	private readonly lifecycle: Lifecycle<Env>
	private restored: Promise<void> | null = null
	private operationallyRestored = false
	private readonly lastDiscoverErrors = new Map<string, McpServerLastError>()
	private readonly tokenPresence = new Map<string, McpOAuthTokenPresence>()
	private readonly connectLocks = new Map<string, Deferred.Deferred<void>>()
	/** Why the last connect attempt failed; the SDK returns it but keeps none. */
	private readonly connectErrors = new Map<string, string>()
	private readonly preRegisteredClients =
		new PromiseLruCache<McpPreRegisteredOAuthClientInformation | null>({
			ttlMs: Infinity,
			limit: Infinity,
			inFlightWaitMs: Infinity,
		})
	/** Public ids of stored pre-registered clients, for snapshots. */
	private readonly preRegisteredClientIds = new Map<string, string>()
	private readonly oauthClientChangeLocks = new Map<
		string,
		Deferred.Deferred<void>
	>()

	constructor(state: DurableObjectState, env: Env) {
		super(state, env)
		this.oauthStorage = createSealedMcpOAuthStorage({
			storage: state.storage,
			env,
			resolveOwnerId: () => state.id.name ?? '',
		})
		// The manager creates this table during lifecycle start, but
		// `sanitizeStoredMcpSessions` reads it before start so the table must
		// exist first.
		state.storage.sql.exec(`
			CREATE TABLE IF NOT EXISTS cf_agents_mcp_servers (
				id TEXT PRIMARY KEY NOT NULL,
				name TEXT NOT NULL,
				server_url TEXT NOT NULL,
				callback_url TEXT NOT NULL,
				client_id TEXT,
				auth_url TEXT,
				server_options TEXT
			)
		`)
		// createAuthProvider mirrors Agent.addMcpServer so restore + OAuth
		// callback paths rebuild a DO-storage-backed provider after hibernation.
		this.manager = new MCPClientManager(mcpClientName, mcpClientVersion, {
			createAuthProvider: (callbackUrl) => this.createAuthProvider(callbackUrl),
		})
		// Restore rebuilds the auth provider but not transport.fetch (functions
		// cannot persist in server_options). Wire coalesceFetch on every
		// createConnection — including hibernation restore — before the
		// StreamableHTTP/SSE transport captures fetch at construction.
		// MCPClientManager.createConnection is private; patch through a narrow
		// escape hatch so restore gets the same fetch wiring as registerServer.
		type McpCreateConnection = (
			id: string,
			url: string,
			options: {
				client?: unknown
				transport?: Record<string, unknown>
				discoverResult?: unknown
			},
		) => unknown
		const managerWithCreate = this.manager as unknown as {
			createConnection?: McpCreateConnection
		}
		const createConnection = managerWithCreate.createConnection
		if (typeof createConnection === 'function') {
			const boundCreateConnection = createConnection.bind(managerWithCreate)
			managerWithCreate.createConnection = (id, url, options) => {
				const transport = options.transport
				if (!transport) return boundCreateConnection(id, url, options)
				const headers = this.staticTransportHeaders.get(id)
				return boundCreateConnection(id, url, {
					...options,
					transport: withMcpOAuthTransportFetch(
						withStaticTransportHeaders(
							headers ? { ...transport, headers } : transport,
						),
					),
				})
			}
		}
		// Static headers carry user bearer tokens. Every SDK write of a server
		// row goes through saveServerToStorage, so strip them there; the hub
		// keeps them sealed and injects them in createConnection above.
		type McpSaveServer = (server: { server_options?: string | null }) => void
		const managerWithSave = this.manager as unknown as {
			saveServerToStorage?: McpSaveServer
		}
		const saveServerToStorage = managerWithSave.saveServerToStorage
		if (typeof saveServerToStorage !== 'function') {
			throw new Error(
				'MCPClientManager.saveServerToStorage is missing; refusing to persist static MCP headers.',
			)
		}
		const boundSaveServer = saveServerToStorage.bind(managerWithSave)
		managerWithSave.saveServerToStorage = (server) =>
			boundSaveServer({
				...server,
				server_options: splitPersistedStaticHeaders(
					server.server_options ?? null,
				).serverOptions,
			})
		// The manager is a lifecycle capability: it receives DO storage from the
		// lifecycle and restores persisted connections in its `onStart`.
		this.lifecycle = Lifecycle.install(this).use(this.manager)
	}

	private createAuthProvider(callbackUrl: string) {
		return createMcpClientOAuthProvider(this.oauthStorage, callbackUrl, {
			resolvePreRegisteredClient: (serverId) =>
				this.resolvePreRegisteredOAuthClient(serverId),
			resolveLiveServerIdentity: (serverId) =>
				this.resolveLiveOAuthServerIdentity(serverId),
		})
	}

	/**
	 * Request-scoped OAuth actor. Durable Object I/O can interleave RPCs, so
	 * this must not be instance state; AsyncLocalStorage keeps each RPC's
	 * ownerOrgId/personId through awaits without leaking to siblings.
	 */
	private static readonly oauthActorStorage =
		new AsyncLocalStorage<McpOAuthAttemptActor | null>()

	private withOAuthActor<A, E>(
		actor: McpOAuthAttemptActor | null | undefined,
		effect: Effect.Effect<A, E>,
	): Promise<A> {
		const normalized =
			actor?.ownerOrgId?.trim() && actor.personId?.trim()
				? {
						ownerOrgId: actor.ownerOrgId.trim(),
						personId: actor.personId.trim(),
					}
				: null
		return McpClientHubBase.oauthActorStorage.run(normalized, () =>
			runEdge(effect),
		)
	}

	private currentOAuthActor() {
		return McpClientHubBase.oauthActorStorage.getStore() ?? null
	}

	/**
	 * Live hub row + expected OAuth client for an in-flight attempt fence.
	 * Pre-registered clients win over SQL `client_id` (DCR/CIMD), matching how
	 * the provider presents credentials to the authorization server. Owner org
	 * and person come from the current RPC actor (add/reconnect/consent/callback).
	 */
	private resolveLiveOAuthServerIdentity(serverId: string) {
		const self = this
		return Effect.gen(function* () {
			const row = self.manager
				.listServers()
				.find((server) => server.id === serverId)
			if (!row) return null
			let preRegisteredClientId =
				self.preRegisteredClientIds.get(serverId) ?? null
			if (!preRegisteredClientId) {
				const sealed = yield* self.readSealedPreRegisteredOAuthClient(serverId)
				if (sealed) {
					preRegisteredClientId = sealed.clientId
					self.preRegisteredClientIds.set(serverId, sealed.clientId)
				}
			}
			const authUrlClientId = clientIdFromStoredAuthUrl(row.auth_url)
			const actor = self.currentOAuthActor()
			return {
				serverId: row.id,
				serverUrl: row.server_url,
				clientId: preRegisteredClientId ?? row.client_id ?? authUrlClientId,
				ownerOrgId: actor?.ownerOrgId ?? null,
				personId: actor?.personId ?? null,
				name: row.name,
			}
		})
	}

	/**
	 * Consent Continue rebinds the pending attempt to the person who approved
	 * leaving Kody for the provider, so a different org admin can finish the
	 * flow without failing the person-id fence.
	 */
	bindOAuthAttemptActor(input: {
		serverId: string
		actor: McpOAuthAttemptActor
	}): Promise<{ ok: boolean }> {
		const self = this
		return this.withOAuthActor(
			input.actor,
			Effect.gen(function* () {
				yield* self.ensureRestored()
				const pending = yield* readMcpOAuthAttemptIdentity(
					self.ctx.storage,
					input.serverId,
				)
				const actor = self.currentOAuthActor()
				if (!pending || !actor) return { ok: false }
				if (pending.ownerOrgId !== actor.ownerOrgId) {
					return { ok: false }
				}
				yield* writeMcpOAuthAttemptIdentity(self.ctx.storage, {
					...pending,
					personId: actor.personId,
				})
				return { ok: true }
			}),
		)
	}

	private readSealedPreRegisteredOAuthClient(serverId: string) {
		const self = this
		return Effect.gen(function* () {
			const value = yield* durableObject(
				'mcp-client.hub.readSealedPreRegisteredOAuthClient',
				() =>
					self.oauthStorage.get(
						mcpPreRegisteredOAuthClientStorageKey(serverId),
					),
			)
			return parseSealedMcpPreRegisteredOAuthClient(value)
		})
	}

	private resolvePreRegisteredOAuthClient(serverId: string) {
		const self = this
		return this.preRegisteredClients.getOrCreate({
			cacheKey: serverId,
			create: () =>
				Effect.gen(function* () {
					const sealed =
						yield* self.readSealedPreRegisteredOAuthClient(serverId)
					if (!sealed) return null
					const clientSecret = yield* decryptMcpServerOAuthClientSecret(
						self.env,
						sealed.sealedClientSecret,
						mcpServerOAuthClientSecretContext(serverId),
					)
					return {
						client_id: sealed.clientId,
						client_secret: clientSecret,
					}
				}),
		})
	}

	private ensureRestored() {
		this.restored ??= runEdge(this.restoreSanitizedConnections())
		const promise = this.restored
		return durableObject('mcp-client.hub.ensureRestored', () => promise)
	}

	/**
	 * RPC methods bypass `fetch`, so start the lifecycle explicitly. Stale
	 * sessions are dropped first because start restores connections.
	 */
	private restoreSanitizedConnections() {
		const self = this
		return Effect.gen(function* () {
			yield* self.hydrateStaticTransportHeaders()
			const keepLegacyHandshakeIds = yield* self.readLegacyHandshakeServerIds()
			sanitizeStoredMcpSessions(self.ctx.storage, {
				keepLegacyHandshakeIds,
			})
			// Hydrate before start so restore-time token refresh sees pre-registered
			// client ids when fencing an in-flight or refreshed grant.
			yield* self.hydratePreRegisteredClientIds()
			yield* sdkCall('agents.lifecycle.start', () => self.lifecycle.start())
			yield* self.hydrateTokenRecoveryErrors()
			self.operationallyRestored = true
		})
	}

	private hydrateStaticTransportHeaders() {
		const self = this
		return Effect.gen(function* () {
			const entries = yield* durableObject(
				'mcp-client.hub.listStaticTransportHeaders',
				() =>
					self.ctx.storage.list({
						prefix: mcpStaticTransportHeadersStoragePrefix,
					}),
			)
			for (const key of entries.keys()) {
				yield* self.loadStaticTransportHeaders(
					key.slice(mcpStaticTransportHeadersStoragePrefix.length),
				)
			}
		})
	}

	private loadStaticTransportHeaders(serverId: string) {
		const self = this
		return Effect.gen(function* () {
			const exit = yield* Effect.exit(
				durableObject('mcp-client.hub.loadStaticTransportHeaders', () =>
					self.oauthStorage.get(mcpStaticTransportHeadersStorageKey(serverId)),
				),
			)
			if (Exit.isSuccess(exit) && isStringRecord(exit.value)) {
				self.staticTransportHeaders.set(serverId, exit.value)
				return
			}
			// Fail closed: the server connects without its stored headers and
			// reports the upstream 401 instead of the hub failing to start.
			self.staticTransportHeaders.delete(serverId)
		})
	}

	private storeStaticTransportHeaders(
		serverId: string,
		headers: Record<string, string> | undefined,
	) {
		const self = this
		return Effect.gen(function* () {
			const key = mcpStaticTransportHeadersStorageKey(serverId)
			if (!headers || Object.keys(headers).length === 0) {
				self.staticTransportHeaders.delete(serverId)
				yield* durableObject('mcp-client.hub.deleteStaticHeaders', () =>
					self.ctx.storage.delete(key),
				)
				return
			}
			yield* durableObject('mcp-client.hub.putStaticHeaders', () =>
				self.oauthStorage.put(key, headers),
			)
			self.staticTransportHeaders.set(serverId, headers)
		})
	}

	private hydratePreRegisteredClientIds() {
		const self = this
		return Effect.gen(function* () {
			const entries = yield* durableObject(
				'mcp-client.hub.listPreRegisteredClients',
				() =>
					self.oauthStorage.list({
						prefix: mcpPreRegisteredOAuthClientStoragePrefix,
					}),
			)
			for (const [key, value] of entries) {
				const sealed = parseSealedMcpPreRegisteredOAuthClient(value)
				if (!sealed) continue
				self.preRegisteredClientIds.set(
					key.slice(mcpPreRegisteredOAuthClientStoragePrefix.length),
					sealed.clientId,
				)
			}
		})
	}

	private readLegacyHandshakeServerIds() {
		const self = this
		return Effect.gen(function* () {
			const entries = yield* durableObject(
				'mcp-client.hub.listLegacyHandshakeIds',
				() =>
					self.oauthStorage.list({
						prefix: mcpLegacyHandshakeStoragePrefix,
					}),
			)
			return new Set(
				[...entries.keys()].map((key) =>
					key.slice(mcpLegacyHandshakeStoragePrefix.length),
				),
			)
		})
	}

	private rememberLegacyHandshakeFallback(serverId: string) {
		const self = this
		return durableObject('mcp-client.hub.rememberLegacyHandshake', () =>
			self.oauthStorage.put(
				mcpLegacyHandshakeStorageKey(serverId),
				mcpLegacyHandshakeFallback,
			),
		)
	}

	private rememberLegacyHandshakeIfActive(serverId: string) {
		const self = this
		return Effect.gen(function* () {
			if (
				readMcpVersionNegotiationMode(
					self.manager.mcpConnections[serverId]?.options.client,
				) !== 'legacy'
			) {
				return
			}
			yield* self.rememberLegacyHandshakeFallback(serverId)
		})
	}

	private forgetLegacyHandshakeFallback(serverId: string) {
		const self = this
		return durableObject('mcp-client.hub.forgetLegacyHandshake', () =>
			self.ctx.storage.delete(mcpLegacyHandshakeStorageKey(serverId)),
		)
	}

	private clearSessionBeforeConnect(serverId: string) {
		const connection = this.manager.mcpConnections[serverId]
		if (connection) clearLiveMcpTransportSession(connection)
	}

	private connectionStateFor(serverId: string): McpServerConnectionState {
		const connection = this.manager.mcpConnections[serverId]
		if (!connection) return 'disconnected'
		return connection.connectionState
	}

	private buildServerSnapshot(row: {
		id: string
		name: string
		server_url: string
		auth_url: string | null
	}): McpHubServerSnapshot {
		const connection = this.manager.mcpConnections[row.id]
		const state = this.connectionStateFor(row.id)
		const tools: McpHubServerSnapshot['tools'] =
			connection && state === 'ready'
				? connection.tools.map((tool) => ({
						name: tool.name,
						...(tool.title ? { title: tool.title } : {}),
						...(tool.description ? { description: tool.description } : {}),
						// Agents exposes a looser JSON-Schema-like inference than
						// JSONSchema7 / Tool['inputSchema']; values are plain JSON Schema.
						inputSchema:
							tool.inputSchema as McpServerToolDescriptor['inputSchema'],
						...(tool.outputSchema
							? {
									outputSchema:
										tool.outputSchema as McpServerToolDescriptor['outputSchema'],
								}
							: {}),
						...(tool.annotations ? { annotations: tool.annotations } : {}),
					}))
				: []
		const lastError = this.lastDiscoverErrors.get(row.id) ?? null
		const error =
			connection?.connectionError ??
			lastError?.message ??
			(state === 'failed' ? (this.connectErrors.get(row.id) ?? null) : null)
		return {
			serverId: row.id,
			name: row.name,
			url: row.server_url,
			state,
			authUrl: row.auth_url,
			error,
			lastError,
			hasRefreshToken: this.tokenPresence.get(row.id)?.hasRefreshToken ?? false,
			instructions: connection?.instructions ?? null,
			tools,
			oauthClientId: this.preRegisteredClientIds.get(row.id) ?? null,
		}
	}

	private buildConnectResult(serverId: string): McpHubConnectResult {
		const row = this.manager
			.listServers()
			.find((server) => server.id === serverId)
		const snapshot = row
			? this.buildServerSnapshot(row)
			: {
					state: this.connectionStateFor(serverId),
					authUrl: null,
					error: null,
					lastError: this.lastDiscoverErrors.get(serverId) ?? null,
					hasRefreshToken:
						this.tokenPresence.get(serverId)?.hasRefreshToken ?? false,
					tools: [],
				}
		return {
			serverId,
			state: snapshot.state,
			authUrl: snapshot.authUrl,
			error: snapshot.error,
			toolCount: snapshot.tools.length,
			lastError: snapshot.lastError ?? null,
			hasRefreshToken: snapshot.hasRefreshToken ?? false,
		}
	}

	/**
	 * Register a server and start connecting. For OAuth-protected servers the
	 * result is `state: "authenticating"` with an `authUrl` the user must
	 * open; `handleOAuthCallback` completes the flow.
	 */
	addServer(input: {
		serverId: string
		name: string
		url: string
		callbackUrl: string
		actor?: McpOAuthAttemptActor | null
		/**
		 * Optional static request headers (for example Authorization: Bearer …).
		 * Persisted in the Agents SDK `server_options` blob alongside the server
		 * row; never returned in snapshots.
		 */
		headers?: Record<string, string>
	}): Promise<McpHubConnectResult> {
		const self = this
		return this.withOAuthActor(
			input.actor,
			Effect.gen(function* () {
				yield* self.ensureRestored()
				yield* self.forgetLegacyHandshakeFallback(input.serverId)
				self.clearIncompleteDiscoverStamp(input.serverId)
				self.tokenPresence.delete(input.serverId)
				yield* self.persistTokenRecoveryLastError(input.serverId, null)
				const existing = self.manager.mcpConnections[input.serverId]
				if (existing) {
					yield* sdkCall('agents.mcp.removeServer', () =>
						self.manager.removeServer(input.serverId),
					)
				}
				// `registerServer` does not create an OAuth provider on its own (the SDK
				// Agent class builds one in `addMcpServer`), so build the same
				// DO-storage-backed provider here or OAuth servers can never surface an
				// authorization URL. The clientName must match the one passed to
				// `restoreConnectionsFromStorage` so storage keys line up after restarts.
				const authProvider = self.createAuthProvider(input.callbackUrl)
				authProvider.serverId = input.serverId
				yield* self.storeStaticTransportHeaders(input.serverId, input.headers)
				yield* sdkCall('agents.mcp.registerServer', () =>
					self.manager.registerServer(input.serverId, {
						url: input.url,
						name: input.name,
						callbackUrl: input.callbackUrl,
						client: outboundMcpClientOptions(),
						transport: withMcpOAuthTransportFetch({
							type: 'auto' as const,
							authProvider,
						}),
					}),
				)
				self.clearSessionBeforeConnect(input.serverId)
				const connected = yield* self.connectToServerSerialized(input.serverId)
				if (connected.state === 'connected') {
					yield* self.runDiscoverIfConnected(input.serverId)
				}
				yield* self.observeServer({
					serverId: input.serverId,
					serverName: input.name,
				})
				return self.finalizeConnectResult(input.serverId)
			}),
		)
	}

	/**
	 * Restart a saved server with the deployment's current OAuth callback.
	 *
	 * Re-registering the local connection clears pending state and PKCE values,
	 * so every reconnect gets a fresh authorization URL. A callback change also
	 * drops the stored dynamic client registration, forcing DCR to advertise the
	 * current redirect URI while preserving the saved server row in D1.
	 */
	reconnectServer(input: {
		serverId: string
		callbackUrl: string
		actor?: McpOAuthAttemptActor | null
	}): Promise<McpHubConnectResult> {
		const self = this
		return this.withOAuthActor(
			input.actor,
			Effect.gen(function* () {
				yield* self.ensureRestored()
				yield* sdkCall('agents.mcp.waitForConnections', () =>
					self.manager.waitForConnections({
						timeout: connectionSettleTimeoutMs,
					}),
				)
				yield* self.forgetLegacyHandshakeFallback(input.serverId)
				yield* self.restartServerAuthorization(input)
				const row = self.manager
					.listServers()
					.find((server) => server.id === input.serverId)
				if (row) {
					yield* self.observeServer({
						serverId: row.id,
						serverName: row.name,
					})
				}
				return self.finalizeConnectResult(input.serverId)
			}),
		)
	}

	/** Re-discover tools for a connected server. */
	refreshServer(input: { serverId: string }): Promise<McpHubConnectResult> {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				yield* self.ensureRestored()
				yield* sdkCall('agents.mcp.waitForConnections', () =>
					self.manager.waitForConnections({
						timeout: connectionSettleTimeoutMs,
					}),
				)
				const before = yield* self.readTokenPresence(input.serverId)
				yield* self.runDiscoverIfConnected(input.serverId)
				const row = self.manager
					.listServers()
					.find((server) => server.id === input.serverId)
				if (row) {
					yield* self.observeServer({
						serverId: row.id,
						serverName: row.name,
					})
				}
				return yield* self.finishConnectResult(input.serverId, before)
			}),
		)
	}

	/** Relabels a registered server; its id and stored OAuth state stay. */
	renameServer(input: { serverId: string; name: string }): Promise<void> {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				yield* self.ensureRestored()
				self.ctx.storage.sql.exec(
					'UPDATE cf_agents_mcp_servers SET name = ? WHERE id = ?',
					input.name,
					input.serverId,
				)
			}),
		)
	}

	removeServer(input: { serverId: string }): Promise<void> {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				yield* self.ensureRestored()
				yield* sdkCall('agents.mcp.removeServer', () =>
					self.manager.removeServer(input.serverId),
				)
				self.lastDiscoverErrors.delete(input.serverId)
				self.tokenPresence.delete(input.serverId)
				self.connectErrors.delete(input.serverId)
				self.preRegisteredClients.delete(input.serverId)
				self.preRegisteredClientIds.delete(input.serverId)
				self.staticTransportHeaders.delete(input.serverId)
				yield* durableObject('mcp-client.hub.removeServerStorage', () =>
					self.ctx.storage.delete([
						mcpStaticTransportHeadersStorageKey(input.serverId),
						mcpConnectionEpisodeStorageKey(input.serverId),
						mcpLegacyHandshakeStorageKey(input.serverId),
						mcpOAuthTokenRecoveryStorageKey(input.serverId),
						mcpOAuthRefreshTokenStorageKey(input.serverId),
						mcpOAuthRefreshGrantOmittedStorageKey(input.serverId),
						mcpPreRegisteredOAuthClientStorageKey(input.serverId),
						mcpOAuthAttemptStorageKey(input.serverId),
						mcpOAuthAttemptVerifiedStorageKey(input.serverId),
					]),
				)
			}),
		)
	}

	/**
	 * Save or clear a server's pre-registered OAuth client, then start a
	 * fresh authorization with it. The worker seals the secret before it gets
	 * here. Tokens and any CIMD or DCR registration from the previous client
	 * are dropped because the authorization server issued them to that
	 * client, so once the new client is stored the change is committed: a
	 * failed restart is reported on the server instead of rolled back.
	 * Changes to one server run one at a time.
	 */
	setPreRegisteredOAuthClient(input: {
		serverId: string
		callbackUrl: string
		client: SealedMcpPreRegisteredOAuthClient | null
		actor?: McpOAuthAttemptActor | null
	}): Promise<McpHubOAuthClientChange> {
		const self = this
		return this.withOAuthActor(
			input.actor,
			Effect.gen(function* () {
				yield* self.ensureRestored()
				return yield* self.serializeOAuthClientChange(
					input.serverId,
					Effect.gen(function* () {
						const row = self.manager
							.listServers()
							.find((server) => server.id === input.serverId)
						if (!row) {
							return yield* Effect.fail(
								new Error(`MCP server "${input.serverId}" is not registered.`),
							)
						}
						const previousClientId =
							self.preRegisteredClientIds.get(input.serverId) ?? null
						if (!input.client && !previousClientId) {
							return {
								changed: false,
								previousClientId,
								connection: self.finalizeConnectResult(input.serverId),
							}
						}
						yield* sdkCall('agents.mcp.waitForConnections', () =>
							self.manager.waitForConnections({
								timeout: connectionSettleTimeoutMs,
							}),
						)
						const key = mcpPreRegisteredOAuthClientStorageKey(input.serverId)
						if (input.client) {
							yield* durableObject(
								'mcp-client.hub.putPreRegisteredClient',
								() => self.oauthStorage.put(key, input.client),
							)
							self.preRegisteredClientIds.set(
								input.serverId,
								input.client.clientId,
							)
						} else {
							yield* durableObject(
								'mcp-client.hub.deletePreRegisteredClient',
								() => self.ctx.storage.delete(key),
							)
							self.preRegisteredClientIds.delete(input.serverId)
						}
						self.preRegisteredClients.delete(input.serverId)
						self.tokenPresence.delete(input.serverId)
						self.lastDiscoverErrors.delete(input.serverId)
						// A new client means a new grant: start a fresh connection episode
						// so the parked approval is not read as a failed token refresh.
						yield* durableObject('mcp-client.hub.deleteEpisode', () =>
							self.ctx.storage.delete(
								mcpConnectionEpisodeStorageKey(input.serverId),
							),
						)
						yield* self.persistTokenRecoveryLastError(input.serverId, null)
						yield* self.forgetLegacyHandshakeFallback(input.serverId)
						const restartExit = yield* Effect.exit(
							self.restartServerAuthorization({
								serverId: input.serverId,
								callbackUrl: input.callbackUrl,
								resetClientRegistration: true,
							}),
						)
						if (Exit.isFailure(restartExit)) {
							const error = Cause.squash(restartExit.cause)
							const reason = (
								error instanceof Error ? error.message : String(error)
							).replace(/\.$/, '')
							const at = new Date(yield* Clock.currentTimeMillis).toISOString()
							self.lastDiscoverErrors.set(input.serverId, {
								message: input.client
									? `The OAuth client was saved, but Kody could not start authorization with it (${reason}). Reconnect the server to try again.`
									: `The OAuth client was removed, but Kody could not start authorization without it (${reason}). Reconnect the server to try again.`,
								phase: null,
								httpStatus: null,
								httpBodySnippet: null,
								mcpEndpoint: sanitizePublicUrl(row.server_url),
								resource: null,
								authServer: null,
								attemptId: crypto.randomUUID(),
								at,
							})
						}
						yield* self.observeServer({
							serverId: row.id,
							serverName: row.name,
						})
						return {
							changed: true,
							previousClientId,
							connection: self.finalizeConnectResult(input.serverId),
						}
					}),
				)
			}),
		)
	}

	private serializeOAuthClientChange<A, E>(
		serverId: string,
		effect: Effect.Effect<A, E>,
	): Effect.Effect<A, E> {
		const self = this
		return Effect.gen(function* () {
			const previous = self.oauthClientChangeLocks.get(serverId)
			const current = yield* Deferred.make<void>()
			self.oauthClientChangeLocks.set(serverId, current)
			if (previous) {
				yield* Deferred.await(previous)
			}
			return yield* effect.pipe(
				Effect.ensuring(
					Effect.gen(function* () {
						yield* Deferred.succeed(current, undefined)
						if (self.oauthClientChangeLocks.get(serverId) === current) {
							self.oauthClientChangeLocks.delete(serverId)
						}
					}),
				),
			)
		})
	}

	/**
	 * The provider authorization URL for a server parked on `authenticating`,
	 * with what the consent page shows about it. Null when nothing is waiting
	 * for approval. The consent page's Continue is the only caller.
	 */
	readPendingAuthorization(input: {
		serverId: string
	}): Promise<McpServerPendingAuthorization | null> {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				yield* self.ensureRestored()
				const row = self.manager
					.listServers()
					.find((server) => server.id === input.serverId)
				if (!row?.auth_url || !URL.canParse(row.auth_url)) return null
				if (self.connectionStateFor(row.id) !== 'authenticating') return null
				const preRegistered = yield* self.readSealedPreRegisteredOAuthClient(
					row.id,
				)
				return {
					serverId: row.id,
					name: row.name,
					serverUrl: row.server_url,
					authorizationUrl: row.auth_url,
					clientMode: resolveMcpOAuthClientMode({
						authorizationUrl: row.auth_url,
						callbackUrl: row.callback_url,
						preRegisteredClientId: preRegistered?.clientId ?? null,
					}),
				}
			}),
		)
	}

	/**
	 * Complete an OAuth authorization redirect. The worker forwards the
	 * callback URL (including `code` and `state`) after authenticating the
	 * browser session that owns this hub.
	 *
	 * Success is reported only when the MCP connection reaches `ready`. The
	 * Agents SDK `authSuccess` flag alone is not enough: it can clear the
	 * stored auth URL and leave the connection in `authenticating` with no
	 * error after a provider (e.g. Clerk) authorization redirect.
	 */
	handleOAuthCallback(input: {
		url: string
		callbackUrl: string
		actor?: McpOAuthAttemptActor | null
	}): Promise<McpServerOAuthCallbackOutcome> {
		const self = this
		return this.withOAuthActor(
			input.actor,
			Effect.gen(function* () {
				yield* self.ensureRestored()
				const request = new Request(input.url, { method: 'GET' })
				const stateServerId = extractMcpServerIdFromOAuthState(
					new URL(request.url).searchParams.get('state'),
				)
				if (!self.manager.isCallbackRequest(request)) {
					if (
						stateServerId &&
						self.manager
							.listServers()
							.some((server) => server.id === stateServerId)
					) {
						return yield* self.restartAfterUnusableCallback({
							serverId: stateServerId,
							callbackUrl: input.callbackUrl,
						})
					}
					const pendingServers = self.manager
						.listServers()
						.filter((server) => Boolean(server.auth_url))
					if (pendingServers.length === 1 && pendingServers[0]) {
						return yield* self.restartAfterUnusableCallback({
							serverId: pendingServers[0].id,
							callbackUrl: input.callbackUrl,
						})
					}
					return {
						serverId: null,
						authSuccess: false,
						authError: oauthRecoveryMessage,
						serverName: null,
						authorizationNeeded: true,
						lastError: null,
					}
				}
				if (stateServerId) {
					const issuerError = yield* self.callbackIssuerError(
						stateServerId,
						new URL(request.url).searchParams.get('iss'),
					)
					if (issuerError) {
						return yield* self.resolveOAuthCallbackOutcome({
							sdkAuthSuccess: false,
							sdkAuthError: issuerError,
							serverId: stateServerId,
							serverName:
								self.manager
									.listServers()
									.find((server) => server.id === stateServerId)?.name ?? null,
						})
					}
				}
				const result = yield* sdkCall('agents.mcp.handleCallbackRequest', () =>
					self.manager.handleCallbackRequest(request),
				)
				const serverId = result.serverId ?? null
				const serverName = serverId
					? (self.manager.listServers().find((server) => server.id === serverId)
							?.name ?? null)
					: null
				if (
					serverId &&
					!result.authSuccess &&
					isRecoverableMcpOAuthStateError(result.authError ?? null)
				) {
					return yield* self.restartAfterUnusableCallback({
						serverId,
						callbackUrl: input.callbackUrl,
					})
				}
				if (result.authSuccess && serverId) {
					const settled = yield* self.settleAfterOAuthGrant(serverId)
					if (serverName) {
						yield* self.observeServer({
							serverId,
							serverName,
						})
					}
					return yield* self.resolveOAuthCallbackOutcome({
						sdkAuthSuccess: true,
						sdkAuthError: result.authError ?? null,
						serverId,
						serverName,
						settleError: settled.error,
						settleLastError: settled.lastError ?? null,
					})
				}
				return yield* self.resolveOAuthCallbackOutcome({
					sdkAuthSuccess: result.authSuccess,
					sdkAuthError: result.authError ?? null,
					serverId,
					serverName,
				})
			}),
		)
	}

	private restartAfterUnusableCallback(input: {
		serverId: string
		callbackUrl: string
	}): Effect.Effect<McpServerOAuthCallbackOutcome, unknown> {
		const self = this
		return Effect.gen(function* () {
			const serverName =
				self.manager
					.listServers()
					.find((server) => server.id === input.serverId)?.name ?? null
			const existingConnection = self.buildConnectResult(input.serverId)
			if (existingConnection.state === 'ready') {
				return resolveMcpOAuthCallbackOutcome({
					sdkAuthSuccess: true,
					sdkAuthError: null,
					serverId: input.serverId,
					serverName,
					connection: existingConnection,
				})
			}
			if (
				existingConnection.state === 'connected' ||
				existingConnection.state === 'discovering' ||
				existingConnection.state === 'connecting'
			) {
				// IdP already succeeded. Keep tokens, but do not claim callback
				// success or clear lastError until the connection is ready. A
				// Back/replay after an incomplete settle used to wipe the durable
				// reason and redirect with auth=success.
				let settleError: string | null = null
				let settleLastError: McpServerLastError | null = null
				if (existingConnection.state === 'connected') {
					const discovered = yield* self.discoverAfterOAuthEstablish(
						input.serverId,
					)
					settleError = discovered.error
					settleLastError = discovered.lastError ?? null
				}
				return yield* self.resolveOAuthCallbackOutcome({
					sdkAuthSuccess: true,
					sdkAuthError: null,
					serverId: input.serverId,
					serverName,
					settleError,
					settleLastError,
				})
			}
			const storedTokens = yield* self.readTokenPresence(input.serverId)
			if (shouldAttemptMcpOAuthRefresh(storedTokens)) {
				// A replay/prefetch often arrives after the first GET already
				// exchanged the code. Settle with those tokens instead of
				// reminting — remint used to wipe the new grant and force a
				// second Authorize click.
				const settled = yield* self.settleAfterOAuthGrant(input.serverId)
				if (serverName) {
					yield* self.observeServer({
						serverId: input.serverId,
						serverName,
					})
				}
				if (
					settled.state === 'ready' ||
					shouldAttemptMcpOAuthRefresh(
						yield* self.readTokenPresence(input.serverId),
					)
				) {
					return yield* self.resolveOAuthCallbackOutcome({
						sdkAuthSuccess: true,
						sdkAuthError: null,
						serverId: input.serverId,
						serverName,
						settleError: settled.error,
						settleLastError: settled.lastError ?? null,
					})
				}
			}
			const restartExit = yield* Effect.exit(
				self.restartServerAuthorization(input),
			)
			if (Exit.isSuccess(restartExit) && restartExit.value.state === 'ready') {
				return {
					serverId: input.serverId,
					authSuccess: true,
					authError: null,
					serverName,
					authorizationNeeded: false,
					lastError: null,
				}
			}
			return {
				serverId: input.serverId,
				authSuccess: false,
				authError: oauthRecoveryMessage,
				serverName,
				authorizationNeeded: true,
				lastError: null,
			}
		})
	}

	private settleAfterOAuthGrant(
		serverId: string,
	): Effect.Effect<McpHubConnectResult, unknown> {
		const self = this
		return Effect.gen(function* () {
			yield* self.clearTokenRecoveryLastError(serverId)
			self.clearSessionBeforeConnect(serverId)
			yield* sdkCall('agents.mcp.establishConnection', () =>
				self.manager.establishConnection(serverId),
			)
			yield* sdkCall('agents.mcp.waitForConnections', () =>
				self.manager.waitForConnections({
					timeout: connectionSettleTimeoutMs,
				}),
			)
			const connection = self.buildConnectResult(serverId)
			if (isStuckMcpAuthenticatingWithoutAuthUrl(connection)) {
				return yield* self.recoverStuckAuthenticating(serverId)
			}
			if (connection.state === 'connected') {
				return yield* self.discoverAfterOAuthEstablish(serverId)
			}
			return connection
		})
	}

	private restartServerAuthorization(input: {
		serverId: string
		callbackUrl: string
		/** Drop the stored client registration and tokens, as for a new client. */
		resetClientRegistration?: boolean
	}): Effect.Effect<McpHubConnectResult, unknown> {
		const self = this
		return Effect.gen(function* () {
			const row = self.manager
				.listServers()
				.find((server) => server.id === input.serverId)
			if (!row) {
				return yield* Effect.fail(
					new Error(`MCP server "${input.serverId}" is not registered.`),
				)
			}

			const storedTokens = yield* self.readTokenPresence(input.serverId)
			if (
				!input.resetClientRegistration &&
				row.callback_url === input.callbackUrl &&
				shouldAttemptMcpOAuthRefresh(storedTokens)
			) {
				const refreshed = yield* self.connectUsingStoredOAuthTokens(
					input.serverId,
				)
				if (refreshed.state === 'ready') {
					return refreshed
				}
				if (refreshed.state === 'authenticating' && refreshed.authUrl) {
					return refreshed
				}
				// Authenticated but discovery incomplete: keep tokens. Reminting
				// would force consent for a tools/list timeout.
				if (refreshed.state === 'connected') {
					return refreshed
				}
				// authenticating without authUrl (or failed) while tokens remain:
				// fall through to remint so the user can re-approve. Do not treat
				// leftover tokens alone as a reason to return a stuck snapshot.
				const presenceAfter = yield* self.readTokenPresence(input.serverId)
				if (
					refreshed.state !== 'authenticating' &&
					refreshed.state !== 'failed' &&
					shouldAttemptMcpOAuthRefresh(presenceAfter)
				) {
					return refreshed
				}
			}

			const existingConnection = self.manager.mcpConnections[input.serverId]
			const existingOptions = existingConnection?.options
			const clearClientRegistration =
				input.resetClientRegistration === true ||
				row.callback_url !== input.callbackUrl
			const clientId = clearClientRegistration ? null : row.client_id
			const oauthStoragePrefix = `/${mcpClientName}/${input.serverId}/`
			const oauthStorageSnapshot = yield* durableObject(
				'mcp-client.hub.listOAuthStorageSnapshot',
				() => self.oauthStorage.list({ prefix: oauthStoragePrefix }),
			)
			const sidecarKey = mcpOAuthRefreshTokenStorageKey(input.serverId)
			const sidecarValue = yield* durableObject(
				'mcp-client.hub.getSidecarSnapshot',
				() => self.oauthStorage.get(sidecarKey),
			)
			if (sidecarValue !== undefined) {
				oauthStorageSnapshot.set(sidecarKey, sidecarValue)
			}
			const omittedKey = mcpOAuthRefreshGrantOmittedStorageKey(input.serverId)
			const omittedValue = yield* durableObject(
				'mcp-client.hub.getOmittedSnapshot',
				() => self.oauthStorage.get(omittedKey),
			)
			if (omittedValue !== undefined) {
				oauthStorageSnapshot.set(omittedKey, omittedValue)
			}
			const attemptKey = mcpOAuthAttemptStorageKey(input.serverId)
			const attemptValue = yield* durableObject(
				'mcp-client.hub.getAttemptSnapshot',
				() => self.oauthStorage.get(attemptKey),
			)
			if (attemptValue !== undefined) {
				oauthStorageSnapshot.set(attemptKey, attemptValue)
			}
			const attemptVerifiedKey = mcpOAuthAttemptVerifiedStorageKey(
				input.serverId,
			)
			const attemptVerifiedValue = yield* durableObject(
				'mcp-client.hub.getAttemptVerifiedSnapshot',
				() => self.oauthStorage.get(attemptVerifiedKey),
			)
			if (attemptVerifiedValue !== undefined) {
				oauthStorageSnapshot.set(attemptVerifiedKey, attemptVerifiedValue)
			}

			// Read presence before removeServer: tokens() lives on the connection's
			// authProvider, so a post-remove read always looks empty and would wipe
			// a leftover refresh token during remint.
			const presenceBeforeRemint = yield* self.readTokenPresence(input.serverId)
			const reRegisterExit = yield* Effect.exit(
				Effect.gen(function* () {
					yield* sdkCall('agents.mcp.removeServer', () =>
						self.manager.removeServer(input.serverId),
					)
					// Remint for a replacement authorization. Clear token blobs only when
					// resetting the client registration, or when no usable grant remains.
					// Do not wipe a live refresh token after a discovery-only failure —
					// that path returns above. Sibling blobs clear on authorization-code
					// saveTokens after redirect, not on redirect itself.
					yield* self.clearOAuthAuthorizationStorage({
						serverId: input.serverId,
						clearClientRegistration,
						clearTokens:
							clearClientRegistration ||
							!shouldAttemptMcpOAuthRefresh(presenceBeforeRemint),
					})

					const authProvider = self.createAuthProvider(input.callbackUrl)
					authProvider.serverId = input.serverId
					if (clientId) authProvider.clientId = clientId

					const reconnected = reconnectMcpServerOptions(existingOptions)
					yield* sdkCall('agents.mcp.registerServer', () =>
						self.manager.registerServer(input.serverId, {
							url: row.server_url,
							name: row.name,
							callbackUrl: input.callbackUrl,
							...(clientId ? { clientId } : {}),
							client: reconnected.client,
							transport: withStaticTransportHeaders(
								withMcpOAuthTransportFetch({
									...reconnected.transport,
									type: reconnected.transport.type ?? 'auto',
									authProvider,
								}),
							),
						}),
					)
				}),
			)
			if (Exit.isFailure(reRegisterExit)) {
				yield* Effect.asVoid(
					Effect.exit(
						sdkCall('agents.mcp.removeServer', () =>
							self.manager.removeServer(input.serverId),
						),
					),
				)
				if (input.resetClientRegistration) {
					// The old tokens and registration belong to the replaced client,
					// so keep the server registered without them.
					const freshAuthProvider = self.createAuthProvider(input.callbackUrl)
					freshAuthProvider.serverId = input.serverId
					const fresh = reconnectMcpServerOptions(existingOptions)
					yield* Effect.asVoid(
						Effect.exit(
							sdkCall('agents.mcp.registerServer', () =>
								self.manager.registerServer(input.serverId, {
									url: row.server_url,
									name: row.name,
									callbackUrl: input.callbackUrl,
									client: fresh.client,
									transport: withStaticTransportHeaders(
										withMcpOAuthTransportFetch({
											...fresh.transport,
											type: fresh.transport.type ?? 'auto',
											authProvider: freshAuthProvider,
										}),
									),
								}),
							),
						),
					)
					return yield* Effect.fail(Cause.squash(reRegisterExit.cause))
				}
				if (oauthStorageSnapshot.size > 0) {
					yield* Effect.asVoid(
						Effect.exit(
							durableObject('mcp-client.hub.restoreOAuthStorageSnapshot', () =>
								self.oauthStorage.put(Object.fromEntries(oauthStorageSnapshot)),
							),
						),
					)
				}

				const originalAuthProvider = self.createAuthProvider(row.callback_url)
				originalAuthProvider.serverId = input.serverId
				if (row.client_id) originalAuthProvider.clientId = row.client_id
				const restored = reconnectMcpServerOptions(existingOptions)
				yield* Effect.asVoid(
					Effect.exit(
						sdkCall('agents.mcp.registerServer', () =>
							self.manager.registerServer(input.serverId, {
								url: row.server_url,
								name: row.name,
								callbackUrl: row.callback_url,
								...(row.client_id ? { clientId: row.client_id } : {}),
								...(row.auth_url ? { authUrl: row.auth_url } : {}),
								client: restored.client,
								transport: withStaticTransportHeaders(
									withMcpOAuthTransportFetch({
										...restored.transport,
										type: restored.transport.type ?? 'auto',
										authProvider: originalAuthProvider,
									}),
								),
							}),
						),
					),
				)
				return yield* Effect.fail(Cause.squash(reRegisterExit.cause))
			}
			self.clearSessionBeforeConnect(input.serverId)
			const result = yield* self.connectToServerSerialized(input.serverId)
			if (result.state === 'connected') {
				return (yield* self.runDiscoverIfConnected(input.serverId)).result
			}
			if (input.resetClientRegistration) {
				// A deliberate client reset signs out the old grant; it is not a
				// failed token refresh, so skip token-recovery stamping.
				yield* self.readTokenPresence(input.serverId)
				return self.finalizeConnectResult(input.serverId)
			}
			return yield* self.finishConnectResult(input.serverId, storedTokens)
		})
	}

	private clearOAuthAuthorizationStorage(input: {
		serverId: string
		clearClientRegistration: boolean
		/**
		 * Drop `/token` blobs and the refresh-token sidecar. Remint and
		 * re-authorize use this so a leftover DCR key cannot shadow a new
		 * CIMD grant. Refresh-first reconnect keeps tokens (false).
		 */
		clearTokens?: boolean
	}) {
		const self = this
		return Effect.gen(function* () {
			const clearTokens =
				input.clearClientRegistration || input.clearTokens === true
			const prefix = `/${mcpClientName}/${input.serverId}/`
			const entries = yield* durableObject(
				'mcp-client.hub.listClearOAuthStorage',
				() => self.ctx.storage.list({ prefix }),
			)
			const keys = [...entries.keys()].filter((key) => {
				if (input.clearClientRegistration) return true
				if (key.endsWith('/token')) return clearTokens
				return (
					!key.endsWith('/client_info/') && !key.endsWith('/oauth_discovery')
				)
			})
			if (clearTokens) {
				keys.push(
					mcpOAuthRefreshTokenStorageKey(input.serverId),
					mcpOAuthRefreshGrantOmittedStorageKey(input.serverId),
				)
			}
			// A reconnect or client reset retires any in-flight attempt identity.
			keys.push(
				mcpOAuthAttemptStorageKey(input.serverId),
				mcpOAuthAttemptVerifiedStorageKey(input.serverId),
			)
			if (keys.length > 0) {
				yield* durableObject('mcp-client.hub.deleteClearOAuthStorage', () =>
					self.ctx.storage.delete(keys),
				)
			}
		})
	}

	/**
	 * Clear unusable tokens and reconnect so the Agents SDK can mint a fresh
	 * auth URL. Needed when SQL `auth_url` was cleared on callback success but
	 * the live connection never reached `ready`.
	 */
	private clearIncompleteDiscoverStamp(
		serverId: string,
		options?: { preserveTokenRecovery?: boolean },
	) {
		const existing = this.lastDiscoverErrors.get(serverId) ?? null
		if (
			options?.preserveTokenRecovery &&
			isMcpOAuthGrantIssueLastError(existing)
		) {
			return
		}
		if (isMcpOAuthMissingRefreshGrantLastError(existing)) {
			return
		}
		const connection = this.manager.mcpConnections[serverId]
		if (connection) connection.connectionError = null
		this.lastDiscoverErrors.delete(serverId)
	}

	private runDiscoverIfConnected(
		serverId: string,
		options?: { allowLegacyFallback?: boolean; attemptId?: string | null },
	): Effect.Effect<
		{
			result: McpHubConnectResult
			lastError: McpServerLastError | null
		},
		unknown
	> {
		const self = this
		return Effect.gen(function* () {
			self.clearIncompleteDiscoverStamp(serverId, {
				preserveTokenRecovery: true,
			})
			let discoverError: string | null = null
			const discoverExit = yield* Effect.exit(
				sdkCall('agents.mcp.discoverIfConnected', () =>
					self.manager.discoverIfConnected(serverId, {
						timeoutMs: discoverTimeoutMs,
					}),
				),
			)
			if (Exit.isFailure(discoverExit)) {
				const error = Cause.squash(discoverExit.cause)
				discoverError = error instanceof Error ? error.message : String(error)
			}
			const afterAuto = self.applyIncompleteDiscoverFailure(
				serverId,
				discoverError,
				{
					catalogAttempted: true,
					attemptId: options?.attemptId,
				},
			)
			const outcome =
				options?.allowLegacyFallback === false ||
				!shouldRetryLegacyHandshake({
					state: afterAuto.result.state,
					client: self.manager.mcpConnections[serverId]?.options.client,
				})
					? afterAuto
					: yield* self.retryDiscoverWithLegacyHandshake(serverId, afterAuto)
			if (outcome.result.state === 'ready') {
				yield* self.stampMissingRefreshGrantIfReady(serverId)
			}
			return outcome
		})
	}

	private retryDiscoverWithLegacyHandshake(
		serverId: string,
		autoFailure: {
			result: McpHubConnectResult
			lastError: McpServerLastError | null
		},
	): Effect.Effect<
		{
			result: McpHubConnectResult
			lastError: McpServerLastError | null
		},
		unknown
	> {
		const self = this
		return Effect.gen(function* () {
			const row = self.manager
				.listServers()
				.find((server) => server.id === serverId)
			const existingOptions = self.manager.mcpConnections[serverId]?.options
			if (!row || !existingOptions) {
				return self.keepCatalogLastError(serverId, autoFailure, null)
			}

			console.warn('mcp discover retrying legacy handshake', {
				serverId,
				attemptId: autoFailure.lastError?.attemptId ?? null,
				mcpEndpoint: sanitizePublicUrl(row.server_url),
			})

			const registerExit = yield* Effect.exit(
				Effect.gen(function* () {
					yield* sdkCall('agents.mcp.removeServer', () =>
						self.manager.removeServer(serverId),
					)
					const authProvider = self.createAuthProvider(row.callback_url)
					authProvider.serverId = serverId
					if (row.client_id) authProvider.clientId = row.client_id
					const legacyOpts = reconnectMcpServerOptions(
						existingOptions,
						'legacy',
					)
					yield* sdkCall('agents.mcp.registerServer', () =>
						self.manager.registerServer(serverId, {
							url: row.server_url,
							name: row.name,
							callbackUrl: row.callback_url,
							...(row.client_id ? { clientId: row.client_id } : {}),
							client: legacyOpts.client,
							transport: withStaticTransportHeaders(
								withMcpOAuthTransportFetch({
									...legacyOpts.transport,
									type: legacyOpts.transport.type ?? 'auto',
									authProvider,
								}),
							),
						}),
					)
				}),
			)
			if (Exit.isFailure(registerExit)) {
				const error = Cause.squash(registerExit.cause)
				yield* Effect.asVoid(
					Effect.exit(
						Effect.gen(function* () {
							yield* Effect.asVoid(
								Effect.exit(
									sdkCall('agents.mcp.removeServer', () =>
										self.manager.removeServer(serverId),
									),
								),
							)
							const authProvider = self.createAuthProvider(row.callback_url)
							authProvider.serverId = serverId
							if (row.client_id) authProvider.clientId = row.client_id
							const restored = reconnectMcpServerOptions(existingOptions)
							yield* sdkCall('agents.mcp.registerServer', () =>
								self.manager.registerServer(serverId, {
									url: row.server_url,
									name: row.name,
									callbackUrl: row.callback_url,
									...(row.client_id ? { clientId: row.client_id } : {}),
									client: restored.client,
									transport: withStaticTransportHeaders(
										withMcpOAuthTransportFetch({
											...restored.transport,
											type: restored.transport.type ?? 'auto',
											authProvider,
										}),
									),
								}),
							)
						}),
					),
				)
				return self.keepCatalogLastError(
					serverId,
					autoFailure,
					error instanceof Error ? error.message : String(error),
				)
			}

			self.clearSessionBeforeConnect(serverId)
			const connected = yield* self.connectToServerSerialized(serverId)
			if (connected.state !== 'connected') {
				const result = yield* self.finishConnectResult(serverId)
				if (result.state === 'authenticating' && result.authUrl) {
					yield* self.rememberLegacyHandshakeIfActive(serverId)
					return { result, lastError: result.lastError ?? null }
				}
				return self.keepCatalogLastError(serverId, autoFailure, result.error)
			}
			const discovered = yield* self.runDiscoverIfConnected(serverId, {
				allowLegacyFallback: false,
				attemptId: autoFailure.lastError?.attemptId,
			})
			if (discovered.result.state === 'ready') {
				yield* self.rememberLegacyHandshakeIfActive(serverId)
			}
			return discovered
		})
	}

	private keepCatalogLastError(
		serverId: string,
		autoFailure: {
			result: McpHubConnectResult
			lastError: McpServerLastError | null
		},
		discoverError: string | null,
	): {
		result: McpHubConnectResult
		lastError: McpServerLastError | null
	} {
		const stamped = this.applyIncompleteDiscoverFailure(
			serverId,
			discoverError,
			{
				catalogAttempted: true,
				attemptId: autoFailure.lastError?.attemptId,
			},
		)
		if (stamped.lastError) return stamped
		const lastError = autoFailure.lastError
		if (!lastError) return stamped
		const connection = this.manager.mcpConnections[serverId]
		if (connection) connection.connectionError = lastError.message
		this.lastDiscoverErrors.set(serverId, lastError)
		return {
			result: {
				...this.buildConnectResult(serverId),
				error: lastError.message,
				lastError,
			},
			lastError,
		}
	}

	private finalizeConnectResult(serverId: string): McpHubConnectResult {
		return this.applyIncompleteDiscoverFailure(serverId, null).result
	}

	private applyIncompleteDiscoverFailure(
		serverId: string,
		discoverError: string | null,
		options?: { catalogAttempted?: boolean; attemptId?: string | null },
	): {
		result: McpHubConnectResult
		lastError: McpServerLastError | null
	} {
		const result = this.buildConnectResult(serverId)
		const connection = this.manager.mcpConnections[serverId]
		if (!isIncompleteDiscoverState(result.state)) {
			if (result.state === 'ready') {
				const existing = this.lastDiscoverErrors.get(serverId) ?? null
				if (isMcpOAuthMissingRefreshGrantLastError(existing)) {
					return {
						result: {
							...this.buildConnectResult(serverId),
							lastError: existing,
						},
						lastError: existing,
					}
				}
				this.clearIncompleteDiscoverStamp(serverId)
				return {
					result: { ...result, error: null, lastError: null },
					lastError: null,
				}
			}
			const existing = this.lastDiscoverErrors.get(serverId) ?? null
			const existingIsTokenRecovery =
				existing !== null && isMcpOAuthTokenRecoveryLastError(existing)
			if (existing && existingIsTokenRecovery) {
				if (connection) connection.connectionError = existing.message
				return {
					result: {
						...this.buildConnectResult(serverId),
						error: existing.message,
						lastError: existing,
					},
					lastError: existing,
				}
			}
			if (result.state === 'authenticating') {
				this.lastDiscoverErrors.delete(serverId)
				if (connection) connection.connectionError = null
				return {
					result: {
						...result,
						error: null,
						lastError: null,
					},
					lastError: null,
				}
			}
			if (existing) {
				if (connection) connection.connectionError = existing.message
				return {
					result: {
						...this.buildConnectResult(serverId),
						error: existing.message,
						lastError: existing,
					},
					lastError: existing,
				}
			}
			this.lastDiscoverErrors.delete(serverId)
			return {
				result: {
					...result,
					error: result.error ?? discoverError,
					lastError: null,
				},
				lastError: null,
			}
		}

		const alreadyStamped = Boolean(connection?.connectionError)
		if (alreadyStamped && discoverError == null) {
			const existing =
				this.lastDiscoverErrors.get(serverId) ??
				this.rebuildStampedDiscoverLastError(serverId, result, options)
			if (existing) {
				this.lastDiscoverErrors.set(serverId, existing)
				return {
					result: {
						...result,
						error: existing.message,
						lastError: existing,
					},
					lastError: existing,
				}
			}
		}

		const row = this.manager
			.listServers()
			.find((server) => server.id === serverId)
		const lastError = buildIncompleteDiscoverLastError({
			state: result.state,
			authUrl: result.authUrl,
			error: alreadyStamped ? discoverError : (result.error ?? discoverError),
			phase: options?.catalogAttempted ? 'tools/list' : undefined,
			mcpEndpoint: row?.server_url ?? null,
			attemptId: options?.attemptId,
		})
		if (!lastError) {
			return {
				result: {
					...result,
					error: result.error ?? discoverError,
					lastError: null,
				},
				lastError: null,
			}
		}
		if (connection) connection.connectionError = lastError.message
		console.warn('mcp discover timeout incomplete', {
			attemptId: lastError.attemptId,
			serverId,
			phase: lastError.phase,
			state: result.state,
			mcpEndpoint: lastError.mcpEndpoint,
		})
		this.lastDiscoverErrors.set(serverId, lastError)
		return {
			result: {
				...this.buildConnectResult(serverId),
				error: lastError.message,
				lastError,
			},
			lastError,
		}
	}

	private rebuildStampedDiscoverLastError(
		serverId: string,
		result: McpHubConnectResult,
		options?: { catalogAttempted?: boolean; attemptId?: string | null },
	): McpServerLastError | null {
		const row = this.manager
			.listServers()
			.find((server) => server.id === serverId)
		return buildIncompleteDiscoverLastError({
			state: result.state,
			authUrl: result.authUrl,
			error: null,
			phase: options?.catalogAttempted ? 'tools/list' : undefined,
			mcpEndpoint: row?.server_url ?? null,
			attemptId:
				options?.attemptId ??
				readAttemptIdFromSettleMessage(result.error) ??
				crypto.randomUUID(),
		})
	}

	private discoverAfterOAuthEstablish(
		serverId: string,
	): Effect.Effect<McpHubConnectResult, unknown> {
		const self = this
		return Effect.gen(function* () {
			const result = (yield* self.runDiscoverIfConnected(serverId)).result
			if (result.state === 'ready') {
				yield* self.rememberLegacyHandshakeIfActive(serverId)
				yield* self.stampMissingRefreshGrantIfReady(serverId)
			}
			return result
		})
	}

	private resolveOAuthCallbackOutcome(input: {
		sdkAuthSuccess: boolean
		sdkAuthError: string | null
		serverId: string | null
		serverName: string | null
		settleError?: string | null
		settleLastError?: McpServerLastError | null
	}): Effect.Effect<McpServerOAuthCallbackOutcome, unknown> {
		const self = this
		return Effect.gen(function* () {
			const connection = input.serverId
				? self.buildConnectResult(input.serverId)
				: null
			const discovery = input.serverId
				? yield* self.readOAuthDiscoveryUrls(input.serverId)
				: { resource: null, authServer: null }
			const row = input.serverId
				? self.manager
						.listServers()
						.find((server) => server.id === input.serverId)
				: null
			const stamped = input.settleLastError
			const connectionError = connection?.error ?? input.settleError ?? null
			const alreadyFormatted =
				Boolean(stamped) || isFormattedMcpOAuthSettleMessage(connectionError)
			const attemptId =
				stamped?.attemptId ??
				readAttemptIdFromSettleMessage(connectionError) ??
				crypto.randomUUID()
			const outcome = resolveMcpOAuthCallbackOutcome({
				sdkAuthSuccess: input.sdkAuthSuccess,
				sdkAuthError: input.sdkAuthError,
				serverId: input.serverId,
				serverName: input.serverName,
				attemptId,
				connection: connection
					? {
							...connection,
							error: alreadyFormatted ? null : connectionError,
							phase: stamped?.phase,
							httpStatus: stamped?.httpStatus ?? null,
							httpBodySnippet: stamped?.httpBodySnippet ?? null,
							mcpEndpoint: row?.server_url ?? stamped?.mcpEndpoint ?? null,
							resource: discovery.resource ?? stamped?.resource ?? null,
							authServer: discovery.authServer ?? stamped?.authServer ?? null,
						}
					: null,
			})
			if (outcome.lastError && input.serverId) {
				const live = self.manager.mcpConnections[input.serverId]
				if (live) live.connectionError = outcome.lastError.message
				self.lastDiscoverErrors.set(input.serverId, outcome.lastError)
				console.warn('mcp oauth callback settle incomplete', {
					attemptId: outcome.lastError.attemptId,
					serverId: outcome.serverId,
					phase: outcome.lastError.phase,
					state: connection?.state ?? null,
					httpStatus: outcome.lastError.httpStatus,
					mcpEndpoint: outcome.lastError.mcpEndpoint,
					resource: outcome.lastError.resource,
					authServer: outcome.lastError.authServer,
				})
			}
			return outcome
		})
	}

	/** RFC 9207 `iss` check against the discovery this server's sign-in stored. */
	private callbackIssuerError(serverId: string, iss: string | null) {
		const self = this
		return Effect.gen(function* () {
			const discovery = yield* durableObject(
				'mcp-client.hub.getCallbackDiscovery',
				() =>
					self.oauthStorage.get(
						`/${mcpClientName}/${serverId}/oauth_discovery`,
					),
			)
			const exit = yield* Effect.exit(
				Effect.try({
					try: () => assertCallbackIssuerMatchesDiscovery({ discovery, iss }),
					catch: (error) => error,
				}),
			)
			if (Exit.isSuccess(exit)) return null
			const error = Cause.squash(exit.cause)
			return error instanceof Error ? error.message : String(error)
		})
	}

	private readOAuthDiscoveryUrls(serverId: string): Effect.Effect<
		{
			resource: string | null
			authServer: string | null
		},
		unknown
	> {
		const self = this
		return Effect.gen(function* () {
			const prefix = `/${mcpClientName}/${serverId}/`
			const entries = yield* durableObject(
				'mcp-client.hub.listDiscoveryUrls',
				() => self.oauthStorage.list({ prefix }),
			)
			for (const [key, value] of entries) {
				if (
					!key.endsWith('/oauth_discovery') &&
					!key.includes('oauth_discovery')
				) {
					continue
				}
				const parsed = readOAuthDiscoveryUrls(value)
				if (parsed.resource || parsed.authServer) return parsed
			}
			return { resource: null, authServer: null }
		})
	}

	private recoverStuckAuthenticating(
		serverId: string,
	): Effect.Effect<McpHubConnectResult, unknown> {
		const self = this
		return Effect.gen(function* () {
			const storedTokens = yield* self.readTokenPresence(serverId)
			if (shouldAttemptMcpOAuthRefresh(storedTokens)) {
				const refreshed = yield* self.connectUsingStoredOAuthTokens(serverId)
				if (refreshed.state === 'ready' || refreshed.authUrl) {
					return refreshed
				}
			}
			const connection = self.manager.mcpConnections[serverId]
			const authProvider = connection?.options.transport.authProvider
			const latestTokens = storedTokens.hasRefreshToken
				? storedTokens
				: yield* self.readTokenPresence(serverId)
			if (
				!latestTokens.hasRefreshToken &&
				authProvider &&
				typeof authProvider.invalidateCredentials === 'function'
			) {
				yield* Effect.asVoid(
					Effect.exit(
						sdkCall('mcp-client.oauth-provider.invalidateCredentials', () =>
							authProvider.invalidateCredentials!('tokens'),
						),
					),
				)
			}
			self.clearSessionBeforeConnect(serverId)
			const result = yield* self.connectToServerSerialized(serverId)
			if (result.state === 'connected') {
				return (yield* self.runDiscoverIfConnected(serverId)).result
			}
			return yield* self.finishConnectResult(serverId, storedTokens)
		})
	}

	private restoreAndWaitForServers() {
		const self = this
		return Effect.gen(function* () {
			yield* self.ensureRestored()
			yield* sdkCall('agents.mcp.waitForConnections', () =>
				self.manager.waitForConnections({
					timeout: connectionSettleTimeoutMs,
				}),
			)
		})
	}

	private listServerCards(): Array<McpHubServerSnapshot> {
		return this.manager
			.listServers()
			.map((row) => this.buildServerSnapshot(row))
	}

	private collectServerSnapshots(): Effect.Effect<
		Array<McpHubServerSnapshot>,
		unknown
	> {
		const self = this
		return Effect.gen(function* () {
			yield* self.restoreAndWaitForServers()
			for (const row of self.manager.listServers()) {
				const beforeTokens = yield* self.readTokenPresence(row.id)
				yield* self.observeServer({
					serverId: row.id,
					serverName: row.name,
				})
				yield* self.finishConnectResult(row.id, beforeTokens)
			}
			return self.listServerCards()
		})
	}

	/** No restore, recovery, token processing, event delivery, or storage writes. */
	readSnapshot(): Promise<McpClientHubReadSnapshot> {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				if (self.operationallyRestored) {
					return projectMcpReadSnapshot(self.listServerCards())
				}
				const cached = yield* durableObject(
					'mcp-client.hub.getReadSnapshot',
					() =>
						self.oauthStorage.get<McpClientHubReadSnapshot>(
							mcpReadSnapshotStorageKey,
						),
				)
				return coldMcpReadSnapshot(cached)
			}),
		)
	}

	private saveReadSnapshotEffect() {
		const self = this
		return Effect.gen(function* () {
			if (!self.operationallyRestored) return
			const exit = yield* Effect.exit(
				durableObject('mcp-client.hub.putReadSnapshot', () =>
					self.oauthStorage.put(
						mcpReadSnapshotStorageKey,
						projectMcpReadSnapshot(self.listServerCards()),
					),
				),
			)
			if (Exit.isFailure(exit)) {
				console.warn('mcp-read-snapshot-save-failed', Cause.squash(exit.cause))
			}
		})
	}

	/** Called by operational clients after writes, including partial failures. */
	saveReadSnapshot(): Promise<void> {
		return runEdge(this.saveReadSnapshotEffect())
	}

	getSnapshot(): Promise<McpHubSnapshot> {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				const servers = yield* self.collectServerSnapshots()
				yield* self.saveReadSnapshotEffect()
				return {
					servers,
					connectionEvents: yield* self.peekConnectionEventsEffect(),
				}
			}),
		)
	}

	/**
	 * Current server cards without reconnecting. Search waiting uses this
	 * so a cache miss cannot run lightweight reconnect. A token-recovery
	 * park may queue a pending disconnected episode; the hub client
	 * dispatches it after this peek.
	 */
	peekServers(): Promise<Pick<McpHubSnapshot, 'servers'>> {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				yield* self.restoreAndWaitForServers()
				for (const row of self.manager.listServers()) {
					const beforeTokens = yield* self.readTokenPresence(row.id)
					yield* self.finishConnectResult(row.id, beforeTokens)
				}
				return {
					servers: self.listServerCards(),
				}
			}),
		)
	}

	callTool(input: {
		serverId: string
		toolName: string
		args: Record<string, unknown>
	}): Promise<CallToolResult> {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				yield* self.ensureRestored()
				yield* sdkCall('agents.mcp.waitForConnections', () =>
					self.manager.waitForConnections({
						timeout: connectionSettleTimeoutMs,
					}),
				)
				const row = self.manager
					.listServers()
					.find((server) => server.id === input.serverId)
				if (row) {
					yield* self.observeServer({
						serverId: row.id,
						serverName: row.name,
					})
				}
				const state = self.connectionStateFor(input.serverId)
				if (state !== 'ready') {
					return yield* Effect.fail(
						new Error(
							`MCP server "${input.serverId}" is not ready (state: ${state}).`,
						),
					)
				}
				return (yield* sdkCall('agents.mcp.callTool', () =>
					self.manager.callTool({
						serverId: input.serverId,
						name: input.toolName,
						arguments: input.args,
					}),
				)) as CallToolResult
			}),
		)
	}

	private peekConnectionEventsEffect(): Effect.Effect<
		Array<McpServerConnectionEvent>,
		unknown
	> {
		const self = this
		return Effect.gen(function* () {
			const events = yield* durableObject(
				'mcp-client.hub.peekConnectionEvents',
				() =>
					self.oauthStorage.get<Array<McpServerConnectionEvent>>(
						mcpConnectionEventsPendingStorageKey,
					),
			)
			return events ?? []
		})
	}

	peekConnectionEvents(): Promise<Array<McpServerConnectionEvent>> {
		return runEdge(this.peekConnectionEventsEffect())
	}

	takeConnectionEvents(): Promise<Array<McpServerConnectionEvent>> {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				const events = yield* self.peekConnectionEventsEffect()
				if (events.length > 0) {
					yield* durableObject('mcp-client.hub.deleteConnectionEvents', () =>
						self.ctx.storage.delete(mcpConnectionEventsPendingStorageKey),
					)
				}
				return events
			}),
		)
	}

	/**
	 * Remove only the supplied event ids. Events appended while dispatch
	 * was in flight stay pending.
	 */
	ackConnectionEvents(eventIds: Array<string>): Promise<void> {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				if (eventIds.length === 0) return
				const pending = yield* self.peekConnectionEventsEffect()
				if (pending.length === 0) return
				const acked = new Set(eventIds)
				const remaining = pending.filter((event) => !acked.has(event.eventId))
				if (remaining.length === pending.length) return
				if (remaining.length === 0) {
					yield* durableObject('mcp-client.hub.deleteConnectionEvents', () =>
						self.ctx.storage.delete(mcpConnectionEventsPendingStorageKey),
					)
					return
				}
				yield* durableObject('mcp-client.hub.putConnectionEvents', () =>
					self.oauthStorage.put(
						mcpConnectionEventsPendingStorageKey,
						remaining,
					),
				)
			}),
		)
	}

	private readEpisode(
		serverId: string,
	): Effect.Effect<McpConnectionEpisodeRecord, unknown> {
		const self = this
		return Effect.gen(function* () {
			const existing = yield* durableObject('mcp-client.hub.readEpisode', () =>
				self.oauthStorage.get<McpConnectionEpisodeRecord>(
					mcpConnectionEpisodeStorageKey(serverId),
				),
			)
			return existing ?? createInitialMcpConnectionEpisode()
		})
	}

	private writeEpisode(
		serverId: string,
		episode: McpConnectionEpisodeRecord,
		event?: McpServerConnectionEvent,
	) {
		const self = this
		return Effect.gen(function* () {
			const entries: Record<string, unknown> = {
				[mcpConnectionEpisodeStorageKey(serverId)]: episode,
			}
			if (event) {
				const existing =
					(yield* durableObject('mcp-client.hub.readPendingEvents', () =>
						self.oauthStorage.get<Array<McpServerConnectionEvent>>(
							mcpConnectionEventsPendingStorageKey,
						),
					)) ?? []
				entries[mcpConnectionEventsPendingStorageKey] = [...existing, event]
			}
			yield* durableObject('mcp-client.hub.writeEpisode', () =>
				self.oauthStorage.put(entries),
			)
		})
	}

	private lightweightReconnectServer(serverId: string) {
		const self = this
		return Effect.gen(function* () {
			const before = yield* self.readTokenPresence(serverId)
			self.clearSessionBeforeConnect(serverId)
			const connected = yield* self.connectToServerSerialized(serverId)
			if (connected.state === 'connected') {
				yield* sdkCall('agents.mcp.discoverIfConnected', () =>
					self.manager.discoverIfConnected(serverId, {
						timeoutMs: mcpLightweightReconnectDiscoverTimeoutMs,
					}),
				)
			}
			return yield* self.finishConnectResult(serverId, before)
		})
	}

	private recoverUnavailableServer(serverId: string) {
		const self = this
		return Effect.gen(function* () {
			for (
				let attempt = 0;
				attempt < mcpLightweightReconnectAttempts;
				attempt++
			) {
				if (attempt > 0) {
					const backoffMs = mcpLightweightReconnectBackoffMs[attempt - 1] ?? 0
					if (backoffMs > 0) {
						yield* Effect.sleep(Duration.millis(backoffMs))
					}
				}
				const exit = yield* Effect.exit(
					self.lightweightReconnectServer(serverId),
				)
				if (
					Exit.isSuccess(exit) &&
					(exit.value.state === 'ready' ||
						exit.value.state === 'authenticating')
				) {
					return
				}
			}
		})
	}

	private observeServer(input: { serverId: string; serverName: string }) {
		const self = this
		return Effect.gen(function* () {
			const previous = yield* self.readEpisode(input.serverId)
			const currentState = self.connectionStateFor(input.serverId)
			const presence =
				self.tokenPresence.get(input.serverId) ??
				(yield* self.readTokenPresence(input.serverId))
			const lastError = self.lastDiscoverErrors.get(input.serverId) ?? null
			// After a successful grant, settle clears last_error and saves
			// tokens while the connection may still be authenticating.
			// Inferring from refresh-token presence would emit a false
			// disconnect for first-add / still-settling Authorize.
			const inferPreviouslyReady =
				currentState === 'authenticating' &&
				shouldQueueMcpTokenRecoveryDisconnected({
					wasReady: previous.wasReady,
					presence,
					hasTokenRecoveryLastError:
						isMcpOAuthTokenRecoveryLastError(lastError),
				})
			const first = observeMcpConnectionState({
				previous: inferPreviouslyReady
					? episodeAsPreviouslyReady(previous)
					: previous,
				currentState,
				retryCompleted: false,
				createEpisodeId: () => crypto.randomUUID(),
			})
			let decision = first
			if (first.shouldRetry) {
				yield* self.writeEpisode(input.serverId, first.next)
				yield* self.recoverUnavailableServer(input.serverId)
				decision = observeMcpConnectionState({
					previous: first.next,
					currentState: self.connectionStateFor(input.serverId),
					retryCompleted: true,
					createEpisodeId: () => crypto.randomUUID(),
				})
			}
			const observedAt = decision.event
				? new Date(yield* Clock.currentTimeMillis).toISOString()
				: ''
			yield* self.writeEpisode(
				input.serverId,
				decision.next,
				decision.event
					? {
							topic: decision.event.topic,
							eventId: crypto.randomUUID(),
							episodeId: decision.event.episodeId,
							serverId: input.serverId,
							serverName: input.serverName,
							state: self.connectionStateFor(input.serverId),
							previousState: decision.event.previousState,
							observedAt,
						}
					: undefined,
			)
		})
	}

	private connectToServerSerialized(serverId: string) {
		const self = this
		return Effect.gen(function* () {
			const previous = self.connectLocks.get(serverId)
			const current = yield* Deferred.make<void>()
			self.connectLocks.set(serverId, current)
			if (previous) {
				yield* Deferred.await(previous)
			}
			return yield* sdkCall('agents.mcp.connectToServer', () =>
				self.manager.connectToServer(serverId),
			).pipe(
				Effect.tap((result) =>
					Effect.sync(() => {
						if (result.state === 'failed' && result.error) {
							self.connectErrors.set(
								serverId,
								describeMcpOAuthClientRegistrationError(result.error),
							)
						} else {
							self.connectErrors.delete(serverId)
						}
					}),
				),
				Effect.ensuring(
					Effect.gen(function* () {
						yield* Deferred.succeed(current, undefined)
						if (self.connectLocks.get(serverId) === current) {
							self.connectLocks.delete(serverId)
						}
					}),
				),
			)
		})
	}

	private connectUsingStoredOAuthTokens(serverId: string) {
		const self = this
		return Effect.gen(function* () {
			const before = yield* self.readTokenPresence(serverId)
			self.clearSessionBeforeConnect(serverId)
			const connected = yield* self.connectToServerSerialized(serverId)
			if (connected.state === 'connected') {
				return (yield* self.runDiscoverIfConnected(serverId)).result
			}
			return yield* self.finishConnectResult(serverId, before)
		})
	}

	private finishConnectResult(
		serverId: string,
		beforeTokens?: McpOAuthTokenPresence,
	) {
		const self = this
		return Effect.gen(function* () {
			yield* self.stampTokenRecoveryIfAuthenticating(serverId, beforeTokens)
			return self.finalizeConnectResult(serverId)
		})
	}

	private readTokenPresence(
		serverId: string,
	): Effect.Effect<McpOAuthTokenPresence, unknown> {
		const self = this
		return Effect.gen(function* () {
			const authProvider =
				self.manager.mcpConnections[serverId]?.options.transport.authProvider
			const tokensFn = (
				authProvider as { tokens?: () => Promise<unknown> } | undefined
			)?.tokens
			let presence: McpOAuthTokenPresence = {
				hasAccessToken: false,
				hasRefreshToken: false,
			}
			if (typeof tokensFn === 'function') {
				const exit = yield* Effect.exit(
					sdkCall('mcp-client.oauth-provider.tokens', () =>
						tokensFn.call(authProvider),
					),
				)
				if (Exit.isSuccess(exit)) {
					presence = readMcpOAuthTokenPresence(exit.value)
				}
			}
			self.tokenPresence.set(serverId, presence)
			return presence
		})
	}

	private hydrateTokenRecoveryErrors() {
		const self = this
		return Effect.gen(function* () {
			const entries = yield* durableObject(
				'mcp-client.hub.listTokenRecoveryErrors',
				() =>
					self.oauthStorage.list({
						prefix: mcpOAuthTokenRecoveryStoragePrefix,
					}),
			)
			for (const [key, value] of entries) {
				const serverId = key.slice(mcpOAuthTokenRecoveryStoragePrefix.length)
				const lastError =
					typeof value === 'string'
						? parseStoredMcpServerLastError(value)
						: parseStoredMcpServerLastError(JSON.stringify(value))
				if (!serverId || !lastError) continue
				self.lastDiscoverErrors.set(serverId, lastError)
				const connection = self.manager.mcpConnections[serverId]
				if (connection && !connection.connectionError) {
					connection.connectionError = lastError.message
				}
			}
		})
	}

	private persistTokenRecoveryLastError(
		serverId: string,
		lastError: McpServerLastError | null,
	) {
		const self = this
		const key = mcpOAuthTokenRecoveryStorageKey(serverId)
		if (!lastError) {
			return durableObject('mcp-client.hub.deleteTokenRecoveryError', () =>
				self.ctx.storage.delete(key),
			)
		}
		return durableObject('mcp-client.hub.putTokenRecoveryError', () =>
			self.oauthStorage.put(key, lastError),
		)
	}

	private clearTokenRecoveryLastError(serverId: string) {
		const self = this
		return Effect.gen(function* () {
			const existing = self.lastDiscoverErrors.get(serverId) ?? null
			const connection = self.manager.mcpConnections[serverId]
			const liveMessage = connection?.connectionError ?? null
			const at = new Date(yield* Clock.currentTimeMillis).toISOString()
			const liveLooksLikeGrantIssue =
				liveMessage != null &&
				isMcpOAuthGrantIssueLastError({
					message: liveMessage,
					phase: 'token exchange',
					httpStatus: null,
					httpBodySnippet: null,
					mcpEndpoint: null,
					resource: null,
					authServer: null,
					attemptId: 'unknown',
					at,
				})
			if (
				connection &&
				(liveLooksLikeGrantIssue ||
					(existing &&
						isMcpOAuthGrantIssueLastError(existing) &&
						liveMessage === existing.message))
			) {
				connection.connectionError = null
			}
			self.lastDiscoverErrors.delete(serverId)
			yield* self.persistTokenRecoveryLastError(serverId, null)
		})
	}

	private ensureTokenRecoveryDisconnectedEpisode(serverId: string) {
		const self = this
		return Effect.gen(function* () {
			const row = self.manager
				.listServers()
				.find((server) => server.id === serverId)
			if (!row) return
			const previous = yield* self.readEpisode(serverId)
			const decision = observeMcpConnectionState({
				previous: episodeAsPreviouslyReady(previous),
				currentState: self.connectionStateFor(serverId),
				retryCompleted: true,
				createEpisodeId: () => crypto.randomUUID(),
			})
			const observedAt = decision.event
				? new Date(yield* Clock.currentTimeMillis).toISOString()
				: ''
			yield* self.writeEpisode(
				serverId,
				decision.next,
				decision.event
					? {
							topic: decision.event.topic,
							eventId: crypto.randomUUID(),
							episodeId: decision.event.episodeId,
							serverId,
							serverName: row.name,
							state: self.connectionStateFor(serverId),
							previousState: decision.event.previousState,
							observedAt,
						}
					: undefined,
			)
		})
	}

	private stampTokenRecoveryIfAuthenticating(
		serverId: string,
		beforeTokens?: McpOAuthTokenPresence,
	) {
		const self = this
		return Effect.gen(function* () {
			const result = self.buildConnectResult(serverId)
			if (result.state !== 'authenticating') {
				if (result.state === 'ready') {
					yield* self.stampMissingRefreshGrantIfReady(serverId)
				}
				yield* self.readTokenPresence(serverId)
				return
			}
			const after = yield* self.readTokenPresence(serverId)
			const before = beforeTokens ?? after
			const episode = yield* self.readEpisode(serverId)
			const existing = self.lastDiscoverErrors.get(serverId) ?? null
			if (existing && isMcpOAuthTokenRecoveryLastError(existing)) {
				// Keep last_error while still authenticating, even if a refresh
				// token remains after saveTokens merge. Clear only on ready.
				const connection = self.manager.mcpConnections[serverId]
				if (connection) connection.connectionError = existing.message
				if (
					shouldQueueMcpTokenRecoveryDisconnected({
						wasReady: episode.wasReady,
						presence: before,
						hasTokenRecoveryLastError: true,
					})
				) {
					yield* self.ensureTokenRecoveryDisconnectedEpisode(serverId)
				}
				return
			}
			const shouldStamp =
				episode.wasReady ||
				shouldQueueMcpTokenRecoveryDisconnected({
					wasReady: false,
					presence: before,
					hasTokenRecoveryLastError: false,
				})
			if (!shouldStamp) return
			const row = self.manager
				.listServers()
				.find((server) => server.id === serverId)
			const lastError = buildMcpOAuthTokenRecoveryLastError({
				authUrl: result.authUrl,
				mcpEndpoint: row?.server_url ?? null,
				hadRefreshToken: before.hasRefreshToken,
				stillHasRefreshToken: after.hasRefreshToken,
			})
			const connection = self.manager.mcpConnections[serverId]
			if (connection) connection.connectionError = lastError.message
			self.lastDiscoverErrors.set(serverId, lastError)
			yield* self.persistTokenRecoveryLastError(serverId, lastError)
			if (
				shouldQueueMcpTokenRecoveryDisconnected({
					wasReady: episode.wasReady,
					presence: before,
					hasTokenRecoveryLastError: true,
				})
			) {
				yield* self.ensureTokenRecoveryDisconnectedEpisode(serverId)
			}
			console.warn('mcp oauth token recovery parked authenticating', {
				attemptId: lastError.attemptId,
				serverId,
				hadRefreshToken: before.hasRefreshToken,
				stillHasRefreshToken: after.hasRefreshToken,
				mcpEndpoint: lastError.mcpEndpoint,
			})
		})
	}

	private stampMissingRefreshGrantIfReady(serverId: string) {
		const self = this
		return Effect.gen(function* () {
			const presence = yield* self.readTokenPresence(serverId)
			if (presence.hasRefreshToken) {
				yield* durableObject('mcp-client.hub.deleteRefreshGrantOmitted', () =>
					self.ctx.storage.delete(
						mcpOAuthRefreshGrantOmittedStorageKey(serverId),
					),
				)
				yield* self.clearTokenRecoveryLastError(serverId)
				return
			}
			// Only warn when saveTokens recorded that this grant omitted an
			// advertised refresh token. An empty tokens() after a concurrent
			// refresh wipe (or invalidate) must not look like "AS never sent one".
			const omittedGrant = yield* durableObject(
				'mcp-client.hub.getRefreshGrantOmitted',
				() =>
					self.oauthStorage.get(
						mcpOAuthRefreshGrantOmittedStorageKey(serverId),
					),
			)
			if (!omittedGrant) {
				yield* self.clearTokenRecoveryLastError(serverId)
				return
			}
			if (!(yield* self.discoveryAdvertisesRefresh(serverId))) {
				yield* durableObject('mcp-client.hub.deleteRefreshGrantOmitted', () =>
					self.ctx.storage.delete(
						mcpOAuthRefreshGrantOmittedStorageKey(serverId),
					),
				)
				yield* self.clearTokenRecoveryLastError(serverId)
				return
			}
			const existing = self.lastDiscoverErrors.get(serverId) ?? null
			if (isMcpOAuthMissingRefreshGrantLastError(existing)) return
			const row = self.manager
				.listServers()
				.find((server) => server.id === serverId)
			const lastError = buildMcpOAuthMissingRefreshGrantLastError({
				authUrl: row?.auth_url ?? null,
				mcpEndpoint: row?.server_url ?? null,
			})
			const connection = self.manager.mcpConnections[serverId]
			if (connection) connection.connectionError = lastError.message
			self.lastDiscoverErrors.set(serverId, lastError)
			yield* self.persistTokenRecoveryLastError(serverId, lastError)
			console.warn('mcp oauth grant omitted advertised refresh token', {
				attemptId: lastError.attemptId,
				serverId,
				mcpEndpoint: lastError.mcpEndpoint,
			})
		})
	}

	private discoveryAdvertisesRefresh(serverId: string) {
		const self = this
		return Effect.gen(function* () {
			const authProvider =
				self.manager.mcpConnections[serverId]?.options.transport.authProvider
			const discoveryFn = (
				authProvider as { discoveryState?: () => Promise<unknown> } | undefined
			)?.discoveryState
			if (typeof discoveryFn === 'function') {
				const exit = yield* Effect.exit(
					sdkCall('mcp-client.oauth-provider.discoveryState', () =>
						discoveryFn.call(authProvider),
					),
				)
				if (
					Exit.isSuccess(exit) &&
					mcpOAuthDiscoveryAdvertisesRefresh(exit.value)
				) {
					return true
				}
			}
			const prefix = `/${mcpClientName}/${serverId}/`
			const entries = yield* durableObject(
				'mcp-client.hub.listDiscoveryForRefresh',
				() => self.oauthStorage.list({ prefix }),
			)
			for (const value of entries.values()) {
				if (mcpOAuthDiscoveryAdvertisesRefresh(value)) return true
			}
			return false
		})
	}

	private readRegisteredServerIds() {
		return this.ctx.storage.sql
			.exec<{ id: string }>(`SELECT id FROM cf_agents_mcp_servers`)
			.toArray()
			.map((row) => row.id)
	}

	private readStagedServer(serverId: string) {
		const self = this
		return durableObject('mcp-client.hub.readStagedServer', () =>
			self.oauthStorage.get<McpHubStagedServer>(
				mcpTransferStagingStorageKey(serverId),
			),
		)
	}

	/** Org resource transfer planning: registered and staged server ids. */
	listServerIdsForTransfer(): Promise<Array<string>> {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				const staged = yield* durableObject(
					'mcp-client.hub.listStagedServers',
					() =>
						self.oauthStorage.list({
							prefix: mcpTransferStagingStoragePrefix,
						}),
				)
				return [
					...self.readRegisteredServerIds(),
					...[...staged.keys()].map((key) =>
						key.slice(mcpTransferStagingStoragePrefix.length),
					),
				]
			}),
		)
	}

	/** Org resource transfer: this server's SDK row and every per-server key. */
	exportServerForTransfer(input: {
		serverId: string
	}): Promise<McpHubServerTransfer | null> {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				const [row] = self.ctx.storage.sql
					.exec<McpHubServerTransfer['row']>(
						`SELECT id, name, server_url, client_id, auth_url, callback_url, server_options
						 FROM cf_agents_mcp_servers WHERE id = ?`,
						input.serverId,
					)
					.toArray()
				if (!row) return null
				const entries = yield* durableObject(
					'mcp-client.hub.listTransferOAuthEntries',
					() =>
						self.oauthStorage.list({
							prefix: mcpServerOAuthStoragePrefix(input.serverId),
						}),
				)
				const sidecars = yield* durableObject(
					'mcp-client.hub.getTransferSidecars',
					() =>
						self.oauthStorage.get(mcpServerSidecarStorageKeys(input.serverId)),
				)
				const split = splitPersistedStaticHeaders(row.server_options)
				if (split.headers) {
					sidecars.set(
						mcpStaticTransportHeadersStorageKey(input.serverId),
						split.headers,
					)
				}
				return {
					row: { ...row, server_options: split.serverOptions },
					entries: [...entries, ...sidecars],
				}
			}),
		)
	}

	/**
	 * Org resource transfer: stage a server exported from another owner's hub,
	 * with its tokens, in one storage write. It is not registered, so neither
	 * this call nor a later restore dials it; that waits for
	 * {@link connectTransferredServer} after the transfer commits. Refuses a
	 * server id this hub already has.
	 */
	importServerForTransfer(
		input: McpHubServerTransfer,
	): Promise<McpHubServerImportResult> {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				const serverId = input.row.id
				if (
					self.readRegisteredServerIds().includes(serverId) ||
					(yield* self.readStagedServer(serverId))
				) {
					return { ok: false, reason: 'already_registered' } as const
				}
				if (hasForeignTransferStorageKey(input)) {
					return { ok: false, reason: 'foreign_storage_key' } as const
				}
				const staged: McpHubStagedServer = {
					row: { ...input.row },
					keys: input.entries.map(([key]) => key),
				}
				yield* durableObject('mcp-client.hub.putStagedServer', () =>
					self.oauthStorage.put({
						...Object.fromEntries(input.entries),
						[mcpTransferStagingStorageKey(serverId)]: staged,
					}),
				)
				return { ok: true } as const
			}),
		)
	}

	/** Org resource transfer rollback: drop a staged server and its keys. */
	discardTransferredServer(input: { serverId: string }): Promise<void> {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				const staged = yield* self.readStagedServer(input.serverId)
				if (!staged) return
				yield* durableObject('mcp-client.hub.deleteStagedServer', () =>
					self.ctx.storage.delete([
						mcpTransferStagingStorageKey(input.serverId),
						...staged.keys,
					]),
				)
			}),
		)
	}

	/** Org resource transfer, after commit: register and dial a staged server. */
	connectTransferredServer(input: {
		serverId: string
	}): Promise<McpHubConnectResult> {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				yield* self.ensureRestored()
				const serverId = input.serverId
				const staged = yield* self.readStagedServer(serverId)
				if (!staged) {
					return yield* Effect.fail(
						new Error(`MCP server "${serverId}" is not staged.`),
					)
				}
				const sealed = yield* self.readSealedPreRegisteredOAuthClient(serverId)
				if (sealed) self.preRegisteredClientIds.set(serverId, sealed.clientId)
				yield* self.loadStaticTransportHeaders(serverId)
				yield* self.hydrateTokenRecoveryErrors()
				self.operationallyRestored = true
				const persisted = parsePersistedMcpServerOptions(
					staged.row.server_options,
				)
				const options = reconnectMcpServerOptions(
					persisted ? sanitizePersistedMcpServerOptions(persisted) : undefined,
				)
				const persistedType = options.transport.type
				const transportType: 'sse' | 'streamable-http' | 'auto' =
					persistedType === 'sse' || persistedType === 'streamable-http'
						? persistedType
						: 'auto'
				const authProvider = self.createAuthProvider(staged.row.callback_url)
				authProvider.serverId = serverId
				if (staged.row.client_id) authProvider.clientId = staged.row.client_id
				yield* sdkCall('agents.mcp.registerServer', () =>
					self.manager.registerServer(serverId, {
						url: staged.row.server_url,
						name: staged.row.name,
						callbackUrl: staged.row.callback_url,
						...(staged.row.client_id ? { clientId: staged.row.client_id } : {}),
						...(staged.row.auth_url ? { authUrl: staged.row.auth_url } : {}),
						client: options.client,
						transport: withStaticTransportHeaders(
							withMcpOAuthTransportFetch({
								...options.transport,
								type: transportType,
								authProvider,
							}),
						),
					}),
				)
				yield* durableObject('mcp-client.hub.deleteTransferStaging', () =>
					self.ctx.storage.delete(mcpTransferStagingStorageKey(serverId)),
				)
				const connection = self.manager.mcpConnections[serverId]
				if (staged.row.auth_url && connection) {
					// Same as the SDK restore path: a pending authorization waits for its
					// callback instead of dialing the server.
					connection.connectionState = 'authenticating'
				} else {
					yield* self.connectUsingStoredOAuthTokens(serverId)
				}
				yield* self.observeServer({ serverId, serverName: staged.row.name })
				return self.finalizeConnectResult(serverId)
			}),
		)
	}

	/**
	 * Org resource transfer, after commit: drop a moved server and all its
	 * keys from the source hub. An isolate that has not restored yet deletes
	 * the row directly, because restoring would dial the server first and
	 * could rotate the tokens the target hub now holds.
	 */
	removeServerForTransfer(input: { serverId: string }): Promise<void> {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				if (self.restored) {
					yield* durableObject('mcp-client.hub.removeServerForTransfer', () =>
						self.removeServer(input),
					)
				} else {
					self.ctx.storage.sql.exec(
						`DELETE FROM cf_agents_mcp_servers WHERE id = ?`,
						input.serverId,
					)
				}
				const oauthEntries = yield* durableObject(
					'mcp-client.hub.listOAuthEntriesForTransferRemoval',
					() =>
						self.ctx.storage.list({
							prefix: mcpServerOAuthStoragePrefix(input.serverId),
						}),
				)
				yield* durableObject('mcp-client.hub.deleteTransferKeys', () =>
					self.ctx.storage.delete([
						...oauthEntries.keys(),
						...mcpServerSidecarStorageKeys(input.serverId),
					]),
				)
			}),
		)
	}

	/** Close all connections and wipe stored servers, tokens, and OAuth state. */
	purgeForAccountDeletion(): Promise<void> {
		const self = this
		return runEdge(
			Effect.gen(function* () {
				yield* Effect.asVoid(
					Effect.exit(
						sdkCall('agents.mcp.closeAllConnections', () =>
							self.manager.closeAllConnections(),
						),
					),
				)
				self.restored = null
				self.operationallyRestored = false
				self.preRegisteredClients.clear()
				self.preRegisteredClientIds.clear()
				self.staticTransportHeaders.clear()
				yield* durableObject('mcp-client.hub.deleteAll', () =>
					self.ctx.storage.deleteAll(),
				)
			}),
		)
	}
}

export const McpClientHub = Sentry.instrumentDurableObjectWithSentry(
	(env: Env) => buildSentryOptions(env),
	McpClientHubBase,
)

export type McpClientHub = InstanceType<typeof McpClientHub>
