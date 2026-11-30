// effect-edge: Durable Object purge RPC requires a Promise
import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import * as Cause from 'effect/Cause'
import * as Result from 'effect/Result'
import * as Semaphore from 'effect/Semaphore'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import {
	durableObject,
	kv as kvEffect,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { DurableObject } from 'cloudflare:workers'

const oauthPurgeBatchSize = 50
const oauthPurgeKeyConcurrency = 8
/**
 * Each run stops starting new KV work after this long and saves what it
 * finished. Slow KV windows then cost a few runs instead of one run that
 * never saves its progress.
 */
const oauthPurgeRunBudgetMs = 10_000
export const oauthPurgeContinuationStorageKey = 'continuation'

type PurgePhase = 'grants' | 'tokens'

type PendingGrantRevocation = {
	grantKey: string
	tokenPrefix: string
	tokenCursor?: string
	tokenPage?: PendingTokenPage
}

type PendingGrantPage = {
	complete: boolean
	nextCursor?: string
	revocations: Array<PendingGrantRevocation>
	unscannedKeys?: Array<string>
}

type PendingTokenPage = {
	complete: boolean
	nextCursor?: string
	unscannedKeys: Array<string>
}

export type PurgeContinuation = {
	version: 1
	nextPhase: PurgePhase
	grantCursor?: string
	tokenCursor?: string
	pendingGrantPage?: PendingGrantPage
	pendingTokenPage?: PendingTokenPage
}

type GrantRecord = {
	clientId: string
	expiresAt?: number
}

type TokenRecord = {
	grantId: string
	userId: string
}

export type OAuthPurgeResult = {
	phase: PurgePhase
	checked: number
	grantsPurged: number
	tokensPurged: number
	phaseComplete: boolean
	budgetExhausted: boolean
}

function isPurgePhase(value: unknown): value is PurgePhase {
	return value === 'grants' || value === 'tokens'
}

function isPendingGrantRevocation(
	value: unknown,
): value is PendingGrantRevocation {
	return (
		typeof value === 'object' &&
		value !== null &&
		'grantKey' in value &&
		typeof value.grantKey === 'string' &&
		'tokenPrefix' in value &&
		typeof value.tokenPrefix === 'string' &&
		(!('tokenCursor' in value) ||
			value.tokenCursor === undefined ||
			typeof value.tokenCursor === 'string') &&
		(!('tokenPage' in value) ||
			value.tokenPage === undefined ||
			parsePendingTokenPage(value.tokenPage) !== undefined)
	)
}

function isStringArray(value: unknown): value is Array<string> {
	return (
		Array.isArray(value) && value.every((entry) => typeof entry === 'string')
	)
}

function parsePendingPageCursor(value: object) {
	if (!('complete' in value) || typeof value.complete !== 'boolean') {
		return undefined
	}
	const nextCursor =
		'nextCursor' in value && typeof value.nextCursor === 'string'
			? value.nextCursor
			: undefined
	const unscannedKeys =
		'unscannedKeys' in value && isStringArray(value.unscannedKeys)
			? value.unscannedKeys
			: undefined
	return { complete: value.complete, nextCursor, unscannedKeys }
}

function parsePendingGrantPage(value: unknown): PendingGrantPage | undefined {
	if (
		typeof value !== 'object' ||
		value === null ||
		!('revocations' in value) ||
		!Array.isArray(value.revocations) ||
		!value.revocations.every(isPendingGrantRevocation)
	) {
		return undefined
	}
	const cursor = parsePendingPageCursor(value)
	if (!cursor) return undefined
	return { ...cursor, revocations: value.revocations }
}

function parsePendingTokenPage(value: unknown): PendingTokenPage | undefined {
	if (typeof value !== 'object' || value === null) return undefined
	const cursor = parsePendingPageCursor(value)
	if (!cursor?.unscannedKeys) return undefined
	return { ...cursor, unscannedKeys: cursor.unscannedKeys }
}

function parseContinuation(value: unknown): PurgeContinuation {
	if (
		typeof value !== 'object' ||
		value === null ||
		!('version' in value) ||
		value.version !== 1 ||
		!('nextPhase' in value) ||
		!isPurgePhase(value.nextPhase)
	) {
		return { version: 1, nextPhase: 'grants' }
	}

	const grantCursor =
		'grantCursor' in value && typeof value.grantCursor === 'string'
			? value.grantCursor
			: undefined
	const tokenCursor =
		'tokenCursor' in value && typeof value.tokenCursor === 'string'
			? value.tokenCursor
			: undefined
	const pendingGrantPage =
		'pendingGrantPage' in value
			? parsePendingGrantPage(value.pendingGrantPage)
			: undefined
	const pendingTokenPage =
		'pendingTokenPage' in value
			? parsePendingTokenPage(value.pendingTokenPage)
			: undefined
	return {
		version: 1,
		nextPhase: value.nextPhase,
		grantCursor,
		tokenCursor,
		pendingGrantPage,
		pendingTokenPage,
	}
}

function isGrantRecord(value: unknown): value is GrantRecord {
	return (
		typeof value === 'object' &&
		value !== null &&
		'clientId' in value &&
		typeof value.clientId === 'string'
	)
}

function isTokenRecord(value: unknown): value is TokenRecord {
	return (
		typeof value === 'object' &&
		value !== null &&
		'grantId' in value &&
		typeof value.grantId === 'string' &&
		'userId' in value &&
		typeof value.userId === 'string'
	)
}

function isClientMetadataUrl(clientId: string) {
	const result1 = Result.try({
		try: () => {
			const url = new URL(clientId)
			return {
				value: url.protocol === 'https:' && url.pathname !== '/',
			} as const
		},
		catch: (error) => error,
	})
	if (Result.isFailure(result1)) {
		return false
	} else return result1.success.value
}

export function isInvalidOAuthPurgeCursorError(error: unknown): boolean {
	if (!(error instanceof Error)) return false
	if (
		/cursor/i.test(error.message) &&
		/(expired|invalid|malformed)/i.test(error.message)
	) {
		return true
	}
	return isInvalidOAuthPurgeCursorError(error.cause)
}

export const listOAuthPurgePage = Effect.fn('oauth-purge.listOAuthPurgePage')(
	function* (kv: KVNamespace, options: { prefix: string; cursor?: string }) {
		const result2 = yield* Effect.gen(function* () {
			return {
				value: yield* kvEffect('oauth-purge.listOAuthPurgePage.list', () =>
					kv.list({ ...options, limit: oauthPurgeBatchSize }),
				).pipe(Effect.mapError(outboundCause)),
			} as const
		}).pipe(
			Effect.catchCause((cause3) =>
				Cause.hasInterrupts(cause3)
					? Effect.failCause(cause3)
					: Effect.gen(function* () {
							const error = Cause.squash(cause3)
							if (!options.cursor || !isInvalidOAuthPurgeCursorError(error))
								return yield* Effect.fail(error)
							return {
								value: yield* kvEffect(
									'oauth-purge.listOAuthPurgePage.list',
									() =>
										kv.list({
											prefix: options.prefix,
											limit: oauthPurgeBatchSize,
										}),
								).pipe(Effect.mapError(outboundCause)),
							} as const
						}),
			),
		)
		return result2.value
	},
)

function grantRevocationForKey(
	grantKey: string,
): PendingGrantRevocation | undefined {
	if (!grantKey.startsWith('grant:')) return undefined
	const parts = grantKey.slice('grant:'.length).split(':')
	if (parts.length !== 2 || parts.some((part) => part.length === 0)) {
		return undefined
	}
	return {
		grantKey,
		tokenPrefix: `token:${parts[0]}:${parts[1]}:`,
	}
}

type RunBudget = { hasTime: Effect.Effect<boolean> }

const startRunBudget = Effect.fn('oauth-purge.startRunBudget')(
	function* (): Effect.fn.Return<RunBudget> {
		const deadline = (yield* Clock.currentTimeMillis) + oauthPurgeRunBudgetMs
		return {
			hasTime: Effect.map(Clock.currentTimeMillis, (now) => now < deadline),
		}
	},
)

/**
 * Runs `work` over the leading keys in small parallel chunks and stops between
 * chunks once the run is out of time. Results line up with the keys they
 * finished; keys past `results.length` were not touched.
 */
const processKeysWithinBudget = Effect.fn(
	'oauth-purge.processKeysWithinBudget',
)(function* <T, E>(
	keys: Array<string>,
	budget: RunBudget,
	work: (key: string) => Effect.Effect<T, E>,
) {
	const results = new Array<T>()
	while (results.length < keys.length && (yield* budget.hasTime)) {
		const chunk = keys.slice(
			results.length,
			results.length + oauthPurgeKeyConcurrency,
		)
		results.push(
			...(yield* Effect.forEach(chunk, work, {
				concurrency: oauthPurgeKeyConcurrency,
			})),
		)
	}
	return results
})

const scanGrantPage = Effect.fn('oauth-purge.scanGrantPage')(function* (
	kv: KVNamespace,
	continuation: PurgeContinuation,
	now: number,
	budget: RunBudget,
) {
	let page = continuation.pendingGrantPage
	if (!page) {
		const listed = yield* listOAuthPurgePage(kv, {
			prefix: 'grant:',
			cursor: continuation.grantCursor,
		})
		page = {
			complete: listed.list_complete,
			nextCursor: listed.list_complete ? undefined : listed.cursor,
			revocations: [],
			unscannedKeys: listed.keys.map((key) => key.name),
		}
		continuation.pendingGrantPage = page
	}
	const unscannedKeys = page.unscannedKeys ?? []
	const clients = new Map<string, Effect.Effect<boolean, unknown>>()
	const clientExists = Effect.fn('oauth-purge.scanGrantPage.clientExists')(
		function* (clientId: string) {
			const existing = clients.get(clientId)
			if (existing != null) return yield* existing
			const exists = yield* Effect.cached(
				kvEffect('oauth-purge.scanGrantPage.clientExists.get', () =>
					kv.get(`client:${clientId}`, { type: 'json' }),
				).pipe(
					Effect.mapError(outboundCause),
					Effect.map((client) => client !== null),
				),
			)
			clients.set(clientId, exists)
			return yield* exists
		},
	)

	const scanned = yield* processKeysWithinBudget(
		unscannedKeys,
		budget,
		Effect.fn('oauth-purge.scanGrantPage.callback')(function* (grantKey) {
			const grant = yield* kvEffect(
				'oauth-purge.scanGrantPage.callback.get',
				() => kv.get(grantKey, { type: 'json' }),
			).pipe(Effect.mapError(outboundCause))
			if (!isGrantRecord(grant)) return undefined
			const shouldPurge =
				(typeof grant.expiresAt === 'number' && now >= grant.expiresAt) ||
				(!isClientMetadataUrl(grant.clientId) &&
					!(yield* clientExists(grant.clientId)))
			return shouldPurge ? grantRevocationForKey(grantKey) : undefined
		}),
	)
	for (const revocation of scanned) {
		if (revocation) page.revocations.push(revocation)
	}
	const remaining = unscannedKeys.slice(scanned.length)
	page.unscannedKeys = remaining.length > 0 ? remaining : undefined
	return scanned.length
})

function finishGrantPage(continuation: PurgeContinuation) {
	const page = continuation.pendingGrantPage
	if (!page || page.unscannedKeys || page.revocations.length > 0) return
	continuation.grantCursor = page.complete ? undefined : page.nextCursor
	continuation.pendingGrantPage = undefined
}

const revokeNextPendingGrant = Effect.fn('oauth-purge.revokeNextPendingGrant')(
	function* (
		kv: KVNamespace,
		continuation: PurgeContinuation,
		budget: RunBudget,
	) {
		const pending = continuation.pendingGrantPage?.revocations[0]
		if (!pending || continuation.pendingGrantPage?.unscannedKeys) {
			return { grantsPurged: 0, tokensPurged: 0 }
		}
		if (!(yield* budget.hasTime)) return { grantsPurged: 0, tokensPurged: 0 }

		let tokenPage = pending.tokenPage
		if (!tokenPage) {
			const listed = yield* listOAuthPurgePage(kv, {
				prefix: pending.tokenPrefix,
				cursor: pending.tokenCursor,
			})
			tokenPage = {
				complete: listed.list_complete,
				nextCursor: listed.list_complete ? undefined : listed.cursor,
				unscannedKeys: listed.keys.map((key) => key.name),
			}
			pending.tokenPage = tokenPage
		}
		const deleted = yield* processKeysWithinBudget(
			tokenPage.unscannedKeys,
			budget,
			Effect.fn('oauth-purge.revokeNextPendingGrant.callback')(function* (key) {
				return yield* kvEffect(
					'oauth-purge.revokeNextPendingGrant.callback.delete',
					() => kv.delete(key),
				).pipe(Effect.mapError(outboundCause))
			}),
		)
		tokenPage.unscannedKeys = tokenPage.unscannedKeys.slice(deleted.length)
		if (tokenPage.unscannedKeys.length > 0) {
			return { grantsPurged: 0, tokensPurged: deleted.length }
		}
		if (!tokenPage.complete) {
			pending.tokenCursor = tokenPage.nextCursor
			pending.tokenPage = undefined
			return { grantsPurged: 0, tokensPurged: deleted.length }
		}
		if (!(yield* budget.hasTime)) {
			return { grantsPurged: 0, tokensPurged: deleted.length }
		}
		yield* kvEffect('oauth-purge.revokeNextPendingGrant.delete', () =>
			kv.delete(pending.grantKey),
		).pipe(Effect.mapError(outboundCause))
		continuation.pendingGrantPage?.revocations.shift()
		return { grantsPurged: 1, tokensPurged: deleted.length }
	},
)

const purgeGrantPhase = Effect.fn('oauth-purge.purgeGrantPhase')(function* (
	kv: KVNamespace,
	continuation: PurgeContinuation,
	now: number,
	budget: RunBudget,
): Effect.fn.Return<OAuthPurgeResult, unknown> {
	const pendingPage = continuation.pendingGrantPage
	const checked =
		!pendingPage || pendingPage.unscannedKeys
			? yield* scanGrantPage(kv, continuation, now, budget)
			: 0
	let grantsPurged = 0
	let tokensPurged = 0
	// Keep revoking while the budget allows; a revocation that returns 0 grants
	// ran out of budget or still has token keys to page through.
	for (;;) {
		const revoked = yield* revokeNextPendingGrant(kv, continuation, budget)
		grantsPurged += revoked.grantsPurged
		tokensPurged += revoked.tokensPurged
		if (revoked.grantsPurged === 0) break
	}

	finishGrantPage(continuation)
	const phaseComplete =
		continuation.pendingGrantPage === undefined &&
		continuation.grantCursor === undefined
	continuation.nextPhase = 'tokens'
	return {
		phase: 'grants',
		checked,
		grantsPurged,
		tokensPurged,
		phaseComplete,
		budgetExhausted: !(yield* budget.hasTime),
	}
})

const purgeTokenPhase = Effect.fn('oauth-purge.purgeTokenPhase')(function* (
	kv: KVNamespace,
	continuation: PurgeContinuation,
	budget: RunBudget,
): Effect.fn.Return<OAuthPurgeResult, unknown> {
	let page = continuation.pendingTokenPage
	if (!page) {
		const listed = yield* listOAuthPurgePage(kv, {
			prefix: 'token:',
			cursor: continuation.tokenCursor,
		})
		page = {
			complete: listed.list_complete,
			nextCursor: listed.list_complete ? undefined : listed.cursor,
			unscannedKeys: listed.keys.map((key) => key.name),
		}
		continuation.pendingTokenPage = page
	}
	const grants = new Map<string, Effect.Effect<boolean, unknown>>()
	const grantExists = Effect.fn('oauth-purge.purgeTokenPhase.grantExists')(
		function* (grantKey: string) {
			const existing = grants.get(grantKey)
			if (existing != null) return yield* existing
			const exists = yield* Effect.cached(
				kvEffect('oauth-purge.purgeTokenPhase.grantExists.get', () =>
					kv.get(grantKey),
				).pipe(
					Effect.mapError(outboundCause),
					Effect.map((grant) => grant !== null),
				),
			)
			grants.set(grantKey, exists)
			return yield* exists
		},
	)

	const scanned = yield* processKeysWithinBudget(
		page.unscannedKeys,
		budget,
		Effect.fn('oauth-purge.purgeTokenPhase.callback')(function* (tokenKey) {
			const token = yield* kvEffect(
				'oauth-purge.purgeTokenPhase.callback.get',
				() => kv.get(tokenKey, { type: 'json' }),
			).pipe(Effect.mapError(outboundCause))
			if (!isTokenRecord(token)) return false
			if (yield* grantExists(`grant:${token.userId}:${token.grantId}`)) {
				return false
			}
			yield* kvEffect('oauth-purge.purgeTokenPhase.callback.delete', () =>
				kv.delete(tokenKey),
			).pipe(Effect.mapError(outboundCause))
			return true
		}),
	)
	page.unscannedKeys = page.unscannedKeys.slice(scanned.length)
	if (page.unscannedKeys.length === 0) {
		continuation.tokenCursor = page.complete ? undefined : page.nextCursor
		continuation.pendingTokenPage = undefined
	}
	continuation.nextPhase = 'grants'
	return {
		phase: 'tokens',
		checked: scanned.length,
		grantsPurged: 0,
		tokensPurged: scanned.filter(Boolean).length,
		phaseComplete:
			continuation.pendingTokenPage === undefined &&
			continuation.tokenCursor === undefined,
		budgetExhausted: !(yield* budget.hasTime),
	}
})

const continueOAuthPurge = Effect.fn('oauth-purge.continueOAuthPurge')(
	function* (
		kv: KVNamespace,
		storage: DurableObjectStorage,
		now: number,
	): Effect.fn.Return<OAuthPurgeResult, unknown> {
		const budget = yield* startRunBudget()
		const continuation = parseContinuation(
			yield* durableObject('oauth-purge.continueOAuthPurge.get', () =>
				storage.get(oauthPurgeContinuationStorageKey),
			).pipe(Effect.mapError(outboundCause)),
		)
		const result =
			continuation.nextPhase === 'grants'
				? yield* purgeGrantPhase(kv, continuation, now, budget)
				: yield* purgeTokenPhase(kv, continuation, budget)
		yield* durableObject('oauth-purge.continueOAuthPurge.put', () =>
			storage.put(oauthPurgeContinuationStorageKey, continuation),
		).pipe(Effect.mapError(outboundCause))
		return result
	},
)

/**
 * A single global instance serializes purge invocations and stores continuation
 * in strongly consistent Durable Object storage. KV remains only the provider's
 * data plane; it is not used as a lock or continuation-state authority.
 *
 * Runs queue on an in-object semaphore instead of `blockConcurrencyWhile`:
 * KV awaits let other RPCs in, and `blockConcurrencyWhile` resets the whole
 * object (dropping the unsaved continuation) when a slow KV window outlasts
 * its ~30s limit.
 */
export class OAuthPurgeCoordinator extends DurableObject<Env> {
	#runs = Semaphore.makeUnsafe(1)

	run(input: { scheduledAt: number }): Promise<OAuthPurgeResult> {
		return runEdge(
			this.#runs.withPermit(
				continueOAuthPurge(
					this.env.OAUTH_KV,
					this.ctx.storage,
					Math.floor(input.scheduledAt / 1000),
				),
			),
		)
	}
}
