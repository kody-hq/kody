import { createListDetailLinks } from '#client/list-detail-route.ts'
import type { AccountJobsViewFilter } from '#client/routes/account-jobs-filter.ts'
import type { AccountJobListItem } from '#universal/loader-data.ts'
import { colors } from '#universal/styles/tokens.ts'

export const jobsRoute = createListDetailLinks('/account/jobs')

export const viewFilterOptions: Array<{
	value: AccountJobsViewFilter
	label: string
}> = [
	{ value: 'active', label: 'Active' },
	{ value: 'history', label: 'History' },
	{ value: 'all', label: 'All' },
]

export type AccountJobsActionPayload = {
	ok: true
	jobId: string
	runNow?: {
		ok: boolean
		error: string | null
		contextRun?: {
			state: 'queued' | 'running'
			context: string
			expiresAt: string | null
		} | null
		recordWarning?: string
	}
}

export type AccountJobsMessageTone = 'info' | 'error'

export type PostAccountJobsAction<TInput> = (
	input: TInput & {
		successMessage: (payload: AccountJobsActionPayload) => string | null
		successTone?: (payload: AccountJobsActionPayload) => AccountJobsMessageTone
		failureMessage: string
		afterSuccess?: (payload: AccountJobsActionPayload) => void
	},
) => Promise<void>

/** Copy after Run now finishes (the run is awaited, not merely requested). */
export function runNowSuccessMessage(payload: AccountJobsActionPayload) {
	const message = runNowOutcomeMessage(payload)
	const warning = payload.runNow?.recordWarning
	if (!warning) return message
	return `${message}${/[.!?]$/.test(message) ? '' : '.'} ${warning}`
}

function runNowOutcomeMessage(payload: AccountJobsActionPayload) {
	if (payload.runNow && !payload.runNow.ok) {
		return `Run finished with an error${payload.runNow.error ? `: ${payload.runNow.error}` : '.'}`
	}
	const contextRun = payload.runNow?.contextRun
	if (contextRun?.state === 'queued') {
		const until = contextRun.expiresAt
			? ` or ${new Date(contextRun.expiresAt).toLocaleString()}`
			: ''
		return `${contextRun.context} is offline. The run is queued until it reconnects${until}; Activity shows the result.`
	}
	if (contextRun?.state === 'running') {
		return `Started on ${contextRun.context}. Activity shows the result.`
	}
	return 'Job ran successfully.'
}

export function runNowSuccessTone(
	payload: AccountJobsActionPayload,
): AccountJobsMessageTone {
	return payload.runNow && !payload.runNow.ok ? 'error' : 'info'
}

export function emptyJobsMessage(input: {
	work?: string
	totalCount: number
	filteredCount: number
	view: AccountJobsViewFilter
	search: string
	page?: number
}) {
	if (input.totalCount === 0 && (input.page ?? 1) > 1) {
		return 'No jobs on this page. Go back to the previous page.'
	}
	if (input.totalCount === 0) {
		if (input.work) return 'No jobs to show for this package.'
		return 'No scheduled jobs yet. Ask Kody to add one on a saved package.'
	}
	if (input.filteredCount > 0) return null
	if (input.search || input.view === 'all') {
		return 'No jobs match the current filters.'
	}
	if (input.view === 'history') {
		return 'No inactive or past jobs.'
	}
	return 'No active or upcoming jobs. Switch to History or All to see other jobs.'
}

export function packageLabel(job: Pick<AccountJobListItem, 'packageName'>) {
	return job.packageName ?? 'Package'
}

export function statusLabel(
	job: Pick<
		AccountJobListItem,
		'enabled' | 'killSwitchEnabled' | 'dueNow' | 'lastRunStatus' | 'expired'
	>,
) {
	if (job.killSwitchEnabled) return 'Kill switch on'
	if (job.expired) return 'Expired'
	if (!job.enabled) return 'Disabled'
	if (job.dueNow) return 'Due now'
	if (job.lastRunStatus === 'error') return 'Last run failed'
	if (job.lastRunStatus === 'success') return 'Last run ok'
	return 'Scheduled'
}

export function statusColor(
	job: Pick<
		AccountJobListItem,
		'enabled' | 'killSwitchEnabled' | 'dueNow' | 'lastRunStatus' | 'expired'
	>,
) {
	if (job.killSwitchEnabled) return colors.error
	if (job.expired) return colors.textMuted
	if (!job.enabled) return colors.textMuted
	if (job.dueNow) return colors.primary
	if (job.lastRunStatus === 'error') return colors.error
	if (job.lastRunStatus === 'success') return colors.primary
	return colors.textMuted
}

export function formatDurationMs(durationMs: number | null) {
	if (durationMs == null) return '—'
	if (durationMs < 1000) return `${durationMs} ms`
	return `${(durationMs / 1000).toFixed(1)} s`
}
