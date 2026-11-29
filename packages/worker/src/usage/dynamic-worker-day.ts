import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import {
	durableObject,
	outboundCause,
	OutboundCallError,
} from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { utcDayKey } from '@kody-internal/shared/date-keys.ts'
import {
	userMeterNamespace,
	userMeterRpc,
	type UserMeterEnv,
} from '#worker/entitlements/user-meter-client.ts'
import { recordUsage, type UsageEnv } from '#worker/usage/record-usage.ts'
import type { DynamicWorkerDaySurface } from './dynamic-worker-day-surface.ts'

export type DynamicWorkerDayEnv = UsageEnv & UserMeterEnv

/**
 * Record one `dynamic_worker_day` when this user first uses `workerId` on
 * the current UTC day. Cloudflare bills unique Dynamic Worker ids per UTC
 * day, so repeats of the same id must not increment the usage metric.
 *
 * `surface` tags the LOADER mint that claimed the day (execute, job,
 * package_export, …). Uniqueness is still `(user, workerId, day)` — the
 * first claim's surface is the one stored.
 *
 * Never throws. Missing `USER_METER` skips the write so local/tests without
 * the binding cannot overcount unique days. Returns the claim result so
 * callers can record a `dynamic_worker_invoke` hit or miss; `undefined`
 * when the claim did not run.
 */
export const recordUniqueDynamicWorkerDay = Effect.fn(
	'dynamic-worker-day.recordUniqueDynamicWorkerDay',
)(function* (input: {
	env: DynamicWorkerDayEnv
	userId: OwnerId | null | undefined
	workerId: string
	surface: DynamicWorkerDaySurface
	/**
	 * Saved package id when this claim belongs to a known package run.
	 * Omit for ad hoc execute; never guess.
	 */
	packageId?: string | null
	/** Present for package-app claims; empty string means anonymous. */
	packageAppVisitorUserId?: string
	/** The agent profile behind the visit, when one acted for the visitor. */
	packageAppVisitorProfileId?: string
	/** From `usageConnectionKey`; attributes the first claim to a credential. */
	connectionKey?: string | null
	now?: Date
}): Effect.fn.Return<{ created: boolean } | undefined, unknown> {
	{
		const attempt = yield* Effect.result(
			Effect.gen(function* () {
				const { userId } = input
				if (!userId) return
				if (!userMeterNamespace(input.env)) return
				const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
				const claimed = yield* durableObject(
					'dynamic-worker-day.recordUniqueDynamicWorkerDay.claimDynamicWorkerDay',
					() =>
						userMeterRpc({
							env: input.env,
							userId,
						}).claimDynamicWorkerDay({
							workerId: input.workerId,
							day: utcDayKey(now),
							createdAt: now.toISOString(),
						}),
				)
				if (claimed.created) {
					yield* recordUsage(input.env, {
						userId,
						eventType: 'dynamic_worker_day',
						entityId: input.workerId,
						outcome: 'success',
						timestamp: now.toISOString(),
						surface: input.surface,
						...(input.packageId?.trim()
							? { packageId: input.packageId.trim() }
							: {}),
						...(input.packageAppVisitorUserId !== undefined
							? { packageAppVisitorUserId: input.packageAppVisitorUserId }
							: {}),
						...(input.packageAppVisitorProfileId
							? { packageAppVisitorProfileId: input.packageAppVisitorProfileId }
							: {}),
						...(input.connectionKey
							? { connectionKey: input.connectionKey }
							: {}),
					})
				}
				return claimed
			}).pipe(Effect.catchDefect((defect) => Effect.fail(defect))),
		)
		if (attempt._tag === 'Failure') {
			const error =
				attempt.failure instanceof OutboundCallError
					? outboundCause(attempt.failure)
					: attempt.failure

			console.warn('dynamic-worker-day-record-failed', error)
		} else {
			return attempt.success
		}
	}
})
