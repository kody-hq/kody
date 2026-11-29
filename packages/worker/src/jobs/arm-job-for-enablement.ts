// effect-edge: Promise callbacks required by existing integrations
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import type { OrgAuditCause } from '#worker/orgs/org-audit.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { withAccountWriteLease } from '#worker/account/deletion-state.ts'
import { jobsData } from './jobs-data.ts'
import { syncJobManagerAlarm } from './manager-client.ts'
import { computeNextRunAt, isJobExpired } from './schedule.ts'
import {
	automationToggleActor,
	recordToggleAudit,
	type ToggleAuditActor,
} from './toggle-audit.ts'

export type ArmJobForEnablementResult =
	| 'armed'
	| 'already_on'
	| 'expired'
	| 'missing'

/**
 * Turn a package cron job's own `enabled` flag on when a person turns its
 * enablement on, and schedule its next tick from now. A scheduled tick runs
 * only when the job row is enabled AND an enablement is on, so turning the
 * enablement on alone left a disabled job idle with a stale `next_run_at`.
 * `jobUpdate({ enabled: true })` already syncs the other direction (it
 * ensures the owner's enablement). The caller must already hold `job:write`.
 * An expired job stays off.
 */
export const armJobForEnablement = Effect.fn(
	'arm-job-for-enablement.armJobForEnablement',
)(function* (input: {
	env: Env
	orgId: OwnerId
	jobId: string
	now?: Date
	/** Who turned the enablement on; recorded when the job turns on. */
	actor?: ToggleAuditActor
	enablementId?: string | null
	/** Set when a package run turned the enablement on. */
	cause?: OrgAuditCause | null
}): Effect.fn.Return<ArmJobForEnablementResult, unknown> {
	let jobName: string | null = null
	const result = yield* Effect.gen(function* () {
		const argument1 = {
			db: input.env.APP_DB,
			stableUserId: input.orgId,
			env: input.env,
			write() {
				return runEdge(
					Effect.gen(function* () {
						const row = yield* legacy(
							'arm-job-for-enablement.armJobForEnablement.getJobById',
							() =>
								jobsData(input.env).getJobById({
									userId: input.orgId,
									jobId: input.jobId,
								}),
						)
						if (!row) return 'missing'
						const existing = row.record
						jobName = existing.name
						if (existing.enabled) return 'already_on'
						const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
						if (isJobExpired(existing, now)) return 'expired'
						const didUpdate = yield* legacy(
							'arm-job-for-enablement.armJobForEnablement.updateJob',
							() =>
								jobsData(input.env).updateJob({
									userId: input.orgId,
									job: {
										...existing,
										enabled: true,
										updatedAt: now.toISOString(),
										nextRunAt: computeNextRunAt({
											schedule: existing.schedule,
											timezone: existing.timezone,
											from: now,
										}),
									},
									callerContextJson: row.callerContextJson,
								}),
						)
						if (!didUpdate) {
							return yield* Effect.fail(
								new Error(`Job "${existing.id}" could not be turned on.`),
							)
						}
						return 'armed'
					}),
				)
			},
		}
		return yield* legacy(
			'arm-job-for-enablement.armJobForEnablement.withAccountWriteLease',
			() => withAccountWriteLease(argument1),
		)
	})
	// Also on `already_on`: a retry after a failed sync restores the alarm.
	if (result === 'armed' || result === 'already_on') {
		yield* syncJobManagerAlarm({ env: input.env, userId: input.orgId })
	}
	if (result === 'armed') {
		yield* recordToggleAudit({
			env: input.env,
			orgId: input.orgId,
			resource: 'job',
			resourceId: input.jobId,
			name: jobName,
			from: 'off',
			to: 'on',
			source: 'enablement',
			actor: input.actor ?? automationToggleActor(),
			reason: 'Turned on with its enablement.',
			cause: input.cause ?? null,
		})
	}
	return result
})
