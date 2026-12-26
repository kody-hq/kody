import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { JobIntervalFloorError } from '#worker/entitlements/errors.ts'
import { getCachedUserEntitlement } from '#worker/entitlements/service.ts'
import { resolveBackgroundMcpUser } from '#worker/identity/background-mcp-user.ts'
import type { AuthoredPackageJson } from '#worker/package-registry/types.ts'
import { entitlementEmailForOwner } from '#worker/request-context/owner-id.ts'
import {
	resolvePlanLimits,
	type CreditWalletState,
	type EntitlementLadder,
	type PlanName,
} from '#universal/plans.ts'
import { jobsData } from './jobs-data.ts'
import {
	computeNextRunAt,
	estimateScheduleMinIntervalMs,
	normalizeJobSchedule,
	normalizeJobTimezone,
} from './schedule.ts'
import type { JobSchedule } from './types.ts'

type PackageManifestJobs = NonNullable<AuthoredPackageJson['kody']['jobs']>
type ExistingPackageJob = {
	name: string
	record: { schedule: JobSchedule; timezone: string }
}

/** An unchanged package job keeps its schedule even under a newer floor. */
function packageJobNeedsIntervalFloor(input: {
	existingSchedule?: JobSchedule
	existingTimezone?: string | null
	schedule: JobSchedule
	timezone?: string | null
}) {
	if (input.existingSchedule === undefined) return true
	return (
		JSON.stringify(input.existingSchedule) !== JSON.stringify(input.schedule) ||
		input.existingTimezone !== input.timezone
	)
}

export function assertJobScheduleIntervalFloor(input: {
	plan: PlanName
	ladder?: EntitlementLadder
	creditWallet?: CreditWalletState
	schedule: JobSchedule
	timezone?: string | null
}) {
	const minIntervalMs = resolvePlanLimits(
		input.plan,
		input.ladder ?? 'public',
		input.creditWallet ?? 'none',
	).minJobIntervalMs
	if (minIntervalMs <= 0) return
	const intervalMs = estimateScheduleMinIntervalMs({
		schedule: input.schedule,
		timezone: input.timezone,
	})
	if (intervalMs == null || intervalMs >= minIntervalMs) return
	throw new JobIntervalFloorError({
		plan: input.plan,
		minIntervalMs,
	})
}

export async function findPackageJobScheduleRefusal(input: {
	db: D1Database
	userId: OwnerId
	email: string | null
	jobs: PackageManifestJobs
	existingJobs: Array<ExistingPackageJob>
}): Promise<{ jobName: string; error: unknown } | null> {
	const entries = Object.entries(input.jobs)
	if (entries.length === 0) return null
	const entitlement = await getCachedUserEntitlement(input.db, {
		userId: input.userId,
		email: input.email,
	})
	const existing = new Map(
		input.existingJobs.map(({ name, record }) => [name, record] as const),
	)
	for (const [jobName, definition] of entries) {
		try {
			const schedule = normalizeJobSchedule(definition.schedule)
			const timezone = normalizeJobTimezone(definition.timezone)
			const prior = existing.get(jobName)
			if (
				!packageJobNeedsIntervalFloor({
					existingSchedule: prior?.schedule,
					existingTimezone: prior?.timezone,
					schedule,
					timezone,
				})
			) {
				continue
			}
			assertJobScheduleIntervalFloor({
				plan: entitlement.plan,
				ladder: entitlement.ladder,
				creditWallet: entitlement.creditWallet,
				schedule,
				timezone,
			})
			computeNextRunAt({ schedule, timezone })
		} catch (error) {
			return { jobName, error }
		}
	}
	return null
}

export async function findPackageJobIntervalFloorViolation(input: {
	env: Env
	userId: OwnerId
	sourceId?: string
	jobs: PackageManifestJobs
}): Promise<string | null> {
	if (Object.keys(input.jobs).length === 0) return null
	const existingJobs = input.sourceId
		? (
				await jobsData(input.env).listJobsForUser({ userId: input.userId })
			).filter((row) => row.source_id === input.sourceId)
		: []
	const db = input.env.APP_DB
	const user = await resolveBackgroundMcpUser(db, input.userId)
	const violation = await findPackageJobScheduleRefusal({
		db,
		userId: input.userId,
		email: entitlementEmailForOwner({ user }, input.userId),
		jobs: input.jobs,
		existingJobs,
	})
	return violation
		? `kody.jobs.${violation.jobName}.schedule: ${getErrorMessage(violation.error)}`
		: null
}
