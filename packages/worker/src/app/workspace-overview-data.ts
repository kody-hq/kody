import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { buildJobInspectionOutput } from '#mcp/capabilities/jobs/shared.ts'
import { jobsData } from '#worker/jobs/jobs-data.ts'
import { toJobView } from '#worker/jobs/schedule.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { liveStatus } from '#worker/execution-contexts/service.ts'
import { listLiveOrgExecutionContexts } from '#worker/execution-contexts/store.ts'
import {
	listRunRecords,
	loadRunLocationCounts,
	loadWorkspaceRunCharts,
	summarizeRunRecords,
} from '#worker/run-records/service.ts'
import {
	overviewExecutionTotals,
	type WorkspaceRunCharts,
} from '#universal/workspace-charts.ts'
import {
	activitySummarySince,
	toActivityRunListItem,
	type AccountActivityRunListItem,
	type AccountActivitySummary,
} from '#app/account-activity-data.ts'
import type { AccountJobListItem } from '#app/account-jobs-data.ts'
import {
	buildRunLocations,
	type RegisteredRunContext,
	type RunLocations,
} from '#universal/run-locations.ts'

const overviewUpcomingJobsLimit = 4
const overviewRecentRunsLimit = 6
export const overviewRepositoriesLimit = 5
/** Enough tiles to fill a wide Overview rail; the rest scroll or live on the Apps page. */
export const overviewAppsLimit = 12

export type OverviewUpcomingJob = Pick<
	AccountJobListItem,
	'id' | 'name' | 'dueNow' | 'nextRunAt' | 'scheduleSummary'
>

export type OverviewRunHistory = {
	charts: WorkspaceRunCharts
	summary: AccountActivitySummary
}

/** The org's registered execution contexts with live online state. */
async function loadRegisteredRunContexts(input: {
	env: Env
	orgId: string
}): Promise<Array<RegisteredRunContext> | null> {
	try {
		const rows = await listLiveOrgExecutionContexts(
			input.env.APP_DB,
			input.orgId,
		)
		return await Promise.all(
			rows.map(async (row) => ({
				id: row.id,
				name: row.name,
				offline: (await liveStatus(input.env, row)).status !== 'online',
			})),
		)
	} catch (error) {
		reportHandledError('overview-run-locations-contexts', error)
		return null
	}
}

/** The next runnable jobs, soonest first, filtered and limited in SQL. */
export async function loadOverviewUpcomingJobs(input: {
	env: Env
	userId: OwnerId
	now?: Date
	/** Job-scoped readers: only these jobs are listed. Omit for every job. */
	visibleJobIds?: ReadonlySet<string>
}): Promise<Array<OverviewUpcomingJob>> {
	const now = input.now ?? new Date()
	const visibleJobIds = input.visibleJobIds
	const rows = await jobsData(input.env).listJobsForUser({
		userId: input.userId,
		runnableAt: now.toISOString(),
		...(visibleJobIds ? {} : { limit: overviewUpcomingJobsLimit }),
	})
	const visibleRows = visibleJobIds
		? rows.filter((row) => visibleJobIds.has(row.record.id))
		: rows
	return visibleRows.slice(0, overviewUpcomingJobsLimit).map((row) => {
		const job = toJobView(row.record)
		return {
			id: job.id,
			name: job.name,
			dueNow: buildJobInspectionOutput(job, { now }).due_now,
			nextRunAt: job.nextRunAt,
			scheduleSummary: job.scheduleSummary,
		}
	})
}

/**
 * Load the Overview execution summary and seven-day charts.
 *
 * Total and Running match the chart window; Open errors uses Activity's
 * untriaged count.
 */
export async function loadOverviewRunHistory(input: {
	env: Env
	userId: OwnerId
	now?: Date
}): Promise<OverviewRunHistory> {
	const now = input.now ?? new Date()
	const since = activitySummarySince(now)
	const [summary, charts] = await Promise.all([
		summarizeRunRecords({ env: input.env, userId: input.userId, since }),
		loadWorkspaceRunCharts({ env: input.env, userId: input.userId, now }),
	])
	const chartTotals = overviewExecutionTotals(charts)
	return {
		charts,
		summary: {
			since: charts.since,
			total: chartTotals.total,
			running: chartTotals.running,
			errors: summary.errors,
			ignored: summary.ignored,
			resolved: summary.resolved,
		},
	}
}

export async function loadOverviewRecentRuns(input: {
	env: Env
	userId: OwnerId
}): Promise<Array<AccountActivityRunListItem>> {
	const page = await listRunRecords({
		env: input.env,
		userId: input.userId,
		filter: { since: activitySummarySince(new Date()), errorTriage: 'all' },
		limit: overviewRecentRunsLimit,
	})
	return page.runs.slice(0, overviewRecentRunsLimit).map(toActivityRunListItem)
}

export async function loadOverviewRunLocations(input: {
	env: Env
	userId: OwnerId
	now?: Date
}): Promise<RunLocations | null> {
	const now = input.now ?? new Date()
	const [locationCounts, contexts] = await Promise.all([
		loadRunLocationCounts({
			env: input.env,
			userId: input.userId,
			now,
		}).catch((error: unknown) => {
			reportHandledError('overview-run-locations-counts', error)
			return null
		}),
		loadRegisteredRunContexts({ env: input.env, orgId: input.userId }),
	])
	return locationCounts
		? buildRunLocations({ counts: locationCounts, contexts })
		: null
}
