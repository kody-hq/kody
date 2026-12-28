/** @jsxImportSource @emotion/react */
import { RecordBackLink, useListDisclosure } from './record-navigation.tsx'
import { orgScopedAgentPrompt } from '#universal/org-copy.ts'
import { Button } from '../components/button.tsx'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import { surfaceCardCss } from '#universal/styles/surface.ts'
import { formatTimestamp } from '../components/local-timestamp.tsx'
import { useInfiniteQuery, useQuery, hashKey } from '@tanstack/react-query'
import { useState } from 'react'
import {
	loadActivityRanOnChoices,
	loadActivitySupplement,
} from '#start/server/account-collections'
import { createPageQuery } from '../page-query.ts'
import { PageSection } from '../components/page-section.tsx'
import {
	activityQuery,
	activityRunQuery,
	activitySummaryQuery,
} from '../activity-query.ts'
import { useRouter } from '@tanstack/react-router'
import { CopyTextButton } from '../components/copy-text-button.tsx'
import { RunHistoryAccessNotice } from '../components/run-history-access-notice.tsx'
import { renderActivityRunDetail } from './account-activity-detail.tsx'
import { AccountActivityToggleChanges } from './account-activity-toggle-changes.tsx'
import { AccountActivityAppPerformance } from './account-activity-app-performance.tsx'
import {
	activityEmptyLabel,
	activityErrorReviewPrompt,
	activityRanOnOptions,
	activityRoute,
	buildActivitySearch,
	formatDurationMs,
	readRanOnFilter,
	readStatusFilter,
	readSurfaceFilter,
	readTriageFilter,
	readViewFilter,
	runAttributionSubtitle,
	runDisplayName,
	statusColor,
	statusLabel,
	statusFilterOptions,
	surfaceFilterOptions,
	surfaceLabel,
	triageFilterOptions,
	viewFilterOptions,
} from './account-activity-shared.ts'
import {
	accountDisclosureCss,
	AccountManagementMessage,
	AccountManagementShell,
	AccountPageHeader,
} from './account-management-components.tsx'
import {
	RecordTable,
	RecordTableSelect,
	recordCellClamp,
	recordStampCss,
} from './record-table.tsx'
import { renderWorkflowNameCell } from './workflow-name-display.tsx'
import {
	defaultAccountActivityStatusFilter,
	defaultAccountActivityTriageFilter,
	type AccountActivityStatusFilter,
	type AccountActivitySurfaceFilter,
	type AccountActivityTriageFilter,
	type AccountActivityViewFilter,
} from '#universal/account-activity-filters.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'

const clampedCellCss = recordCellClamp(30)

const activitySupplementQuery = createPageQuery(
	'loadActivitySupplement',
	loadActivitySupplement,
)

const ranOnChoicesQuery = createPageQuery(
	'loadActivityRanOnChoices',
	loadActivityRanOnChoices,
)

function ActivityRanOnFilter({
	actorKey,
	orgSlug,
	value,
	currentContexts,
	onChange,
}: {
	actorKey: string | null
	orgSlug: string
	value: string
	currentContexts: Array<{ id: string; name: string }>
	onChange: (value: string) => void
}) {
	const [open, setOpen] = useState(false)
	const query = useQuery({
		...ranOnChoicesQuery(actorKey, { orgSlug }),
		enabled: open,
	})
	const options = activityRanOnOptions(
		query.isError ? currentContexts : (query.data ?? currentContexts),
		value,
	)
	return (
		<RecordTableSelect
			label="Ran on filter"
			value={value}
			onChange={onChange}
			onOpenChange={setOpen}
			optionsStatus={
				query.isError
					? 'Execution contexts could not load.'
					: query.isFetching && !query.data
						? 'Loading execution contexts…'
						: undefined
			}
		>
			{options.map((option) => (
				<option key={option.value} value={option.value}>
					{option.label}
				</option>
			))}
		</RecordTableSelect>
	)
}

export function AccountActivityPage({
	actorKey,
	pageQueryInput,
	currentHref,
}: {
	actorKey: string | null
	pageQueryInput: Parameters<typeof activityQuery>[1]
	currentHref: string
}) {
	const promptDisclosure = useListDisclosure('activity:prompt')
	const retentionDisclosure = useListDisclosure('activity:retention')
	const filterScope = hashKey([actorKey, pageQueryInput.orgSlug])
	const query = useInfiniteQuery({
		...activityQuery(actorKey, pageQueryInput),
		meta: { actorKey, filterScope },
		placeholderData: (data, previous) =>
			previous?.meta?.filterScope === filterScope ? data : undefined,
		throwOnError: true,
	})
	const selectedId = pageQueryInput.selectedRunId
	const { data: selectedRun } = useQuery({
		...activityRunQuery(actorKey, pageQueryInput.orgSlug, selectedId),
		enabled: selectedId !== null,
		throwOnError: true,
	})
	const { data: summary } = useQuery(
		activitySummaryQuery(actorKey, pageQueryInput.orgSlug),
	)
	const router = useRouter()
	if (!query.data) return null
	const first = query.data.pages[0]!.payload
	// Access can be revoked between pages; any denied page means no history.
	if (
		summary === null ||
		!first ||
		query.data.pages.some((page) => !page.payload)
	) {
		return (
			<AccountManagementShell layout="list" currentHref={currentHref}>
				<AccountPageHeader
					entity="activity"
					title="Activity"
					description="Open failures and recent runs from the last 7 days: jobs, executes, package apps, webhooks, and workflows, with the logs you need to diagnose them."
					currentHref={currentHref}
				/>
				<RunHistoryAccessNotice orgSlug={pageQueryInput.orgSlug} />
			</AccountManagementShell>
		)
	}
	if (!('retentionDays' in first)) return null
	const { retentionDays } = first
	const seen = new Set<string>()
	const runs = query.data.pages
		.flatMap((page) => page.payload?.runs ?? [])
		.filter((run) => {
			if (seen.has(run.id)) return false
			seen.add(run.id)
			return true
		})
	const nextCursor = query.hasNextPage && !query.isPlaceholderData
	const loadingMore = query.isFetchingNextPage
	const message = query.error?.message ?? null
	const replaceLocation = (href: string) =>
		void router.navigate({ to: href, replace: true, resetScroll: false })

	function getCurrentHref() {
		return currentHref
	}

	function loadMoreRuns() {
		if (!query.isFetching && query.hasNextPage) void query.fetchNextPage()
	}

	function updateFilters(input: {
		view?: AccountActivityViewFilter
		status?: AccountActivityStatusFilter
		surface?: AccountActivitySurfaceFilter
		triage?: AccountActivityTriageFilter
		ranOn?: string
	}) {
		const href = getCurrentHref()
		const currentView = readViewFilter(href)
		const view = input.view ?? currentView
		const viewChanged = input.view != null && input.view !== currentView
		const search = buildActivitySearch({
			view,
			status:
				input.status ??
				(viewChanged
					? defaultAccountActivityStatusFilter(view)
					: readStatusFilter(href)),
			surface: input.surface ?? readSurfaceFilter(href),
			triage:
				input.triage ??
				(viewChanged
					? defaultAccountActivityTriageFilter(view)
					: readTriageFilter(href)),
			ranOn: input.ranOn ?? readRanOnFilter(href),
		})
		replaceLocation(activityRoute.buildListHref(search, currentHref))
	}

	const viewFilter = readViewFilter(currentHref)
	const statusFilter = readStatusFilter(currentHref)
	const surfaceFilter = readSurfaceFilter(currentHref)
	const triageFilter = readTriageFilter(currentHref)
	const ranOnFilter = readRanOnFilter(currentHref)
	const filterSearch = new URL(currentHref, 'https://kody.local').search
	const detail =
		selectedRun && selectedRun.id === selectedId ? selectedRun : null
	const emptyLabel = activityEmptyLabel({
		view: viewFilter,
		status: statusFilter,
		surface: surfaceFilter,
		triage: triageFilter,
		ranOn: ranOnFilter,
		summaryTotal: summary?.total ?? 0,
	})

	const reviewPrompt = orgScopedAgentPrompt(
		activityErrorReviewPrompt,
		pageQueryInput.orgSlug,
	)
	const isDetail = selectedId != null

	return (
		<AccountManagementShell
			layout={isDetail ? 'detail' : 'list'}
			currentHref={currentHref}
			busy={query.isFetching && !query.isFetchingNextPage}
		>
			{isDetail ? (
				<RecordBackLink
					href={activityRoute.buildListHref(filterSearch, currentHref)}
				>
					Back to activity
				</RecordBackLink>
			) : (
				<AccountPageHeader
					entity="activity"
					title="Activity"
					description="Open failures and recent runs from the last 7 days: jobs, executes, package apps, webhooks, and workflows, with the logs you need to diagnose them."
					currentHref={currentHref}
				/>
			)}

			{isDetail ? (
				detail ? (
					renderActivityRunDetail(detail)
				) : (
					<h1>Run not found or no longer retained</h1>
				)
			) : (
				<>
					{/* The prompt is for the agent; people need the button, not the text. */}
					<div css={{ display: 'grid', gap: spacing.xs, maxWidth: '46rem' }}>
						<div
							css={{
								display: 'flex',
								flexWrap: 'wrap',
								alignItems: 'center',
								gap: spacing.sm,
							}}
						>
							<p css={{ margin: 0, color: colors.textMuted }}>
								Ask your agent to triage open errors.
							</p>
							<CopyTextButton
								value={reviewPrompt}
								idleLabel="Copy prompt"
								variant="ghost"
								size="sm"
							/>
						</div>
						<details {...promptDisclosure} css={accountDisclosureCss}>
							<summary>Show prompt</summary>
							<blockquote
								css={{
									margin: 0,
									color: colors.textMuted,
									fontSize: typography.fontSize.sm,
									lineHeight: 1.5,
								}}
							>
								{reviewPrompt}
							</blockquote>
						</details>
					</div>

					{message ? (
						<AccountManagementMessage tone="error">
							{message}
						</AccountManagementMessage>
					) : null}

					{summary ? (
						<>
							<div
								css={{
									display: 'grid',
									gap: spacing.md,
									gridTemplateColumns: 'repeat(auto-fit, minmax(10rem, 1fr))',
								}}
							>
								{[
									{ label: 'Runs (7 days)', value: String(summary.total) },
									{ label: 'Open errors', value: String(summary.errors) },
									{
										label: 'Ignored / resolved',
										value: String(summary.ignored + summary.resolved),
									},
									{ label: 'Running now', value: String(summary.running) },
								].map((item) => (
									<div
										key={item.label}
										css={{
											display: 'grid',
											gap: spacing.xs,
											padding: spacing.md,
											...surfaceCardCss,
										}}
									>
										<span
											css={{
												color: colors.textMuted,
												fontSize: typography.fontSize.sm,
											}}
										>
											{item.label}
										</span>
										<strong
											css={{
												fontSize: typography.fontSize.xl,
												fontWeight: typography.fontWeight.semibold,
												color:
													item.label === 'Open errors' && summary.errors > 0
														? colors.error
														: colors.text,
											}}
										>
											{item.value}
										</strong>
									</div>
								))}
							</div>

							<details {...retentionDisclosure} css={accountDisclosureCss}>
								<summary>What is listed and for how long</summary>
								<p
									css={{
										margin: 0,
										color: colors.textMuted,
										fontSize: typography.fontSize.sm,
										maxWidth: '46rem',
									}}
								>
									Ad-hoc execute runs are kept on success and on failure, the
									same as jobs and webhooks. Run records are kept for about{' '}
									{retentionDays} days. Open errors is the default view. Recent
									runs lists the last 7 days across successes, running work, and
									errors. Ignored and resolved errors stay hidden from Open
									errors until you change the triage filter.
								</p>
							</details>

							<RecordTable
								ariaLabel="Activity runs"
								emptyLabel={emptyLabel}
								toolbar={
									<>
										<RecordTableSelect
											label="Activity view"
											value={viewFilter}
											onChange={(rawValue) => {
												const value = rawValue as AccountActivityViewFilter
												if (
													!viewFilterOptions.some(
														(option) => option.value === value,
													)
												) {
													return
												}
												updateFilters({ view: value })
											}}
										>
											{viewFilterOptions.map((option) => (
												<option key={option.value} value={option.value}>
													{option.label}
												</option>
											))}
										</RecordTableSelect>
										<RecordTableSelect
											label="Status filter"
											value={statusFilter}
											onChange={(rawValue) => {
												const value = rawValue as AccountActivityStatusFilter
												if (
													!statusFilterOptions.some(
														(option) => option.value === value,
													)
												) {
													return
												}
												updateFilters({ status: value })
											}}
										>
											{statusFilterOptions.map((option) => (
												<option key={option.value} value={option.value}>
													{option.label}
												</option>
											))}
										</RecordTableSelect>
										<RecordTableSelect
											label="Surface filter"
											value={surfaceFilter}
											onChange={(rawValue) => {
												const value = rawValue as AccountActivitySurfaceFilter
												if (
													!surfaceFilterOptions.some(
														(option) => option.value === value,
													)
												) {
													return
												}
												updateFilters({ surface: value })
											}}
										>
											{surfaceFilterOptions.map((option) => (
												<option key={option.value} value={option.value}>
													{option.label}
												</option>
											))}
										</RecordTableSelect>
										<ActivityRanOnFilter
											actorKey={actorKey}
											orgSlug={pageQueryInput.orgSlug}
											value={ranOnFilter}
											currentContexts={first.ranOnContexts}
											onChange={(value) => updateFilters({ ranOn: value })}
										/>
										<RecordTableSelect
											label="Triage filter"
											value={triageFilter}
											onChange={(rawValue) => {
												const value = rawValue as AccountActivityTriageFilter
												if (
													!triageFilterOptions.some(
														(option) => option.value === value,
													)
												) {
													return
												}
												updateFilters({ triage: value })
											}}
										>
											{triageFilterOptions.map((option) => (
												<option key={option.value} value={option.value}>
													{option.label}
												</option>
											))}
										</RecordTableSelect>
									</>
								}
								columns={[
									{ key: 'name', label: 'Run', primary: true },
									// Short values get short columns, so all seven fit beside
									// the sidebar and the run and its error keep the room.
									{ key: 'surface', label: 'Surface', width: '7rem' },
									{ key: 'status', label: 'Status', width: '6rem' },
									{ key: 'ranOn', label: 'Ran on', width: '8rem' },
									{ key: 'error', label: 'Error' },
									{ key: 'started', label: 'Started', width: '11.5rem' },
									{
										key: 'duration',
										label: 'Duration',
										align: 'end',
										width: '6rem',
									},
								]}
								dataControls={{
									// The server pages this list, so sorting would only
									// reorder the loaded rows.
									sorting: false,
									pageSize: false,
									visibilityKey: 'activity',
									exportName: 'activity',
								}}
								rows={runs.map((item) => {
									const attribution = runAttributionSubtitle(item)
									return {
										id: item.id,
										href: activityRoute.buildDetailHref(
											item.id,
											filterSearch,
											currentHref,
										),
										cells: {
											name: (
												<span
													css={{
														display: 'grid',
														gap: '0.125rem',
														minWidth: 0,
													}}
												>
													{renderWorkflowNameCell({
														name: runDisplayName(item),
														idempotencyKey: item.idempotencyKey,
													})}
													{attribution ? (
														<span css={recordStampCss}>{attribution}</span>
													) : null}
												</span>
											),
											surface: surfaceLabel(item.surface),
											status: (
												<span css={{ color: statusColor(item.status) }}>
													{statusLabel(item.status)}
												</span>
											),
											ranOn: item.ranOn.name,
											error: item.errorMessage ? (
												<span css={[clampedCellCss, { color: colors.error }]}>
													{item.errorMessage}
												</span>
											) : null,
											started: (
												<span css={recordStampCss}>
													{formatTimestamp(item.startedAt)}
												</span>
											),
											duration: (
												<span css={recordStampCss}>
													{formatDurationMs(item.durationMs)}
												</span>
											),
										},
										values: {
											name: runDisplayName(item),
											status: statusLabel(item.status),
											error: item.errorMessage ?? '',
											started: item.startedAt,
											duration: formatDurationMs(item.durationMs),
										},
									}
								})}
								footer={
									nextCursor ? (
										<Button
											type="button"
											disabled={loadingMore}
											onClick={() => void loadMoreRuns()}
											variant="secondary"
											css={{ width: '100%' }}
										>
											{loadingMore ? (
												<LoadingIndicator inline label="Loading more…" />
											) : (
												'Load more'
											)}
										</Button>
									) : null
								}
							/>
							<PageSection
								query={activitySupplementQuery(actorKey, {
									orgSlug: pageQueryInput.orgSlug,
								})}
								label="Activity reports"
								minBlockSize={1}
								placeholder={null}
								loadWhenVisible
							>
								{({ packageAppPerformance, toggleChanges }) => (
									<div css={{ display: 'grid', gap: spacing.md, minWidth: 0 }}>
										{packageAppPerformance ? (
											<AccountActivityAppPerformance
												performance={packageAppPerformance}
											/>
										) : null}
										{toggleChanges ? (
											<AccountActivityToggleChanges changes={toggleChanges} />
										) : null}
									</div>
								)}
							</PageSection>
						</>
					) : null}
				</>
			)}
		</AccountManagementShell>
	)
}
