// effect-edge: framework callbacks and background work cross the Promise boundary
import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import * as Cause from 'effect/Cause'
import * as Semaphore from 'effect/Semaphore'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	kv,
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { timingSafeEqualBytes } from '@kody-internal/shared/timing-safe.ts'
import * as Sentry from '@sentry/cloudflare'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import {
	decryptSecretValue,
	encryptSecretValue,
} from '#worker/mcp/secrets/crypto.ts'
import { isCloudflareKvTransientHttpErrorMessage } from './cloudflare-kv-platform-error.ts'
import { rememberCimdLastKnownGood } from './oauth-cimd-last-known-good.ts'
import { runWithTokenRequestClientId } from './oauth-provider-error-log.ts'

/**
 * MCP hosts on one machine often share a stored OAuth client but keep their
 * own in-memory refresh token. The provider rotates on every refresh and only
 * keeps a 1-deep previous token; reusing that previous token mints a *new*
 * refresh token and silently invalidates the sibling that already received
 * the current one (`RT1→RT2`, `RT1→RT3`, `RT2→invalid_grant`).
 *
 * Kody keeps an encrypted snapshot of the current family tokens and treats
 * reuse of the immediately previous refresh token as idempotent: return the
 * current tokens without rotating, even when the stored access token is near
 * expiry. A one-hour replay of the consumed token returns that same current
 * family while the hash still matches. Tokens outside that family do not
 * mint. Previous-token reuse and matching replay are read-only and skip the
 * isolate lock so a current-token rotation cannot invalidate a sibling that
 * still holds the previous token. Provider rotation for one user/grant pair
 * runs one at a time in this isolate; waiters retry reuse from an in-memory
 * snapshot written on persist so they do not depend on Workers KV seeing the
 * new keys. See `docs/contributing/architecture/authentication.md`.
 */

const mcpOAuthRefreshFamilyReplayTtlSeconds = 60 * 60
const mcpOAuthRefreshFamilySnapshotTtlSeconds = 60 * 60 * 2

const refreshFamilySnapshotKeyPrefix =
	'derived-cache:v1:mcp-oauth-refresh-family:'
const refreshFamilyReplayKeyPrefix =
	'derived-cache:v1:mcp-oauth-refresh-replay:'

export type RefreshFamilyActionKind =
	| 'return-snapshot'
	| 'return-replay'
	| 'pass-through'

export type RefreshFamilyAction = { kind: RefreshFamilyActionKind }

export type RefreshFamilyGrantIds = {
	currentRefreshTokenHash?: string
	previousRefreshTokenHash?: string
}

export type RefreshFamilySnapshot = {
	userId: string
	grantId: string
	currentRefreshTokenHash: string
	refreshToken: string
	accessToken: string
	accessExpiresAt: number
	tokenType: string
	scope: string
	resource?: string
}

type StoredGrantRecord = {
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

export const hashOAuthToken = Effect.fn('oauth-refresh-family.hashOAuthToken')(
	function* (token: string) {
		const digest = yield* outbound(
			'oauth-refresh-family.hashOAuthToken.digest',
			() => crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)),
			{ timeout: 5000 },
		).pipe(Effect.mapError(outboundCause))
		return Array.from(new Uint8Array(digest))
			.map((byte) => byte.toString(16).padStart(2, '0'))
			.join('')
	},
)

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

export function decideRefreshFamilyAction(input: {
	presentedHash: string
	grant: RefreshFamilyGrantIds | null
	snapshot: RefreshFamilySnapshot | null
	replay: RefreshFamilySnapshot | null
}): RefreshFamilyAction {
	const replayIsCurrentFamily =
		input.replay !== null &&
		input.grant !== null &&
		input.replay.currentRefreshTokenHash === input.grant.currentRefreshTokenHash
	if (replayIsCurrentFamily) {
		return { kind: 'return-replay' }
	}
	if (!input.grant || !input.snapshot) {
		return { kind: 'pass-through' }
	}
	const snapshotMatchesCurrent =
		input.snapshot.currentRefreshTokenHash ===
		input.grant.currentRefreshTokenHash
	if (!snapshotMatchesCurrent) {
		return { kind: 'pass-through' }
	}
	if (hashesMatch(input.presentedHash, input.grant.previousRefreshTokenHash)) {
		return { kind: 'return-snapshot' }
	}
	return { kind: 'pass-through' }
}

const refreshFamilyGrantLocks = new Map<
	string,
	{ semaphore: Semaphore.Semaphore; users: number }
>()

type RefreshFamilyMemoryRecord = {
	snapshot: RefreshFamilySnapshot
	grant: RefreshFamilyGrantIds
	replays: Map<string, RefreshFamilySnapshot>
}

const refreshFamilyMemory = new Map<string, RefreshFamilyMemoryRecord>()
const refreshFamilyForgotten = new Set<string>()

function refreshFamilyGrantLockKey(userId: string, grantId: string) {
	return `${userId}:${grantId}`
}

function rememberRefreshFamily(
	snapshot: RefreshFamilySnapshot,
	presentedHash: string | null,
) {
	const key = refreshFamilyGrantLockKey(snapshot.userId, snapshot.grantId)
	if (refreshFamilyForgotten.has(key)) return
	const existing = refreshFamilyMemory.get(key)
	const replays = new Map<string, RefreshFamilySnapshot>()
	if (presentedHash) {
		replays.set(presentedHash, snapshot)
	}
	refreshFamilyMemory.set(key, {
		snapshot,
		grant: {
			currentRefreshTokenHash: snapshot.currentRefreshTokenHash,
			previousRefreshTokenHash:
				presentedHash ?? existing?.grant.previousRefreshTokenHash,
		},
		replays,
	})
}

export const forgetRefreshFamilyGrant = Effect.fn(
	'oauth-refresh-family.forgetRefreshFamilyGrant',
)(function* (userId: string, grantId: string) {
	const key = refreshFamilyGrantLockKey(userId, grantId)
	refreshFamilyForgotten.add(key)
	refreshFamilyMemory.delete(key)
	yield* withRefreshFamilyGrantLock(userId, grantId, () =>
		Effect.sync(() => {
			refreshFamilyMemory.delete(key)
			refreshFamilyForgotten.add(key)
		}).pipe(
			Effect.withSpan('oauth-refresh-family.forgetRefreshFamilyGrant.callback'),
		),
	)
})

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

const withRefreshFamilyGrantLock = Effect.fn(
	'oauth-refresh-family.withRefreshFamilyGrantLock',
)(function* <T, E>(
	userId: string,
	grantId: string,
	work: () => Effect.Effect<T, E>,
) {
	const key = refreshFamilyGrantLockKey(userId, grantId)
	let lock = refreshFamilyGrantLocks.get(key)
	if (!lock) {
		lock = { semaphore: Semaphore.makeUnsafe(1), users: 0 }
		refreshFamilyGrantLocks.set(key, lock)
	}
	const held = lock
	held.users++
	return yield* held.semaphore.withPermit(Effect.suspend(work)).pipe(
		Effect.ensuring(
			Effect.sync(() => {
				held.users--
				if (held.users === 0) refreshFamilyGrantLocks.delete(key)
			}),
		),
	)
})

export const handleMcpOAuthTokenRequest = Effect.fn(
	'oauth-refresh-family.handleMcpOAuthTokenRequest',
)(function* (input: {
	request: Request
	env: Env
	fetchProvider: (request: Request) => Promise<Response>
}) {
	const formData = yield* outbound(
		'oauth-refresh-family.handleMcpOAuthTokenRequest.formData',
		() => input.request.clone().formData(),
		{ timeout: 5000 },
	)
		.pipe(Effect.mapError(outboundCause))
		.pipe(Effect.catch(() => Effect.sync(() => (() => null)())))
	// Token error reports get the public client_id from here (the provider
	// does not pass them the request, and its body is consumed by then).
	return yield* outbound(
		'oauth-refresh-family.handleMcpOAuthTokenRequest',
		() =>
			runWithTokenRequestClientId(
				readFormString(formData?.get('client_id')),
				() => runEdge(routeMcpOAuthTokenRequest(input, formData)),
			),
		{ timeout: 30000 },
	).pipe(Effect.mapError(outboundCause))
})

const routeMcpOAuthTokenRequest = Effect.fn(
	'oauth-refresh-family.routeMcpOAuthTokenRequest',
)(function* (
	input: {
		request: Request
		env: Env
		fetchProvider: (request: Request) => Promise<Response>
	},
	formData: FormData | null,
) {
	const grantType = readFormString(formData?.get('grant_type'))
	if (grantType === 'refresh_token' && formData) {
		const presented = readFormString(formData.get('refresh_token'))
		const parsed = presented ? parseOAuthRefreshToken(presented) : null
		if (parsed) {
			const reuseResponse = yield* tryRefreshFamilyReuse({
				env: input.env,
				formData,
			})
			if (reuseResponse) {
				return {
					response: addOAuthTokenCorsHeaders(reuseResponse, input.request),
					grantType,
				}
			}
			return yield* withRefreshFamilyGrantLock(
				parsed.userId,
				parsed.grantId,
				Effect.fn('oauth-refresh-family.routeMcpOAuthTokenRequest.callback')(
					function* () {
						return yield* completeMcpOAuthTokenRequest(
							input,
							formData,
							grantType,
						)
					},
				),
			)
		}
	}
	return yield* completeMcpOAuthTokenRequest(input, formData, grantType)
})

const completeMcpOAuthTokenRequest = Effect.fn(
	'oauth-refresh-family.completeMcpOAuthTokenRequest',
)(function* (
	input: {
		request: Request
		env: Env
		fetchProvider: (request: Request) => Promise<Response>
	},
	formData: FormData | null,
	grantType: string | null,
) {
	if (grantType === 'refresh_token' && formData) {
		const reuseResponse = yield* tryRefreshFamilyReuse({
			env: input.env,
			formData,
		})
		if (reuseResponse) {
			return {
				response: addOAuthTokenCorsHeaders(reuseResponse, input.request),
				grantType,
			}
		}
	}
	const response = yield* outbound(
		'oauth-refresh-family.completeMcpOAuthTokenRequest.fetchProvider',
		() => input.fetchProvider(input.request),
		{ timeout: 5000 },
	).pipe(Effect.mapError(outboundCause))
	if (response.ok) {
		// A CIMD document that resolved live for this token request becomes the
		// last known good copy (oauth-cimd-last-known-good.ts). Rejected token
		// requests never write it.
		yield* rememberCimdLastKnownGood({
			env: input.env,
			clientId: readFormString(formData?.get('client_id')),
		})
		yield* persistRefreshFamilyBestEffort({
			env: input.env,
			response,
			presentedRefreshToken:
				grantType === 'refresh_token'
					? readFormString(formData?.get('refresh_token'))
					: null,
		})
	}
	return { response, grantType }
})

function readFormString(value: FormDataEntryValue | null | undefined) {
	return typeof value === 'string' && value.length > 0 ? value : null
}

const tryRefreshFamilyReuse = Effect.fn(
	'oauth-refresh-family.tryRefreshFamilyReuse',
)(function* (input: { env: Env; formData: FormData }) {
	const presented = readFormString(input.formData.get('refresh_token'))
	if (!presented) return null
	const parsed = parseOAuthRefreshToken(presented)
	if (!parsed) return null
	const presentedHash = yield* hashOAuthToken(presented)
	const memoryKey = refreshFamilyGrantLockKey(parsed.userId, parsed.grantId)
	const memory = refreshFamilyForgotten.has(memoryKey)
		? null
		: (refreshFamilyMemory.get(memoryKey) ?? null)
	const kvReplay = yield* readRefreshFamilySnapshotAtKey(
		input.env,
		mcpOAuthRefreshFamilyReplayKey(
			parsed.userId,
			parsed.grantId,
			presentedHash,
		),
		parsed,
	)
	const kvSnapshot = yield* readRefreshFamilySnapshot(
		input.env,
		parsed.userId,
		parsed.grantId,
	)
	const kvGrant = yield* readGrantRefreshIds(
		input.env,
		parsed.userId,
		parsed.grantId,
	)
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
	})
	switch (action.kind) {
		case 'return-replay':
			return replay ? yield* createFamilyTokenResponse(replay) : null
		case 'return-snapshot':
			return snapshot ? yield* createFamilyTokenResponse(snapshot) : null
		case 'pass-through':
			return null
		default: {
			const exhaustive: never = action.kind
			return yield* Effect.fail(
				new Error(`unexpected refresh family action: ${exhaustive}`),
			)
		}
	}
})

const persistRefreshFamilyBestEffort = Effect.fn(
	'oauth-refresh-family.persistRefreshFamilyBestEffort',
)(function* (input: {
	env: Env
	response: Response
	presentedRefreshToken: string | null
}) {
	yield* Effect.gen(function* () {
		yield* persistRefreshFamilyFromTokenResponse(input)
	}).pipe(
		Effect.catchCause((cause2) =>
			Cause.hasInterrupts(cause2)
				? Effect.failCause(cause2)
				: Effect.sync(() => {
						const error = Cause.squash(cause2)
						// Snapshot writes are best-effort. The provider already minted tokens;
						// a KV or encrypt failure must not hide that response. Bare Workers KV
						// 5xx / 429 binding strings are platform blips (KODY-7W); skip Sentry
						// for those and keep reporting encrypt / unexpected persist failures.
						if (
							!isCloudflareKvTransientHttpErrorMessage(getErrorMessage(error))
						) {
							Sentry.captureException(error)
						}
					}),
		),
	)
})

const persistRefreshFamilyFromTokenResponse = Effect.fn(
	'oauth-refresh-family.persistRefreshFamilyFromTokenResponse',
)(function* (input: {
	env: Env
	response: Response
	presentedRefreshToken: string | null
}) {
	const body = (yield* outbound(
		'oauth-refresh-family.persistRefreshFamilyFromTokenResponse.json',
		() => input.response.clone().json(),
		{ timeout: 5000 },
	)
		.pipe(Effect.mapError(outboundCause))
		.pipe(
			Effect.catch(() => Effect.sync(() => (() => null)())),
		)) as TokenResponseBody | null
	if (!body || typeof body.refresh_token !== 'string') return
	if (typeof body.access_token !== 'string') return
	const parsed = parseOAuthRefreshToken(body.refresh_token)
	if (!parsed) return
	const expiresIn =
		typeof body.expires_in === 'number' && Number.isFinite(body.expires_in)
			? Math.floor(body.expires_in)
			: null
	if (expiresIn === null || expiresIn < 1) return
	const nowSeconds = Math.floor((yield* Clock.currentTimeMillis) / 1000)
	const snapshot: RefreshFamilySnapshot = {
		userId: parsed.userId,
		grantId: parsed.grantId,
		currentRefreshTokenHash: yield* hashOAuthToken(body.refresh_token),
		refreshToken: body.refresh_token,
		accessToken: body.access_token,
		accessExpiresAt: nowSeconds + expiresIn,
		tokenType: typeof body.token_type === 'string' ? body.token_type : 'bearer',
		scope: typeof body.scope === 'string' ? body.scope : '',
		resource: typeof body.resource === 'string' ? body.resource : undefined,
	}
	const presentedHash = input.presentedRefreshToken
		? yield* hashOAuthToken(input.presentedRefreshToken)
		: null
	rememberRefreshFamily(snapshot, presentedHash)
	if (!canPersistRefreshFamily(input.env)) return
	yield* writeRefreshFamilySnapshot(input.env, snapshot)
	if (presentedHash) {
		yield* writeRefreshFamilyReplay(input.env, snapshot, presentedHash)
	}
})

function canPersistRefreshFamily(env: Env) {
	return Boolean(env.BUNDLE_ARTIFACTS_KV && env.SECRET_STORE_KEY)
}

const readGrantRefreshIds = Effect.fn(
	'oauth-refresh-family.readGrantRefreshIds',
)(function* (
	env: Env,
	userId: string,
	grantId: string,
): Effect.fn.Return<RefreshFamilyGrantIds | null, unknown> {
	if (!env.OAUTH_KV) return null
	const grant = yield* kv('oauth-refresh-family.readGrantRefreshIds.get', () =>
		env.OAUTH_KV.get<StoredGrantRecord>(`grant:${userId}:${grantId}`, {
			type: 'json',
		}),
	).pipe(Effect.mapError(outboundCause))
	if (!grant) return null
	return {
		currentRefreshTokenHash:
			typeof grant.refreshTokenId === 'string'
				? grant.refreshTokenId
				: undefined,
		previousRefreshTokenHash:
			typeof grant.previousRefreshTokenId === 'string'
				? grant.previousRefreshTokenId
				: undefined,
	}
})

const readRefreshFamilySnapshot = Effect.fn(
	'oauth-refresh-family.readRefreshFamilySnapshot',
)(function* (env: Env, userId: string, grantId: string) {
	return yield* readRefreshFamilySnapshotAtKey(
		env,
		mcpOAuthRefreshFamilySnapshotKey(userId, grantId),
		{ userId, grantId },
	)
})

const readRefreshFamilySnapshotAtKey = Effect.fn(
	'oauth-refresh-family.readRefreshFamilySnapshotAtKey',
)(function* (
	env: Env,
	key: string,
	expected: { userId: string; grantId: string },
) {
	if (!canPersistRefreshFamily(env)) return null
	const ciphertext = yield* kv(
		'oauth-refresh-family.readRefreshFamilySnapshotAtKey.get',
		() => env.BUNDLE_ARTIFACTS_KV.get(key),
	).pipe(Effect.mapError(outboundCause))
	if (!ciphertext) return null
	const result3 = yield* Effect.gen(function* () {
		const parsed = JSON.parse(
			yield* legacy(
				'oauth-refresh-family.readRefreshFamilySnapshotAtKey.decryptSecretValue',
				() =>
					decryptSecretValue(
						env,
						ciphertext,
						refreshFamilySecretContext(expected.userId, expected.grantId),
					),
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
			return { value: null } as const
		}
		return {
			value: {
				userId: parsed.userId,
				grantId: parsed.grantId,
				currentRefreshTokenHash: parsed.currentRefreshTokenHash,
				refreshToken: parsed.refreshToken,
				accessToken: parsed.accessToken,
				accessExpiresAt: parsed.accessExpiresAt,
				tokenType: parsed.tokenType,
				scope: parsed.scope,
				resource:
					typeof parsed.resource === 'string' ? parsed.resource : undefined,
			} satisfies RefreshFamilySnapshot,
		} as const
	}).pipe(
		Effect.catchCause((cause4) =>
			Cause.hasInterrupts(cause4)
				? Effect.failCause(cause4)
				: Effect.sync(() => {
						return { value: null } as const
					}),
		),
	)
	return result3.value
})

const writeRefreshFamilySnapshot = Effect.fn(
	'oauth-refresh-family.writeRefreshFamilySnapshot',
)(function* (env: Env, snapshot: RefreshFamilySnapshot) {
	if (!canPersistRefreshFamily(env)) return
	const ciphertext = yield* legacy(
		'oauth-refresh-family.writeRefreshFamilySnapshot.encryptSecretValue',
		() =>
			encryptSecretValue(
				env,
				JSON.stringify(snapshot),
				refreshFamilySecretContext(snapshot.userId, snapshot.grantId),
			),
	)
	yield* kv('oauth-refresh-family.writeRefreshFamilySnapshot.put', () =>
		env.BUNDLE_ARTIFACTS_KV.put(
			mcpOAuthRefreshFamilySnapshotKey(snapshot.userId, snapshot.grantId),
			ciphertext,
			{ expirationTtl: mcpOAuthRefreshFamilySnapshotTtlSeconds },
		),
	).pipe(Effect.mapError(outboundCause))
})

const writeRefreshFamilyReplay = Effect.fn(
	'oauth-refresh-family.writeRefreshFamilyReplay',
)(function* (env: Env, snapshot: RefreshFamilySnapshot, tokenHash: string) {
	if (!canPersistRefreshFamily(env)) return
	const ciphertext = yield* legacy(
		'oauth-refresh-family.writeRefreshFamilyReplay.encryptSecretValue',
		() =>
			encryptSecretValue(
				env,
				JSON.stringify(snapshot),
				refreshFamilySecretContext(snapshot.userId, snapshot.grantId),
			),
	)
	yield* kv('oauth-refresh-family.writeRefreshFamilyReplay.put', () =>
		env.BUNDLE_ARTIFACTS_KV.put(
			mcpOAuthRefreshFamilyReplayKey(
				snapshot.userId,
				snapshot.grantId,
				tokenHash,
			),
			ciphertext,
			{ expirationTtl: mcpOAuthRefreshFamilyReplayTtlSeconds },
		),
	).pipe(Effect.mapError(outboundCause))
})

function refreshFamilySecretContext(userId: string, grantId: string) {
	return `mcp-oauth-refresh-family:${userId}:${grantId}`
}

const createFamilyTokenResponse = Effect.fn(
	'oauth-refresh-family.createFamilyTokenResponse',
)(function* (snapshot: RefreshFamilySnapshot) {
	const expiresIn = Math.max(
		0,
		snapshot.accessExpiresAt -
			Math.floor((yield* Clock.currentTimeMillis) / 1000),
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
})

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
