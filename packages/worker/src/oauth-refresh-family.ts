import { AsyncLocalStorage } from 'node:async_hooks'
import { isolateCollection } from '@kody-internal/shared/isolate-state.ts'
import { RefreshWindow } from './oauth-refresh-window.ts'
import { timingSafeEqualBytes } from '@kody-internal/shared/timing-safe.ts'
import { mediaType } from '@kody-internal/shared/media-type.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import * as Sentry from '@sentry/cloudflare'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import {
	decryptSecretValue,
	encryptSecretValue,
} from '#worker/secrets/crypto.ts'
import { isCloudflareKvTransientHttpErrorMessage } from './cloudflare-kv-platform-error.ts'
import { rememberCimdLastKnownGood } from './oauth-cimd-last-known-good.ts'
import { runWithTokenRequestClientId } from './oauth-provider-error-log.ts'
import { runInKeyedLockChain } from './keyed-lock-chain.ts'
import { runSingleUseAuthorizationCodeExchange } from './oauth-authorization-code-claim.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { oauthErrorResponse } from '#worker/oauth-device/oauth-errors.ts'
import { parseScopedMcpResource } from '#worker/orgs/oauth-authorize.ts'
import {
	grantAccessAuditReason,
	readGrantOrgSlug,
	readGrantProfileId,
	readOrgAccessClaim,
} from '#worker/orgs/oauth-grant.ts'
import { singleWorkspaceRefreshError } from '#worker/orgs/oauth-connection.ts'
import { readEffectiveOrgAccess } from '#worker/orgs/oauth-org-access-lifecycle.ts'
import {
	resolveCallOrg,
	callOrgErrorMessages,
} from '#worker/orgs/resolve-call-org.ts'
import { auditDatabaseFromEnv, deferAuditEvent } from '#worker/audit-log.ts'
import { discardUnreadRequestBody } from '#worker/request-body.ts'

/**
 * MCP hosts on one machine often share a stored OAuth client but keep their
 * own in-memory refresh token. The provider rotates on every refresh and only
 * keeps a 1-deep previous token; reusing that previous token mints a *new*
 * refresh token and silently invalidates the sibling that already received
 * the current one (`RT1→RT2`, `RT1→RT3`, `RT2→invalid_grant`).
 *
 * Kody keeps an encrypted snapshot of the current family tokens, bound to the
 * client (id plus a hash of its secret) that rotated them. Reuse of the
 * consumed refresh token is idempotent only within a short window after the
 * rotation and only for that same client: it returns the current tokens
 * without rotating. Any other presentation of a consumed token (another
 * client, no client, or after the window) is `invalid_grant` here and never
 * reaches the provider, which would otherwise mint a fresh family from its
 * 1-deep previous token. Tokens outside that family do not mint.
 * Previous-token reuse is read-only and skips the isolate lock so a
 * current-token rotation cannot invalidate a sibling that still holds the
 * previous token. Provider rotation for one user/grant pair
 * runs one at a time in this isolate; waiters retry reuse from an in-memory
 * snapshot written on persist so they do not depend on Workers KV seeing the
 * new keys. See `docs/contributing/architecture/authentication.md`.
 */

const mcpOAuthRefreshFamilyReuseWindowSeconds = 120

const refreshFamilySnapshotKeyPrefix =
	'derived-cache:v1:mcp-oauth-refresh-family:'
const refreshFamilyReplayKeyPrefix =
	'derived-cache:v1:mcp-oauth-refresh-replay:'

type RefreshFamilyActionKind =
	| 'return-snapshot'
	| 'return-replay'
	| 'reject-consumed'
	| 'pass-through'

export type RefreshFamilyAction = { kind: RefreshFamilyActionKind }

export type RefreshFamilyGrantIds = {
	clientId?: string
	metadata?: unknown
	currentRefreshTokenHash?: string
	previousRefreshTokenHash?: string
}

/** Client credentials presented on a token request (`clientSecretHash` null for public clients). */
export type RefreshFamilyClient = {
	clientId: string
	clientSecretHash: string | null
}

export type RefreshFamilySnapshot = {
	userId: string
	grantId: string
	clientId?: string
	clientSecretHash?: string | null
	rotatedAt?: number
	currentRefreshTokenHash: string
	refreshToken: string
	accessToken: string
	accessExpiresAt: number
	tokenType: string
	scope: string
	resource?: string
}

type StoredGrantRecord = {
	clientId?: string
	metadata?: unknown
	refreshTokenId?: string
	previousRefreshTokenId?: string
}

type TokenResponseBody = {
	access_token?: unknown
	refresh_token?: unknown
	token_type?: unknown
	expires_in?: unknown
	scope?: unknown
	resource?: unknown
}

type RefreshWorkspaceMetadata = {
	orgAccess: { mode: 'single'; orgId: string }
	orgSlug?: string
	profileId?: string
}

const authenticatedRefresh = new AsyncLocalStorage<{
	metadata?: RefreshWorkspaceMetadata
	requestedOrgSlug?: string
}>()

export async function validateMcpOAuthRefresh(
	env: Env,
	personId: string,
	grantId: string,
	props: unknown,
) {
	const refresh = authenticatedRefresh.getStore()
	const claim = readOrgAccessClaim(props)
	if (refresh && claim?.mode === 'single') {
		const profileId = readGrantProfileId(props)
		const orgSlug = readGrantOrgSlug(props)
		refresh.metadata = {
			orgAccess: claim,
			...(orgSlug ? { orgSlug } : {}),
			...(profileId !== null ? { profileId } : {}),
		}
	}
	const error = await singleWorkspaceRefreshError(
		env,
		personId,
		props,
		refresh?.requestedOrgSlug,
	)
	if (error?.code === 'invalid_grant')
		markRefreshFamilyForgotten(refreshFamilyGrantLockKey(personId, grantId))
	return error
}

export function mcpOAuthRefreshFamilySnapshotKey(
	userId: string,
	grantId: string,
) {
	return `${refreshFamilySnapshotKeyPrefix}${userId}:${grantId}`
}

/** Every refresh-family snapshot and replay key the user owns (account deletion). */
export function mcpOAuthRefreshFamilyUserKvPrefixes(userId: string) {
	return [
		`${refreshFamilySnapshotKeyPrefix}${userId}:`,
		`${refreshFamilyReplayKeyPrefix}${userId}:`,
	]
}

export function mcpOAuthRefreshFamilyReplayKey(
	userId: string,
	grantId: string,
	tokenHash: string,
) {
	return `${refreshFamilyReplayKeyPrefix}${userId}:${grantId}:${tokenHash}`
}

export function parseOAuthRefreshToken(token: string) {
	const parts = token.split(':')
	const userId = parts[0]
	const grantId = parts[1]
	if (
		parts.length !== 3 ||
		!userId ||
		!grantId ||
		parts.some((part) => part.length === 0)
	) {
		return null
	}
	return { userId, grantId }
}

export async function hashOAuthToken(token: string) {
	const digest = await crypto.subtle.digest(
		'SHA-256',
		new TextEncoder().encode(token),
	)
	return Array.from(new Uint8Array(digest))
		.map((byte) => byte.toString(16).padStart(2, '0'))
		.join('')
}

const hashTextEncoder = new TextEncoder()

function hashesMatch(
	left: string | null | undefined,
	right: string | null | undefined,
) {
	if (typeof left !== 'string' || typeof right !== 'string') return false
	return timingSafeEqualBytes(
		hashTextEncoder.encode(left),
		hashTextEncoder.encode(right),
	)
}

function clientMayReuseFamily(input: {
	family: RefreshFamilySnapshot
	grant: RefreshFamilyGrantIds
	client: RefreshFamilyClient | null
	nowSeconds: number
}) {
	const { family, grant, client } = input
	if (!client || typeof family.clientId !== 'string') return false
	if (family.clientId !== client.clientId) return false
	if (grant.clientId !== undefined && grant.clientId !== client.clientId) {
		return false
	}
	const familySecretHash = family.clientSecretHash ?? null
	if ((familySecretHash === null) !== (client.clientSecretHash === null)) {
		return false
	}
	if (
		familySecretHash !== null &&
		!hashesMatch(familySecretHash, client.clientSecretHash)
	) {
		return false
	}
	if (typeof family.rotatedAt !== 'number') return false
	const age = input.nowSeconds - family.rotatedAt
	return age >= 0 && age <= mcpOAuthRefreshFamilyReuseWindowSeconds
}

export function decideRefreshFamilyAction(input: {
	presentedHash: string
	grant: RefreshFamilyGrantIds | null
	snapshot: RefreshFamilySnapshot | null
	replay: RefreshFamilySnapshot | null
	client: RefreshFamilyClient | null
	nowSeconds: number
}): RefreshFamilyAction {
	const { grant } = input
	if (!grant) return { kind: 'pass-through' }
	if (hashesMatch(input.presentedHash, grant.currentRefreshTokenHash)) {
		return { kind: 'pass-through' }
	}
	const replayIsCurrentFamily =
		input.replay !== null &&
		input.replay.currentRefreshTokenHash === grant.currentRefreshTokenHash
	const presentedIsPrevious = hashesMatch(
		input.presentedHash,
		grant.previousRefreshTokenHash,
	)
	if (!replayIsCurrentFamily && !presentedIsPrevious) {
		return { kind: 'pass-through' }
	}
	const mayReuse = (family: RefreshFamilySnapshot) =>
		clientMayReuseFamily({
			family,
			grant,
			client: input.client,
			nowSeconds: input.nowSeconds,
		})
	if (replayIsCurrentFamily && input.replay && mayReuse(input.replay)) {
		return { kind: 'return-replay' }
	}
	if (
		presentedIsPrevious &&
		input.snapshot !== null &&
		input.snapshot.currentRefreshTokenHash === grant.currentRefreshTokenHash &&
		mayReuse(input.snapshot)
	) {
		return { kind: 'return-snapshot' }
	}
	return { kind: 'reject-consumed' }
}

// A lock chain, not a memo: an entrant whose request ended rejects for later
// waiters, which `runInKeyedLockChain` treats as released.
// oxlint-disable-next-line kody-custom/no-isolate-promise-memo
const refreshFamilyGrantLocks = new Map<string, Set<Promise<void>>>()

type RefreshFamilyMemoryRecord = {
	snapshot: RefreshFamilySnapshot
	grant: RefreshFamilyGrantIds
	replays: Map<string, RefreshFamilySnapshot>
}

// Retain bearer material only for the reuse interval. A smaller hash-only
// record bridges a stale grant read just after expiry. Revocation markers
// likewise need only cover the overlap with cached snapshots.
const refreshFamilyMemory = isolateCollection(
	new RefreshWindow<RefreshFamilyMemoryRecord>(
		mcpOAuthRefreshFamilyReuseWindowSeconds,
		512,
	),
)
const recentlyConsumed = isolateCollection(
	new RefreshWindow<string>(2 * mcpOAuthRefreshFamilyReuseWindowSeconds, 2048),
)
const refreshFamilyForgotten = isolateCollection(
	new RefreshWindow<true>(mcpOAuthRefreshFamilyReuseWindowSeconds, 2048),
)
function refreshNowSeconds() {
	return Math.floor(Date.now() / 1000)
}

function refreshFamilyGrantLockKey(userId: string, grantId: string) {
	return `${userId}:${grantId}`
}

function rememberRefreshFamily(
	snapshot: RefreshFamilySnapshot,
	presentedHash: string | null,
	metadata?: RefreshWorkspaceMetadata,
) {
	const key = refreshFamilyGrantLockKey(snapshot.userId, snapshot.grantId)
	const now = refreshNowSeconds()
	if (refreshFamilyForgotten.get(key, now)) return
	const existing = refreshFamilyMemory.get(key, now)
	if (presentedHash) recentlyConsumed.set(key, presentedHash, now)
	const replays = new Map<string, RefreshFamilySnapshot>()
	if (presentedHash) {
		replays.set(presentedHash, snapshot)
	}
	refreshFamilyMemory.set(
		key,
		{
			snapshot,
			grant: {
				clientId: snapshot.clientId,
				metadata,
				currentRefreshTokenHash: snapshot.currentRefreshTokenHash,
				previousRefreshTokenHash:
					presentedHash ?? existing?.grant.previousRefreshTokenHash,
			},
			replays,
		},
		snapshot.rotatedAt ?? now,
	)
}

export async function forgetRefreshFamilyGrant(
	userId: string,
	grantId: string,
) {
	const key = refreshFamilyGrantLockKey(userId, grantId)
	markRefreshFamilyForgotten(key)
	await withRefreshFamilyGrantLock(userId, grantId, async () => {
		markRefreshFamilyForgotten(key)
	})
}

function markRefreshFamilyForgotten(key: string) {
	refreshFamilyForgotten.set(key, true, refreshNowSeconds())
	recentlyConsumed.delete(key)
	refreshFamilyMemory.delete(key)
}

function resolveRefreshFamilyViews(input: {
	presentedHash: string
	memory: RefreshFamilyMemoryRecord | null
	kvGrant: RefreshFamilyGrantIds | null
	kvSnapshot: RefreshFamilySnapshot | null
	kvReplay: RefreshFamilySnapshot | null
}) {
	const memory = input.memory
	if (!memory) {
		return {
			grant: input.kvGrant,
			snapshot: input.kvSnapshot,
			replay: input.kvReplay,
		}
	}
	const memoryReplay = memory.replays.get(input.presentedHash) ?? null
	if (!input.kvGrant) {
		return {
			grant: memory.grant,
			snapshot: memory.snapshot,
			replay: memoryReplay ?? input.kvReplay,
		}
	}
	if (
		memory.grant.currentRefreshTokenHash ===
		input.kvGrant.currentRefreshTokenHash
	) {
		return {
			grant: input.kvGrant,
			snapshot: memory.snapshot,
			replay: memoryReplay ?? input.kvReplay,
		}
	}
	if (
		memory.grant.currentRefreshTokenHash ===
		input.kvGrant.previousRefreshTokenHash
	) {
		return {
			grant: input.kvGrant,
			snapshot: input.kvSnapshot,
			replay: input.kvReplay,
		}
	}
	if (
		input.kvGrant.currentRefreshTokenHash ===
			memory.grant.previousRefreshTokenHash ||
		hashesMatch(input.kvGrant.currentRefreshTokenHash, input.presentedHash)
	) {
		return {
			grant: memory.grant,
			snapshot: memory.snapshot,
			replay: memoryReplay ?? input.kvReplay,
		}
	}
	return {
		grant: input.kvGrant,
		snapshot: input.kvSnapshot,
		replay: input.kvReplay,
	}
}

function withRefreshFamilyGrantLock<T>(
	userId: string,
	grantId: string,
	work: () => Promise<T>,
): Promise<T> {
	return runInKeyedLockChain({
		locks: refreshFamilyGrantLocks,
		key: refreshFamilyGrantLockKey(userId, grantId),
		work,
	})
}

export async function handleMcpOAuthTokenRequest(input: {
	request: Request
	env: Env
	fetchProvider: (request: Request, env?: Env) => Promise<Response>
}) {
	const formData = await input.request
		.clone()
		.formData()
		.catch((error: unknown) => {
			reportHandledError('handle-mcp-oauth-token-request-form', error)
			return null
		})
	// Token error reports get the public client_id from here (the provider
	// does not pass them the request, and its body is consumed by then).
	return runWithTokenRequestClientId(
		readFormString(formData?.get('client_id')),
		() => routeMcpOAuthTokenRequest(input, formData),
	)
}

async function routeMcpOAuthTokenRequest(
	input: {
		request: Request
		env: Env
		fetchProvider: (request: Request, env?: Env) => Promise<Response>
	},
	formData: FormData | null,
) {
	const grantType = readFormString(formData?.get('grant_type'))
	let requestedOrgSlug: string | undefined
	if (
		formData &&
		mediaType(input.request.headers.get('Content-Type')) ===
			'application/x-www-form-urlencoded' &&
		(grantType === 'authorization_code' || grantType === 'refresh_token')
	) {
		const [resource, ...otherResources] = formData.getAll('resource')
		const scoped =
			typeof resource === 'string' && otherResources.length === 0
				? parseScopedMcpResource(
						resource,
						getAppBaseUrl({ env: input.env, requestUrl: input.request.url }),
					)
				: null
		if (scoped) {
			const credential = readFormString(
				formData.get(
					grantType === 'authorization_code' ? 'code' : 'refresh_token',
				),
			)
			const parts = credential ? parseOAuthRefreshToken(credential) : null
			const grant =
				parts &&
				(await input.env.OAUTH_KV.get<{ metadata?: unknown }>(
					`grant:${parts.userId}:${parts.grantId}`,
					{ type: 'json' },
				))
			const claim =
				parts &&
				(await readEffectiveOrgAccess(
					input.env.APP_DB,
					parts.userId,
					grant?.metadata,
				))
			await discardUnreadRequestBody(input.request)
			if (!parts || !claim) {
				return {
					response: addOAuthTokenCorsHeaders(
						oauthErrorResponse(
							'invalid_grant',
							'The OAuth grant is no longer valid.',
						),
						input.request,
					),
					grantType,
				}
			}
			if (grantType === 'refresh_token' && claim.mode === 'single') {
				requestedOrgSlug = scoped.orgSlug
			} else {
				const requested = await resolveCallOrg({
					db: input.env.APP_DB,
					personId: parts.userId,
					claim,
					pinnedSlug: scoped.orgSlug,
				})
				if ('code' in requested) {
					return {
						response: addOAuthTokenCorsHeaders(
							oauthErrorResponse(
								requested.code === 'org_requires_dedicated_connection'
									? requested.code
									: 'invalid_target',
								callOrgErrorMessages[requested.code],
							),
							input.request,
						),
						grantType,
					}
				}
			}
			formData.set('resource', scoped.canonicalResource)
			const body = new URLSearchParams()
			for (const [key, value] of formData) {
				if (typeof value === 'string') body.append(key, value)
			}
			const headers = new Headers(input.request.headers)
			headers.delete('Content-Length')
			input = {
				...input,
				request: new Request(input.request.url, {
					method: 'POST',
					headers,
					body,
				}),
			}
		}
	}
	if (grantType === 'refresh_token' && formData) {
		const presented = readFormString(formData.get('refresh_token'))
		const parsed = presented ? parseOAuthRefreshToken(presented) : null
		if (parsed) {
			const reuseResponse = await tryRefreshFamilyReuse({
				env: input.env,
				request: input.request,
				formData,
				requestedOrgSlug,
			})
			if (reuseResponse) {
				return {
					response: addOAuthTokenCorsHeaders(reuseResponse, input.request),
					grantType,
				}
			}
			return withRefreshFamilyGrantLock(parsed.userId, parsed.grantId, () =>
				completeMcpOAuthTokenRequest(
					input,
					formData,
					grantType,
					requestedOrgSlug,
				),
			)
		}
	}
	if (grantType === 'authorization_code' && formData) {
		const code = readFormString(formData.get('code'))
		return completeMcpOAuthTokenRequest(
			{
				...input,
				fetchProvider: (providerRequest) =>
					runSingleUseAuthorizationCodeExchange({
						env: input.env,
						code,
						exchange: (providerEnv) =>
							input.fetchProvider(providerRequest, providerEnv),
						decorateRejection: (response) =>
							addOAuthTokenCorsHeaders(response, input.request),
					}),
			},
			formData,
			grantType,
		)
	}
	return completeMcpOAuthTokenRequest(input, formData, grantType)
}

async function completeMcpOAuthTokenRequest(
	input: {
		request: Request
		env: Env
		fetchProvider: (request: Request, env?: Env) => Promise<Response>
	},
	formData: FormData | null,
	grantType: string | null,
	requestedOrgSlug?: string,
) {
	if (grantType === 'refresh_token' && formData) {
		const reuseResponse = await tryRefreshFamilyReuse({
			env: input.env,
			request: input.request,
			formData,
			requestedOrgSlug,
		})
		if (reuseResponse) {
			return {
				response: addOAuthTokenCorsHeaders(reuseResponse, input.request),
				grantType,
			}
		}
	}
	const refresh: {
		metadata?: RefreshWorkspaceMetadata
		requestedOrgSlug?: string
	} = { requestedOrgSlug }
	const response = await (grantType === 'refresh_token'
		? authenticatedRefresh.run(refresh, () =>
				input.fetchProvider(input.request),
			)
		: input.fetchProvider(input.request))
	if (response.ok) {
		// A CIMD document that resolved live for this token request becomes the
		// last known good copy (oauth-cimd-last-known-good.ts). Rejected token
		// requests never write it.
		await rememberCimdLastKnownGood({
			env: input.env,
			clientId: readFormString(formData?.get('client_id')),
		})
		await persistRefreshFamilyBestEffort({
			env: input.env,
			response,
			metadata: refresh.metadata,
			client: formData
				? await readPresentedClient(input.request, formData)
				: null,
			presentedRefreshToken:
				grantType === 'refresh_token'
					? readFormString(formData?.get('refresh_token'))
					: null,
		})
	}
	return { response, grantType }
}

function readFormString(value: FormDataEntryValue | null | undefined) {
	return typeof value === 'string' && value.length > 0 ? value : null
}

function readBasicClientCredentials(header: string | null) {
	if (!header) return { kind: 'none' } as const
	const match = /^basic[ \t]+(\S+)\s*$/i.exec(header)
	if (!match) {
		return /^basic(?:[ \t]|$)/i.test(header)
			? ({ kind: 'malformed' } as const)
			: ({ kind: 'none' } as const)
	}
	try {
		const credentials = atob(match[1] ?? '')
		const separator = credentials.indexOf(':')
		if (separator === -1) return { kind: 'malformed' } as const
		const decode = (value: string) =>
			decodeURIComponent(value.replace(/\+/g, ' '))
		return {
			kind: 'credentials',
			clientId: decode(credentials.slice(0, separator)),
			clientSecret: decode(credentials.slice(separator + 1)),
		} as const
	} catch {
		return { kind: 'malformed' } as const
	}
}

/**
 * The client a token request authenticates as, mirroring the provider's
 * Basic-or-body rules. Null when no client is named or the credentials are
 * ambiguous, so refresh-family reuse is never granted on them.
 */
async function readPresentedClient(
	request: Request,
	formData: FormData,
): Promise<RefreshFamilyClient | null> {
	const basic = readBasicClientCredentials(request.headers.get('Authorization'))
	if (basic.kind === 'malformed') return null
	if (basic.kind === 'credentials') {
		if (formData.has('client_id') || formData.has('client_secret')) return null
		if (!basic.clientId || !basic.clientSecret) return null
		return {
			clientId: basic.clientId,
			clientSecretHash: await hashOAuthToken(basic.clientSecret),
		}
	}
	const clientId = readFormString(formData.get('client_id'))
	if (!clientId) return null
	if (!formData.has('client_secret')) {
		return { clientId, clientSecretHash: null }
	}
	const clientSecret = readFormString(formData.get('client_secret'))
	if (!clientSecret) return null
	return { clientId, clientSecretHash: await hashOAuthToken(clientSecret) }
}

function createConsumedRefreshTokenResponse() {
	return new Response(
		JSON.stringify({
			error: 'invalid_grant',
			error_description: 'Refresh token has already been used',
		}),
		{
			status: 400,
			headers: {
				'Content-Type': 'application/json',
				'Cache-Control': 'no-store',
				Pragma: 'no-cache',
			},
		},
	)
}

async function tryRefreshFamilyReuse(input: {
	env: Env
	request: Request
	formData: FormData
	requestedOrgSlug?: string
}) {
	const presented = readFormString(input.formData.get('refresh_token'))
	if (!presented) return null
	const parsed = parseOAuthRefreshToken(presented)
	if (!parsed) return null
	const presentedHash = await hashOAuthToken(presented)
	const memoryKey = refreshFamilyGrantLockKey(parsed.userId, parsed.grantId)
	// Each pass reads a new set, including the pass inside the per-grant
	// lock. Do not carry pre-lock reads into the provider exchange.
	const [kvReplay, kvSnapshot, kvGrant, client] = await Promise.all([
		readRefreshFamilySnapshotAtKey(
			input.env,
			mcpOAuthRefreshFamilyReplayKey(
				parsed.userId,
				parsed.grantId,
				presentedHash,
			),
			parsed,
		),
		readRefreshFamilySnapshot(input.env, parsed.userId, parsed.grantId),
		readGrantRefreshIds(input.env, parsed.userId, parsed.grantId),
		readPresentedClient(input.request, input.formData),
	])
	const nowSeconds = refreshNowSeconds()
	if (refreshFamilyForgotten.get(memoryKey, nowSeconds)) return null
	const memory = refreshFamilyMemory.get(memoryKey, nowSeconds) ?? null
	const { grant, snapshot, replay } = resolveRefreshFamilyViews({
		presentedHash,
		memory,
		kvGrant,
		kvSnapshot,
		kvReplay,
	})
	const action = decideRefreshFamilyAction({
		presentedHash,
		grant,
		snapshot,
		replay,
		client,
		nowSeconds,
	})
	if (action.kind === 'return-replay' || action.kind === 'return-snapshot') {
		const error = await singleWorkspaceRefreshError(
			input.env,
			parsed.userId,
			grant?.metadata,
			input.requestedOrgSlug,
		)
		if (error) return oauthErrorResponse(error.code, error.description)
	}
	if (
		action.kind === 'return-replay' ||
		action.kind === 'return-snapshot' ||
		action.kind === 'reject-consumed'
	) {
		deferAuditEvent({
			db: auditDatabaseFromEnv(input.env),
			category: 'oauth',
			action: 'refresh_token_replay',
			result: action.kind === 'reject-consumed' ? 'failure' : 'success',
			clientId: grant?.clientId,
			reason: grantAccessAuditReason(grant?.metadata, action.kind),
		})
	}
	switch (action.kind) {
		case 'return-replay':
			return replay ? createFamilyTokenResponse(replay) : null
		case 'return-snapshot':
			return snapshot ? createFamilyTokenResponse(snapshot) : null
		case 'reject-consumed':
			return createConsumedRefreshTokenResponse()
		case 'pass-through':
			if (
				!memory &&
				hashesMatch(presentedHash, recentlyConsumed.get(memoryKey, nowSeconds))
			)
				return createConsumedRefreshTokenResponse()
			return null
		default: {
			const exhaustive: never = action.kind
			throw new Error(`unexpected refresh family action: ${exhaustive}`)
		}
	}
}

async function persistRefreshFamilyBestEffort(input: {
	env: Env
	response: Response
	metadata?: RefreshWorkspaceMetadata
	client: RefreshFamilyClient | null
	presentedRefreshToken: string | null
}) {
	try {
		await persistRefreshFamilyFromTokenResponse(input)
	} catch (error) {
		// Snapshot writes are best-effort. The provider already minted tokens;
		// a KV or encrypt failure must not hide that response. Bare Workers KV
		// 5xx / 429 binding strings are platform blips (KODY-7W); skip Sentry
		// for those and keep reporting encrypt / unexpected persist failures.
		if (!isCloudflareKvTransientHttpErrorMessage(getErrorMessage(error))) {
			Sentry.captureException(error)
		}
	}
}

async function persistRefreshFamilyFromTokenResponse(input: {
	env: Env
	response: Response
	metadata?: RefreshWorkspaceMetadata
	client: RefreshFamilyClient | null
	presentedRefreshToken: string | null
}) {
	const body = (await input.response
		.clone()
		.json()
		.catch((error: unknown) => {
			reportHandledError('persist-refresh-family-token-response-json', error)
			return null
		})) as TokenResponseBody | null
	if (!body || typeof body.refresh_token !== 'string') return
	if (typeof body.access_token !== 'string') return
	const parsed = parseOAuthRefreshToken(body.refresh_token)
	if (!parsed) return
	const expiresIn =
		typeof body.expires_in === 'number' && Number.isFinite(body.expires_in)
			? Math.floor(body.expires_in)
			: null
	if (expiresIn === null || expiresIn < 1) return
	const nowSeconds = Math.floor(Date.now() / 1000)
	const snapshot: RefreshFamilySnapshot = {
		userId: parsed.userId,
		grantId: parsed.grantId,
		clientId: input.client?.clientId,
		clientSecretHash: input.client?.clientSecretHash ?? null,
		rotatedAt: nowSeconds,
		currentRefreshTokenHash: await hashOAuthToken(body.refresh_token),
		refreshToken: body.refresh_token,
		accessToken: body.access_token,
		accessExpiresAt: nowSeconds + expiresIn,
		tokenType: typeof body.token_type === 'string' ? body.token_type : 'bearer',
		scope: typeof body.scope === 'string' ? body.scope : '',
		resource: typeof body.resource === 'string' ? body.resource : undefined,
	}
	const presentedHash = input.presentedRefreshToken
		? await hashOAuthToken(input.presentedRefreshToken)
		: null
	rememberRefreshFamily(snapshot, presentedHash, input.metadata)
	if (!canPersistRefreshFamily(input.env)) return
	await writeRefreshFamilySnapshot(input.env, snapshot)
	if (presentedHash) {
		await writeRefreshFamilyReplay(input.env, snapshot, presentedHash)
	}
}

function canPersistRefreshFamily(env: Env) {
	return Boolean(env.BUNDLE_ARTIFACTS_KV && env.SECRET_STORE_KEY)
}

async function readGrantRefreshIds(
	env: Env,
	userId: string,
	grantId: string,
): Promise<RefreshFamilyGrantIds | null> {
	if (!env.OAUTH_KV) return null
	const grant = await env.OAUTH_KV.get<StoredGrantRecord>(
		`grant:${userId}:${grantId}`,
		{ type: 'json' },
	)
	if (!grant) return null
	return {
		clientId: typeof grant.clientId === 'string' ? grant.clientId : undefined,
		metadata: grant.metadata,
		currentRefreshTokenHash:
			typeof grant.refreshTokenId === 'string'
				? grant.refreshTokenId
				: undefined,
		previousRefreshTokenHash:
			typeof grant.previousRefreshTokenId === 'string'
				? grant.previousRefreshTokenId
				: undefined,
	}
}

async function readRefreshFamilySnapshot(
	env: Env,
	userId: string,
	grantId: string,
) {
	return readRefreshFamilySnapshotAtKey(
		env,
		mcpOAuthRefreshFamilySnapshotKey(userId, grantId),
		{ userId, grantId },
	)
}

async function readRefreshFamilySnapshotAtKey(
	env: Env,
	key: string,
	expected: { userId: string; grantId: string },
) {
	if (!canPersistRefreshFamily(env)) return null
	const ciphertext = await env.BUNDLE_ARTIFACTS_KV.get(key)
	if (!ciphertext) return null
	try {
		const parsed = JSON.parse(
			await decryptSecretValue(
				env,
				ciphertext,
				refreshFamilySecretContext(expected.userId, expected.grantId),
			),
		) as Partial<RefreshFamilySnapshot>
		if (
			parsed.userId !== expected.userId ||
			parsed.grantId !== expected.grantId ||
			typeof parsed.currentRefreshTokenHash !== 'string' ||
			typeof parsed.refreshToken !== 'string' ||
			typeof parsed.accessToken !== 'string' ||
			typeof parsed.accessExpiresAt !== 'number' ||
			typeof parsed.tokenType !== 'string' ||
			typeof parsed.scope !== 'string'
		) {
			return null
		}
		return {
			userId: parsed.userId,
			grantId: parsed.grantId,
			clientId:
				typeof parsed.clientId === 'string' ? parsed.clientId : undefined,
			clientSecretHash:
				typeof parsed.clientSecretHash === 'string'
					? parsed.clientSecretHash
					: null,
			rotatedAt:
				typeof parsed.rotatedAt === 'number' ? parsed.rotatedAt : undefined,
			currentRefreshTokenHash: parsed.currentRefreshTokenHash,
			refreshToken: parsed.refreshToken,
			accessToken: parsed.accessToken,
			accessExpiresAt: parsed.accessExpiresAt,
			tokenType: parsed.tokenType,
			scope: parsed.scope,
			resource:
				typeof parsed.resource === 'string' ? parsed.resource : undefined,
		} satisfies RefreshFamilySnapshot
	} catch (error) {
		reportHandledError('read-refresh-family-snapshot', error)
		return null
	}
}

async function writeRefreshFamilySnapshot(
	env: Env,
	snapshot: RefreshFamilySnapshot,
) {
	if (!canPersistRefreshFamily(env)) return
	const ciphertext = await encryptSecretValue(
		env,
		JSON.stringify(snapshot),
		refreshFamilySecretContext(snapshot.userId, snapshot.grantId),
	)
	await env.BUNDLE_ARTIFACTS_KV.put(
		mcpOAuthRefreshFamilySnapshotKey(snapshot.userId, snapshot.grantId),
		ciphertext,
		{ expirationTtl: mcpOAuthRefreshFamilyReuseWindowSeconds },
	)
}

async function writeRefreshFamilyReplay(
	env: Env,
	snapshot: RefreshFamilySnapshot,
	tokenHash: string,
) {
	if (!canPersistRefreshFamily(env)) return
	const ciphertext = await encryptSecretValue(
		env,
		JSON.stringify(snapshot),
		refreshFamilySecretContext(snapshot.userId, snapshot.grantId),
	)
	await env.BUNDLE_ARTIFACTS_KV.put(
		mcpOAuthRefreshFamilyReplayKey(
			snapshot.userId,
			snapshot.grantId,
			tokenHash,
		),
		ciphertext,
		{ expirationTtl: mcpOAuthRefreshFamilyReuseWindowSeconds },
	)
}

function refreshFamilySecretContext(userId: string, grantId: string) {
	return `mcp-oauth-refresh-family:${userId}:${grantId}`
}

function createFamilyTokenResponse(snapshot: RefreshFamilySnapshot) {
	const expiresIn = Math.max(
		0,
		snapshot.accessExpiresAt - Math.floor(Date.now() / 1000),
	)
	const body: Record<string, string | number> = {
		access_token: snapshot.accessToken,
		token_type: snapshot.tokenType,
		expires_in: expiresIn,
		refresh_token: snapshot.refreshToken,
		scope: snapshot.scope,
	}
	if (snapshot.resource) {
		body.resource = snapshot.resource
	}
	return new Response(JSON.stringify(body), {
		status: 200,
		headers: {
			'Content-Type': 'application/json',
			'Cache-Control': 'no-store',
			Pragma: 'no-cache',
		},
	})
}

function addOAuthTokenCorsHeaders(response: Response, request: Request) {
	const origin = request.headers.get('Origin')
	if (!origin) return response
	const headers = new Headers(response.headers)
	headers.set('Access-Control-Allow-Origin', origin)
	headers.set('Access-Control-Allow-Methods', '*')
	headers.set('Access-Control-Allow-Headers', 'Authorization, *')
	const exposedHeaders = (headers.get('Access-Control-Expose-Headers') ?? '')
		.split(',')
		.map((name) => name.trim())
		.filter(Boolean)
	for (const requiredHeader of ['WWW-Authenticate', 'Retry-After']) {
		if (
			!exposedHeaders.some(
				(name) => name.toLowerCase() === requiredHeader.toLowerCase(),
			)
		) {
			exposedHeaders.push(requiredHeader)
		}
	}
	headers.set('Access-Control-Expose-Headers', exposedHeaders.join(', '))
	headers.set('Access-Control-Max-Age', '86400')
	const vary = headers.get('Vary')
	headers.set('Vary', vary ? `${vary}, Origin` : 'Origin')
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	})
}
