import { readCronFunding } from '#worker/jobs/cron-credits.ts'
import { estimateScheduleMinIntervalMs } from '#worker/jobs/schedule.ts'
import { listIdleJobs } from '#worker/jobs/idle-job-controls.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { boundOrgSlugForUrls } from '#universal/community-links.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import { buildJobInspectionOutput } from '#mcp/capabilities/jobs/shared.ts'
import { jobsData } from '#worker/jobs/jobs-data.ts'
import { findJob, listJobs } from '#worker/jobs/inspect.ts'
import {
	packageIdFromJobId,
	requirePackageIdFromJobId,
} from '#worker/jobs/package-job-id.ts'
import type { JobSchedule, JobView } from '#worker/jobs/types.ts'
import {
	listSavedPackagesByIds,
	resolveSavedPackageRef,
} from '#worker/package-registry/repo.ts'
import { listRunRecords } from '#worker/run-records/service.ts'
import { jobRunTriggerFromRecord } from '#worker/run-records/types.ts'
import { highlightJsonValue } from '#app/highlight-code.ts'

type AuthenticatedUser = NonNullable<
	Awaited<ReturnType<typeof readAuthenticatedAppUser>>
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

const recentRunsLimit = 20
const accountJobsPageSize = 100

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

async function loadRecentRunsForJob(input: {
	env: Env
	userId: OwnerId
	jobId: string
}): Promise<Array<AccountJobRecentRun>> {
	const page = await listRunRecords({
		env: input.env,
		userId: input.userId,
		filter: { jobId: input.jobId },
		limit: recentRunsLimit,
	})
	return page.runs.map((run) => ({
		id: run.id,
		startedAt: run.startedAt,
		finishedAt: run.finishedAt ?? run.startedAt,
		status: run.status,
		durationMs: run.durationMs ?? 0,
		error: run.errorMessage,
		trigger: jobRunTriggerFromRecord(run),
	}))
}

async function toJobPageDetail(input: {
	job: JobView
	packagesById: Promise<ReadonlyMap<string, { name: string; kodyId: string }>>
}) {
	const inspection = buildJobInspectionOutput(input.job)
	const packagesById = await input.packagesById
	return {
		...toListItem(input.job, packagesById, inspection),
		hasParams: input.job.params != null,
		schedule: input.job.schedule,
		lastRunError: input.job.lastRunError ?? null,
		lastDurationMs: input.job.lastDurationMs ?? null,
		recentRuns: [] as Array<AccountJobRecentRun>,
		storageId: input.job.storageId,
		sourceId: input.job.sourceId,
		publishedCommit: input.job.publishedCommit,
		createdAt: input.job.createdAt,
		updatedAt: input.job.updatedAt,
	}
}

export function loadJobPackageLabels(
	env: Env,
	userId: OwnerId,
	jobs: ReadonlyArray<Pick<JobView, 'id'>>,
) {
	const packageIds = [
		...new Set(
			jobs.map((job) => packageIdFromJobId(job.id)).filter((id) => id !== null),
		),
	]
	return listSavedPackagesByIds(env.APP_DB, { userId, packageIds }).then(
		(packages) =>
			new Map(
				packages.map((pkg) => [pkg.id, { name: pkg.name, kodyId: pkg.kodyId }]),
			),
	)
}

export async function loadAccountJobList(input: {
	env: Env
	user: AuthenticatedUser
	page?: number
	work?: string
	jobId?: string
	/** Job-scoped readers: only these jobs fill the page. Omit for every job. */
	visibleJobIds?: ReadonlySet<string>
}) {
	const userId = input.user.request.org.id
	const page = Math.max(1, Math.floor(input.page ?? 1))
	const offset = (page - 1) * accountJobsPageSize
	const pkg = input.work
		? await resolveSavedPackageRef(input.env.APP_DB, {
				userId,
				ref: input.work,
				match: 'slug',
			})
		: undefined
	const records =
		input.work && !pkg
			? []
			: await listJobs({
					env: input.env,
					...(pkg ? { packageId: pkg.id } : {}),
					userId,
					limit: accountJobsPageSize + 1,
					offset,
					...(input.visibleJobIds
						? { visibleJobIds: input.visibleJobIds }
						: {}),
				})
	const jobs = records.slice(0, accountJobsPageSize)
	const selected = input.jobId
		? (records.find((job) => job.id === input.jobId) ??
			(await findJob({ env: input.env, userId, jobId: input.jobId })))
		: null
	const labels = loadJobPackageLabels(
		input.env,
		userId,
		selected ? [...jobs, selected] : jobs,
	)
	const [packagesById, detail, idleJobs, funding] = await Promise.all([
		labels,
		selected
			? toJobPageDetail({
					job: selected,
					packagesById: labels,
				})
			: null,
		listIdleJobs(
			input.env,
			input.user.request,
			input.visibleJobIds
				? (selected ? [...jobs, selected] : jobs).map((job) =>
						requirePackageIdFromJobId(job.id),
					)
				: undefined,
		),
		records.length || selected
			? readCronFunding(input.env, userId, new Date()).catch(
					(error: unknown) => {
						console.warn('cron-credit-status-unavailable', error)
						return null
					},
				)
			: null,
	])
	const isThrottled = (job: JobView) =>
		funding?.hourly &&
		job.enabled &&
		!job.killSwitchEnabled &&
		(estimateScheduleMinIntervalMs(job) ?? Infinity) < 3600000
	return {
		idleJobs,
		hourlyJobIds: (selected ? [...jobs, selected] : jobs)
			.filter(isThrottled)
			.map((job) => job.id),
		ok: true as const,
		username: boundOrgSlugForUrls(input.user),
		teamOrg: userId !== personalOrgIdForPerson(input.user.mcpUser),
		jobs: jobs.map((job) => toListItem(job, packagesById)),
		page,
		pageSize: accountJobsPageSize,
		hasNextPage: records.length > accountJobsPageSize,
		...(input.jobId ? { selection: { jobId: input.jobId, detail } } : {}),
	}
}

export async function loadAccountJobDetail(input: {
	env: Env
	user: AuthenticatedUser
	jobId: string
}) {
	const userId = input.user.request.org.id
	const job = await findJob({ env: input.env, userId, jobId: input.jobId })
	if (!job) return null
	return toJobPageDetail({
		job,
		packagesById: loadJobPackageLabels(input.env, userId, [job]),
	})
}

export async function loadAccountJobParams(input: {
	env: Env
	user: AuthenticatedUser
	jobId: string
}) {
	const userId = input.user.request.org.id
	const job = await jobsData(input.env).getJobById({
		userId,
		jobId: input.jobId,
	})
	const params = job?.record.params
	if (!params) return null
	return { params, highlighted: await highlightJsonValue(input.env, params) }
}

export async function loadAccountJobRecentRuns(input: {
	env: Env
	user: AuthenticatedUser
	jobId: string
}) {
	const userId = input.user.request.org.id
	const job = await jobsData(input.env).getJobById({
		userId,
		jobId: input.jobId,
	})
	return job
		? loadRecentRunsForJob({ env: input.env, userId, jobId: job.record.id })
		: null
}
