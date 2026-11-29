import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import * as Cause from 'effect/Cause'
import * as Result from 'effect/Result'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
/**
 * Write-once activation timestamps on `users` for the post-auth factory funnel.
 * Prefer these first-seen columns over reconstructing from usage/MCP warehouses.
 * Never throws: activation metering must not break MCP, execute, or package paths.
 */

import { utcSqliteTimestamp } from '@kody-internal/shared/date-keys.ts'
import type { OnboardingFunnelStage } from '#universal/onboarding-funnel-point.ts'
import type { OnboardingFunnelEnv } from './onboarding-funnel-event.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

const nowIso = Effect.fn('activation-stamps.nowIso')(function* (at?: string) {
	return at ?? new Date(yield* Clock.currentTimeMillis).toISOString()
})

/**
 * Stamp first successful MCP/agent connection and optional client name.
 * Also refreshes last_active_at when the calendar day advances.
 */
export const stampFirstMcpConnected = Effect.fn(
	'activation-stamps.stampFirstMcpConnected',
)(function* (
	db: D1Database,
	input: {
		stableUserId: string
		clientName?: string | null
		at?: string
	},
): Effect.fn.Return<void, unknown> {
	yield* Effect.gen(function* () {
		const at = yield* nowIso(input.at)
		const updatedAt = utcSqliteTimestamp(
			new Date(yield* Clock.currentTimeMillis),
		)
		const clientName =
			typeof input.clientName === 'string' && input.clientName.trim()
				? input.clientName.trim().slice(0, 200)
				: null
		yield* d1('activation-stamps.stampFirstMcpConnected.run', () =>
			db
				.prepare(
					`UPDATE users
				SET first_mcp_connected_at = COALESCE(first_mcp_connected_at, ?1),
					mcp_client_name = CASE
						WHEN mcp_client_name IS NULL AND ?2 IS NOT NULL THEN ?2
						ELSE mcp_client_name
					END,
					last_active_at = CASE
						WHEN last_active_at IS NULL THEN ?1
						WHEN date(last_active_at) < date(?1) THEN ?1
						ELSE last_active_at
					END,
					updated_at = CASE
						WHEN first_mcp_connected_at IS NULL
							OR (mcp_client_name IS NULL AND ?2 IS NOT NULL)
							OR last_active_at IS NULL
							OR date(last_active_at) < date(?1)
						THEN ?3
						ELSE updated_at
					END
				WHERE stable_user_id = ?4
					AND (
						first_mcp_connected_at IS NULL
						OR (mcp_client_name IS NULL AND ?2 IS NOT NULL)
						OR last_active_at IS NULL
						OR date(last_active_at) < date(?1)
					)${andLiveDeletedAtSql()}`,
				)
				.bind(at, clientName, updatedAt, input.stableUserId)
				.run(),
		).pipe(Effect.mapError(outboundCause))
	}).pipe(
		Effect.catchCause((cause2) =>
			Cause.hasInterrupts(cause2)
				? Effect.failCause(cause2)
				: Effect.sync(() => {
						const error = Cause.squash(cause2)
						console.debug('activation-stamp-mcp-failed', error)
					}),
		),
	)
})

export const userHasFirstExecute = Effect.fn(
	'activation-stamps.userHasFirstExecute',
)(function* (
	db: D1Database,
	userId: string,
): Effect.fn.Return<boolean, unknown> {
	const result3 = yield* Effect.gen(function* () {
		const row = yield* d1('activation-stamps.userHasFirstExecute.first', () =>
			db
				.prepare(
					`SELECT first_execute_at
				 FROM users
				 WHERE stable_user_id = ?
				 ${andLiveDeletedAtSql()} LIMIT 1`,
				)
				.bind(userId)
				.first<{ first_execute_at: string | null }>(),
		).pipe(Effect.mapError(outboundCause))
		return { value: Boolean(row?.first_execute_at) } as const
	}).pipe(
		Effect.catchCause((cause4) =>
			Cause.hasInterrupts(cause4)
				? Effect.failCause(cause4)
				: Effect.sync(() => {
						return { value: false } as const
					}),
		),
	)
	return result3.value
})

export const userHasFirstSearch = Effect.fn(
	'activation-stamps.userHasFirstSearch',
)(function* (
	db: D1Database,
	userId: string,
): Effect.fn.Return<boolean, unknown> {
	const result5 = yield* Effect.gen(function* () {
		const row = yield* d1('activation-stamps.userHasFirstSearch.first', () =>
			db
				.prepare(
					`SELECT first_search_at
				 FROM users
				 WHERE stable_user_id = ?
				 ${andLiveDeletedAtSql()} LIMIT 1`,
				)
				.bind(userId)
				.first<{ first_search_at: string | null }>(),
		).pipe(Effect.mapError(outboundCause))
		return { value: Boolean(row?.first_search_at) } as const
	}).pipe(
		Effect.catchCause((cause6) =>
			Cause.hasInterrupts(cause6)
				? Effect.failCause(cause6)
				: Effect.sync(() => {
						return { value: false } as const
					}),
		),
	)
	return result5.value
})

const activationClaimColumns = [
	'first_execute_at',
	'first_search_at',
	'first_saved_package_at',
	'first_secret_at',
	'first_integration_at',
	'first_job_at',
] as const

type ActivationClaimColumn = (typeof activationClaimColumns)[number]

const activationClaimStage: Record<
	ActivationClaimColumn,
	OnboardingFunnelStage
> = {
	first_execute_at: 'first_execute',
	first_search_at: 'first_search',
	first_saved_package_at: 'first_package',
	first_secret_at: 'first_secret',
	first_integration_at: 'first_integration',
	first_job_at: 'first_job',
}

function activationColumnLiteral(column: ActivationClaimColumn) {
	switch (column) {
		case 'first_execute_at':
			return 'first_execute_at'
		case 'first_search_at':
			return 'first_search_at'
		case 'first_saved_package_at':
			return 'first_saved_package_at'
		case 'first_secret_at':
			return 'first_secret_at'
		case 'first_integration_at':
			return 'first_integration_at'
		case 'first_job_at':
			return 'first_job_at'
		default: {
			const exhaustive: never = column
			throw new Error(`Unknown activation stamp: ${String(exhaustive)}`)
		}
	}
}

function activationClaimSql(column: ActivationClaimColumn) {
	const name = activationColumnLiteral(column)
	return `UPDATE users
		SET ${name} = ?1,
			last_active_at = CASE
				WHEN last_active_at IS NULL THEN ?1
				WHEN date(last_active_at) < date(?1) THEN ?1
				ELSE last_active_at
			END,
			updated_at = ?2
		WHERE stable_user_id = ?3
			AND ${name} IS NULL`
}

function recordClaimedFunnelStage(
	env: OnboardingFunnelEnv | null | undefined,
	stage: OnboardingFunnelStage,
	userId: string,
) {
	const result7 = Result.try({
		try: () => {
			if (!env?.ONBOARDING_FUNNEL_EVENTS) return { value: undefined } as const
			if (!/^[a-f0-9]{64}$/.test(userId)) return { value: undefined } as const
			env.ONBOARDING_FUNNEL_EVENTS.writeDataPoint({
				indexes: [userId],
				blobs: [stage, '', '', ''],
				doubles: [1],
			})
		},
		catch: (error) => error,
	})
	if (Result.isFailure(result7)) {
		const error = result7.failure
		console.warn('onboarding-funnel-event-failed', error)
	} else if (result7.success) return result7.success.value
}

/**
 * Write-once claim. Returns true only when this call stored the timestamp.
 * Subsequent calls still refresh last_active_at. Never throws.
 */
const claimActivationStamp = Effect.fn(
	'activation-stamps.claimActivationStamp',
)(function* (
	db: D1Database,
	input: {
		column: ActivationClaimColumn
		stableUserId: string
		at?: string
		debugLabel: string
		telemetry?: OnboardingFunnelEnv | null
	},
): Effect.fn.Return<boolean, unknown> {
	const result8 = yield* Effect.gen(function* () {
		const at = yield* nowIso(input.at)
		const updatedAt = utcSqliteTimestamp(
			new Date(yield* Clock.currentTimeMillis),
		)
		const result = yield* d1('activation-stamps.claimActivationStamp.run', () =>
			db
				.prepare(activationClaimSql(input.column))
				.bind(at, updatedAt, input.stableUserId)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		const first = (result.meta?.changes ?? 0) > 0
		if (!first) {
			yield* touchLastActiveAt(db, {
				stableUserId: input.stableUserId,
				at,
			})
			return { value: false } as const
		}
		recordClaimedFunnelStage(
			input.telemetry,
			activationClaimStage[input.column],
			input.stableUserId,
		)
		return { value: true } as const
	}).pipe(
		Effect.catchCause((cause9) =>
			Cause.hasInterrupts(cause9)
				? Effect.failCause(cause9)
				: Effect.sync(() => {
						const error = Cause.squash(cause9)
						console.debug(input.debugLabel, error)
						return { value: false } as const
					}),
		),
	)
	return result8.value
})

export const stampFirstExecute = Effect.fn(
	'activation-stamps.stampFirstExecute',
)(function* (
	db: D1Database,
	input: { stableUserId: string; at?: string },
	telemetry?: OnboardingFunnelEnv | null,
): Effect.fn.Return<boolean, unknown> {
	return yield* claimActivationStamp(db, {
		column: 'first_execute_at',
		stableUserId: input.stableUserId,
		at: input.at,
		debugLabel: 'activation-stamp-execute-failed',
		telemetry,
	})
})

export const stampFirstSearch = Effect.fn('activation-stamps.stampFirstSearch')(
	function* (
		db: D1Database,
		input: { stableUserId: string; at?: string },
		telemetry?: OnboardingFunnelEnv | null,
	): Effect.fn.Return<boolean, unknown> {
		return yield* claimActivationStamp(db, {
			column: 'first_search_at',
			stableUserId: input.stableUserId,
			at: input.at,
			debugLabel: 'activation-stamp-search-failed',
			telemetry,
		})
	},
)

export const stampFirstSavedPackage = Effect.fn(
	'activation-stamps.stampFirstSavedPackage',
)(function* (
	db: D1Database,
	input: { stableUserId: string; at?: string },
	telemetry?: OnboardingFunnelEnv | null,
): Effect.fn.Return<boolean, unknown> {
	return yield* claimActivationStamp(db, {
		column: 'first_saved_package_at',
		stableUserId: input.stableUserId,
		at: input.at,
		debugLabel: 'activation-stamp-saved-package-failed',
		telemetry,
	})
})

export const stampFirstSecret = Effect.fn('activation-stamps.stampFirstSecret')(
	function* (
		db: D1Database,
		input: { stableUserId: string; at?: string },
		telemetry?: OnboardingFunnelEnv | null,
	): Effect.fn.Return<boolean, unknown> {
		return yield* claimActivationStamp(db, {
			column: 'first_secret_at',
			stableUserId: input.stableUserId,
			at: input.at,
			debugLabel: 'activation-stamp-secret-failed',
			telemetry,
		})
	},
)

export const stampFirstIntegration = Effect.fn(
	'activation-stamps.stampFirstIntegration',
)(function* (
	db: D1Database,
	input: { stableUserId: string; at?: string },
	telemetry?: OnboardingFunnelEnv | null,
): Effect.fn.Return<boolean, unknown> {
	return yield* claimActivationStamp(db, {
		column: 'first_integration_at',
		stableUserId: input.stableUserId,
		at: input.at,
		debugLabel: 'activation-stamp-integration-failed',
		telemetry,
	})
})

export const stampFirstJob = Effect.fn('activation-stamps.stampFirstJob')(
	function* (
		db: D1Database,
		input: { stableUserId: string; at?: string },
		telemetry?: OnboardingFunnelEnv | null,
	): Effect.fn.Return<boolean, unknown> {
		return yield* claimActivationStamp(db, {
			column: 'first_job_at',
			stableUserId: input.stableUserId,
			at: input.at,
			debugLabel: 'activation-stamp-job-failed',
			telemetry,
		})
	},
)

/** Refresh last_active_at on login (and similar return signals). */
export const touchLastActiveAt = Effect.fn(
	'activation-stamps.touchLastActiveAt',
)(function* (
	db: D1Database,
	input: { stableUserId: string; at?: string },
): Effect.fn.Return<void, unknown> {
	yield* Effect.gen(function* () {
		const at = yield* nowIso(input.at)
		const updatedAt = utcSqliteTimestamp(
			new Date(yield* Clock.currentTimeMillis),
		)
		yield* d1('activation-stamps.touchLastActiveAt.run', () =>
			db
				.prepare(
					`UPDATE users
				SET last_active_at = ?1,
					updated_at = ?2
				WHERE stable_user_id = ?3
					AND (last_active_at IS NULL OR date(last_active_at) < date(?1))${andLiveDeletedAtSql()}`,
				)
				.bind(at, updatedAt, input.stableUserId)
				.run(),
		).pipe(Effect.mapError(outboundCause))
	}).pipe(
		Effect.catchCause((cause11) =>
			Cause.hasInterrupts(cause11)
				? Effect.failCause(cause11)
				: Effect.sync(() => {
						const error = Cause.squash(cause11)
						console.debug('activation-touch-last-active-failed', error)
					}),
		),
	)
})
