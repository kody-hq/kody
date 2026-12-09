import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { boundOrgSlugForUrls } from '#universal/community-links.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import {
	buildJobInspectionOutput,
	buildJobManagerDebugOutput,
} from '#mcp/capabilities/jobs/shared.ts'
import { jobsData } from '#worker/jobs/jobs-data.ts'
import { findJob, inspectJobsForUser, listJobs } from '#worker/jobs/inspect.ts'
import type { JobManagerDebugState } from '#worker/jobs/manager-client.ts'
import {
	packageIdFromJobId,
	requirePackageIdFromJobId,
} from '#worker/jobs/package-job-id.ts'
import type { JobSchedule, JobView } from '#worker/jobs/types.ts'
import { listSavedPackagesByIds } from '#worker/package-registry/repo.ts'
import { listRunRecords } from '#worker/run-records/service.ts'
import { jobRunTriggerFromRecord } from '#worker/run-records/types.ts'
import type { HighlightedCode } from '#universal/highlighted-code.ts'
import { highlightJsonValue } from '#app/highlight-code.ts'
import type { ServerTimingEntry } from '#worker/server-timing.ts'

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

type AccountJobSchedule = JobSchedule

type AccountJobDetail = AccountJobListItem & {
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

type AccountJobsAlarm = {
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
	/** 1-based page of {@link accountJobsPageSize} jobs, enabled first. */
	page: number
	pageSize: number
	hasNextPage: boolean
	selectedJob: AccountJobDetail | null
	selectedJobId: string | null
	alarm?: AccountJobsAlarm
}

const accountJobsBasePath = '/account/jobs'
const recentRunsLimit = 20
const accountJobsPageSize = 100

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
			try {
				const jobId = decodeURIComponent(segment)
				if (jobId) return jobId
			} catch {
				if (segment) return segment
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

async function toDetail(input: {
	env: Env
	userId: OwnerId
	job: JobView
	packagesById: Promise<ReadonlyMap<string, { name: string; kodyId: string }>>
	includeExtras?: boolean
	serverTiming?: Array<ServerTimingEntry>
}): Promise<AccountJobDetail> {
	const inspection = buildJobInspectionOutput(input.job)
	const params =
		input.includeExtras === false ? null : (input.job.params ?? null)
	const [packagesById, recentRuns, paramsHighlighted] = await Promise.all([
		input.packagesById,
		input.includeExtras === false
			? []
			: loadRecentRunsForJob({
					env: input.env,
					userId: input.userId,
					jobId: input.job.id,
				}),
		params
			? highlightJsonValue(input.env, params, {
					serverTiming: input.serverTiming,
				})
			: undefined,
	])
	return {
		...toListItem(input.job, packagesById, inspection),
		params,
		paramsHighlighted,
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
}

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

function loadJobPackageLabels(
	env: Env,
	userId: OwnerId,
	jobs: ReadonlyArray<JobView>,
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
	jobId?: string
	/** Job-scoped readers: only these jobs fill the page. Omit for every job. */
	visibleJobIds?: ReadonlySet<string>
}) {
	const userId = ownerIdFromCaller({
		request: input.user.request,
		user: input.user.mcpUser,
	})
	const page = Math.max(1, Math.floor(input.page ?? 1))
	const offset = (page - 1) * accountJobsPageSize
	const visibleJobIds = input.visibleJobIds
	const records = visibleJobIds
		? (await listJobs({ env: input.env, userId }))
				.filter((job) => visibleJobIds.has(job.id))
				.slice(offset, offset + accountJobsPageSize + 1)
		: await listJobs({
				env: input.env,
				userId,
				limit: accountJobsPageSize + 1,
				offset,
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
	const [packagesById, detail] = await Promise.all([
		labels,
		selected
			? toJobPageDetail({
					env: input.env,
					userId,
					job: selected,
					packagesById: labels,
				})
			: null,
	])
	return {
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
	const userId = ownerIdFromCaller({
		request: input.user.request,
		user: input.user.mcpUser,
	})
	const job = await findJob({ env: input.env, userId, jobId: input.jobId })
	if (!job) return null
	return toJobPageDetail({
		env: input.env,
		userId,
		job,
		packagesById: loadJobPackageLabels(input.env, userId, [job]),
	})
}

async function toJobPageDetail(input: Parameters<typeof toDetail>[0]) {
	const {
		params: _params,
		paramsHighlighted: _highlighted,
		...detail
	} = await toDetail({ ...input, includeExtras: false })
	return { ...detail, hasParams: input.job.params != null }
}

export async function loadAccountJobParams(input: {
	env: Env
	user: AuthenticatedUser
	jobId: string
}) {
	const userId = ownerIdFromCaller({
		request: input.user.request,
		user: input.user.mcpUser,
	})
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
	const userId = ownerIdFromCaller({
		request: input.user.request,
		user: input.user.mcpUser,
	})
	const job = await jobsData(input.env).getJobById({
		userId,
		jobId: input.jobId,
	})
	return job
		? loadRecentRunsForJob({ env: input.env, userId, jobId: job.record.id })
		: null
}

/** Load one page of jobs and the selected job's details, even off-page. */
export async function loadAccountJobsData(input: {
	env: Env
	user: AuthenticatedUser
	selectedJobId: string | null
	/** 1-based; defaults to the first page. */
	page?: number
	serverTiming?: Array<ServerTimingEntry>
}): Promise<AccountJobsLoaderData> {
	const userId = ownerIdFromCaller({
		request: input.user.request,
		user: input.user.mcpUser,
	})
	const personalId = personalOrgIdForPerson(input.user.mcpUser)
	const teamOrg = userId !== personalId
	const selectedJobId = input.selectedJobId
	const page = Math.max(1, Math.floor(input.page ?? 1))
	const inspection = await inspectJobsForUser({
		env: input.env,
		userId,
		limit: accountJobsPageSize + 1,
		offset: (page - 1) * accountJobsPageSize,
		includeJobId: selectedJobId,
	})
	const jobs = inspection.jobs.slice(0, accountJobsPageSize)
	const selectedRecord = selectedJobId
		? (jobs.find((job) => job.id === selectedJobId) ??
			inspection.includedJob ??
			null)
		: null
	const packagesRead = loadJobPackageLabels(
		input.env,
		userId,
		selectedRecord ? [...jobs, selectedRecord] : jobs,
	)
	const [packagesById, selectedJob] = await Promise.all([
		packagesRead,
		selectedRecord
			? toDetail({
					env: input.env,
					userId,
					job: selectedRecord,
					packagesById: packagesRead,
					serverTiming: input.serverTiming,
				})
			: null,
	])
	return {
		ok: true,
		username: boundOrgSlugForUrls(input.user),
		teamOrg,
		jobs: jobs.map((job) => toListItem(job, packagesById)),
		page,
		pageSize: accountJobsPageSize,
		hasNextPage: inspection.jobs.length > accountJobsPageSize,
		selectedJob,
		selectedJobId,
		alarm: toAlarm(inspection.alarm),
	}
}
