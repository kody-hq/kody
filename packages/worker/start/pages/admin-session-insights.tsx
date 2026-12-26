/** @jsxImportSource @emotion/react */
import {
	useMutation,
	useQueryClient,
	type QueryKey,
} from '@tanstack/react-query'
import { useState } from 'react'
import {
	markAdminSessionPatternFixed,
	retireAdminSessionCategory,
} from '#start/server/admin-session-insights'
import type { AdminSessionInsights } from '#worker/session-analytics/insights.ts'
import {
	sessionInsightsMinOrgs,
	sessionInsightsMinSessions,
	sessionStuckKindLabels,
} from '#universal/session-analytics.ts'
import { colors, typography } from '#universal/styles/tokens.ts'
import { Button } from '../components/button.tsx'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { RecordTable } from './record-table.tsx'
import {
	AccountManagementStatusToast,
	AccountManagementPanel,
	AccountManagementShell,
	AdminPageHeader,
	MetadataGrid,
} from './account-management-components.tsx'

const mutedCss = {
	margin: 0,
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
}

function percent(value: number | null) {
	return value === null ? 'Not enough data' : `${Math.round(value * 100)}%`
}
function share(part: number, whole: number) {
	return whole > 0 ? `${Math.round((part / whole) * 100)}%` : 'None yet'
}
function ratio(part: number, whole: number) {
	return whole > 0 ? part / whole : null
}

export function AdminSessionInsightsRoute({
	data,
	queryKey,
}: {
	data: AdminSessionInsights
	queryKey: QueryKey
}) {
	const currentHref = useMatchedPageScope().pageLocation.href
	const client = useQueryClient()
	const [error, setError] = useState<string | null>(null)
	const settle = {
		onSettled: () => client.invalidateQueries({ queryKey, exact: true }),
		onError: (failure: Error) => setError(failure.message),
		onMutate: () => setError(null),
	}
	const markFixed = useMutation({
		mutationFn: (fields: Parameters<typeof markAdminSessionPatternFixed>[0]) =>
			markAdminSessionPatternFixed(fields),
		...settle,
	})
	const retire = useMutation({
		mutationFn: (fields: Parameters<typeof retireAdminSessionCategory>[0]) =>
			retireAdminSessionCategory(fields),
		...settle,
	})
	const busy = markFixed.isPending || retire.isPending
	const { summary, labelChecks } = data
	const minimum = `at least ${sessionInsightsMinSessions} sessions from at least ${sessionInsightsMinOrgs} organizations`
	return (
		<AccountManagementShell
			layout="dashboard"
			currentHref={currentHref}
			maxWidth="min(100%, 92rem)"
		>
			<AdminPageHeader
				title="Session insights"
				description={`How agent sessions go across organizations that turned on session analytics. Combined totals only. The opt-in count, category names and statuses, and category name checks always show; other session counts and rates show once they have ${minimum}.`}
				currentHref={currentHref}
			/>
			<AccountManagementStatusToast
				tone="error"
				onDismiss={() => setError(null)}
			>
				{error}
			</AccountManagementStatusToast>
			<AccountManagementPanel title={`Last ${data.windowDays} days`}>
				<MetadataGrid
					items={[
						{
							label: 'Organizations opted in',
							value: data.optedInOrgs.toLocaleString(),
						},
						...(summary
							? [
									{
										label: 'Sessions',
										value: summary.sessions.toLocaleString(),
									},
									{
										label: 'Ended without errors',
										value: share(summary.endedWithoutErrors, summary.sessions),
									},
									{
										label: 'Recovered after errors',
										value: share(summary.recovered, summary.sessions),
									},
									{
										label: 'Ended stuck',
										value: share(summary.stuck, summary.sessions),
									},
									{
										label: 'Sessions that got a hint',
										value: summary.nudgedSessions.toLocaleString(),
									},
								]
							: [{ label: 'Sessions', value: `Shown at ${minimum}` }]),
					]}
				/>
			</AccountManagementPanel>
			<AccountManagementPanel
				title="Where sessions get stuck"
				description="Ranked by sessions. Mark a pattern fixed to compare the share stuck before and after."
			>
				{data.patterns.length === 0 ? (
					<p css={mutedCss}>No stuck pattern is over the minimum yet.</p>
				) : (
					<RecordTable
						mode="none"
						stackWhenNarrow
						ariaLabel="Stuck patterns"
						columns={[
							{ key: 'category', label: 'Category', primary: true },
							{ key: 'stuckOn', label: 'Stuck on' },
							{
								key: 'sessions',
								label: 'Sessions',
								align: 'end',
								sortType: 'number',
							},
							{
								key: 'orgs',
								label: 'Organizations',
								align: 'end',
								sortType: 'number',
							},
							{
								key: 'share',
								label: 'Share of category',
								align: 'end',
								sortType: 'number',
							},
							{ key: 'fix', label: 'Fix', sortable: false },
						]}
						rows={data.patterns.map((pattern) => {
							const fixed = pattern.fixedOn
								? `Marked fixed ${pattern.fixedOn}: ${percent(pattern.before)} before, ${percent(pattern.after)} after`
								: null
							return {
								id: `${pattern.categoryId}|${pattern.stuckKind}|${pattern.stuckTool}`,
								cells: {
									category: pattern.categoryName,
									stuckOn: `${sessionStuckKindLabels[pattern.stuckKind]} (${pattern.stuckTool})`,
									sessions: pattern.sessions.toLocaleString(),
									orgs: pattern.orgs.toLocaleString(),
									share: `${Math.round(pattern.share * 100)}%`,
									fix: fixed ?? (
										<Button
											type="button"
											variant="secondary"
											size="sm"
											disabled={busy}
											onClick={() =>
												markFixed.mutate({
													data: {
														categoryId: pattern.categoryId,
														stuckKind: pattern.stuckKind,
														stuckTool: pattern.stuckTool,
													},
												})
											}
										>
											Mark fixed
										</Button>
									),
								},
								values: {
									sessions: pattern.sessions,
									orgs: pattern.orgs,
									share: pattern.share,
									fix: fixed ?? 'Not marked fixed',
								},
							}
						})}
						dataControls={{
							initialState: { sorting: [{ id: 'sessions', desc: true }] },
							search: {
								label: 'Search stuck patterns',
								placeholder: 'Search category or tool',
							},
							exportName: 'admin-session-stuck-patterns',
							visibilityKey: 'admin-session-stuck-patterns',
						}}
					/>
				)}
			</AccountManagementPanel>
			<AccountManagementPanel
				title="Success by client"
				description="Clients over the minimum."
			>
				{data.clients.length === 0 ? (
					<p css={mutedCss}>No client is over the minimum yet.</p>
				) : (
					<RecordTable
						mode="none"
						ariaLabel="Sessions by client"
						columns={[
							{ key: 'client', label: 'Client', primary: true },
							{
								key: 'sessions',
								label: 'Sessions',
								align: 'end',
								sortType: 'number',
							},
							{
								key: 'endedWithoutErrors',
								label: 'Ended without errors',
								align: 'end',
								sortType: 'number',
							},
							{
								key: 'stuck',
								label: 'Ended stuck',
								align: 'end',
								sortType: 'number',
							},
						]}
						rows={data.clients.map((row) => ({
							id: row.clientName,
							cells: {
								client: row.clientName,
								sessions: row.sessions.toLocaleString(),
								endedWithoutErrors: share(row.endedWithoutErrors, row.sessions),
								stuck: share(row.stuck, row.sessions),
							},
							values: {
								sessions: row.sessions,
								endedWithoutErrors: ratio(row.endedWithoutErrors, row.sessions),
								stuck: ratio(row.stuck, row.sessions),
							},
						}))}
						dataControls={{
							search: { label: 'Search clients' },
							exportName: 'admin-session-clients',
							visibilityKey: 'admin-session-clients',
						}}
					/>
				)}
			</AccountManagementPanel>
			<AccountManagementPanel
				title="Category name checks"
				description="Whether categorization is working. Each new name gets a format check, then a second model that sees only the name and says whether it holds user data. Up to three attempts."
			>
				<MetadataGrid
					items={[
						{
							label: 'Sessions labeled',
							value: labelChecks.labeled.toLocaleString(),
						},
						{
							label: 'Reused a category',
							value: labelChecks.reused.toLocaleString(),
						},
						{
							label: 'Names proposed',
							value: labelChecks.proposals.toLocaleString(),
						},
						{
							label: 'Names accepted',
							value: labelChecks.accepted.toLocaleString(),
						},
						{
							label: 'Rejected by format check',
							value: labelChecks.rejectedPrecheck.toLocaleString(),
						},
						{
							label: 'Rejected by second model',
							value: labelChecks.rejectedJudge.toLocaleString(),
						},
						{
							label: 'Rejection rate',
							value: percent(labelChecks.rejectionRate),
						},
						{
							label: 'Failed all three attempts',
							value: `${labelChecks.failedThreeAttempts.toLocaleString()} (${percent(labelChecks.threeAttemptFailureRate)})`,
						},
						{
							label: 'Model errors',
							value: labelChecks.modelFailed.toLocaleString(),
						},
					]}
				/>
			</AccountManagementPanel>
			<AccountManagementPanel
				title="Categories"
				description="Names the model proposed and both checks accepted. Retire one to remove the name and every count stored under it."
			>
				{data.categories.length === 0 ? (
					<p css={mutedCss}>No categories yet.</p>
				) : (
					<RecordTable
						mode="none"
						stackWhenNarrow
						ariaLabel="Categories"
						columns={[
							{ key: 'name', label: 'Name', primary: true },
							{ key: 'status', label: 'Status' },
							{
								key: 'sessions',
								label: 'Sessions',
								align: 'end',
								sortType: 'number',
							},
							{
								key: 'retire',
								label: 'Retire',
								sortable: false,
								searchable: false,
								hideable: false,
							},
						]}
						rows={data.categories.map((category) => ({
							id: category.id,
							cells: {
								name: category.name,
								status: category.status,
								sessions:
									category.sessions === null
										? 'Under minimum'
										: category.sessions.toLocaleString(),
								retire:
									category.status === 'active' ? (
										<Button
											type="button"
											variant="ghost"
											size="sm"
											disabled={busy}
											onClick={() =>
												retire.mutate({ data: { categoryId: category.id } })
											}
										>
											Retire
										</Button>
									) : null,
							},
							values: { sessions: category.sessions },
						}))}
						dataControls={{
							search: {
								label: 'Search categories',
								placeholder: 'Search name or status',
							},
							exportName: 'admin-session-categories',
							visibilityKey: 'admin-session-categories',
						}}
					/>
				)}
			</AccountManagementPanel>
		</AccountManagementShell>
	)
}
