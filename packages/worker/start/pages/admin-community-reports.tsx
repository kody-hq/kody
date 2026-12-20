import { css } from '@tokenami/css'
import { submissionGateState } from '#client/routes/submission-gate-state.ts'
import { sendUiEvent } from '#client/ui-actor.ts'
import { useActorRef } from '@xstate/react'
import { Field } from '../components/field.tsx'
import { Button } from '../components/button.tsx'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import {
	dismissAdminCommunityReport,
	delistAdminCommunityReport,
	deleteAdminCommunityReport,
	banAdminReportReporter,
	banAdminReportOwner,
} from '#start/server/admin-mutations'
import type { AdminCommunityReportsLoaderData } from '#universal/loader-data.ts'
import { cardCss, descriptionCss } from '#universal/styles/style-primitives.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { useMutation } from '@tanstack/react-query'
import { useState, type MouseEvent } from 'react'
import { formatTimestamp } from '../components/local-timestamp.tsx'
import { SiteLink } from '../components/site-link.tsx'
import { usePageInvalidation } from '../page-invalidation.ts'
import {
	AccountManagementInlineLinkNav,
	AccountManagementMessage,
	AccountManagementShell,
	AdminPageHeader,
	IdValue,
} from './account-management-components.tsx'
import { Input } from '../components/input.tsx'
/**
 * `IdValue` is a flex row (value plus copy control), so the label beside it
 * needs a flex line of its own rather than the default text flow.
 */
const idLineProps = css(descriptionCss, {
	'--display': 'flex',
	'--align-items': 'center',
	'--flex-wrap': 'wrap',
	'--gap': spacing.xs,
})
type ReportIntent =
	| 'dismiss'
	| 'delist'
	| 'delete'
	| 'ban_reporter'
	| 'ban_reportee'
const statusOptions = [
	{ value: 'open', label: 'Open' },
	{ value: 'resolved', label: 'Resolved' },
	{ value: 'dismissed', label: 'Dismissed' },
	{ value: 'all', label: 'All' },
] as const
function buildReportsHref(currentHref: string, status: string) {
	const url = new URL(currentHref, 'http://localhost')
	if (status === 'open') url.searchParams.delete('status')
	else url.searchParams.set('status', status)
	return `${url.pathname}${url.search}`
}
export function AdminCommunityReportsPage({
	payload,
	currentHref,
}: {
	payload: AdminCommunityReportsLoaderData
	currentHref: string
}) {
	const { reports } = payload
	const requestedStatus = new URL(
		currentHref,
		'https://kody.local',
	).searchParams.get('status')
	const statusFilter =
		statusOptions.find((option) => option.value === requestedStatus)?.value ??
		'open'
	const invalidatePages = usePageInvalidation(mutationResources)
	const actionGate = useActorRef(submissionGateState)
	const mutation = useMutation({
		mutationFn: ({
			intent,
			...data
		}: {
			intent: ReportIntent
			reportId: string
			note?: string
		}) => {
			switch (intent) {
				case 'dismiss':
					return dismissAdminCommunityReport({ data })
				case 'delist':
					return delistAdminCommunityReport({ data })
				case 'delete':
					return deleteAdminCommunityReport({ data })
				case 'ban_reporter':
					return banAdminReportReporter({ data })
				case 'ban_reportee':
					return banAdminReportOwner({ data })
			}
		},
		onMutate: () => invalidatePages,
		onSettled: async (_data, _error, _body, reconcile) => {
			try {
				await reconcile?.()
			} finally {
				actionGate.send({ type: 'SETTLED' })
			}
		},
		gcTime: 0,
	})
	const [message, setMessage] = useState<string | null>(null)
	const [noteByReportId, setNoteByReportId] = useState(
		new Map<string, string>(),
	)
	const [pendingDoubleCheckKey, setPendingDoubleCheckKey] = useState<
		string | null
	>(null)
	function getDoubleCheckKey(reportId: string, intent: ReportIntent) {
		return `${reportId}:${intent}`
	}
	function isDoubleCheckActive(reportId: string, intent: ReportIntent) {
		return pendingDoubleCheckKey === getDoubleCheckKey(reportId, intent)
	}

	function getNote(reportId: string) {
		return noteByReportId.get(reportId) ?? ''
	}
	function setNote(reportId: string, value: string) {
		setNoteByReportId((previous) => new Map(previous).set(reportId, value))
	}
	function submitReportAction(reportId: string, intent: ReportIntent) {
		if (mutation.isPending || !sendUiEvent(actionGate, { type: 'SUBMIT' }))
			return
		setMessage(null)
		mutation.mutate(
			{ intent, reportId, note: getNote(reportId) || undefined },
			{
				onError: (error) => setMessage(error.message),
			},
		)
	}
	const isMutating = mutation.isPending
	const pending = false
	const status: string = 'ready'
	return (
		<AccountManagementShell
			layout="list"
			currentHref={currentHref}
			busy={pending}
		>
			<AdminPageHeader
				title="Community reports"
				description="Review open reports and moderate community listings."
				currentHref={currentHref}
			/>

			<AccountManagementInlineLinkNav
				label="Report status"
				items={statusOptions.map((option) => ({
					href: buildReportsHref(currentHref, option.value),
					label: option.label,
					active: statusFilter === option.value,
				}))}
			/>

			{status === 'loading' ? (
				<LoadingIndicator label="Loading community reports…" />
			) : null}
			{message ? (
				<AccountManagementMessage tone={status === 'error' ? 'error' : 'info'}>
					{message}
				</AccountManagementMessage>
			) : null}

			<div {...css({ '--display': 'grid', '--gap': spacing.lg })}>
				{status === 'ready' && reports.length === 0 ? (
					<p {...css(descriptionCss)}>No reports in this view.</p>
				) : null}
				{status === 'ready'
					? reports.map((report) => (
							<article key={report.id} {...css(cardCss)}>
								<h2
									{...css({
										'--margin': 0,
										'--font-size': typography.fontSize.lg,
										'--font-weight': typography.fontWeight.semibold,
									})}
								>
									<SiteLink
										href={`/community/${report.listingId}`}
										{...css({
											'--color': colors.primaryText,
											'--text-decoration': 'none',
										})}
									>
										{report.listingName}
									</SiteLink>
								</h2>
								<p {...css(descriptionCss)}>
									<strong>Status:</strong> {report.status}
								</p>
								{report.pendingAction && (
									<p {...css(descriptionCss)}>
										{report.awaitingRestoration
											? `The listing was removed. Retry ${report.pendingAction === 'delist' ? 'Delist' : 'Delete'} after restoration or permanent deletion.`
											: report.pendingAction === 'delist'
												? 'Delisting started. If it was interrupted, choose Delist again to finish.'
												: 'Deletion started. If it was interrupted, choose Delete again to finish.'}
									</p>
								)}
								<p {...idLineProps}>
									<strong>Reporter:</strong>
									<IdValue
										value={report.reporterUserId}
										label="reporter user id"
									/>
								</p>
								<p {...idLineProps}>
									<strong>Owner:</strong>
									<IdValue
										value={report.listingOwnerUserId}
										label="listing owner user id"
									/>
								</p>
								<p {...css(descriptionCss)}>
									<strong>Created:</strong> {formatTimestamp(report.createdAt)}
								</p>
								<p {...css(descriptionCss)}>{report.reason}</p>

								<Field label="Moderation note">
									<Input
										value={getNote(report.id)}
										disabled={isMutating}
										placeholder="Optional note for dismiss, delist, delete, or ban"
										onInput={(event) => {
											setNote(
												report.id,
												(event.target as HTMLInputElement).value,
											)
										}}
									/>
								</Field>

								<div
									{...css({
										'--display': 'flex',
										'--gap': spacing.sm,
										'--flex-wrap': 'wrap',
									})}
								>
									<Button
										disabled={
											isMutating ||
											report.status !== 'open' ||
											report.pendingAction != null
										}
										onClick={() =>
											void submitReportAction(report.id, 'dismiss')
										}
										variant="secondary"
									>
										Dismiss
									</Button>
									<Button
										disabled={
											isMutating ||
											report.status !== 'open' ||
											report.pendingAction === 'delete' ||
											report.awaitingRestoration
										}
										{...{
											onBlur: () => {
												if (
													pendingDoubleCheckKey ===
													getDoubleCheckKey(report.id, 'delist')
												)
													setPendingDoubleCheckKey(null)
											},
											onClick: (event: MouseEvent<HTMLButtonElement>) => {
												if (
													pendingDoubleCheckKey !==
													getDoubleCheckKey(report.id, 'delist')
												) {
													event.preventDefault()
													setPendingDoubleCheckKey(
														getDoubleCheckKey(report.id, 'delist'),
													)
													return
												}
												setPendingDoubleCheckKey(null)
												;(() => {
													void submitReportAction(report.id, 'delist')
												})()
											},
										}}
										variant="danger"
									>
										{isDoubleCheckActive(report.id, 'delist')
											? 'Confirm delist'
											: 'Delist'}
									</Button>
									<Button
										disabled={
											isMutating ||
											report.status !== 'open' ||
											report.pendingAction === 'delist' ||
											report.awaitingRestoration
										}
										{...{
											onBlur: () => {
												if (
													pendingDoubleCheckKey ===
													getDoubleCheckKey(report.id, 'delete')
												)
													setPendingDoubleCheckKey(null)
											},
											onClick: (event: MouseEvent<HTMLButtonElement>) => {
												if (
													pendingDoubleCheckKey !==
													getDoubleCheckKey(report.id, 'delete')
												) {
													event.preventDefault()
													setPendingDoubleCheckKey(
														getDoubleCheckKey(report.id, 'delete'),
													)
													return
												}
												setPendingDoubleCheckKey(null)
												;(() => {
													void submitReportAction(report.id, 'delete')
												})()
											},
										}}
										variant="danger"
									>
										{isDoubleCheckActive(report.id, 'delete')
											? 'Confirm delete'
											: 'Delete'}
									</Button>
									<Button
										disabled={isMutating}
										{...{
											onBlur: () => {
												if (
													pendingDoubleCheckKey ===
													getDoubleCheckKey(report.id, 'ban_reporter')
												)
													setPendingDoubleCheckKey(null)
											},
											onClick: (event: MouseEvent<HTMLButtonElement>) => {
												if (
													pendingDoubleCheckKey !==
													getDoubleCheckKey(report.id, 'ban_reporter')
												) {
													event.preventDefault()
													setPendingDoubleCheckKey(
														getDoubleCheckKey(report.id, 'ban_reporter'),
													)
													return
												}
												setPendingDoubleCheckKey(null)
												;(() => {
													void submitReportAction(report.id, 'ban_reporter')
												})()
											},
										}}
										variant="danger"
									>
										{isDoubleCheckActive(report.id, 'ban_reporter')
											? 'Confirm ban reporter'
											: 'Ban reporter'}
									</Button>
									<Button
										disabled={isMutating}
										{...{
											onBlur: () => {
												if (
													pendingDoubleCheckKey ===
													getDoubleCheckKey(report.id, 'ban_reportee')
												)
													setPendingDoubleCheckKey(null)
											},
											onClick: (event: MouseEvent<HTMLButtonElement>) => {
												if (
													pendingDoubleCheckKey !==
													getDoubleCheckKey(report.id, 'ban_reportee')
												) {
													event.preventDefault()
													setPendingDoubleCheckKey(
														getDoubleCheckKey(report.id, 'ban_reportee'),
													)
													return
												}
												setPendingDoubleCheckKey(null)
												;(() => {
													void submitReportAction(report.id, 'ban_reportee')
												})()
											},
										}}
										variant="danger"
									>
										{isDoubleCheckActive(report.id, 'ban_reportee')
											? 'Confirm ban owner'
											: 'Ban owner'}
									</Button>
								</div>
							</article>
						))
					: null}
			</div>
		</AccountManagementShell>
	)
}

const mutationResources = [
	'loadAdminCommunityReports',
	'loadCommunity',
	'loadPackage',
	'loadProfile',
] as const
