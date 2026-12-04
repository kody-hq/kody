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

export const overviewUpcomingJobsLimit = 4
export const overviewRecentRunsLimit = 6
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
	runs: Array<AccountActivityRunListItem>
	/** `null` when the location counts could not be read. */
	locations: RunLocations | null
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
}): Promise<Array<OverviewUpcomingJob>> {
	const now = input.now ?? new Date()
	const rows = await jobsData(input.env).listJobsForUser({
		userId: input.userId,
		runnableAt: now.toISOString(),
		limit: overviewUpcomingJobsLimit,
	})
	return rows.slice(0, overviewUpcomingJobsLimit).map((row) => {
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
 * Load the Overview execution summary, seven-day charts, and latest runs.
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
	const [summary, page, charts, locationCounts, contexts] = await Promise.all([
		summarizeRunRecords({ env: input.env, userId: input.userId, since }),
		listRunRecords({
			env: input.env,
			userId: input.userId,
			filter: { since, errorTriage: 'all' },
			limit: overviewRecentRunsLimit,
		}),
		loadWorkspaceRunCharts({ env: input.env, userId: input.userId, now }),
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
		runs: page.runs
			.slice(0, overviewRecentRunsLimit)
			.map(toActivityRunListItem),
		locations: locationCounts
			? buildRunLocations({ counts: locationCounts, contexts })
			: null,
	}
}
