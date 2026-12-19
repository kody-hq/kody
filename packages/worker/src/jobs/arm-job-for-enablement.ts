import type { OrgAuditCause } from '#worker/orgs/org-audit.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { withAccountWriteLease } from '#worker/account/deletion-state.ts'
import { isCurrentEnablement } from '#worker/enablements/repo.ts'
import type { EnablementRecord } from '#worker/enablements/types.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { jobsData } from './jobs-data.ts'
import { syncJobManagerAlarm } from './manager-client.ts'
import { isJobExpired } from './schedule.ts'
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
export async function armJobForEnablement(input: {
	env: Env
	orgId: OwnerId
	jobId: string
	now?: Date
	/** Who turned the enablement on; recorded when the job turns on. */
	actor?: ToggleAuditActor
	enablement: Pick<EnablementRecord, 'id' | 'revision'>
	/** Set when a package run turned the enablement on. */
	cause?: OrgAuditCause | null
}): Promise<ArmJobForEnablementResult> {
	let jobName: string | null = null
	const result = await withAccountWriteLease({
		db: input.env.APP_DB,
		ownerId: input.orgId,
		env: input.env,
		async write(): Promise<ArmJobForEnablementResult> {
			const jobs = jobsData(input.env)
			const key = {
				userId: input.orgId,
				jobId: input.jobId,
			}
			const row = await jobs.getJobById(key)
			if (!row || row.deleting_at != null) return 'missing'
			// The lease or job read may have waited behind a turn-off. Check
			// this activation after reading the job snapshot used by the CAS.
			if (
				!(await isCurrentEnablement({
					db: input.env.APP_DB,
					orgId: input.orgId,
					id: input.enablement.id,
					revision: input.enablement.revision,
				}))
			) {
				throw new McpCallerError(
					'This trigger changed before its job could be turned on.',
				)
			}
			const existing = row.record
			jobName = existing.name
			if (existing.enabled) return 'already_on'
			if (isJobExpired(existing, input.now)) return 'expired'
			const didUpdate = await jobs.armJobForEnablement({
				...key,
				expectedCreatedAt: row.created_at,
				expectedUpdatedAt: row.updated_at,
				expectedNextRunAt: row.next_run_at,
				expectedDisabledReason: row.disabled_reason,
				expectedExpiresAt: row.expires_at,
				expectedKillSwitchEnabled: existing.killSwitchEnabled,
				scheduleJson: row.schedule_json,
				timezone: row.timezone,
				nowIso: input.now?.toISOString(),
			})
			if (!didUpdate) {
				// A competing enable may already have scheduled or claimed the job.
				// Never replay this request over an intervening explicit turn-off.
				const current = await jobs.getJobById(key)
				if (!current || current.deleting_at != null) return 'missing'
				if (isJobExpired(current.record, input.now)) return 'expired'
				if (current.record.enabled) return 'already_on'
				throw new Error(
					`Job "${existing.id}" changed while it was being turned on.`,
				)
			}
			return 'armed'
		},
	})
	// Also on `already_on`: a retry after a failed sync restores the alarm.
	if (result === 'armed' || result === 'already_on') {
		await syncJobManagerAlarm({ env: input.env, userId: input.orgId })
	}
	if (result === 'armed') {
		await recordToggleAudit({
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
}
