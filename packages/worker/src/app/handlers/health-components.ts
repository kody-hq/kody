// effect-edge: framework response and in-flight cache callbacks return Promises
import { runD1WithRetry } from '#worker/d1-retry.ts'
import { readFleetExecuteLastSuccess } from '#worker/execute-health-heartbeat.ts'
import type { AppEnv } from '#worker/env-schema.ts'
import { PromiseLruCache } from '#worker/package-registry/published-package-cache.ts'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { kv, r2 } from '@kody-internal/shared/effect/outbound.ts'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'

/**
 * Component-level health for operators and the public status prober
 * (`packages/status`). Each check is a cheap read against one storage binding.
 * The prober maps product-affecting bindings (`app_db`, `kv`, `assets`) onto
 * public cards; `audit_db` is on this endpoint for operators and is not a
 * public status card. `executeEvidence` is a cheap timestamp-only read of the
 * fleet last-success heartbeat; this handler never runs MCP execute. Results
 * are memoized briefly so public traffic cannot amplify load on the
 * underlying bindings.
 */

const componentCheckTimeoutMs = 5_000
const resultCacheTtlMs = 10_000

/**
 * Transient D1 blips (SQLITE_BUSY, "Network connection lost", "D1 DB is
 * overloaded…", opaque "internal error; reference = …") and hung attempts
 * against a cold/idle binding are retried. A 900ms per-attempt deadline
 * keeps three tries plus backoff inside the 5s check timeout so a single
 * stall cannot burn the whole budget. Sustained unavailability still fails
 * the check.
 */
const d1CheckRetryOptions = {
	maxAttempts: 3,
	attemptTimeoutMs: 900,
} as const

export const healthComponentIds = [
	'app_db',
	'audit_db',
	'kv',
	'assets',
] as const

export type HealthComponentId = (typeof healthComponentIds)[number]

export type HealthComponentResult = {
	id: HealthComponentId
	ok: boolean
	latencyMs: number
	error?: 'timeout' | 'unavailable' | 'error'
}

export type HealthExecuteEvidence = {
	lastSuccessAt: string | null
}

export type HealthComponentsReport = {
	ok: boolean
	commitSha: string | null
	checkedAt: string
	components: Array<HealthComponentResult>
	executeEvidence: HealthExecuteEvidence
}

type HealthComponentsEnv = {
	APP_COMMIT_SHA: AppEnv['APP_COMMIT_SHA']
	APP_DB?: D1Database
	AUDIT_DB?: D1Database
	OAUTH_KV?: KVNamespace
	BUNDLE_ARTIFACTS_KV?: KVNamespace
	COMMUNITY_ASSETS?: R2Bucket
}

const runComponentCheck = Effect.fn('health-components.runComponentCheck')(
	function* (
		id: HealthComponentId,
		check: Effect.Effect<unknown, unknown> | null,
	): Effect.fn.Return<HealthComponentResult> {
		const startedAt = yield* Clock.currentTimeMillis
		if (!check) {
			return { id, ok: false, latencyMs: 0, error: 'unavailable' }
		}
		const outcome = yield* check.pipe(
			Effect.match({
				onSuccess: () => ({ kind: 'ok' as const }),
				onFailure: (error) => ({ kind: 'error' as const, error }),
			}),
			Effect.timeoutOrElse({
				duration: componentCheckTimeoutMs,
				orElse: () => Effect.succeed({ kind: 'timeout' as const }),
			}),
		)
		const latencyMs = (yield* Clock.currentTimeMillis) - startedAt
		if (outcome.kind === 'timeout') {
			console.warn('health-component-timeout', JSON.stringify({ id }))
			return { id, ok: false, latencyMs, error: 'timeout' }
		}
		if (outcome.kind === 'error') {
			const { error } = outcome
			console.warn(
				'health-component-failed',
				JSON.stringify({
					id,
					message: error instanceof Error ? error.message : String(error),
				}),
			)
			return { id, ok: false, latencyMs, error: 'error' }
		}
		return { id, ok: true, latencyMs }
	},
)

export const collectHealthComponents = Effect.fn(
	'health-components.collectHealthComponents',
)(function* (
	env: HealthComponentsEnv,
): Effect.fn.Return<HealthComponentsReport> {
	const appDb = env.APP_DB
	const auditDb = env.AUDIT_DB
	const oauthKv = env.OAUTH_KV
	const assets = env.COMMUNITY_ASSETS
	const [components, lastSuccess] = yield* Effect.all(
		[
			Effect.all(
				[
					runComponentCheck(
						'app_db',
						appDb
							? legacy('health-components.probeAppDb', () =>
									runD1WithRetry(
										() => appDb.prepare('SELECT 1').first(),
										d1CheckRetryOptions,
									),
								)
							: null,
					),
					runComponentCheck(
						'audit_db',
						auditDb
							? legacy('health-components.probeAuditDb', () =>
									runD1WithRetry(
										() => auditDb.prepare('SELECT 1').first(),
										d1CheckRetryOptions,
									),
								)
							: null,
					),
					runComponentCheck(
						'kv',
						oauthKv
							? kv('health-components.probeKv', () =>
									oauthKv.get('health-component-probe'),
								)
							: null,
					),
					runComponentCheck(
						'assets',
						assets
							? r2('health-components.probeAssets', () =>
									assets.head('health-component-probe'),
								)
							: null,
					),
				],
				{ concurrency: 'unbounded' },
			),
			readExecuteEvidence(env),
		],
		{ concurrency: 'unbounded' },
	)
	return {
		ok: components.every((component) => component.ok),
		commitSha: env.APP_COMMIT_SHA ?? null,
		checkedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
		components,
		executeEvidence: lastSuccess,
	}
})

const readExecuteEvidence = Effect.fn('health-components.readExecuteEvidence')(
	function* (
		env: HealthComponentsEnv,
	): Effect.fn.Return<HealthExecuteEvidence> {
		return yield* legacy('health-components.readFleetExecuteLastSuccess', () =>
			readFleetExecuteLastSuccess({ kv: env.BUNDLE_ARTIFACTS_KV }),
		).pipe(
			Effect.map((outcome) => ({
				lastSuccessAt: outcome ? new Date(outcome.at).toISOString() : null,
			})),
			Effect.catchCause(() => Effect.succeed({ lastSuccessAt: null })),
			Effect.timeoutOrElse({
				duration: componentCheckTimeoutMs,
				orElse: () =>
					Effect.sync(() => {
						console.warn('health-execute-evidence-timeout')
						return { lastSuccessAt: null }
					}),
			}),
		)
	},
)

export function createHealthComponentsHandler(appEnv: HealthComponentsEnv) {
	// Concurrent requests share one in-flight collection so public traffic at
	// cache expiry cannot fan out into parallel probes of the same bindings.
	const reports = new PromiseLruCache<HealthComponentsReport>({
		ttlMs: resultCacheTtlMs,
		limit: 1,
	})
	return () =>
		runEdge(
			Effect.gen(function* () {
				const report = yield* legacy('health-components.getCachedReport', () =>
					reports.getOrCreate({
						cacheKey: 'report',
						create: () => runEdge(collectHealthComponents(appEnv)),
					}),
				)
				return Response.json(report, {
					status: report.ok ? 200 : 503,
					headers: { 'Cache-Control': 'no-store' },
				})
			}),
		)
}
