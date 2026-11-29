import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { boundOrgSlugForUrls } from '#universal/community-links.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import {
	buildJobInspectionOutput,
	buildJobManagerDebugOutput,
} from '#mcp/capabilities/jobs/shared.ts'
import type { JobManagerDebugState } from '#worker/jobs/manager-client.ts'
import { inspectJobsForUser } from '#worker/jobs/inspect.ts'
import { requirePackageIdFromJobId } from '#worker/jobs/package-job-id.ts'
import type { JobSchedule, JobView } from '#worker/jobs/types.ts'
import { listSavedPackagesByUserId } from '#worker/package-registry/repo.ts'
import { listRunRecords } from '#worker/run-records/service.ts'
import { jobRunTriggerFromRecord } from '#worker/run-records/types.ts'
import type { HighlightedCode } from '#universal/highlighted-code.ts'
import { highlightJsonValue } from '#app/highlight-code.ts'
import type { ServerTimingEntry } from '#worker/server-timing.ts'

type AuthenticatedUser = NonNullable<
	Effect.Success<ReturnType<typeof readAuthenticatedAppUser>>
>

export type AccountJobListItem = {
	id: string
	name: string
	packageId: string
	packageName: string | null
	packageKodyId: string | null
	scheduleSummary: string
	scheduleType: JobSchedule['type']
	timezone: string
	enabled: boolean
	/** Why the job is off, or null while it is on. */
	disabledReason: string | null
	killSwitchEnabled: boolean
	expiresAt: string | null
	expired: boolean
	dueNow: boolean
	lastRunStatus: 'success' | 'error' | null
	nextRunAt: string
	lastRunAt: string | null
	runCount: number
	successCount: number
	errorCount: number
}

export type AccountJobRecentRun = {
	id: string
	startedAt: string
	finishedAt: string
	status: 'success' | 'error' | 'running'
	durationMs: number
	error: string | null
	/** How the run started: `manual`, `scheduled`, or another stored trigger. */
	trigger: string
}

export type AccountJobSchedule = JobSchedule

export type AccountJobDetail = AccountJobListItem & {
	params: Record<string, unknown> | null
	paramsHighlighted?: HighlightedCode
	schedule: AccountJobSchedule
	lastRunError: string | null
	lastDurationMs: number | null
	recentRuns: Array<AccountJobRecentRun>
	storageId: string
	sourceId: string
	publishedCommit: string | null
	createdAt: string
	updatedAt: string
}

export type AccountJobsAlarm = {
	bindingAvailable: boolean
	status: JobManagerDebugState['status']
	storedUserId: string | null
	alarmScheduledFor: string | null
	nextRunnableJobId: string | null
	nextRunnableRunAt: string | null
	alarmInSync: boolean | null
}

export type AccountJobsLoaderData = {
	ok: true
	username: string
	/** True when the bound org is a team workspace (not the viewer's personal org). */
	teamOrg: boolean
	jobs: Array<AccountJobListItem>
	selectedJob: AccountJobDetail | null
	selectedJobId: string | null
	alarm?: AccountJobsAlarm
}

const accountJobsBasePath = '/account/jobs'
const recentRunsLimit = 20

export function readAccountJobsSelectedJobId(
	requestUrl: string,
	pathJobId?: string,
) {
	if (pathJobId?.trim()) return pathJobId.trim()
	const url = new URL(requestUrl, 'http://localhost')
	const detailPrefix = `${accountJobsBasePath}/`
	if (url.pathname.startsWith(detailPrefix)) {
		const segment = url.pathname.slice(detailPrefix.length)
		if (segment && !segment.includes('/')) {
			{
				const attempt = Result.try({
					try: () => {
						const jobId = decodeURIComponent(segment)
						if (jobId) return { kind: 'return', value: jobId } as const

						return { kind: 'continue' } as const
					},
					catch: (error) => error,
				})
				if (Result.isFailure(attempt)) {
					if (segment) return segment
				} else {
					if (attempt.success.kind === 'return') return attempt.success.value
				}
			}
		}
	}
	const selected = url.searchParams.get('selected')?.trim()
	return selected ? selected : null
}

function toListItem(
	job: JobView,
	packagesById: ReadonlyMap<string, { name: string; kodyId: string }>,
	inspection = buildJobInspectionOutput(job),
): AccountJobListItem {
	const packageId = requirePackageIdFromJobId(job.id)
	const savedPackage = packagesById.get(packageId)
	return {
		id: job.id,
		name: job.name,
		packageId,
		packageName: savedPackage?.name ?? null,
		packageKodyId: savedPackage?.kodyId ?? null,
		scheduleSummary: job.scheduleSummary,
		scheduleType: job.schedule.type,
		timezone: job.timezone,
		enabled: job.enabled,
		disabledReason: inspection.disabled_reason,
		killSwitchEnabled: job.killSwitchEnabled,
		expiresAt: inspection.expires_at,
		expired: inspection.expired,
		dueNow: inspection.due_now,
		lastRunStatus: job.lastRunStatus ?? null,
		nextRunAt: job.nextRunAt,
		lastRunAt: job.lastRunAt ?? null,
		runCount: job.runCount,
		successCount: job.successCount,
		errorCount: job.errorCount,
	}
}

const loadRecentRunsForJob = Effect.fn(
	'account-jobs-data.loadRecentRunsForJob',
)(function* (input: {
	env: Env
	userId: OwnerId
	jobId: string
}): Effect.fn.Return<Array<AccountJobRecentRun>, unknown> {
	const page = yield* legacy('account-jobs-data.listRunRecords', () =>
		listRunRecords({
			env: input.env,
			userId: input.userId,
			filter: { jobId: input.jobId },
			limit: recentRunsLimit,
		}),
	)
	return page.runs.map((run) => ({
		id: run.id,
		startedAt: run.startedAt,
		finishedAt: run.finishedAt ?? run.startedAt,
		status: run.status,
		durationMs: run.durationMs ?? 0,
		error: run.errorMessage,
		trigger: jobRunTriggerFromRecord(run),
	}))
})

const toDetail = Effect.fn('account-jobs-data.toDetail')(function* (input: {
	env: Env
	userId: OwnerId
	job: JobView
	packagesById: ReadonlyMap<string, { name: string; kodyId: string }>
	serverTiming?: Array<ServerTimingEntry>
}): Effect.fn.Return<AccountJobDetail, unknown> {
	const inspection = buildJobInspectionOutput(input.job)
	const recentRuns = yield* loadRecentRunsForJob({
		env: input.env,
		userId: input.userId,
		jobId: input.job.id,
	})
	return {
		...toListItem(input.job, input.packagesById, inspection),
		params: input.job.params ?? null,
		paramsHighlighted: yield* highlightJsonValue(
			input.env,
			input.job.params ?? {},
			{ serverTiming: input.serverTiming },
		),
		schedule: input.job.schedule,
		lastRunError: input.job.lastRunError ?? null,
		lastDurationMs: input.job.lastDurationMs ?? null,
		recentRuns,
		storageId: input.job.storageId,
		sourceId: input.job.sourceId,
		publishedCommit: input.job.publishedCommit,
		createdAt: input.job.createdAt,
		updatedAt: input.job.updatedAt,
	}
})

function toAlarm(state: JobManagerDebugState): AccountJobsAlarm {
	const debug = buildJobManagerDebugOutput(state, { kind: 'all' })
	return {
		bindingAvailable: debug.binding_available,
		status: debug.status,
		storedUserId: debug.stored_user_id,
		alarmScheduledFor: debug.alarm_scheduled_for,
		nextRunnableJobId: debug.next_runnable_job_id,
		nextRunnableRunAt: debug.next_runnable_run_at,
		alarmInSync: debug.alarm_in_sync,
	}
}

export const loadAccountJobsData = Effect.fn(
	'account-jobs-data.loadAccountJobsData',
)(function* (input: {
	env: Env
	user: AuthenticatedUser
	selectedJobId: string | null
	serverTiming?: Array<ServerTimingEntry>
}): Effect.fn.Return<AccountJobsLoaderData, unknown> {
	const userId = ownerIdFromCaller({
		request: input.user.request,
		user: input.user.mcpUser,
	})
	const personalId = personalOrgIdForPerson(input.user.mcpUser)
	const teamOrg = userId !== personalId
	const selectedJobId = input.selectedJobId
	const [inspection, savedPackages] = yield* Effect.all(
		[
			legacy('account-jobs-data.inspectJobsForUser', () =>
				inspectJobsForUser({
					env: input.env,
					userId,
				}),
			),
			legacy('account-jobs-data.listSavedPackagesByUserId', () =>
				listSavedPackagesByUserId(input.env.APP_DB, { userId }),
			),
		],
		{ concurrency: 'unbounded' },
	)
	const packagesById = new Map(
		savedPackages.map((savedPackage) => [
			savedPackage.id,
			{ name: savedPackage.name, kodyId: savedPackage.kodyId },
		]),
	)
	const selectedRecord = selectedJobId
		? (inspection.jobs.find((job) => job.id === selectedJobId) ?? null)
		: null

	return {
		ok: true,
		username: boundOrgSlugForUrls(input.user),
		teamOrg,
		jobs: inspection.jobs.map((job) => toListItem(job, packagesById)),
		selectedJob: selectedRecord
			? yield* toDetail({
					env: input.env,
					userId,
					job: selectedRecord,
					packagesById,
					serverTiming: input.serverTiming,
				})
			: null,
		selectedJobId,
		alarm: toAlarm(inspection.alarm),
	}
})
