import {
	meterNamedWrites,
	withWriteAttribution,
} from '#worker/usage/write-scope.ts'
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
import { UnauthorizedError } from '@modelcontextprotocol/client'
import { UnauthorizedError as LegacyUnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import {
	decryptMcpServerOAuthClientSecret,
	mcpServerOAuthClientSecretContext,
	openPlatformSecret,
	sealPlatformSecret,
} from '#worker/secrets/crypto.ts'
import { buildSentryOptions } from '#worker/sentry-options.ts'
import {
	createMcpClientOAuthProvider,
	mcpClientName,
	McpOAuthReauthorizationRequiredError,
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
	shouldRetryLegacyHandshakeAfterProbe,
} from './legacy-handshake.ts'
import {
	buildIncompleteDiscoverLastError,
	isFormattedMcpOAuthSettleMessage,
	isIncompleteDiscoverState,
	parseStoredMcpServerLastError,
	readAttemptIdFromSettleMessage,
	readOAuthDiscoveryUrls,
	sanitizeMcpErrorSnippet,
	sanitizePublicUrl,
} from './oauth-settle-error.ts'
import {
	buildMcpOAuthMissingRefreshGrantLastError,
	blockedMcpToolSignIn,
	isMcpOAuthReadyWarning,
	isMcpOAuthBlockedSignIn,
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
	type McpVersionNegotiationMode,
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
	assertMcpTransferPermissions,
	hasForeignTransferStorageKey,
	mcpTransferPermissions,
	type McpHubServerImportResult,
	type McpHubServerTransfer,
	type McpHubStagedServer,
	mcpServerOAuthStoragePrefix,
	mcpServerSidecarStorageKeys,
	mcpServerTransferStates,
	mcpTransferStagingStorageKey,
	mcpTransferStagingStoragePrefix,
} from './hub-transfer.ts'
import { TasksClientExtension } from '@modelcontextprotocol/client/ext/tasks'
import { EventsClientExtension } from '@modelcontextprotocol/client/ext/events'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { mcpEventWebhookPath } from './event-webhook-path.ts'
import type { McpCallEnvelope } from './call-envelope.ts'
import {
	McpHubFeatures,
	type McpFeatureConnection,
	type McpHubFeatureHost,
	type McpRemoteEvents,
} from './hub-features.ts'
import {
	McpToolsOnlyConnectionError,
	type McpHubCaller,
	type McpHubOperation,
	type McpHubOperationResult,
} from './hub-operations.ts'
import { createMcpHubPackageDelivery } from './package-watch-delivery.ts'
import type { McpRemoteTasks } from './remote-call.ts'
import {
	mcpSnapshotResourceLimit,
	type McpHubAddServer,
	type McpHubConnectResult,
	type McpHubOAuthClientChange,
	type McpClientHubReadSnapshot,
	type McpHubServerSnapshot,
	type McpHubSnapshot,
	type McpServerConnectionState,
	type McpServerLastError,
	type McpServerOAuthCallbackOutcome,
	type McpServerPendingAuthorization,
	type McpServerToolDescriptor,
} from './types.ts'
import {
	parsePersistedMcpServerOptions,
	sanitizePersistedMcpServerOptions,
	sanitizeStoredMcpSessions,
} from './restore.ts'
import { listMcpOAuthServerRowsWithoutAttempts } from './oauth-attempt-storage.ts'
import { McpOAuthStateSweeper } from './oauth-state-sweep.ts'
import {
	mcpOAuthAttemptStorageKey,
	mcpOAuthAttemptVerifiedStorageKey,
	readMcpOAuthAttemptIdentity,
	writeMcpOAuthAttemptIdentity,
	type McpOAuthAttemptActor,
} from './oauth-attempt.ts'
import {
	mcpOAuthScopeLimitKey,
	mcpOAuthScopeLimitPrefix,
	mcpOAuthScopeSummary,
	mcpOAuthScopesSchema,
	readMcpOAuthScopeLimit,
} from './oauth-scopes.ts'
import {
	mcpAllowedToolsSchema,
	mcpToolLimitKey,
	mcpToolLimitPrefix,
	restoredMcpToolLimit,
} from './tool-limit.ts'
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
import { reportHandledError } from '#worker/outbound/typed-failure.ts'

const mcpClientVersion = '1.0.0'
const connectionSettleTimeoutMs = 8_000
const discoverTimeoutMs = 15_000
const unregisteredServerRefreshMessage =
	'Kody has this MCP server saved, but its connection is missing. Remove the server and add it again.'
const oauthRecoveryMessage =
	'Authorization needed. Reconnect the MCP server and approve access once more.'

function matchesApprovalLimits(
	authUrl: string,
	requested: ReadonlyArray<string> | null | undefined,
	allowedToolCount: number | undefined,
) {
	if (
		allowedToolCount === 0 ||
		requested === undefined ||
		!URL.canParse(authUrl)
	)
		return false
	if (requested === null) return true
	const scopes = new URL(authUrl).searchParams.getAll('scope')
	return scopes.length === 1 && scopes[0] === requested.join(' ')
}

function clientIdFromStoredAuthUrl(authUrl: string | null) {
	if (!authUrl) return null
	try {
		return new URL(authUrl).searchParams.get('client_id')
	} catch {
		return null
	}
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

function isRecoverableMcpOAuthStateError(error: string | null) {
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
	private readonly stateSweeper: McpOAuthStateSweeper
	private readonly staticTransportHeaders = new Map<
		string,
		Record<string, string>
	>()
	private readonly manager: MCPClientManager
	private readonly lifecycle: Lifecycle<Env>
	private readonly features: McpHubFeatures
	private restored: Promise<void> | null = null
	private operationallyRestored = false
	private readonly lastDiscoverErrors = new Map<string, McpServerLastError>()
	private readonly tokenPresence = new Map<string, McpOAuthTokenPresence>()
	private readonly savedRequests = new Map<
		string,
		McpHubServerSnapshot['oauthScopes']
	>()
	private readonly connectLocks = new Map<string, Promise<void>>()
	/** Why the last connect attempt failed; the SDK returns it but keeps none. */
	private readonly connectErrors = new Map<string, string>()
	private readonly preRegisteredClients = new Map<
		string,
		Promise<McpPreRegisteredOAuthClientInformation | null>
	>()
	/** Public ids of stored pre-registered clients, for snapshots. */
	private readonly preRegisteredClientIds = new Map<string, string>()
	// A reconnect replaces the SDK connection but keeps this registration.
	// Calls cannot survive eviction, so the identity only needs to live in this hub.
	private readonly registrations = new Map<string, symbol>()
	private readonly toolLimits = new Map<string, ReadonlySet<string>>()
	private readonly serverOperationLocks = new Map<string, Promise<void>>()

	constructor(original: DurableObjectState, env: Env) {
		super(original, env)
		const state = meterNamedWrites(this.ctx, env, 'McpClientHub')
		this.ctx = state
		this.oauthStorage = createSealedMcpOAuthStorage({
			storage: state.storage,
			env,
			resolveOwnerId: () => state.id.name ?? '',
		})
		this.stateSweeper = new McpOAuthStateSweeper(this.oauthStorage)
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
		this.features = new McpHubFeatures({
			storage: this.ctx.storage,
			env: this.env,
			manager: this.manager as unknown as McpHubFeatureHost['manager'],
			run: (serverId, gate, fn) =>
				this.runOnReadyConnection({ serverId, ...gate }, fn),
			toolLimit: (serverId) => this.toolLimits.get(serverId),
			servers: () =>
				this.restored
					? this.manager
							.listServers()
							.map((server) => ({ id: server.id, name: server.name }))
					: [],
			isReady: (serverId) => this.connectionStateFor(serverId) === 'ready',
			rearmAlarm: () => this.lifecycle.rearmAlarm?.(),
			onCatalogChanged: () => this.saveReadSnapshot(),
			delivery: createMcpHubPackageDelivery({
				env: this.env,
				ownerId: () => this.ctx.id.name ?? '',
			}),
			webhook: {
				url: (serverId) => {
					const ownerId = this.ctx.id.name
					if (!ownerId) return null
					try {
						return `${getAppBaseUrl({ env: this.env })}${mcpEventWebhookPath({ ownerId, serverId })}`
					} catch {
						return null
					}
				},
				seal: (serverId, secret) =>
					sealPlatformSecret(
						this.env,
						'mcp-client-event-webhook',
						`mcp-hub:${this.ctx.id.name ?? ''}|server:${serverId}`,
						secret,
					),
				open: (serverId, sealed) =>
					openPlatformSecret(
						this.env,
						'mcp-client-event-webhook',
						`mcp-hub:${this.ctx.id.name ?? ''}|server:${serverId}`,
						sealed,
					),
			},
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
				const isNew = !this.manager.mcpConnections[id]
				const transport = options.transport
				const headers = this.staticTransportHeaders.get(id)
				const connection = boundCreateConnection(
					id,
					url,
					transport
						? {
								...options,
								transport: withMcpOAuthTransportFetch(
									withStaticTransportHeaders(
										headers ? { ...transport, headers } : transport,
									),
								),
							}
						: options,
				)
				if (isNew) this.attachClientExtensions(id, connection)
				return connection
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
		// Handlers advertise form and URL elicitation in both handshakes. A
		// 2026-07-28 server never calls them: its requests come back inside
		// the call result. A 2025-era server calls them while a call is open.
		this.manager.configureElicitationHandlers?.({
			form: (request, serverId) =>
				this.features.handleLegacyElicitation(
					request.params,
					serverId,
				) as never,
			url: (request, serverId) =>
				this.features.handleLegacyElicitation(
					request.params,
					serverId,
				) as never,
		})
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

	private withOAuthActor<T>(
		actor: McpOAuthAttemptActor | null | undefined,
		run: () => Promise<T>,
	): Promise<T> {
		const normalized =
			actor?.ownerOrgId?.trim() && actor.personId?.trim()
				? {
						ownerOrgId: actor.ownerOrgId.trim(),
						personId: actor.personId.trim(),
					}
				: null
		return McpClientHubBase.oauthActorStorage.run(normalized, () =>
			withWriteAttribution({ actorUserId: normalized?.personId }, run),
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
	private async resolveLiveOAuthServerIdentity(serverId: string) {
		const row = this.manager
			.listServers()
			.find((server) => server.id === serverId)
		if (!row) return null
		let preRegisteredClientId =
			this.preRegisteredClientIds.get(serverId) ?? null
		if (!preRegisteredClientId) {
			const sealed = await this.readSealedPreRegisteredOAuthClient(serverId)
			if (sealed) {
				preRegisteredClientId = sealed.clientId
				this.preRegisteredClientIds.set(serverId, sealed.clientId)
			}
		}
		const authUrlClientId = clientIdFromStoredAuthUrl(row.auth_url)
		const actor = this.currentOAuthActor()
		return {
			serverId: row.id,
			serverUrl: row.server_url,
			clientId: preRegisteredClientId ?? row.client_id ?? authUrlClientId,
			ownerOrgId: actor?.ownerOrgId ?? null,
			personId: actor?.personId ?? null,
			name: row.name,
		}
	}

	/**
	 * Consent Continue rebinds the pending attempt to the person who approved
	 * leaving Kody for the provider, so a different org admin can finish the
	 * flow without failing the person-id fence.
	 */
	async bindOAuthAttemptActor(input: {
		serverId: string
		actor: McpOAuthAttemptActor
	}): Promise<{ ok: boolean }> {
		await this.ensureRestored()
		return this.withOAuthActor(input.actor, async () => {
			const pending = await readMcpOAuthAttemptIdentity(
				this.ctx.storage,
				input.serverId,
			)
			const actor = this.currentOAuthActor()
			if (!pending || !actor) return { ok: false }
			if (pending.ownerOrgId !== actor.ownerOrgId) {
				return { ok: false }
			}
			await writeMcpOAuthAttemptIdentity(this.ctx.storage, {
				...pending,
				personId: actor.personId,
			})
			return { ok: true }
		})
	}

	private async readSealedPreRegisteredOAuthClient(serverId: string) {
		return parseSealedMcpPreRegisteredOAuthClient(
			await this.oauthStorage.get(
				mcpPreRegisteredOAuthClientStorageKey(serverId),
			),
		)
	}

	private resolvePreRegisteredOAuthClient(serverId: string) {
		const cached = this.preRegisteredClients.get(serverId)
		if (cached) return cached
		const pending = (async () => {
			const sealed = await this.readSealedPreRegisteredOAuthClient(serverId)
			if (!sealed) return null
			return {
				client_id: sealed.clientId,
				client_secret: await decryptMcpServerOAuthClientSecret(
					this.env,
					sealed.sealedClientSecret,
					mcpServerOAuthClientSecretContext(serverId),
				),
			}
		})().catch((error: unknown) => {
			this.preRegisteredClients.delete(serverId)
			throw error
		})
		this.preRegisteredClients.set(serverId, pending)
		return pending
	}

	private async ensureRestored() {
		this.restored ??= this.restoreSanitizedConnections()
		await this.restored
		await this.stateSweeper.runSlice(() => this.readRegisteredServerIds())
	}

	/**
	 * RPC methods bypass `fetch`, so start the lifecycle explicitly. Stale
	 * sessions are dropped first because start restores connections.
	 */
	private async restoreSanitizedConnections() {
		await this.hydrateStaticTransportHeaders()
		sanitizeStoredMcpSessions(this.ctx.storage, {
			keepLegacyHandshakeIds: await this.readLegacyHandshakeServerIds(),
		})
		// Hydrate before start so restore-time token refresh sees pre-registered
		// client ids when fencing an in-flight or refreshed grant.
		await this.hydratePreRegisteredClientIds()
		const limits = await this.ctx.storage.list({ prefix: mcpToolLimitPrefix })
		for (const [key, value] of limits) {
			this.toolLimits.set(
				key.slice(mcpToolLimitPrefix.length),
				restoredMcpToolLimit(value),
			)
		}
		await this.lifecycle.start()
		// Restoring the SDK can precede an operational token read. Read only the
		// saved requests here. A website snapshot must never refresh a token or
		// present an old grant as the current one.
		const requests = await this.ctx.storage.list({
			prefix: mcpOAuthScopeLimitPrefix,
		})
		for (const { id } of this.manager.listServers()) {
			const saved = requests.get(mcpOAuthScopeLimitKey(id))
			if (saved === undefined) this.savedRequests.set(id, null)
			else {
				const scopes = mcpOAuthScopesSchema.safeParse(saved)
				if (scopes.success)
					this.savedRequests.set(id, mcpOAuthScopeSummary(scopes.data, null))
			}
		}
		await this.hydrateTokenRecoveryErrors()
		this.operationallyRestored = true
	}

	private async hydrateStaticTransportHeaders() {
		const entries = await this.ctx.storage.list({
			prefix: mcpStaticTransportHeadersStoragePrefix,
		})
		for (const key of entries.keys()) {
			await this.loadStaticTransportHeaders(
				key.slice(mcpStaticTransportHeadersStoragePrefix.length),
			)
		}
	}

	private async loadStaticTransportHeaders(serverId: string) {
		try {
			const headers = await this.oauthStorage.get(
				mcpStaticTransportHeadersStorageKey(serverId),
			)
			if (isStringRecord(headers)) {
				this.staticTransportHeaders.set(serverId, headers)
				return
			}
		} catch (error) {
			reportHandledError('load-static-transport-headers-read', error)
			// Fail closed: the server connects without its stored headers and
			// reports the upstream 401 instead of the hub failing to start.
		}
		this.staticTransportHeaders.delete(serverId)
	}

	private async storeStaticTransportHeaders(
		serverId: string,
		headers: Record<string, string> | undefined,
	) {
		const key = mcpStaticTransportHeadersStorageKey(serverId)
		if (!headers || Object.keys(headers).length === 0) {
			this.staticTransportHeaders.delete(serverId)
			await this.ctx.storage.delete(key)
			return
		}
		await this.oauthStorage.put(key, headers)
		this.staticTransportHeaders.set(serverId, headers)
	}

	private async hydratePreRegisteredClientIds() {
		const entries = await this.oauthStorage.list({
			prefix: mcpPreRegisteredOAuthClientStoragePrefix,
		})
		for (const [key, value] of entries) {
			const sealed = parseSealedMcpPreRegisteredOAuthClient(value)
			if (!sealed) continue
			this.preRegisteredClientIds.set(
				key.slice(mcpPreRegisteredOAuthClientStoragePrefix.length),
				sealed.clientId,
			)
		}
	}

	private async readLegacyHandshakeServerIds() {
		const entries = await this.oauthStorage.list({
			prefix: mcpLegacyHandshakeStoragePrefix,
		})
		return new Set(
			[...entries.keys()].map((key) =>
				key.slice(mcpLegacyHandshakeStoragePrefix.length),
			),
		)
	}

	private async rememberLegacyHandshakeFallback(serverId: string) {
		await this.oauthStorage.put(
			mcpLegacyHandshakeStorageKey(serverId),
			mcpLegacyHandshakeFallback,
		)
	}

	private async rememberLegacyHandshakeIfActive(serverId: string) {
		if (
			readMcpVersionNegotiationMode(
				this.manager.mcpConnections[serverId]?.options.client,
			) !== 'legacy'
		) {
			return
		}
		await this.rememberLegacyHandshakeFallback(serverId)
	}

	private async forgetLegacyHandshakeFallback(serverId: string) {
		await this.ctx.storage.delete(mcpLegacyHandshakeStorageKey(serverId))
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
		const limit = this.toolLimits.get(row.id)
		const tools: McpHubServerSnapshot['tools'] =
			connection && state === 'ready'
				? (limit
						? connection.tools.filter((tool) => limit.has(tool.name))
						: connection.tools
					).map((tool) => ({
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
		// A tool-limited connection stays tools-only.
		const lists = connection && state === 'ready' && !limit ? connection : null
		const text = (value: unknown) =>
			typeof value === 'string' && value ? value : undefined
		const described = (item: {
			title?: unknown
			description?: unknown
			mimeType?: unknown
		}) => ({
			...(text(item.title) ? { title: text(item.title) } : {}),
			...(text(item.description)
				? { description: text(item.description) }
				: {}),
			...(text(item.mimeType) ? { mimeType: text(item.mimeType) } : {}),
		})
		const allResources = lists?.resources ?? []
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
			prompts: (lists?.prompts ?? []).map((prompt) => ({
				name: prompt.name,
				...described(prompt),
				...(prompt.arguments ? { arguments: prompt.arguments } : {}),
			})),
			resources: allResources
				.slice(0, mcpSnapshotResourceLimit)
				.map((resource) => ({
					uri: resource.uri,
					name: resource.name,
					...described(resource),
				})),
			resourcesTruncated: allResources.length > mcpSnapshotResourceLimit,
			resourceTemplates: (lists?.resourceTemplates ?? []).map((template) => ({
				uriTemplate: template.uriTemplate,
				name: template.name,
				...described(template),
			})),
			listChangedAt: this.features.listChangedAt(row.id),
			oauthClientId: this.preRegisteredClientIds.get(row.id) ?? null,
			oauthScopes: this.tokenPresence.has(row.id)
				? this.tokenPresence.get(row.id)?.oauthScopes
				: this.savedRequests.get(row.id),
			allowedTools: limit ? [...limit] : null,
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
	async addServer(input: McpHubAddServer): Promise<McpHubConnectResult> {
		return this.registerServer(input, null)
	}
	/** Use a dedicated RPC so older workers cannot silently drop a scope limit. */
	async addScopedServer(
		input: McpHubAddServer & { oauthScopes: Array<string> },
	): Promise<McpHubConnectResult> {
		return this.registerServer(
			input,
			mcpOAuthScopesSchema.parse(input.oauthScopes),
		)
	}

	/** Never send tool limits to a worker that can silently ignore them. */
	async addToolLimitedServer(
		input: McpHubAddServer & {
			allowedTools: Array<string>
			oauthScopes?: Array<string>
		},
	): Promise<McpHubConnectResult> {
		return this.registerServer(
			input,
			input.oauthScopes === undefined
				? null
				: mcpOAuthScopesSchema.parse(input.oauthScopes),
			mcpAllowedToolsSchema.parse(input.allowedTools),
		)
	}

	private async registerServer(
		input: McpHubAddServer,
		limit: Array<string> | null,
		allowedTools?: Array<string>,
	): Promise<McpHubConnectResult> {
		if (limit && input.headers)
			throw new Error('Choose either OAuth permissions or a static credential.')
		await this.ensureRestored()
		return this.withOAuthActor(input.actor, () =>
			this.serializeServerOperation(input.serverId, async () => {
				// Never replace an existing grant or its policy in place.
				const scopeKey = mcpOAuthScopeLimitKey(input.serverId)
				if (
					((limit || allowedTools) &&
						this.manager.listServers().some((s) => s.id === input.serverId)) ||
					this.toolLimits.has(input.serverId) ||
					(await this.ctx.storage.get(scopeKey)) !== undefined ||
					(await this.ctx.storage.get(
						mcpTransferStagingStorageKey(input.serverId),
					)) !== undefined
				)
					throw new Error(
						'Use a new server to change OAuth permissions or allowed tools.',
					)
				await this.forgetLegacyHandshakeFallback(input.serverId)
				// A replacement endpoint cannot inherit the old provider’s warning.
				this.lastDiscoverErrors.delete(input.serverId)
				this.tokenPresence.delete(input.serverId)
				this.savedRequests.delete(input.serverId)
				await this.persistTokenRecoveryLastError(input.serverId, null)
				const existing = this.manager.mcpConnections[input.serverId]
				if (existing) {
					await this.manager.removeServer(input.serverId)
				}
				// `registerServer` does not create an OAuth provider on its own (the SDK
				// Agent class builds one in `addMcpServer`), so build the same
				// DO-storage-backed provider here or OAuth servers can never surface an
				// authorization URL. The clientName must match the one passed to
				// `restoreConnectionsFromStorage` so storage keys line up after restarts.
				const authProvider = this.createAuthProvider(input.callbackUrl)
				authProvider.serverId = input.serverId
				await this.storeStaticTransportHeaders(input.serverId, input.headers)
				const policies = {
					...(limit ? { [scopeKey]: limit } : {}),
					...(allowedTools
						? { [mcpToolLimitKey(input.serverId)]: allowedTools }
						: {}),
				}
				try {
					if (limit || allowedTools) await this.ctx.storage.put(policies)
					// Record the immutable request even if the first token read fails.
					// Null means SDK defaults. An unknown request has no entry.
					this.savedRequests.set(
						input.serverId,
						limit ? mcpOAuthScopeSummary(limit, null) : null,
					)
					if (allowedTools)
						this.toolLimits.set(input.serverId, new Set(allowedTools))
					this.registrations.set(input.serverId, Symbol())
					await this.features.resetRegistration(input.serverId)
					await this.manager.registerServer(input.serverId, {
						url: input.url,
						name: input.name,
						callbackUrl: input.callbackUrl,
						client: outboundMcpClientOptions(),
						transport: withMcpOAuthTransportFetch({
							type: 'auto' as const,
							authProvider,
						}),
					})
				} catch (error) {
					// The SDK can fail either side of its durable write. A surviving
					// server must keep its restrictions, even on a lost response.
					if (
						(limit || allowedTools) &&
						!this.manager.listServers().some((s) => s.id === input.serverId)
					) {
						if (this.manager.mcpConnections[input.serverId])
							await this.manager.removeServer(input.serverId)
						await this.ctx.storage.delete([
							...Object.keys(policies),
							mcpStaticTransportHeadersStorageKey(input.serverId),
						])
						this.staticTransportHeaders.delete(input.serverId)
						this.toolLimits.delete(input.serverId)
						this.savedRequests.delete(input.serverId)
						this.registrations.delete(input.serverId)
					}
					throw error
				}
				this.clearSessionBeforeConnect(input.serverId)
				const connected = await this.connectToServerWithHandshakeFallback(
					input.serverId,
				)
				if (connected.state === 'connected') {
					await this.runDiscoverIfConnected(input.serverId)
				}
				await this.observeServer({
					serverId: input.serverId,
					serverName: input.name,
				})
				return this.finalizeConnectResult(input.serverId)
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
	async reconnectServer(input: {
		serverId: string
		callbackUrl: string
		actor?: McpOAuthAttemptActor | null
	}): Promise<McpHubConnectResult> {
		await this.ensureRestored()
		return this.withOAuthActor(input.actor, () =>
			this.serializeServerOperation(input.serverId, async () => {
				await this.manager.waitForConnections({
					timeout: connectionSettleTimeoutMs,
				})
				await this.forgetLegacyHandshakeFallback(input.serverId)
				await this.restartServerAuthorization(input)
				const row = this.manager
					.listServers()
					.find((server) => server.id === input.serverId)
				if (row) {
					await this.observeServer({
						serverId: row.id,
						serverName: row.name,
					})
				}
				return this.finalizeConnectResult(input.serverId)
			}),
		)
	}

	/** Re-discover tools for a connected server. */
	async refreshServer(input: {
		serverId: string
	}): Promise<McpHubConnectResult> {
		await this.ensureRestored()
		return this.serializeServerOperation(input.serverId, async () => {
			await this.manager.waitForConnections({
				timeout: connectionSettleTimeoutMs,
			})
			const row = this.manager
				.listServers()
				.find((server) => server.id === input.serverId)
			if (!row) {
				return {
					...this.buildConnectResult(input.serverId),
					state: 'disconnected',
					error: unregisteredServerRefreshMessage,
				}
			}
			const before = await this.readTokenPresence(input.serverId)
			await this.runDiscoverIfConnected(input.serverId)
			await this.observeServer({
				serverId: row.id,
				serverName: row.name,
				withHandshakeFallback: true,
			})
			return await this.finishConnectResult(input.serverId, before)
		})
	}

	/** Relabels a registered server; its id and stored OAuth state stay. */
	async renameServer(input: { serverId: string; name: string }): Promise<void> {
		await this.ensureRestored()
		this.ctx.storage.sql.exec(
			'UPDATE cf_agents_mcp_servers SET name = ? WHERE id = ?',
			input.name,
			input.serverId,
		)
	}

	async removeServer(input: { serverId: string }): Promise<void> {
		await this.ensureRestored()
		return this.serializeServerOperation(input.serverId, async () => {
			await this.manager.removeServer(input.serverId)
			this.lastDiscoverErrors.delete(input.serverId)
			this.tokenPresence.delete(input.serverId)
			this.savedRequests.delete(input.serverId)
			this.connectErrors.delete(input.serverId)
			this.preRegisteredClients.delete(input.serverId)
			this.preRegisteredClientIds.delete(input.serverId)
			this.registrations.delete(input.serverId)
			this.toolLimits.delete(input.serverId)
			this.staticTransportHeaders.delete(input.serverId)
			await this.features.forgetServer(input.serverId)
			await this.ctx.storage.delete([
				mcpStaticTransportHeadersStorageKey(input.serverId),
				mcpConnectionEpisodeStorageKey(input.serverId),
				mcpLegacyHandshakeStorageKey(input.serverId),
				mcpOAuthTokenRecoveryStorageKey(input.serverId),
				mcpOAuthRefreshTokenStorageKey(input.serverId),
				mcpOAuthRefreshGrantOmittedStorageKey(input.serverId),
				mcpPreRegisteredOAuthClientStorageKey(input.serverId),
				mcpOAuthScopeLimitKey(input.serverId),
				mcpToolLimitKey(input.serverId),
				mcpOAuthAttemptStorageKey(input.serverId),
				mcpOAuthAttemptVerifiedStorageKey(input.serverId),
			])
		})
	}

	/**
	 * Save or clear a server's pre-registered OAuth client, then start a
	 * fresh authorization with it. The worker seals the secret before it gets
	 * here. Tokens and any CIMD or DCR registration from the previous client
	 * are dropped because the authorization server issued them to that
	 * client, so once the new client is stored the change is committed: a
	 * failed restart is reported on the server instead of rolled back.
	 */
	async setPreRegisteredOAuthClient(input: {
		serverId: string
		callbackUrl: string
		client: SealedMcpPreRegisteredOAuthClient | null
		actor?: McpOAuthAttemptActor | null
	}): Promise<McpHubOAuthClientChange> {
		await this.ensureRestored()
		return this.withOAuthActor(input.actor, async () =>
			this.serializeServerOperation(input.serverId, async () => {
				const row = this.manager
					.listServers()
					.find((server) => server.id === input.serverId)
				if (!row) {
					throw new Error(`MCP server "${input.serverId}" is not registered.`)
				}
				const previousClientId =
					this.preRegisteredClientIds.get(input.serverId) ?? null
				if (!input.client && !previousClientId) {
					return {
						changed: false,
						previousClientId,
						connection: this.finalizeConnectResult(input.serverId),
					}
				}
				await this.manager.waitForConnections({
					timeout: connectionSettleTimeoutMs,
				})
				const key = mcpPreRegisteredOAuthClientStorageKey(input.serverId)
				if (input.client) {
					await this.oauthStorage.put(key, input.client)
					this.preRegisteredClientIds.set(input.serverId, input.client.clientId)
				} else {
					await this.ctx.storage.delete(key)
					this.preRegisteredClientIds.delete(input.serverId)
				}
				this.preRegisteredClients.delete(input.serverId)
				this.tokenPresence.delete(input.serverId)
				this.lastDiscoverErrors.delete(input.serverId)
				// A new client means a new grant: start a fresh connection episode
				// so the parked approval is not read as a failed token refresh.
				await this.ctx.storage.delete(
					mcpConnectionEpisodeStorageKey(input.serverId),
				)
				await this.persistTokenRecoveryLastError(input.serverId, null)
				await this.forgetLegacyHandshakeFallback(input.serverId)
				try {
					await this.restartServerAuthorization({
						serverId: input.serverId,
						callbackUrl: input.callbackUrl,
						resetClientRegistration: true,
					})
				} catch (error) {
					reportHandledError(
						'set-pre-registered-oauth-client-restart-authorization',
						error,
					)
					const reason = (
						error instanceof Error ? error.message : String(error)
					).replace(/\.$/, '')
					this.lastDiscoverErrors.set(input.serverId, {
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
						at: new Date().toISOString(),
					})
				}
				await this.observeServer({ serverId: row.id, serverName: row.name })
				return {
					changed: true,
					previousClientId,
					connection: this.finalizeConnectResult(input.serverId),
				}
			}),
		)
	}

	/**
	 * Runs operations that replace or dial one server one at a time, so an
	 * overlapping refresh, reconnect, or remove cannot drop the connection
	 * another operation is about to use.
	 */
	private async serializeServerOperation<T>(
		serverId: string,
		run: () => Promise<T>,
	): Promise<T> {
		const previous = this.serverOperationLocks.get(serverId)
		let release = () => {}
		const current = new Promise<void>((resolve) => {
			release = resolve
		})
		this.serverOperationLocks.set(serverId, current)
		await previous
		try {
			return await run()
		} finally {
			release()
			if (this.serverOperationLocks.get(serverId) === current) {
				this.serverOperationLocks.delete(serverId)
			}
		}
	}

	/**
	 * The provider authorization URL for a server parked on `authenticating`,
	 * with what the consent page shows about it. Null when nothing is waiting
	 * for approval. The consent page's Continue is the only caller.
	 */
	async readPendingAuthorization(input: {
		serverId: string
	}): Promise<McpServerPendingAuthorization | null> {
		await this.ensureRestored()
		const row = this.manager
			.listServers()
			.find((server) => server.id === input.serverId)
		if (!row?.auth_url) return null
		if (this.connectionStateFor(row.id) !== 'authenticating') return null
		const preRegistered = await this.readSealedPreRegisteredOAuthClient(row.id)
		const limit = await readMcpOAuthScopeLimit(this.ctx.storage, row.id)
		const tools = this.toolLimits.get(row.id)
		if (!matchesApprovalLimits(row.auth_url, limit, tools?.size)) return null
		return {
			serverId: row.id,
			name: row.name,
			serverUrl: row.server_url,
			authorizationUrl: row.auth_url,
			...(limit ? { oauthScopes: limit } : {}),
			...(tools ? { allowedTools: [...tools] } : {}),
			clientMode: resolveMcpOAuthClientMode({
				authorizationUrl: row.auth_url,
				callbackUrl: row.callback_url,
				preRegisteredClientId: preRegistered?.clientId ?? null,
			}),
		}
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
	async handleOAuthCallback(input: {
		url: string
		callbackUrl: string
		actor?: McpOAuthAttemptActor | null
	}): Promise<McpServerOAuthCallbackOutcome> {
		await this.ensureRestored()
		return this.withOAuthActor(input.actor, async () => {
			const request = new Request(input.url, { method: 'GET' })
			const stateServerId = extractMcpServerIdFromOAuthState(
				new URL(request.url).searchParams.get('state'),
			)
			if (!this.manager.isCallbackRequest(request)) {
				if (
					stateServerId &&
					this.manager
						.listServers()
						.some((server) => server.id === stateServerId)
				) {
					return await this.serializeServerOperation(stateServerId, () =>
						this.restartAfterUnusableCallback({
							serverId: stateServerId,
							callbackUrl: input.callbackUrl,
						}),
					)
				}
				const pendingServers = this.manager
					.listServers()
					.filter((server) => Boolean(server.auth_url))
				const pendingServerId =
					pendingServers.length === 1 ? pendingServers[0]?.id : undefined
				if (pendingServerId) {
					return await this.serializeServerOperation(pendingServerId, () =>
						this.restartAfterUnusableCallback({
							serverId: pendingServerId,
							callbackUrl: input.callbackUrl,
						}),
					)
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
			if (!stateServerId) {
				return await this.completeOAuthCallback(
					request,
					input.callbackUrl,
					null,
				)
			}
			return await this.serializeServerOperation(stateServerId, () =>
				this.completeOAuthCallback(request, input.callbackUrl, stateServerId),
			)
		})
	}

	private async completeOAuthCallback(
		request: Request,
		callbackUrl: string,
		stateServerId: string | null,
	): Promise<McpServerOAuthCallbackOutcome> {
		if (stateServerId) {
			const issuerError = await this.callbackIssuerError(
				stateServerId,
				new URL(request.url).searchParams.get('iss'),
			)
			if (issuerError) {
				return await this.resolveOAuthCallbackOutcome({
					sdkAuthSuccess: false,
					sdkAuthError: issuerError,
					serverId: stateServerId,
					serverName:
						this.manager
							.listServers()
							.find((server) => server.id === stateServerId)?.name ?? null,
				})
			}
		}
		const result = await this.manager.handleCallbackRequest(request)
		const serverId = result.serverId ?? null
		const serverName = serverId
			? (this.manager.listServers().find((server) => server.id === serverId)
					?.name ?? null)
			: null
		if (
			serverId &&
			!result.authSuccess &&
			isRecoverableMcpOAuthStateError(result.authError ?? null)
		) {
			return await this.restartAfterUnusableCallback({
				serverId,
				callbackUrl: callbackUrl,
			})
		}
		if (result.authSuccess && serverId) {
			const settled = await this.settleAfterOAuthGrant(serverId)
			if (serverName) {
				await this.observeServer({
					serverId,
					serverName,
				})
			}
			return await this.resolveOAuthCallbackOutcome({
				sdkAuthSuccess: true,
				sdkAuthError: result.authError ?? null,
				serverId,
				serverName,
				settleError: settled.error,
				settleLastError: settled.lastError ?? null,
			})
		}
		return await this.resolveOAuthCallbackOutcome({
			sdkAuthSuccess: result.authSuccess,
			sdkAuthError: result.authError ?? null,
			serverId,
			serverName,
		})
	}

	private async restartAfterUnusableCallback(input: {
		serverId: string
		callbackUrl: string
	}): Promise<McpServerOAuthCallbackOutcome> {
		const serverName =
			this.manager.listServers().find((server) => server.id === input.serverId)
				?.name ?? null
		const existingConnection = this.buildConnectResult(input.serverId)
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
				const discovered = await this.discoverAfterOAuthEstablish(
					input.serverId,
				)
				settleError = discovered.error
				settleLastError = discovered.lastError ?? null
			}
			return await this.resolveOAuthCallbackOutcome({
				sdkAuthSuccess: true,
				sdkAuthError: null,
				serverId: input.serverId,
				serverName,
				settleError,
				settleLastError,
			})
		}
		const storedTokens = await this.readTokenPresence(input.serverId)
		if (shouldAttemptMcpOAuthRefresh(storedTokens)) {
			// A replay/prefetch often arrives after the first GET already
			// exchanged the code. Settle with those tokens instead of
			// reminting — remint used to wipe the new grant and force a
			// second Authorize click.
			const settled = await this.settleAfterOAuthGrant(input.serverId)
			if (serverName) {
				await this.observeServer({
					serverId: input.serverId,
					serverName,
				})
			}
			if (
				settled.state === 'ready' ||
				shouldAttemptMcpOAuthRefresh(
					await this.readTokenPresence(input.serverId),
				)
			) {
				return await this.resolveOAuthCallbackOutcome({
					sdkAuthSuccess: true,
					sdkAuthError: null,
					serverId: input.serverId,
					serverName,
					settleError: settled.error,
					settleLastError: settled.lastError ?? null,
				})
			}
		}
		try {
			const connection = await this.restartServerAuthorization(input)
			if (connection.state === 'ready') {
				return {
					serverId: input.serverId,
					authSuccess: true,
					authError: null,
					serverName,
					authorizationNeeded: false,
					lastError: null,
				}
			}
		} catch (error) {
			reportHandledError('restart-after-unusable-callback-reconnect', error)
			// The account page offers Reconnect if automatic recovery fails.
		}
		return {
			serverId: input.serverId,
			authSuccess: false,
			authError: oauthRecoveryMessage,
			serverName,
			authorizationNeeded: true,
			lastError: null,
		}
	}

	private async settleAfterOAuthGrant(
		serverId: string,
	): Promise<McpHubConnectResult> {
		await this.clearTokenRecoveryLastError(serverId)
		this.clearSessionBeforeConnect(serverId)
		await this.manager.waitForConnections({
			timeout: connectionSettleTimeoutMs,
		})
		// Not `establishConnection`: its retries re-send a silent probe three
		// times and drop the connect error the handshake fallback needs.
		const state = this.connectionStateFor(serverId)
		if (state !== 'ready' && state !== 'discovering' && state !== 'connected') {
			await this.connectToServerWithHandshakeFallback(serverId)
		}
		const connection = this.buildConnectResult(serverId)
		if (isStuckMcpAuthenticatingWithoutAuthUrl(connection)) {
			return await this.recoverStuckAuthenticating(serverId)
		}
		if (connection.state === 'connected') {
			return await this.discoverAfterOAuthEstablish(serverId)
		}
		return connection
	}

	private async restartServerAuthorization(input: {
		serverId: string
		callbackUrl: string
		/** Drop the stored client registration and tokens, as for a new client. */
		resetClientRegistration?: boolean
	}): Promise<McpHubConnectResult> {
		const row = this.manager
			.listServers()
			.find((server) => server.id === input.serverId)
		if (!row) {
			throw new Error(`MCP server "${input.serverId}" is not registered.`)
		}

		const storedTokens = await this.readTokenPresence(input.serverId)
		if (
			!input.resetClientRegistration &&
			row.callback_url === input.callbackUrl &&
			shouldAttemptMcpOAuthRefresh(storedTokens)
		) {
			if (
				readMcpVersionNegotiationMode(
					this.manager.mcpConnections[input.serverId]?.options.client,
				) === 'legacy'
			) {
				await this.registerHandshake(input.serverId, 'auto', {
					message: 'mcp reconnect probing modern handshake',
				})
			}
			const refreshed = await this.connectUsingStoredOAuthTokens(input.serverId)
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
			const presenceAfter = await this.readTokenPresence(input.serverId)
			if (
				refreshed.state !== 'authenticating' &&
				refreshed.state !== 'failed' &&
				shouldAttemptMcpOAuthRefresh(presenceAfter)
			) {
				return refreshed
			}
		}

		const existingConnection = this.manager.mcpConnections[input.serverId]
		const existingOptions = existingConnection?.options
		const clearClientRegistration =
			input.resetClientRegistration === true ||
			row.callback_url !== input.callbackUrl
		const clientId = clearClientRegistration ? null : row.client_id
		const oauthStoragePrefix = `/${mcpClientName}/${input.serverId}/`
		const oauthStorageSnapshot = await this.oauthStorage.list({
			prefix: oauthStoragePrefix,
		})
		const sidecarKey = mcpOAuthRefreshTokenStorageKey(input.serverId)
		const sidecarValue = await this.oauthStorage.get(sidecarKey)
		if (sidecarValue !== undefined) {
			oauthStorageSnapshot.set(sidecarKey, sidecarValue)
		}
		const omittedKey = mcpOAuthRefreshGrantOmittedStorageKey(input.serverId)
		const omittedValue = await this.oauthStorage.get(omittedKey)
		if (omittedValue !== undefined) {
			oauthStorageSnapshot.set(omittedKey, omittedValue)
		}
		const attemptKey = mcpOAuthAttemptStorageKey(input.serverId)
		const attemptValue = await this.oauthStorage.get(attemptKey)
		if (attemptValue !== undefined) {
			oauthStorageSnapshot.set(attemptKey, attemptValue)
		}
		const attemptVerifiedKey = mcpOAuthAttemptVerifiedStorageKey(input.serverId)
		const attemptVerifiedValue = await this.oauthStorage.get(attemptVerifiedKey)
		if (attemptVerifiedValue !== undefined) {
			oauthStorageSnapshot.set(attemptVerifiedKey, attemptVerifiedValue)
		}

		// Read presence before removeServer: tokens() lives on the connection's
		// authProvider, so a post-remove read always looks empty and would wipe
		// a leftover refresh token during remint.
		const presenceBeforeRemint = await this.readTokenPresence(input.serverId)
		try {
			await this.manager.removeServer(input.serverId)
			// Remint for a replacement authorization. Clear token blobs only when
			// resetting the client registration, or when no usable grant remains.
			// Do not wipe a live refresh token after a discovery-only failure —
			// that path returns above. Sibling blobs clear on authorization-code
			// saveTokens after redirect, not on redirect itself.
			await this.clearOAuthAuthorizationStorage({
				serverId: input.serverId,
				clearClientRegistration,
				clearTokens:
					clearClientRegistration ||
					!shouldAttemptMcpOAuthRefresh(presenceBeforeRemint),
			})

			const authProvider = this.createAuthProvider(input.callbackUrl)
			authProvider.serverId = input.serverId
			if (clientId) authProvider.clientId = clientId

			const reconnected = reconnectMcpServerOptions(existingOptions)
			await this.manager.registerServer(input.serverId, {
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
			})
		} catch (error) {
			await this.manager
				.removeServer(input.serverId)
				.catch((removeError) =>
					reportHandledError(
						'restart-server-authorization-remove-server',
						removeError,
					),
				)
			if (input.resetClientRegistration) {
				// The old tokens and registration belong to the replaced client,
				// so keep the server registered without them.
				const freshAuthProvider = this.createAuthProvider(input.callbackUrl)
				freshAuthProvider.serverId = input.serverId
				const fresh = reconnectMcpServerOptions(existingOptions)
				await this.manager
					.registerServer(input.serverId, {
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
					})
					.catch((registerError) =>
						reportHandledError(
							'restart-server-authorization-register-fresh',
							registerError,
						),
					)
				throw error
			}
			if (oauthStorageSnapshot.size > 0) {
				await this.oauthStorage
					.put(Object.fromEntries(oauthStorageSnapshot))
					.catch((restoreError) =>
						reportHandledError(
							'restart-server-authorization-restore-oauth-storage',
							restoreError,
						),
					)
			}

			const originalAuthProvider = this.createAuthProvider(row.callback_url)
			originalAuthProvider.serverId = input.serverId
			if (row.client_id) originalAuthProvider.clientId = row.client_id
			const restored = reconnectMcpServerOptions(existingOptions)
			await this.manager
				.registerServer(input.serverId, {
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
				})
				.catch((restoreError) =>
					reportHandledError(
						'restart-server-authorization-restore-server',
						restoreError,
					),
				)
			throw error
		}
		this.clearSessionBeforeConnect(input.serverId)
		const result = await this.connectToServerWithHandshakeFallback(
			input.serverId,
		)
		if (result.state === 'connected') {
			return (await this.runDiscoverIfConnected(input.serverId)).result
		}
		if (input.resetClientRegistration) {
			// A deliberate client reset signs out the old grant; it is not a
			// failed token refresh, so skip token-recovery stamping.
			await this.readTokenPresence(input.serverId)
			return this.finalizeConnectResult(input.serverId)
		}
		return await this.finishConnectResult(input.serverId, storedTokens)
	}

	private async clearOAuthAuthorizationStorage(input: {
		serverId: string
		clearClientRegistration: boolean
		/**
		 * Drop `/token` blobs and the refresh-token sidecar. Remint and
		 * re-authorize use this so a leftover DCR key cannot shadow a new
		 * CIMD grant. Refresh-first reconnect keeps tokens (false).
		 */
		clearTokens?: boolean
	}) {
		const clearTokens =
			input.clearClientRegistration || input.clearTokens === true
		const prefix = `/${mcpClientName}/${input.serverId}/`
		const entries = await this.ctx.storage.list({ prefix })
		const keys = [...entries.keys()].filter((key) => {
			if (input.clearClientRegistration) return true
			if (key.endsWith('/token')) return clearTokens
			return !key.endsWith('/client_info/') && !key.endsWith('/oauth_discovery')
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
			await this.ctx.storage.delete(keys)
		}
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
		if (isMcpOAuthReadyWarning(existing)) {
			return
		}
		const connection = this.manager.mcpConnections[serverId]
		if (connection) connection.connectionError = null
		this.lastDiscoverErrors.delete(serverId)
	}

	private async runDiscoverIfConnected(
		serverId: string,
		options?: { allowLegacyFallback?: boolean; attemptId?: string | null },
	): Promise<{
		result: McpHubConnectResult
		lastError: McpServerLastError | null
	}> {
		this.clearIncompleteDiscoverStamp(serverId, {
			preserveTokenRecovery: true,
		})
		let discoverError: string | null = null
		try {
			await this.manager.discoverIfConnected(serverId, {
				timeoutMs: discoverTimeoutMs,
			})
		} catch (error) {
			reportHandledError('run-discover-if-connected-discover', error)
			discoverError = error instanceof Error ? error.message : String(error)
		}
		const afterAuto = this.applyIncompleteDiscoverFailure(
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
				client: this.manager.mcpConnections[serverId]?.options.client,
			})
				? afterAuto
				: await this.retryDiscoverWithLegacyHandshake(serverId, afterAuto)
		if (outcome.result.state === 'ready') {
			await this.stampMissingRefreshGrantIfReady(serverId)
		}
		return outcome
	}

	private async retryDiscoverWithLegacyHandshake(
		serverId: string,
		autoFailure: {
			result: McpHubConnectResult
			lastError: McpServerLastError | null
		},
	): Promise<{
		result: McpHubConnectResult
		lastError: McpServerLastError | null
	}> {
		const registered = await this.registerLegacyHandshake(serverId, {
			message: 'mcp discover retrying legacy handshake',
			attemptId: autoFailure.lastError?.attemptId ?? null,
		})
		if (!registered.ok) {
			return this.keepCatalogLastError(serverId, autoFailure, registered.error)
		}

		this.clearSessionBeforeConnect(serverId)
		const connected = await this.connectToServerSerialized(serverId)
		if (connected.state !== 'connected') {
			const result = await this.finishConnectResult(serverId)
			if (result.state === 'authenticating' && result.authUrl) {
				await this.rememberLegacyHandshakeIfActive(serverId)
				return { result, lastError: result.lastError ?? null }
			}
			return this.keepCatalogLastError(serverId, autoFailure, result.error)
		}
		const discovered = await this.runDiscoverIfConnected(serverId, {
			allowLegacyFallback: false,
			attemptId: autoFailure.lastError?.attemptId,
		})
		if (discovered.result.state === 'ready') {
			await this.rememberLegacyHandshakeIfActive(serverId)
		}
		return discovered
	}

	/**
	 * Re-register the same server row with the 2025 `initialize` dialect,
	 * keeping its OAuth client and static headers. A failed swap restores the
	 * previous registration.
	 */
	private async registerLegacyHandshake(
		serverId: string,
		log: { message: string; attemptId?: string | null; error?: string },
	) {
		return await this.registerHandshake(serverId, 'legacy', log)
	}

	private async registerHandshake(
		serverId: string,
		mode: McpVersionNegotiationMode,
		log: { message: string; attemptId?: string | null; error?: string },
	): Promise<{ ok: true } | { ok: false; error: string | null }> {
		const row = this.manager
			.listServers()
			.find((server) => server.id === serverId)
		const existingOptions = this.manager.mcpConnections[serverId]?.options
		if (!row || !existingOptions) return { ok: false, error: null }

		console.warn(log.message, {
			serverId,
			attemptId: log.attemptId ?? null,
			mcpEndpoint: sanitizePublicUrl(row.server_url),
			...(log.error ? { error: log.error } : {}),
		})

		const register = async (registerMode: McpVersionNegotiationMode) => {
			const authProvider = this.createAuthProvider(row.callback_url)
			authProvider.serverId = serverId
			if (row.client_id) authProvider.clientId = row.client_id
			const options = reconnectMcpServerOptions(existingOptions, registerMode)
			await this.manager.registerServer(serverId, {
				url: row.server_url,
				name: row.name,
				callbackUrl: row.callback_url,
				...(row.client_id ? { clientId: row.client_id } : {}),
				client: options.client,
				transport: withStaticTransportHeaders(
					withMcpOAuthTransportFetch({
						...options.transport,
						type: options.transport.type ?? 'auto',
						authProvider,
					}),
				),
			})
		}

		try {
			await this.manager.removeServer(serverId)
			await register(mode)
			return { ok: true }
		} catch (error) {
			console.warn('mcp handshake registration failed', {
				serverId,
				mode,
				mcpEndpoint: sanitizePublicUrl(row.server_url),
				error: error instanceof Error ? error.message : String(error),
			})
			try {
				await this.manager
					.removeServer(serverId)
					.catch((removeError: unknown) =>
						reportHandledError(
							'register-mcp-handshake-rollback-remove-server',
							removeError,
						),
					)
				await register(readMcpVersionNegotiationMode(existingOptions.client))
			} catch (rollbackError) {
				console.error('mcp handshake registration rollback failed', {
					serverId,
					mcpEndpoint: sanitizePublicUrl(row.server_url),
					error:
						rollbackError instanceof Error
							? rollbackError.message
							: String(rollbackError),
					impact: 'connector stays unregistered until the user reconnects',
				})
			}
			return {
				ok: false,
				error: error instanceof Error ? error.message : String(error),
			}
		}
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
				if (isMcpOAuthReadyWarning(existing)) {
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

	private async discoverAfterOAuthEstablish(
		serverId: string,
	): Promise<McpHubConnectResult> {
		const result = (await this.runDiscoverIfConnected(serverId)).result
		if (result.state === 'ready') {
			await this.rememberLegacyHandshakeIfActive(serverId)
			await this.stampMissingRefreshGrantIfReady(serverId)
		}
		return result
	}

	private async resolveOAuthCallbackOutcome(input: {
		sdkAuthSuccess: boolean
		sdkAuthError: string | null
		serverId: string | null
		serverName: string | null
		settleError?: string | null
		settleLastError?: McpServerLastError | null
	}): Promise<McpServerOAuthCallbackOutcome> {
		const connection = input.serverId
			? this.buildConnectResult(input.serverId)
			: null
		const discovery = input.serverId
			? await this.readOAuthDiscoveryUrls(input.serverId)
			: { resource: null, authServer: null }
		const row = input.serverId
			? this.manager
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
			const live = this.manager.mcpConnections[input.serverId]
			if (live) live.connectionError = outcome.lastError.message
			this.lastDiscoverErrors.set(input.serverId, outcome.lastError)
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
		} else if (
			!outcome.authSuccess &&
			!outcome.authorizationNeeded &&
			outcome.authError &&
			input.serverId
		) {
			const live = this.manager.mcpConnections[input.serverId]
			if (live) {
				live.connectionError =
					sanitizeMcpErrorSnippet(outcome.authError, 400) ??
					'Authorization failed.'
			}
			this.lastDiscoverErrors.delete(input.serverId)
		}
		return outcome
	}

	/** RFC 9207 `iss` check against the discovery this server's sign-in stored. */
	private async callbackIssuerError(serverId: string, iss: string | null) {
		const discovery = await this.oauthStorage.get(
			`/${mcpClientName}/${serverId}/oauth_discovery`,
		)
		try {
			assertCallbackIssuerMatchesDiscovery({ discovery, iss })
			return null
		} catch (error) {
			return error instanceof Error ? error.message : String(error)
		}
	}

	private async readOAuthDiscoveryUrls(serverId: string): Promise<{
		resource: string | null
		authServer: string | null
	}> {
		const entries = await listMcpOAuthServerRowsWithoutAttempts(
			this.oauthStorage,
			mcpServerOAuthStoragePrefix(serverId),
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
	}

	private async recoverStuckAuthenticating(
		serverId: string,
	): Promise<McpHubConnectResult> {
		const storedTokens = await this.readTokenPresence(serverId)
		if (shouldAttemptMcpOAuthRefresh(storedTokens)) {
			const refreshed = await this.connectUsingStoredOAuthTokens(serverId)
			if (refreshed.state === 'ready' || refreshed.authUrl) {
				return refreshed
			}
		}
		const connection = this.manager.mcpConnections[serverId]
		const authProvider = connection?.options.transport.authProvider
		const latestTokens = storedTokens.hasRefreshToken
			? storedTokens
			: await this.readTokenPresence(serverId)
		if (
			!latestTokens.hasRefreshToken &&
			authProvider &&
			typeof authProvider.invalidateCredentials === 'function'
		) {
			try {
				await authProvider.invalidateCredentials('tokens')
			} catch (error) {
				reportHandledError(
					'recover-stuck-authenticating-invalidate-tokens',
					error,
				)
				// Best-effort: reconnect below still regenerates OAuth when possible.
			}
		}
		this.clearSessionBeforeConnect(serverId)
		const result = await this.connectToServerWithHandshakeFallback(serverId)
		if (result.state === 'connected') {
			return (await this.runDiscoverIfConnected(serverId)).result
		}
		return await this.finishConnectResult(serverId, storedTokens)
	}

	private async restoreAndWaitForServers() {
		await this.ensureRestored()
		await this.manager.waitForConnections({
			timeout: connectionSettleTimeoutMs,
		})
	}

	private listServerCards(): Array<McpHubServerSnapshot> {
		return this.manager.listServers().map((row) => {
			const card = this.buildServerSnapshot(row)
			// A grant lookup can fail independently of the saved request.
			// Keep the SDK URL for recovery. Continue rechecks storage.
			const request = this.savedRequests.get(row.id)
			if (
				card.state === 'authenticating' &&
				card.authUrl &&
				!matchesApprovalLimits(
					card.authUrl,
					request && request.requested,
					card.allowedTools?.length,
				)
			)
				card.authUrl = null
			return card
		})
	}

	private async collectServerSnapshots(): Promise<Array<McpHubServerSnapshot>> {
		await this.restoreAndWaitForServers()
		for (const row of this.manager.listServers()) {
			const beforeTokens = await this.readTokenPresence(row.id)
			await this.observeServer({
				serverId: row.id,
				serverName: row.name,
			})
			await this.finishConnectResult(row.id, beforeTokens)
		}
		// Compare each ready server with what the hub last saw, so a change
		// made while the hub slept is logged before the snapshot is read.
		await this.features.onSnapshot(
			this.manager
				.listServers()
				.filter((row) => this.connectionStateFor(row.id) === 'ready')
				.flatMap((row) => {
					const connection = this.manager.mcpConnections[row.id]
					return connection
						? [
								{
									serverId: row.id,
									connection: connection as unknown as McpFeatureConnection,
								},
							]
						: []
				}),
		)
		return this.listServerCards()
	}

	/** No restore, recovery, token processing, event delivery, or storage writes. */
	async readSnapshot(): Promise<McpClientHubReadSnapshot> {
		if (this.operationallyRestored)
			return projectMcpReadSnapshot(this.listServerCards())
		return coldMcpReadSnapshot(
			await this.oauthStorage.get<McpClientHubReadSnapshot>(
				mcpReadSnapshotStorageKey,
			),
		)
	}

	/** Called by operational clients after writes, including partial failures. */
	async saveReadSnapshot(): Promise<void> {
		if (!this.operationallyRestored) return
		try {
			await this.oauthStorage.put(
				mcpReadSnapshotStorageKey,
				projectMcpReadSnapshot(this.listServerCards()),
			)
		} catch (error) {
			console.warn('mcp-read-snapshot-save-failed', error)
		}
	}

	async getSnapshot(): Promise<McpHubSnapshot> {
		const servers = await this.collectServerSnapshots()
		await this.saveReadSnapshot()
		return {
			servers,
			connectionEvents: await this.peekConnectionEvents(),
		}
	}

	/**
	 * Current server cards without reconnecting. Search waiting uses this
	 * so a cache miss cannot run lightweight reconnect. A token-recovery
	 * park may queue a pending disconnected episode; the hub client
	 * dispatches it after this peek.
	 */
	async peekServers(): Promise<Pick<McpHubSnapshot, 'servers'>> {
		await this.restoreAndWaitForServers()
		for (const row of this.manager.listServers()) {
			const beforeTokens = await this.readTokenPresence(row.id)
			await this.finishConnectResult(row.id, beforeTokens)
		}
		return {
			servers: this.listServerCards(),
		}
	}

	/**
	 * Call a tool. The answer is the tool result, or a `__mcpCall` envelope
	 * when the server needs input or turned the work into a task.
	 */
	async callTool(input: {
		serverId: string
		toolName: string
		args: Record<string, unknown>
		caller?: McpHubCaller
		resume?: string
		responses?: unknown
	}): Promise<CallToolResult | McpCallEnvelope> {
		return (await this.features.callTool(input)) as
			| CallToolResult
			| McpCallEnvelope
	}

	/** Prompts, resources, watches, change polls, tasks and events. */
	async operate(input: {
		serverId: string
		caller: McpHubCaller
		operation: McpHubOperation
	}): Promise<McpHubOperationResult> {
		return this.features.operate(input)
	}

	/** A remote server posted an event to this hub's webhook. */
	async receiveEventWebhook(input: {
		serverId: string
		method: string
		headers: Array<[string, string]>
		body: ArrayBuffer
	}) {
		await this.ensureRestored()
		const response = await this.features.receiveEventWebhook({
			serverId: input.serverId,
			request: new Request('https://kody.invalid/mcp-event-webhook', {
				method: input.method,
				headers: input.headers,
				...(input.method === 'POST' ? { body: input.body } : {}),
			}),
		})
		return {
			status: response.status,
			headers: [...response.headers.entries()],
			body: await response.text(),
		}
	}

	/** The provider URL behind a URL-mode input request, for the Kody page. */
	async readInputUrl(input: { serverId: string; id: string }) {
		await this.ensureRestored()
		return this.features.readInputUrl(input)
	}

	/** Re-read which packages subscribe to this hub's remote-server topics. */
	async reconcilePackageWatches(): Promise<void> {
		await this.ensureRestored()
		await this.features.reconcilePackageWatches()
	}

	/** Lifecycle host hook: the next time the feature alarm should run. */
	async getNextAlarm() {
		return this.features.nextAlarm()
	}

	/** Lifecycle host hook: compare, poll and deliver for watched servers. */
	async onAlarm() {
		await this.ensureRestored()
		await this.manager.waitForConnections({
			timeout: connectionSettleTimeoutMs,
		})
		await this.features.onAlarm()
	}

	/**
	 * Give a connection the tasks and events extensions. The Agents SDK
	 * builds a new client from the same options after sign-in and on
	 * reconnect, and an extension object works with one client only, so
	 * each new client gets its own.
	 */
	private attachClientExtensions(serverId: string, connection: unknown) {
		const target = connection as {
			options?: { client?: object }
			client?: unknown
			createClient?: () => unknown
		}
		if (!target.options || typeof target.createClient !== 'function') return
		const options = target.options
		const createClient = target.createClient.bind(target)
		// Input requests go back to the caller instead of a handler.
		const base = { ...options.client, inputRequired: { autoFulfill: false } }
		options.client = base
		target.createClient = () => {
			const tasks = new TasksClientExtension()
			const events = new EventsClientExtension()
			options.client = { ...base, extensions: [tasks, events] }
			try {
				const client = createClient()
				this.features.rememberExtensions(serverId, {
					tasks: tasks as unknown as McpRemoteTasks,
					events: events as unknown as McpRemoteEvents,
				})
				return client
			} finally {
				// Other readers copy these options into stored server rows.
				options.client = base
			}
		}
		// The first client was built before the extensions existed.
		target.client = target.createClient()
	}

	/**
	 * The gate every remote request passes: restore, tool limit, ready
	 * state, and an unchanged registration. Without `toolName` the request
	 * is not a tool call, which a tool-limited connection refuses.
	 */
	private async runOnReadyConnection<T>(
		input: { serverId: string; toolName?: string; internal?: boolean },
		run: (connection: McpFeatureConnection) => Promise<T>,
	): Promise<T> {
		// Capture identity before even the restore wait. Restore and reconnect
		// preserve a registration. Adding a server under a reused ID replaces it.
		const registration = this.registrations.get(input.serverId)
		await this.ensureRestored()
		// Discovery and callers can be stale. Every invocation, including a
		// package credential, passes this check before reaching the provider.
		const limit = this.toolLimits.get(input.serverId)
		if (limit && input.toolName === undefined && !input.internal) {
			throw new McpToolsOnlyConnectionError()
		}
		if (limit && input.toolName !== undefined && !limit.has(input.toolName)) {
			throw new Error(
				'This connection does not allow that tool. Review the allowed tools in MCP server settings.',
			)
		}
		await this.manager.waitForConnections({
			timeout: connectionSettleTimeoutMs,
		})
		const row = this.manager
			.listServers()
			.find((server) => server.id === input.serverId)
		if (row) {
			await this.observeServer({
				serverId: row.id,
				serverName: row.name,
			})
		}
		const beforeTokens = row
			? await this.readTokenPresence(input.serverId)
			: undefined
		const connection = this.manager.mcpConnections[input.serverId]
		if (connection?.connectionState !== 'ready') {
			if (
				row &&
				connection?.connectionState === 'authenticating' &&
				isMcpOAuthTokenRecoveryLastError(
					this.lastDiscoverErrors.get(input.serverId) ?? null,
				)
			) {
				throw new McpOAuthReauthorizationRequiredError(row.name)
			}
			throw new Error(
				`MCP server "${input.serverId}" is not ready (state: ${this.connectionStateFor(input.serverId)}).`,
			)
		}
		// A transfer or replacement can finish during the asynchronous reads.
		// Never let a waiting call cross a change of connection or tool limit.
		if (
			this.registrations.get(input.serverId) !== registration ||
			this.toolLimits.get(input.serverId) !== limit
		)
			throw new Error(
				'The connection changed. Review its allowed tools before retrying.',
			)
		try {
			return await run(connection as unknown as McpFeatureConnection)
		} catch (error) {
			const blocked = blockedMcpToolSignIn(
				error,
				beforeTokens,
				this.staticTransportHeaders.has(input.serverId),
			)
			if (blocked) {
				const { warning } = blocked
				await this.serializeServerOperation(input.serverId, async () => {
					// A late failure must not mark a replacement connection or
					// overwrite an intervening grant. Anonymous tools may still work.
					if (
						this.manager.mcpConnections[input.serverId] !== connection ||
						connection.connectionState !== 'ready' ||
						this.staticTransportHeaders.has(input.serverId)
					)
						return
					const tokens = await this.readTokenPresence(input.serverId)
					if (
						tokens.hasAccessToken ||
						tokens.hasRefreshToken ||
						this.lastDiscoverErrors.has(input.serverId)
					)
						return
					this.lastDiscoverErrors.set(input.serverId, warning)
					await this.persistTokenRecoveryLastError(input.serverId, warning)
				})
				throw blocked.failure
			}
			if (
				!row ||
				!(
					error instanceof McpOAuthReauthorizationRequiredError ||
					error instanceof UnauthorizedError ||
					error instanceof LegacyUnauthorizedError
				)
			) {
				throw error
			}
			await this.serializeServerOperation(input.serverId, async () => {
				if (
					this.manager.mcpConnections[input.serverId] !== connection ||
					connection.connectionState !== 'ready'
				) {
					return
				}
				const afterTokens = await this.readTokenPresence(input.serverId)
				if (afterTokens.hasRefreshToken) return
				connection.connectionState = 'authenticating'
				await this.stampTokenRecoveryIfAuthenticating(
					input.serverId,
					beforeTokens,
				)
			})
			throw error instanceof McpOAuthReauthorizationRequiredError
				? error
				: new McpOAuthReauthorizationRequiredError(row.name)
		} finally {
			// A tool request can renew a grant, even when the tool itself fails.
			// Only refresh the snapshot for the connection that made this call.
			if (
				beforeTokens?.oauthScopes &&
				this.manager.mcpConnections[input.serverId] === connection
			)
				await this.readTokenPresence(input.serverId)
		}
	}

	async peekConnectionEvents(): Promise<Array<McpServerConnectionEvent>> {
		return (
			(await this.oauthStorage.get<Array<McpServerConnectionEvent>>(
				mcpConnectionEventsPendingStorageKey,
			)) ?? []
		)
	}

	async takeConnectionEvents(): Promise<Array<McpServerConnectionEvent>> {
		const events = await this.peekConnectionEvents()
		if (events.length > 0) {
			await this.ctx.storage.delete(mcpConnectionEventsPendingStorageKey)
		}
		return events
	}

	/**
	 * Remove only the supplied event ids. Events appended while dispatch
	 * was in flight stay pending.
	 */
	async ackConnectionEvents(eventIds: Array<string>): Promise<void> {
		if (eventIds.length === 0) return
		const pending = await this.peekConnectionEvents()
		if (pending.length === 0) return
		const acked = new Set(eventIds)
		const remaining = pending.filter((event) => !acked.has(event.eventId))
		if (remaining.length === pending.length) return
		if (remaining.length === 0) {
			await this.ctx.storage.delete(mcpConnectionEventsPendingStorageKey)
			return
		}
		await this.oauthStorage.put(mcpConnectionEventsPendingStorageKey, remaining)
	}

	private async readEpisode(
		serverId: string,
	): Promise<McpConnectionEpisodeRecord> {
		return (
			(await this.oauthStorage.get<McpConnectionEpisodeRecord>(
				mcpConnectionEpisodeStorageKey(serverId),
			)) ?? createInitialMcpConnectionEpisode()
		)
	}

	private async writeEpisode(
		serverId: string,
		episode: McpConnectionEpisodeRecord,
		event?: McpServerConnectionEvent,
	) {
		const entries: Record<string, unknown> = {
			[mcpConnectionEpisodeStorageKey(serverId)]: episode,
		}
		if (event) {
			const existing =
				(await this.oauthStorage.get<Array<McpServerConnectionEvent>>(
					mcpConnectionEventsPendingStorageKey,
				)) ?? []
			entries[mcpConnectionEventsPendingStorageKey] = [...existing, event]
		}
		await this.oauthStorage.put(entries)
	}

	/**
	 * `withHandshakeFallback` only under the server operation lock: snapshot
	 * recovery runs without it, and a registration swap there could undo a
	 * concurrent remove.
	 */
	private async lightweightReconnectServer(
		serverId: string,
		withHandshakeFallback: boolean,
	) {
		const before = await this.readTokenPresence(serverId)
		this.clearSessionBeforeConnect(serverId)
		const connected = withHandshakeFallback
			? await this.connectToServerWithHandshakeFallback(serverId)
			: await this.connectToServerSerialized(serverId)
		if (connected.state === 'connected') {
			await this.manager.discoverIfConnected(serverId, {
				timeoutMs: mcpLightweightReconnectDiscoverTimeoutMs,
			})
		}
		return await this.finishConnectResult(serverId, before)
	}

	private async recoverUnavailableServer(
		serverId: string,
		withHandshakeFallback: boolean,
	) {
		for (
			let attempt = 0;
			attempt < mcpLightweightReconnectAttempts;
			attempt++
		) {
			if (attempt > 0) {
				const backoffMs = mcpLightweightReconnectBackoffMs[attempt - 1] ?? 0
				if (backoffMs > 0) {
					await new Promise((resolve) => setTimeout(resolve, backoffMs))
				}
			}
			try {
				const result = await this.lightweightReconnectServer(
					serverId,
					withHandshakeFallback,
				)
				if (result.state === 'ready' || result.state === 'authenticating') {
					return
				}
			} catch (error) {
				reportHandledError('recover-unavailable-server-reconnect', error)
				// The next attempt (or the observe pass) records the still-down state.
			}
		}
	}

	private async observeServer(input: {
		serverId: string
		serverName: string
		withHandshakeFallback?: boolean
	}) {
		const previous = await this.readEpisode(input.serverId)
		const currentState = this.connectionStateFor(input.serverId)
		const presence =
			this.tokenPresence.get(input.serverId) ??
			(await this.readTokenPresence(input.serverId))
		const lastError = this.lastDiscoverErrors.get(input.serverId) ?? null
		// After a successful grant, settle clears last_error and saves
		// tokens while the connection may still be authenticating.
		// Inferring from refresh-token presence would emit a false
		// disconnect for first-add / still-settling Authorize.
		const inferPreviouslyReady =
			currentState === 'authenticating' &&
			shouldQueueMcpTokenRecoveryDisconnected({
				wasReady: previous.wasReady,
				presence,
				hasTokenRecoveryLastError: isMcpOAuthTokenRecoveryLastError(lastError),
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
			await this.writeEpisode(input.serverId, first.next)
			await this.recoverUnavailableServer(
				input.serverId,
				input.withHandshakeFallback ?? false,
			)
			decision = observeMcpConnectionState({
				previous: first.next,
				currentState: this.connectionStateFor(input.serverId),
				retryCompleted: true,
				createEpisodeId: () => crypto.randomUUID(),
			})
		}
		await this.writeEpisode(
			input.serverId,
			decision.next,
			decision.event
				? {
						topic: decision.event.topic,
						eventId: crypto.randomUUID(),
						episodeId: decision.event.episodeId,
						serverId: input.serverId,
						serverName: input.serverName,
						state: this.connectionStateFor(input.serverId),
						previousState: decision.event.previousState,
						observedAt: new Date().toISOString(),
					}
				: undefined,
		)
	}

	/**
	 * `auto` connect with the same-server `initialize` retry for an HTTP
	 * `server/discover` probe that never got a reply.
	 */
	private async connectToServerWithHandshakeFallback(serverId: string) {
		const attempted = this.manager.mcpConnections[serverId]
		const connected = await this.connectToServerSerialized(serverId)
		// A reconnect that re-registered meanwhile owns the next attempt.
		if (this.manager.mcpConnections[serverId] !== attempted) return connected
		return await this.retryConnectAfterSilentProbe(serverId, connected)
	}

	private async retryConnectAfterSilentProbe<
		T extends { state: string; error?: string | null },
	>(serverId: string, autoResult: T) {
		if (
			!shouldRetryLegacyHandshakeAfterProbe({
				connectError: autoResult.error,
				client: this.manager.mcpConnections[serverId]?.options.client,
			})
		) {
			return autoResult
		}
		const registered = await this.registerLegacyHandshake(serverId, {
			message: 'mcp connect retrying legacy handshake',
			error: autoResult.error ?? undefined,
		})
		if (!registered.ok) return autoResult
		this.clearSessionBeforeConnect(serverId)
		const legacy = await this.connectToServerSerialized(serverId)
		if (legacy.state === 'connected' || legacy.state === 'authenticating') {
			await this.rememberLegacyHandshakeIfActive(serverId)
		}
		return legacy
	}

	private async connectToServerSerialized(serverId: string) {
		const previous = this.connectLocks.get(serverId) ?? Promise.resolve()
		let release = () => {}
		const current = new Promise<void>((resolve) => {
			release = resolve
		})
		this.connectLocks.set(serverId, current)
		// Lock promises only resolve; the previous holder reports its own failure.
		await previous.catch(() => {})
		try {
			const result = await this.manager.connectToServer(serverId)
			if (result.state === 'failed' && result.error) {
				this.connectErrors.set(
					serverId,
					describeMcpOAuthClientRegistrationError(result.error),
				)
			} else {
				this.connectErrors.delete(serverId)
			}
			return result
		} finally {
			release()
			if (this.connectLocks.get(serverId) === current) {
				this.connectLocks.delete(serverId)
			}
		}
	}

	private async connectUsingStoredOAuthTokens(serverId: string) {
		const before = await this.readTokenPresence(serverId)
		this.clearSessionBeforeConnect(serverId)
		const connected = await this.connectToServerWithHandshakeFallback(serverId)
		if (connected.state === 'connected') {
			return (await this.runDiscoverIfConnected(serverId)).result
		}
		return await this.finishConnectResult(serverId, before)
	}

	private async finishConnectResult(
		serverId: string,
		beforeTokens?: McpOAuthTokenPresence,
	) {
		await this.stampTokenRecoveryIfAuthenticating(serverId, beforeTokens)
		return this.finalizeConnectResult(serverId)
	}

	private async readTokenPresence(
		serverId: string,
	): Promise<McpOAuthTokenPresence> {
		const registration = this.registrations.get(serverId)
		const connection = this.manager.mcpConnections[serverId]
		const authProvider = connection?.options.transport.authProvider
		const tokensFn = (
			authProvider as { tokens?: () => Promise<unknown> } | undefined
		)?.tokens
		const savedRequest =
			this.tokenPresence.get(serverId)?.oauthScopes?.requested ??
			this.savedRequests.get(serverId)?.requested
		let presence: McpOAuthTokenPresence
		try {
			// A saved request survives even when the SDK has no token reader.
			// Only a current token can confirm a grant.
			const tokens =
				typeof tokensFn === 'function'
					? await tokensFn.call(authProvider)
					: undefined
			const limit = await readMcpOAuthScopeLimit(
				this.ctx.storage,
				serverId,
				authProvider,
			)
			presence = readMcpOAuthTokenPresence(tokens)
			presence.oauthScopes = limit ? mcpOAuthScopeSummary(limit, tokens) : null
		} catch (error) {
			reportHandledError('read-token-presence-tokens', error)
			// The registration's request is immutable. A failed lookup cannot
			// verify a grant or establish that no limit was configured.
			presence = {
				hasAccessToken: false,
				hasRefreshToken: false,
				...(savedRequest
					? { oauthScopes: { requested: savedRequest, granted: null } }
					: {}),
			}
		}
		if (
			this.registrations.get(serverId) === registration &&
			this.manager.mcpConnections[serverId] === connection &&
			connection?.options.transport.authProvider === authProvider
		)
			this.tokenPresence.set(serverId, presence)
		return presence
	}

	private async hydrateTokenRecoveryErrors() {
		const entries = await this.oauthStorage.list({
			prefix: mcpOAuthTokenRecoveryStoragePrefix,
		})
		for (const [key, value] of entries) {
			const serverId = key.slice(mcpOAuthTokenRecoveryStoragePrefix.length)
			const lastError =
				typeof value === 'string'
					? parseStoredMcpServerLastError(value)
					: parseStoredMcpServerLastError(JSON.stringify(value))
			if (!serverId || !lastError) continue
			this.lastDiscoverErrors.set(serverId, lastError)
			const connection = this.manager.mcpConnections[serverId]
			if (connection && !connection.connectionError) {
				connection.connectionError = lastError.message
			}
		}
	}

	private async persistTokenRecoveryLastError(
		serverId: string,
		lastError: McpServerLastError | null,
	) {
		const key = mcpOAuthTokenRecoveryStorageKey(serverId)
		if (!lastError) {
			await this.ctx.storage.delete(key)
			return
		}
		await this.oauthStorage.put(key, lastError)
	}

	private async clearTokenRecoveryLastError(serverId: string) {
		const existing = this.lastDiscoverErrors.get(serverId) ?? null
		const connection = this.manager.mcpConnections[serverId]
		const liveMessage = connection?.connectionError ?? null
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
				at: new Date().toISOString(),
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
		this.lastDiscoverErrors.delete(serverId)
		await this.persistTokenRecoveryLastError(serverId, null)
	}

	private async ensureTokenRecoveryDisconnectedEpisode(serverId: string) {
		const row = this.manager
			.listServers()
			.find((server) => server.id === serverId)
		if (!row) return
		const previous = await this.readEpisode(serverId)
		const decision = observeMcpConnectionState({
			previous: episodeAsPreviouslyReady(previous),
			currentState: this.connectionStateFor(serverId),
			retryCompleted: true,
			createEpisodeId: () => crypto.randomUUID(),
		})
		await this.writeEpisode(
			serverId,
			decision.next,
			decision.event
				? {
						topic: decision.event.topic,
						eventId: crypto.randomUUID(),
						episodeId: decision.event.episodeId,
						serverId,
						serverName: row.name,
						state: this.connectionStateFor(serverId),
						previousState: decision.event.previousState,
						observedAt: new Date().toISOString(),
					}
				: undefined,
		)
	}

	private async stampTokenRecoveryIfAuthenticating(
		serverId: string,
		beforeTokens?: McpOAuthTokenPresence,
	) {
		const result = this.buildConnectResult(serverId)
		if (result.state !== 'authenticating') {
			if (result.state === 'ready') {
				await this.stampMissingRefreshGrantIfReady(serverId)
			}
			await this.readTokenPresence(serverId)
			return
		}
		const after = await this.readTokenPresence(serverId)
		const before = beforeTokens ?? after
		const episode = await this.readEpisode(serverId)
		const existing = this.lastDiscoverErrors.get(serverId) ?? null
		if (existing && isMcpOAuthTokenRecoveryLastError(existing)) {
			// Keep last_error while still authenticating, even if a refresh
			// token remains after saveTokens merge. Clear only on ready.
			const connection = this.manager.mcpConnections[serverId]
			if (connection) connection.connectionError = existing.message
			if (
				shouldQueueMcpTokenRecoveryDisconnected({
					wasReady: episode.wasReady,
					presence: before,
					hasTokenRecoveryLastError: true,
				})
			) {
				await this.ensureTokenRecoveryDisconnectedEpisode(serverId)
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
		const row = this.manager
			.listServers()
			.find((server) => server.id === serverId)
		const lastError = buildMcpOAuthTokenRecoveryLastError({
			authUrl: result.authUrl,
			mcpEndpoint: row?.server_url ?? null,
			hadRefreshToken: before.hasRefreshToken,
			stillHasRefreshToken: after.hasRefreshToken,
		})
		const connection = this.manager.mcpConnections[serverId]
		if (connection) connection.connectionError = lastError.message
		this.lastDiscoverErrors.set(serverId, lastError)
		await this.persistTokenRecoveryLastError(serverId, lastError)
		if (
			shouldQueueMcpTokenRecoveryDisconnected({
				wasReady: episode.wasReady,
				presence: before,
				hasTokenRecoveryLastError: true,
			})
		) {
			await this.ensureTokenRecoveryDisconnectedEpisode(serverId)
		}
		console.warn('mcp oauth token recovery parked authenticating', {
			attemptId: lastError.attemptId,
			serverId,
			hadRefreshToken: before.hasRefreshToken,
			stillHasRefreshToken: after.hasRefreshToken,
			mcpEndpoint: lastError.mcpEndpoint,
		})
	}

	private async stampMissingRefreshGrantIfReady(serverId: string) {
		const presence = await this.readTokenPresence(serverId)
		if (
			!presence.hasAccessToken &&
			!presence.hasRefreshToken &&
			isMcpOAuthBlockedSignIn(this.lastDiscoverErrors.get(serverId) ?? null)
		)
			return
		if (presence.hasRefreshToken) {
			await this.ctx.storage.delete(
				mcpOAuthRefreshGrantOmittedStorageKey(serverId),
			)
			await this.clearTokenRecoveryLastError(serverId)
			return
		}
		// Only warn when saveTokens recorded that this grant omitted an
		// advertised refresh token. An empty tokens() after a concurrent
		// refresh wipe (or invalidate) must not look like "AS never sent one".
		const omittedGrant = await this.oauthStorage.get(
			mcpOAuthRefreshGrantOmittedStorageKey(serverId),
		)
		if (!omittedGrant) {
			await this.clearTokenRecoveryLastError(serverId)
			return
		}
		if (!(await this.discoveryAdvertisesRefresh(serverId))) {
			await this.ctx.storage.delete(
				mcpOAuthRefreshGrantOmittedStorageKey(serverId),
			)
			await this.clearTokenRecoveryLastError(serverId)
			return
		}
		const existing = this.lastDiscoverErrors.get(serverId) ?? null
		if (isMcpOAuthMissingRefreshGrantLastError(existing)) return
		const row = this.manager
			.listServers()
			.find((server) => server.id === serverId)
		const lastError = buildMcpOAuthMissingRefreshGrantLastError({
			authUrl: row?.auth_url ?? null,
			mcpEndpoint: row?.server_url ?? null,
		})
		const connection = this.manager.mcpConnections[serverId]
		if (connection) connection.connectionError = lastError.message
		this.lastDiscoverErrors.set(serverId, lastError)
		await this.persistTokenRecoveryLastError(serverId, lastError)
		console.warn('mcp oauth grant omitted advertised refresh token', {
			attemptId: lastError.attemptId,
			serverId,
			mcpEndpoint: lastError.mcpEndpoint,
		})
	}

	private async discoveryAdvertisesRefresh(serverId: string) {
		const authProvider =
			this.manager.mcpConnections[serverId]?.options.transport.authProvider
		const discoveryFn = (
			authProvider as { discoveryState?: () => Promise<unknown> } | undefined
		)?.discoveryState
		if (typeof discoveryFn === 'function') {
			try {
				if (
					mcpOAuthDiscoveryAdvertisesRefresh(
						await discoveryFn.call(authProvider),
					)
				) {
					return true
				}
			} catch (error) {
				reportHandledError(
					'discovery-advertises-refresh-discovery-state',
					error,
				)
				// Fall through to stored discovery blobs.
			}
		}
		const entries = await listMcpOAuthServerRowsWithoutAttempts(
			this.oauthStorage,
			mcpServerOAuthStoragePrefix(serverId),
		)
		for (const value of entries.values()) {
			if (mcpOAuthDiscoveryAdvertisesRefresh(value)) return true
		}
		return false
	}

	private readRegisteredServerIds() {
		return this.ctx.storage.sql
			.exec<{ id: string }>(`SELECT id FROM cf_agents_mcp_servers`)
			.toArray()
			.map((row) => row.id)
	}

	private async readStagedServer(serverId: string) {
		return await this.oauthStorage.get<McpHubStagedServer>(
			mcpTransferStagingStorageKey(serverId),
		)
	}

	/** Org resource transfer planning: registered and staged server ids. */
	async listServerIdsForTransfer(): Promise<Array<string>> {
		const staged = await this.oauthStorage.list<McpHubStagedServer>({
			prefix: mcpTransferStagingStoragePrefix,
		})
		// A worker can exit after the import or lose its rollback RPC. Only
		// a terminal abort for this hub authorizes removing a leftover stage.
		const states = await mcpServerTransferStates(
			this.env.APP_DB,
			this.ctx.id.name,
			[...staged.values()].map((stage) => stage.transferId),
		)
		for (const [key, stage] of staged) {
			if (
				!stage.transferId ||
				!stage.stageId ||
				states.get(stage.transferId) !== 'aborted'
			)
				continue
			const serverId = key.slice(mcpTransferStagingStoragePrefix.length)
			const removed = await this.removeServerTransferStage(
				serverId,
				stage.stageId,
				stage.transferId,
			)
			if (removed) staged.delete(key)
		}
		return [
			...this.readRegisteredServerIds(),
			...[...staged.keys()].map((key) =>
				key.slice(mcpTransferStagingStoragePrefix.length),
			),
		]
	}

	/** Org resource transfer: this server's SDK row and every per-server key. */
	async exportServerForTransfer(input: {
		serverId: string
	}): Promise<McpHubServerTransfer | null> {
		const [row] = this.ctx.storage.sql
			.exec<McpHubServerTransfer['row']>(
				`SELECT id, name, server_url, client_id, auth_url, callback_url, server_options
				 FROM cf_agents_mcp_servers WHERE id = ?`,
				input.serverId,
			)
			.toArray()
		if (!row) return null
		const entries = await this.oauthStorage.list({
			prefix: mcpServerOAuthStoragePrefix(input.serverId),
		})
		const sidecars = await this.oauthStorage.get(
			mcpServerSidecarStorageKeys(input.serverId),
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
			permissions: mcpTransferPermissions(input.serverId, sidecars),
			entries: [...entries, ...sidecars],
		}
	}

	/**
	 * Org resource transfer: stage a server exported from another owner's hub,
	 * with its tokens, in one storage write. It is not registered, so neither
	 * this call nor a later restore dials it; that waits for
	 * {@link connectTransferredServer} after the transfer commits. Refuses a
	 * server id this hub already has.
	 */
	async importServerForTransfer(
		input: McpHubServerTransfer,
	): Promise<McpHubServerImportResult> {
		return this.serializeServerOperation(input.row.id, () =>
			this.writeServerTransferStage(input),
		)
	}

	async stageServerForTransfer(input: {
		transferId: string
		stageId: string
		transfer: McpHubServerTransfer
	}): Promise<McpHubServerImportResult> {
		const { transferId, stageId, transfer } = input
		if (!stageId || !transferId)
			throw new Error('A server transfer ID and stage ID are required.')
		return this.serializeServerOperation(transfer.row.id, () =>
			this.writeServerTransferStage(transfer, { transferId, stageId }),
		)
	}

	private async writeServerTransferStage(
		input: McpHubServerTransfer,
		stage?: { transferId: string; stageId: string },
	): Promise<McpHubServerImportResult> {
		const serverId = input.row.id
		if (this.readRegisteredServerIds().includes(serverId)) {
			return { ok: false, reason: 'already_registered' }
		}
		if (hasForeignTransferStorageKey(input))
			return { ok: false, reason: 'foreign_storage_key' }
		const values = new Map(input.entries)
		if (values.size !== input.entries.length)
			throw new Error('Duplicate MCP transfer entries.')
		const permissions = mcpTransferPermissions(serverId, values)
		assertMcpTransferPermissions(input.permissions, permissions)
		const existing = await this.readStagedServer(serverId)
		const states = await mcpServerTransferStates(
			this.env.APP_DB,
			this.ctx.id.name,
			[stage?.transferId, existing?.transferId],
		)
		if (stage && states.get(stage.transferId) !== 'staging')
			throw new Error('The MCP transfer is no longer active.')
		if (
			existing?.stageId &&
			existing.transferId &&
			states.get(existing.transferId) === 'aborted'
		) {
			await this.deleteServerTransferStage(serverId, existing)
		} else if (existing) {
			if (
				stage &&
				existing.stageId === stage.stageId &&
				existing.transferId === stage.transferId
			) {
				assertMcpTransferPermissions(existing.permissions, permissions)
				await this.verifyStagedPermissions(serverId, existing)
				return { ok: true }
			}
			return { ok: false, reason: 'already_registered' }
		}
		// Never let an import inherit orphaned restrictions. Check before the
		// atomic write so a failed read cannot strand an unacknowledged stage.
		const leftovers = await this.ctx.storage.get([
			mcpOAuthScopeLimitKey(serverId),
			mcpToolLimitKey(serverId),
		])
		if (leftovers.size) throw new Error('MCP permissions already exist.')
		const staged: McpHubStagedServer = {
			...stage,
			permissions,
			row: { ...input.row },
			keys: input.entries.map(([key]) => key),
		}
		await this.oauthStorage.put({
			...Object.fromEntries(input.entries),
			[mcpTransferStagingStorageKey(serverId)]: staged,
		})
		return { ok: true }
	}

	private async verifyStagedPermissions(
		serverId: string,
		staged: McpHubStagedServer,
	) {
		const values = await this.ctx.storage.get([
			mcpOAuthScopeLimitKey(serverId),
			mcpToolLimitKey(serverId),
		])
		const current = mcpTransferPermissions(serverId, values)
		// An import already staged by a pre-limit release can only be unscoped.
		assertMcpTransferPermissions(
			staged.permissions ?? { oauthScopes: null, allowedTools: null },
			current,
		)
		return current
	}

	/** Org resource transfer rollback: drop a staged server and its keys. */
	async discardTransferredServer(input: { serverId: string }): Promise<void> {
		await this.removeServerTransferStage(input.serverId)
	}

	async discardServerTransferStage(input: {
		serverId: string
		stageId: string
	}): Promise<void> {
		if (!input.stageId)
			throw new Error('A server transfer stage ID is required.')
		await this.removeServerTransferStage(input.serverId, input.stageId)
	}

	private async removeServerTransferStage(
		serverId: string,
		stageId?: string,
		abortedTransferId?: string,
	) {
		return this.serializeServerOperation(serverId, async () => {
			const staged = await this.readStagedServer(serverId)
			if (!staged) return true
			// An unscoped rollback can only remove an untagged stage.
			if (staged.stageId !== stageId) return false
			if (abortedTransferId) {
				// The list operation read the decision before taking this lock.
				if (staged.transferId !== abortedTransferId) return false
			} else if (staged.transferId) {
				const states = await mcpServerTransferStates(
					this.env.APP_DB,
					this.ctx.id.name,
					[staged.transferId],
				)
				const state = states.get(staged.transferId)
				if (state !== 'staging' && state !== 'aborted') return false
			}
			await this.deleteServerTransferStage(serverId, staged)
			return true
		})
	}

	private async deleteServerTransferStage(
		serverId: string,
		staged: McpHubStagedServer,
	) {
		await this.ctx.storage.delete([
			mcpTransferStagingStorageKey(serverId),
			...staged.keys,
		])
		this.toolLimits.delete(serverId)
	}

	/** Org resource transfer, after commit: register and dial a staged server. */
	async connectTransferredServer(input: {
		serverId: string
	}): Promise<McpHubConnectResult> {
		await this.ensureRestored()
		return this.serializeServerOperation(input.serverId, async () => {
			const serverId = input.serverId
			const staged = await this.readStagedServer(serverId)
			if (!staged) {
				throw new Error(`MCP server "${serverId}" is not staged.`)
			}
			if (staged.transferId) {
				const states = await mcpServerTransferStates(
					this.env.APP_DB,
					this.ctx.id.name,
					[staged.transferId],
				)
				if (states.get(staged.transferId) !== 'committed')
					throw new Error('The MCP transfer has not committed.')
			}
			const { allowedTools, oauthScopes } = await this.verifyStagedPermissions(
				serverId,
				staged,
			)
			const sealed = await this.readSealedPreRegisteredOAuthClient(serverId)
			if (sealed) this.preRegisteredClientIds.set(serverId, sealed.clientId)
			if (allowedTools) this.toolLimits.set(serverId, new Set(allowedTools))
			else this.toolLimits.delete(serverId)
			await this.loadStaticTransportHeaders(serverId)
			await this.hydrateTokenRecoveryErrors()
			this.operationallyRestored = true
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
			const authProvider = this.createAuthProvider(staged.row.callback_url)
			authProvider.serverId = serverId
			if (staged.row.client_id) authProvider.clientId = staged.row.client_id
			this.tokenPresence.delete(serverId)
			this.savedRequests.set(
				serverId,
				oauthScopes ? mcpOAuthScopeSummary(oauthScopes, null) : null,
			)
			this.registrations.set(serverId, Symbol())
			await this.features.resetRegistration(serverId)
			await this.manager.registerServer(serverId, {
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
			})
			await this.ctx.storage.delete(mcpTransferStagingStorageKey(serverId))
			const connection = this.manager.mcpConnections[serverId]
			if (staged.row.auth_url && connection) {
				// Same as the SDK restore path: a pending authorization waits for its
				// callback instead of dialing the server.
				connection.connectionState = 'authenticating'
			} else {
				await this.connectUsingStoredOAuthTokens(serverId)
			}
			await this.observeServer({ serverId, serverName: staged.row.name })
			return this.finalizeConnectResult(serverId)
		})
	}

	/**
	 * Org resource transfer, after commit: drop a moved server and all its
	 * keys from the source hub. An isolate that has not restored yet deletes
	 * the row directly, because restoring would dial the server first and
	 * could rotate the tokens the target hub now holds.
	 */
	async removeServerForTransfer(input: { serverId: string }): Promise<void> {
		if (this.restored) {
			await this.removeServer(input)
		} else {
			this.ctx.storage.sql.exec(
				`DELETE FROM cf_agents_mcp_servers WHERE id = ?`,
				input.serverId,
			)
		}
		const oauthEntries = await this.ctx.storage.list({
			prefix: mcpServerOAuthStoragePrefix(input.serverId),
		})
		await this.ctx.storage.delete([
			...oauthEntries.keys(),
			...mcpServerSidecarStorageKeys(input.serverId),
		])
	}

	/** Close all connections and wipe stored servers, tokens, and OAuth state. */
	async purgeForAccountDeletion(): Promise<void> {
		try {
			await this.features.closeAllListens()
			await this.manager.closeAllConnections()
		} catch (error) {
			reportHandledError('purge-for-account-deletion-close-connections', error)
			// Connections that fail to close cleanly must not block deletion.
		}
		this.restored = null
		this.operationallyRestored = false
		this.preRegisteredClients.clear()
		this.preRegisteredClientIds.clear()
		this.registrations.clear()
		this.savedRequests.clear()
		this.tokenPresence.clear()
		this.toolLimits.clear()
		this.staticTransportHeaders.clear()
		await this.ctx.storage.deleteAll()
	}
}

export const McpClientHub = Sentry.instrumentDurableObjectWithSentry(
	(env: Env) => buildSentryOptions(env),
	McpClientHubBase,
)

export type McpClientHub = InstanceType<typeof McpClientHub>
