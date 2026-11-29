// effect-edge: gatePackageAppUsage hands its post-response usage check to waitUntil as a Promise
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import {
	kv,
	OutboundCallError,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { isolateCollection } from '@kody-internal/shared/isolate-state.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	BudgetLimitError,
	ComputeOverageLimitError,
	isBudgetLimitError,
	isComputeOverageLimitError,
	type BudgetLimitErrorDetails,
	type ComputeOverageLimitErrorDetails,
} from '#worker/entitlements/errors.ts'

/**
 * Circuit breaker for the package-app usage check
 * (`assertWithinComputeInclude`), so serving never waits on it.
 *
 * - **Closed** (no deny entry): serve, and run the check after the response
 *   via `waitUntil`. A usage denial at or past the trip threshold opens the
 *   breaker.
 * - **Open**: a KV deny entry per org and visitor (anonymous visitors share
 *   one), because budget denials can be per member. Requests are refused with the stored
 *   denial and read nothing else until `retryAt`.
 * - **Half-open** (`retryAt` passed): one request per isolate runs the check
 *   before serving. Passing closes the breaker (deletes the entry); a denial
 *   re-opens it in this isolate for another cooldown. The probe re-reads the
 *   entitlement uncached before denying, so a credit top-up, a raised budget,
 *   or a new month resumes serving within one cooldown.
 *
 * The trip threshold is `PACKAGE_APP_USAGE_BREAKER_LIMIT_PERCENT` percent of
 * the limit the check already enforces (default 100: trip exactly when the
 * check denies). The check only denies past the limit, so values below 100
 * behave like 100; values above 100 keep serving through a grace margin.
 *
 * While closed, each isolate runs the check at most once per
 * `asyncCheckIntervalMs` per scope, so a busy app does not pay the check's D1
 * reads on every request; a trip is noticed within that interval.
 *
 * Fails closed: when the deny entry cannot be read, the check runs before
 * serving, as it did before the breaker. KV is written only when the breaker
 * first opens and when a probe closes it, never per request or per failed
 * probe, so a key stays far below the KV one-write-per-second limit even when
 * many isolates probe.
 */

const breakerKeyPrefix = 'package-app-usage-breaker:v1'
export const packageAppUsageBreakerCooldownMs = 10_000
const breakerEntryTtlSeconds = 24 * 60 * 60
const isolateStateTtlMs = 5_000
export const asyncCheckIntervalMs = 5_000
export const defaultPackageAppUsageBreakerLimitPercent = 100
// Per-isolate maps are keyed by visitor, so cap them; clearing only costs a
// re-read of the deny entry and one extra async check.
const maxIsolateScopes = 10_000

type StoredDenial =
	| { kind: 'compute'; details: ComputeOverageLimitErrorDetails }
	| { kind: 'budget'; details: BudgetLimitErrorDetails }

type BreakerEntry = {
	v: 1
	openedAt: number
	retryAt: number
	denial: StoredDenial
}

type BreakerEnv = Pick<
	Env,
	'BUNDLE_ARTIFACTS_KV' | 'PACKAGE_APP_USAGE_BREAKER_LIMIT_PERCENT'
>

const isolateState = isolateCollection(
	new Map<string, { entry: BreakerEntry | null; expiresAt: number }>(),
)
const probesInFlight = isolateCollection(new Set<string>())
const lastAsyncCheckAt = isolateCollection(new Map<string, number>())
// Bumped on every local open or close, so a KV read that started earlier
// cannot overwrite the newer state when it resolves.
const scopeGeneration = isolateCollection(new Map<string, number>())

const causeOf = (error: unknown) =>
	error instanceof OutboundCallError ? outboundCause(error) : error

function breakerScope(ownerId: OwnerId, actorId: string | null) {
	return `${ownerId}:${actorId ?? '-'}`
}

function limitPercent(env: BreakerEnv) {
	const raw = env.PACKAGE_APP_USAGE_BREAKER_LIMIT_PERCENT
	const n = typeof raw === 'string' ? Number(raw.trim()) : raw
	return typeof n === 'number' && Number.isFinite(n) && n > 0
		? n
		: defaultPackageAppUsageBreakerLimitPercent
}

function rememberBounded<V>(map: Map<string, V>, key: string, value: V) {
	if (!map.has(key) && map.size >= maxIsolateScopes) map.clear()
	map.set(key, value)
}

function toStoredDenial(error: unknown): StoredDenial | null {
	if (isComputeOverageLimitError(error)) {
		return { kind: 'compute', details: error.details }
	}
	if (isBudgetLimitError(error)) {
		return { kind: 'budget', details: error.details }
	}
	return null
}

function denialError(denial: StoredDenial) {
	switch (denial.kind) {
		case 'compute':
			return new ComputeOverageLimitError(denial.details)
		case 'budget':
			return new BudgetLimitError(denial.details)
		default: {
			const exhaustive: never = denial
			throw new Error(`Unknown usage denial: ${String(exhaustive)}`)
		}
	}
}

/** Usage relative to its limit, in percent; null when the denial has no amounts. */
function usagePercent(denial: StoredDenial) {
	switch (denial.kind) {
		case 'compute':
			return denial.details.limit > 0
				? (denial.details.current / denial.details.limit) * 100
				: null
		case 'budget':
			return denial.details.budgetMicroUsd > 0
				? (denial.details.spentMicroUsd / denial.details.budgetMicroUsd) * 100
				: null
		default: {
			const exhaustive: never = denial
			throw new Error(`Unknown usage denial: ${String(exhaustive)}`)
		}
	}
}

type CheckOutcome =
	| { kind: 'allow' }
	| { kind: 'trip'; denial: StoredDenial; error: unknown }
	| { kind: 'error'; error: unknown }

const runCheck = Effect.fnUntraced(function* (
	env: BreakerEnv,
	check: () => Effect.Effect<void, unknown>,
): Effect.fn.Return<CheckOutcome, unknown> {
	return yield* check().pipe(
		Effect.as<CheckOutcome>({ kind: 'allow' }),
		Effect.catch((error) =>
			Effect.sync((): CheckOutcome => {
				const denial = toStoredDenial(error)
				if (!denial) return { kind: 'error', error }
				const percent = usagePercent(denial)
				if (percent !== null && percent < limitPercent(env)) {
					return { kind: 'allow' }
				}
				return { kind: 'trip', denial, error }
			}),
		),
	)
})

function isBreakerEntry(value: unknown): value is BreakerEntry {
	if (!value || typeof value !== 'object') return false
	const record = value as Record<string, unknown>
	const denial = record.denial as Record<string, unknown> | undefined
	return (
		record.v === 1 &&
		typeof record.openedAt === 'number' &&
		typeof record.retryAt === 'number' &&
		(denial?.kind === 'compute' || denial?.kind === 'budget') &&
		typeof denial.details === 'object' &&
		denial.details !== null
	)
}

function setLocalState(
	scope: string,
	state: { entry: BreakerEntry | null; expiresAt: number },
) {
	rememberBounded(scopeGeneration, scope, (scopeGeneration.get(scope) ?? 0) + 1)
	rememberBounded(isolateState, scope, state)
}

const readEntry = Effect.fnUntraced(function* (
	env: BreakerEnv,
	scope: string,
	now: number,
) {
	const cached = isolateState.get(scope)
	if (cached && cached.expiresAt > now) return cached.entry
	const generation = scopeGeneration.get(scope) ?? 0
	const stored = yield* kv('bundle_artifacts.get_usage_breaker', () =>
		env.BUNDLE_ARTIFACTS_KV.get(`${breakerKeyPrefix}:${scope}`, 'json'),
	)
	const entry = isBreakerEntry(stored) ? stored : null
	if ((scopeGeneration.get(scope) ?? 0) !== generation) {
		const local = isolateState.get(scope)
		return local ? local.entry : entry
	}
	rememberBounded(isolateState, scope, {
		entry,
		expiresAt: now + isolateStateTtlMs,
	})
	return entry
})

function newEntry(denial: StoredDenial, now: number): BreakerEntry {
	return {
		v: 1,
		openedAt: now,
		retryAt: now + packageAppUsageBreakerCooldownMs,
		denial,
	}
}

const openBreaker = Effect.fnUntraced(function* (input: {
	env: BreakerEnv
	scope: string
	denial: StoredDenial
	now: number
}) {
	const entry = newEntry(input.denial, input.now)
	setLocalState(input.scope, {
		entry,
		expiresAt: input.now + isolateStateTtlMs,
	})
	console.info('package-app-usage-breaker-open', {
		kind: input.denial.kind,
		retryAt: new Date(entry.retryAt).toISOString(),
	})
	yield* kv('bundle_artifacts.put_usage_breaker', () =>
		input.env.BUNDLE_ARTIFACTS_KV.put(
			`${breakerKeyPrefix}:${input.scope}`,
			JSON.stringify(entry),
			{ expirationTtl: breakerEntryTtlSeconds },
		),
	)
})

const closeBreaker = Effect.fnUntraced(function* (
	env: BreakerEnv,
	scope: string,
	now: number,
) {
	setLocalState(scope, { entry: null, expiresAt: now + isolateStateTtlMs })
	console.info('package-app-usage-breaker-closed')
	yield* kv('bundle_artifacts.delete_usage_breaker', () =>
		env.BUNDLE_ARTIFACTS_KV.delete(`${breakerKeyPrefix}:${scope}`),
	)
})

const checkAfterResponse = Effect.fnUntraced(function* (input: {
	env: BreakerEnv
	scope: string
	check: () => Effect.Effect<void, unknown>
	clock: Effect.Effect<number>
}) {
	const outcome = yield* runCheck(input.env, input.check)
	const now = yield* input.clock
	switch (outcome.kind) {
		case 'allow':
			return
		case 'trip': {
			// Another request in this isolate may have tripped it already.
			const cached = isolateState.get(input.scope)?.entry
			if (cached && now < cached.retryAt) return
			yield* openBreaker({
				env: input.env,
				scope: input.scope,
				denial: outcome.denial,
				now,
			})
			return
		}
		case 'error':
			console.warn('package-app-usage-check-failed', outcome.error)
			return
		default: {
			const exhaustive: never = outcome
			throw new Error(`Unknown usage outcome: ${String(exhaustive)}`)
		}
	}
})

const probe = Effect.fnUntraced(function* (input: {
	env: BreakerEnv
	scope: string
	check: () => Effect.Effect<void, unknown>
	now: number
}) {
	const outcome = yield* runCheck(input.env, input.check)
	switch (outcome.kind) {
		case 'allow':
			yield* closeBreaker(input.env, input.scope, input.now).pipe(
				Effect.catch((error) =>
					Effect.sync(() => {
						console.warn(
							'package-app-usage-breaker-close-failed',
							causeOf(error),
						)
					}),
				),
			)
			return
		case 'trip': {
			// Re-open in this isolate only: the KV entry already refuses other
			// isolates until they probe, and skipping the write keeps concurrent
			// probes from hammering one key.
			const entry = newEntry(outcome.denial, input.now)
			setLocalState(input.scope, { entry, expiresAt: entry.retryAt })
			return yield* Effect.fail(outcome.error)
		}
		case 'error':
			return yield* Effect.fail(outcome.error)
		default: {
			const exhaustive: never = outcome
			throw new Error(`Unknown usage outcome: ${String(exhaustive)}`)
		}
	}
})

/**
 * Gate one package-app request on the org's usage. Resolves to serve; throws
 * the stored usage denial (or a storage error) to refuse.
 */
export const gatePackageAppUsage = Effect.fn(
	'package-app-usage-breaker.gatePackageAppUsage',
)(function* (input: {
	env: BreakerEnv
	ownerId: OwnerId
	/** Visitor person id, or null for an anonymous visitor. */
	actorId: string | null
	/** The usage check; throws a usage denial when the org is over its limit. */
	check: () => Effect.Effect<void, unknown>
	waitUntil: (promise: Promise<unknown>) => void
	now?: number
}): Effect.fn.Return<void, unknown> {
	const clock =
		input.now !== undefined
			? Effect.succeed(input.now)
			: Clock.currentTimeMillis
	const now = yield* clock
	const scope = breakerScope(input.ownerId, input.actorId)
	const read = yield* readEntry(input.env, scope, now).pipe(
		Effect.map((entry) => ({ ok: true as const, entry })),
		Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
	)
	if (!read.ok) {
		console.warn('package-app-usage-breaker-read-failed', causeOf(read.error))
		const outcome = yield* runCheck(input.env, input.check)
		if (outcome.kind === 'allow') return
		return yield* Effect.fail(outcome.error)
	}
	const entry = read.entry

	if (!entry) {
		const last = lastAsyncCheckAt.get(scope)
		if (last !== undefined && now - last < asyncCheckIntervalMs) return
		rememberBounded(lastAsyncCheckAt, scope, now)
		input.waitUntil(
			runEdge(
				// A new Effect runner starts synchronously. Yield before the
				// first usage read so it stays off the request's critical path.
				Effect.yieldNow.pipe(
					Effect.andThen(
						checkAfterResponse({
							env: input.env,
							scope,
							check: input.check,
							clock,
						}),
					),
					Effect.catch((error) =>
						Effect.sync(() => {
							console.warn(
								'package-app-usage-breaker-write-failed',
								causeOf(error),
							)
						}),
					),
				),
			),
		)
		return
	}
	if (now < entry.retryAt || probesInFlight.has(scope)) {
		return yield* Effect.fail(denialError(entry.denial))
	}
	probesInFlight.add(scope)
	yield* probe({ env: input.env, scope, check: input.check, now }).pipe(
		Effect.ensuring(Effect.sync(() => probesInFlight.delete(scope))),
	)
})
