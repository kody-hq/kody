import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { buildJobInspectionOutput } from '#mcp/capabilities/jobs/shared.ts'
import { jobsData } from '#worker/jobs/jobs-data.ts'
import { toJobView } from '#worker/jobs/schedule.ts'
import {
	listRunRecords,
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

export const overviewUpcomingJobsLimit = 4
export const overviewRecentRunsLimit = 6
export const overviewRepositoriesLimit = 5

export type OverviewUpcomingJob = Pick<
	AccountJobListItem,
	'id' | 'name' | 'dueNow' | 'nextRunAt' | 'scheduleSummary'
>

export type OverviewRunHistory = {
	charts: WorkspaceRunCharts
	summary: AccountActivitySummary
	runs: Array<AccountActivityRunListItem>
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
	const [summary, page, charts] = await Promise.all([
		summarizeRunRecords({ env: input.env, userId: input.userId, since }),
		listRunRecords({
			env: input.env,
			userId: input.userId,
			filter: { since, errorTriage: 'all' },
			limit: overviewRecentRunsLimit,
		}),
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
		runs: page.runs
			.slice(0, overviewRecentRunsLimit)
			.map(toActivityRunListItem),
	}
}
