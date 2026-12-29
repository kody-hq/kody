import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { isMcpCallEnvelope, type McpCallEnvelope } from './call-envelope.ts'
import {
	parseMcpInputUrlPlaceholder,
	type McpHubCaller,
	type McpHubOperation,
	type McpHubOperationResult,
} from './hub-operations.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { PromiseLruCache } from '#worker/package-registry/published-package-cache.ts'
import { mcpClientHubDurableObjectName } from '#worker/user-scoped-durable-object-name.ts'
import type { McpServerConnectionEvent } from './connection-episodes.ts'
import type { McpOAuthAttemptActor } from './oauth-attempt.ts'
import type { SealedMcpPreRegisteredOAuthClient } from './preregistered-oauth-client.ts'
import type {
	McpClientHubSnapshot,
	McpHubAddServer,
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
	addServer(
		input: McpHubAddServer & {
			oauthScopes?: Array<string>
			allowedTools?: Array<string>
		},
	): Promise<McpServerConnectResult>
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
		caller?: McpHubCaller
		resume?: string
		responses?: unknown
	},
): Promise<CallToolResult | McpCallEnvelope> {
	const stub = getMcpClientHubStub(input)
	try {
		const result = (await withDeadline(
			{
				label: 'stub.call_tool',
				timeoutMs: outboundTimeoutMs.durableObjectLongWork,
			},
			() =>
				stub.callTool({
					serverId: input.serverId,
					toolName: input.toolName,
					args: input.args,
					...(input.caller ? { caller: input.caller } : {}),
					...(input.resume !== undefined ? { resume: input.resume } : {}),
					...(input.responses !== undefined
						? { responses: input.responses }
						: {}),
				}),
		)) as CallToolResult | McpCallEnvelope
		await saveReadSnapshot(input, stub)
		await emitPendingConnectionEvents(input, stub)
		return await withKodyInputUrls(input, result)
	} catch (error) {
		invalidateMcpClientHubSnapshotCache(input)
		await saveReadSnapshot(input, stub)
		await emitPendingConnectionEvents(input, stub)
		throw error
	}
}

/**
 * Prompts, resources, watches, change polls, tasks and events on a
 * connected server. Like `callMcpServerTool`, only `resolveCredential`
 * may call this, and it audits nothing itself.
 */
export async function operateMcpServer(
	input: McpClientHubClientInput & {
		serverId: string
		caller: McpHubCaller
		operation: McpHubOperation
	},
): Promise<McpHubOperationResult> {
	const stub = getMcpClientHubStub(input)
	const result = (await withDeadline(
		{
			label: 'stub.operate',
			timeoutMs: outboundTimeoutMs.durableObjectLongWork,
		},
		() =>
			stub.operate({
				serverId: input.serverId,
				caller: input.caller,
				operation: input.operation,
			}),
	)) as McpHubOperationResult
	return await withKodyInputUrls(input, result)
}

/** Ask the hub to re-read which packages watch its servers. Best effort. */
export async function reconcileMcpPackageWatches(
	input: McpClientHubClientInput & {
		/**
		 * Set when a server itself changed. The hub is then asked even with
		 * no enabled server left, so it drops the watches of the last one.
		 */
		serverChanged?: boolean
	},
) {
	if (!input.env.MCP_CLIENT_HUB || !input.env.APP_DB) return
	try {
		if (!input.serverChanged) {
			// An org with no MCP servers has no hub worth waking.
			const { listEnabledMcpServerSettingRows } =
				await import('./settings-repo.ts')
			const servers = await listEnabledMcpServerSettingRows({
				db: input.env.APP_DB,
				userId: input.userId,
			})
			if (servers.length === 0) return
		}
		await withDeadline(
			{
				label: 'stub.reconcile_package_watches',
				timeoutMs: outboundTimeoutMs.durableObjectLongWork,
			},
			() => getMcpClientHubStub(input).reconcilePackageWatches(),
		)
	} catch (error) {
		console.warn('mcp-package-watch-reconcile-failed', error)
	}
}

/** Reads a body, and stops as soon as it is larger than the limit. */
async function readBodyUpTo(request: Request, maxBytes: number) {
	const declared = Number(request.headers.get('content-length') ?? '0')
	if (declared > maxBytes) return null
	const reader = request.body?.getReader()
	if (!reader) return new ArrayBuffer(0)
	const chunks: Array<Uint8Array> = []
	let size = 0
	for (;;) {
		const { done, value } = await reader.read()
		if (done) break
		size += value.byteLength
		if (size > maxBytes) {
			await reader.cancel()
			return null
		}
		chunks.push(value)
	}
	const body = new Uint8Array(size)
	let offset = 0
	for (const chunk of chunks) {
		body.set(chunk, offset)
		offset += chunk.byteLength
	}
	return body.buffer
}

/**
 * Hands a remote server's event post to the hub that issued the secret.
 * The body is limited before it crosses, and the hub checks the signature.
 */
export async function receiveMcpEventWebhook(input: {
	env: Env
	ownerId: string
	serverId: string
	request: Request
}) {
	const body = await readBodyUpTo(input.request, mcpEventWebhookMaxBytes)
	if (!body) return new Response(null, { status: 413 })
	const result = await withDeadline(
		{
			label: 'stub.receive_event_webhook',
			timeoutMs: outboundTimeoutMs.durableObjectLongWork,
		},
		() =>
			getMcpClientHubStub({
				env: input.env,
				userId: input.ownerId as OwnerId,
			}).receiveEventWebhook({
				serverId: input.serverId,
				method: input.request.method,
				headers: [...input.request.headers.entries()],
				body,
			}),
	)
	return new Response(result.body || null, {
		status: result.status,
		headers: result.headers as Array<[string, string]>,
	})
}

const mcpEventWebhookMaxBytes = 256 * 1024

/** The provider URL behind a URL-mode input request, for the Kody page. */
export async function readMcpInputUrl(
	input: McpClientHubClientInput & { serverId: string; id: string },
) {
	return await withDeadline(
		{
			label: 'stub.read_input_url',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() =>
			getMcpClientHubStub(input).readInputUrl({
				serverId: input.serverId,
				id: input.id,
			}),
	)
}

/**
 * The hub names a URL-mode input page without knowing the org's address.
 * This turns that name into the Kody page link the caller sees. The
 * provider URL never leaves the hub on this path.
 */
async function withKodyInputUrls<T>(
	input: McpClientHubClientInput,
	result: T,
): Promise<T> {
	if (!isMcpCallEnvelope(result)) return result
	const body = result.__mcpCall
	if (body.status !== 'input_required') return result
	const requests = Object.values(body.requests)
	if (!requests.some((request) => request.mode === 'url')) return result
	const [{ getAppBaseUrl }, { readSignupOrgSlug }, { orgSectionRestPath }] =
		await Promise.all([
			import('#worker/app-base-url.ts'),
			import('#worker/orgs/signup-org-slug.ts'),
			import('#universal/org-section-hrefs.ts'),
		])
	const slug = await readSignupOrgSlug(input.env.APP_DB, input.userId)
	const baseUrl = getAppBaseUrl({ env: input.env })
	for (const request of requests) {
		if (request.mode !== 'url') continue
		const placeholder = parseMcpInputUrlPlaceholder(request.url)
		if (!placeholder || !slug) {
			throw new Error('This input request has no Kody page.')
		}
		request.url = new URL(
			orgSectionRestPath(
				slug,
				'mcp-servers',
				`${placeholder.serverId}/input/${placeholder.id}`,
			),
			baseUrl,
		).toString()
	}
	return result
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
					// An older platform worker must not silently ignore a limit.
					() => {
						if (addInput.allowedTools !== undefined)
							return stub.addToolLimitedServer({
								...addInput,
								allowedTools: addInput.allowedTools,
							})
						return addInput.oauthScopes
							? stub.addScopedServer({
									...addInput,
									oauthScopes: addInput.oauthScopes,
								})
							: stub.addServer(addInput)
					},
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
