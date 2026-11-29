import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import {
	OutboundCallError,
	d1,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Clock from 'effect/Clock'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import {
	measuredFeatureFlagKeys,
	recordsFeatureFlagExposureAtEvaluation,
	type FeatureFlagKey,
} from '#universal/feature-flags/registry.ts'
import type { FeatureFlagEvaluation } from './service.ts'

export type FeatureFlagExposureEnv = {
	FLAG_EXPOSURES?: AnalyticsEngineDataset
	APP_DB?: D1Database
	WRANGLER_IS_LOCAL_DEV?: string
}

const exposureRollupUpsertStatement = `
INSERT INTO feature_flag_exposure_rollups (
	flag_key, user_id, day, enabled, source, exposure_count, updated_at
) VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6)
ON CONFLICT (flag_key, user_id, day, enabled, source) DO UPDATE SET
	exposure_count = exposure_count + 1,
	updated_at = excluded.updated_at
`.trim()

export type FeatureFlagExposureRecordingSite = 'evaluation' | 'dedicated'

/**
 * Record one exposure per measured flag in `evaluations` for the given
 * stable user id. Flags without a registry `successMetric` are skipped, so
 * request volume for unmeasured flags never reaches a sink.
 *
 * `recordingSite: 'evaluation'` (default) also skips flags that declare a
 * dedicated exposure path (for example `mcp-events-clients`). Pass
 * `'dedicated'` from that path so those flags still write.
 */
export const recordFeatureFlagExposures = Effect.fn(
	'feature-flags.exposure.recordFeatureFlagExposures',
)(function* (
	env: FeatureFlagExposureEnv,
	input: {
		stableUserId: string
		evaluations: Partial<Record<FeatureFlagKey, FeatureFlagEvaluation>>
		timestamp?: string
		recordingSite?: FeatureFlagExposureRecordingSite
	},
) {
	return yield* Effect.gen(function* () {
		if (!input.stableUserId) return undefined
		const recordingSite = input.recordingSite ?? 'evaluation'
		const exposures = Object.entries(input.evaluations).filter(([key]) => {
			const flagKey = key as FeatureFlagKey
			if (!measuredFeatureFlagKeys.has(flagKey)) return false
			if (recordingSite === 'dedicated') return true
			return recordsFeatureFlagExposureAtEvaluation(flagKey)
		}) as Array<[FeatureFlagKey, FeatureFlagEvaluation]>
		if (exposures.length === 0) return undefined
		const timestamp =
			input.timestamp ?? new Date(yield* Clock.currentTimeMillis).toISOString()
		if (env.FLAG_EXPOSURES && env.WRANGLER_IS_LOCAL_DEV !== 'true') {
			yield* writeExposureDataPoints(
				env,
				input.stableUserId,
				exposures,
				timestamp,
			)
			return undefined
		}
		// Telemetry: it must not send a page reading a replica back to the primary.
		yield* writeExposureRollups(env, input.stableUserId, exposures, timestamp)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.sync(() => {
				const failure = Cause.squash(cause)
				const error =
					failure instanceof OutboundCallError
						? outboundCause(failure)
						: failure
				console.warn('flag-exposure-record-failed', error)
			}),
		),
	)
})

const writeExposureDataPoints = Effect.fn(
	'feature-flags.exposure.writeExposureDataPoints',
)(function* (
	env: FeatureFlagExposureEnv,
	stableUserId: string,
	exposures: Array<[FeatureFlagKey, FeatureFlagEvaluation]>,
	timestamp: string,
) {
	const dataset = env.FLAG_EXPOSURES
	if (!dataset) return
	for (const [flagKey, evaluation] of exposures) {
		yield* Effect.sync(() =>
			dataset.writeDataPoint({
				indexes: [stableUserId],
				blobs: [
					stableUserId,
					flagKey,
					evaluation.enabled ? 'on' : 'off',
					evaluation.source,
					timestamp,
				],
				doubles: [],
			}),
		).pipe(
			Effect.catchCause((cause) =>
				Effect.sync(() =>
					console.warn('flag-exposure-analytics-failed', Cause.squash(cause)),
				),
			),
		)
	}
})

const writeExposureRollups = Effect.fn(
	'feature-flags.exposure.writeExposureRollups',
)(function* (
	env: FeatureFlagExposureEnv,
	stableUserId: string,
	exposures: Array<[FeatureFlagKey, FeatureFlagEvaluation]>,
	timestamp: string,
) {
	const db = env.APP_DB
	if (
		!db ||
		typeof db.batch !== 'function' ||
		typeof db.prepare !== 'function'
	) {
		console.debug('flag-exposure-skipped', 'missing APP_DB binding')
		return undefined
	}
	yield* Effect.gen(function* () {
		const day = timestamp.slice(0, 'YYYY-MM-DD'.length)
		yield* d1('feature-flags.exposure.writeExposureRollups.batch', () =>
			runOnD1Primary(() =>
				db.batch(
					exposures.map(([flagKey, evaluation]) =>
						db
							.prepare(exposureRollupUpsertStatement)
							.bind(
								flagKey,
								stableUserId,
								day,
								evaluation.enabled ? 1 : 0,
								evaluation.source,
								timestamp,
							),
					),
				),
			),
		)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.sync(() => {
				const failure = Cause.squash(cause)
				const error =
					failure instanceof OutboundCallError
						? outboundCause(failure)
						: failure
				console.warn('flag-exposure-rollup-failed', error)
			}),
		),
	)
})
