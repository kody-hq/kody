/** @jsxImportSource @emotion/react */
import { Alert } from '../components/alert.tsx'
import { spacing } from '#universal/styles/tokens.ts'
import { RecordBackLink } from './record-navigation.tsx'
import { routes } from '#universal/routes.ts'
import { jobsSearch, type JobDetailForPage } from '../jobs-query.ts'
import { createUiFeedback, type UiFeedback } from '#client/ui-feedback.ts'
import type { Command } from '../commands/model.ts'
import {
	filterAccountJobs,
	type AccountJobsViewFilter,
} from '#client/routes/account-jobs-filter.ts'
import { Button } from '../components/button.tsx'
import {
	keepJobsRunning,
	setJobKillSwitch,
	runJobNow,
} from '#start/server/account-mutations'
import type {
	AccountJobListItem,
	AccountJobsLoaderData,
} from '#universal/loader-data.ts'
import {
	useIsMutating,
	useMutation,
	useMutationState,
	useQueryClient,
} from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { useState } from 'react'
import { usePageCommands } from '../commands/context.tsx'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import {
	renderAccountJobDetail,
	renderJobDetailPlaceholder,
} from './account-jobs-detail.tsx'
import {
	settleAccountMutation,
	jobResources,
} from './account-mutation-settlement.ts'
import {
	emptyJobsMessage,
	jobsRoute,
	packageLabel,
	statusColor,
	statusLabel,
	viewFilterOptions,
	type AccountJobsActionPayload,
	type AccountJobsMessageTone,
} from './account-jobs-shared.ts'
import { WorkspaceScopeNotice } from '../components/workspace-scope-notice.tsx'
import { SiteLink } from '../components/site-link.tsx'
import { TextLink } from '../components/text-link.tsx'
import { inlineCss } from '../components/layout.tsx'
import {
	AccountManagementMessage,
	AccountManagementShell,
	AccountPageHeader,
} from './account-management-components.tsx'
import {
	RecordChips,
	RecordTable,
	RecordTableSearch,
	RecordTableSelect,
	recordCellClamp,
} from './record-table.tsx'

type JobsPagePayload = Omit<AccountJobsLoaderData, 'alarm' | 'selectedJob'> & {
	selectedJob: JobDetailForPage | null
}

const clampedCellCss = recordCellClamp(28)

export function AccountJobsPage({
	payload: savedPayload,
	currentHref,
	selectedId,
}: {
	payload: JobsPagePayload
	currentHref: string
	selectedId: string | null
}) {
	const { actorKey, orgSlug, pageLocation } = useMatchedPageScope()
	const mutationKey = ['jobs', actorKey, orgSlug] as const
	const changes = useMutationState({
		filters: { mutationKey, status: 'pending' },
		select: (mutation) =>
			mutation.state.variables as
				| { id: string; killSwitchEnabled?: boolean }
				| undefined,
	})
	const payload = changes.reduce(
		(data, input) =>
			input && typeof input.killSwitchEnabled === 'boolean'
				? optimisticJobs(data, {
						id: input.id,
						killSwitchEnabled: input.killSwitchEnabled,
					})
				: data,
		savedPayload,
	)
	const { username, teamOrg, jobs, selectedJob } = payload

	const [feedback, setFeedback] = useState<UiFeedback | null>(() =>
		createUiFeedback(null, 'info'),
	)
	const message = feedback?.message ?? null
	const messageTone = feedback?.tone ?? 'info'

	const router = useRouter()

	function getCurrentHref() {
		return currentHref
	}

	function getCurrentSearch() {
		return new URL(getCurrentHref(), 'http://localhost').search
	}

	function updateFilters(next: {
		search?: string
		view?: AccountJobsViewFilter
	}) {
		const matchedUrl = new URL(currentHref, 'http://localhost')
		// Compose consecutive filter edits from Router's latest search, even
		// before the previous navigation commits. Pin the destination to this
		// rendered page so a retained toolbar cannot edit a different page.
		const samePage = router.latestLocation.pathname === matchedUrl.pathname
		return router.navigate({
			to: matchedUrl.pathname,
			replace: true,
			resetScroll: false,
			search: (previous: Record<string, unknown>) => {
				const search: Record<string, unknown> = samePage
					? { ...previous }
					: { ...pageLocation.search }
				if (next.search !== undefined) {
					if (next.search) search.q = next.search
					else delete search.q
				}
				if (next.view !== undefined) {
					if (next.view === 'active') delete search.view
					else search.view = next.view
				}
				return search
			},
		})
	}

	function showMessage(
		nextMessage: string | null,
		tone: AccountJobsMessageTone = 'info',
	) {
		setFeedback(createUiFeedback(nextMessage, tone))
	}

	const queryClient = useQueryClient()
	const isMutating = useIsMutating({ mutationKey }) > 0

	const captureSubmitter = useSubmitterScope()
	const reconcile = (
		input: { orgSlug: string | null },
		submitted: { actorKey: string | null },
	) =>
		settleAccountMutation(queryClient, submitted.actorKey, jobResources, {
			orgSlug: input.orgSlug,
		})

	const keepMutation = useMutation({
		mutationKey,
		retry: false,
		mutationFn: (data: {
			orgSlug: string
			packageId: string
			warnedAt: string
		}) => keepJobsRunning({ data }),
		onMutate: () => ({ actorKey }),
		onSettled: (_data, _error, input, submitted) =>
			submitted ? reconcile(input, submitted) : undefined,
	})
	const hourly = new Set(payload.hourlyJobIds)
	const idleJobs = payload.idleJobs ?? []
	const paused = new Set(
		idleJobs.filter((job) => job.pausedAt).map((job) => job.id),
	)
	const runMutation = useMutation({
		mutationKey,
		retry: false,
		mutationFn: (input: { id: string; orgSlug: string | null }) =>
			runJobNow({ data: { ...input, orgSlug: input.orgSlug ?? undefined } }),
		onMutate: () => ({ actorKey }),
		onSettled: (_data, _error, input, submitted) =>
			submitted ? reconcile(input, submitted) : undefined,
	})
	const killMutation = useMutation({
		mutationKey,
		retry: false,
		mutationFn: (input: {
			id: string
			killSwitchEnabled: boolean
			orgSlug: string | null
		}) =>
			setJobKillSwitch({
				data: { ...input, orgSlug: input.orgSlug ?? undefined },
			}),
		onMutate: () => ({ actorKey }),
		onSettled: (_data, _error, input, submitted) =>
			submitted ? reconcile(input, submitted) : undefined,
	})
	usePageCommands(
		isMutating
			? []
			: jobs.flatMap((job) => [
					...(job.expired
						? []
						: ([
								{
									id: `run-job:${orgSlug}:${job.id}`,
									title: `Run ${job.name} now`,
									subtitle: job.packageName ?? job.packageId,
									kind: 'action',
									icon: 'play',
									confirm: `Run ${job.name} now? This executes the job with its saved parameters.`,
									run: async () => {
										await runMutation.mutateAsync({ id: job.id, orgSlug })
									},
								},
							] as Array<Command>)),
					{
						id: `toggle-job:${orgSlug}:${job.id}`,
						title: `${job.killSwitchEnabled ? 'Resume' : 'Pause'} ${job.name}`,
						subtitle: job.packageName ?? job.packageId,
						kind: 'action',
						icon: 'briefcase',
						confirm: `${job.killSwitchEnabled ? 'Resume' : 'Pause'} scheduled runs for ${job.name}?`,
						run: async () => {
							await killMutation.mutateAsync({
								id: job.id,
								orgSlug,
								killSwitchEnabled: !job.killSwitchEnabled,
							})
						},
					},
				]),
	)
	async function postAction(input: {
		write: () => Promise<AccountJobsActionPayload>
		successMessage: (payload: AccountJobsActionPayload) => string | null
		successTone?: (payload: AccountJobsActionPayload) => AccountJobsMessageTone
		failureMessage: string
		afterSuccess?: (payload: AccountJobsActionPayload) => void
	}) {
		if (queryClient.isMutating({ mutationKey })) return
		const isCurrent = captureSubmitter()
		showMessage(null)
		try {
			const accepted = await input.write()
			if (!isCurrent()) return
			showMessage(
				input.successMessage(accepted),
				input.successTone?.(accepted) ?? 'info',
			)
			input.afterSuccess?.(accepted)
		} catch (error) {
			if (isCurrent())
				showMessage(
					error instanceof Error ? error.message : input.failureMessage,
					'error',
				)
		}
	}

	const filters = jobsSearch(pageLocation.search)
	const search = filters.q?.trim() ?? ''
	const view = filters.view
	const filteredJobs = filterAccountJobs(jobs, {
		view,
		search,
	})
	const listEmptyMessage = emptyJobsMessage({
		work: filters.work,
		totalCount: jobs.length,
		filteredCount: filteredJobs.length,
		view,
		search,
		page: payload.page,
	})
	const detail =
		selectedJob && selectedJob.id === selectedId ? selectedJob : null
	const showJobNotFound = selectedId != null && !detail

	const isDetail = selectedId != null

	return (
		<AccountManagementShell
			layout={isDetail ? 'detail' : 'list'}
			currentHref={currentHref}
			busy={false}
		>
			{isDetail ? (
				<RecordBackLink
					href={jobsRoute.buildListHref(getCurrentSearch(), currentHref)}
				>
					Back to jobs
				</RecordBackLink>
			) : (
				<>
					<AccountPageHeader
						entity="jobs"
						title={filters.work ? 'Jobs for ' + filters.work : 'Jobs'}
						actions={
							filters.work && orgSlug ? (
								<TextLink href={routes.orgJobs.href({ orgSlug }) + '?view=all'}>
									View all jobs
								</TextLink>
							) : null
						}
						description="Inspect scheduled package jobs, toggle the kill switch, and run jobs now. To change or remove a job, edit its package and publish."
						currentHref={currentHref}
					/>

					{orgSlug ? (
						<WorkspaceScopeNotice
							action="Running as"
							slug={orgSlug}
							personal={!teamOrg}
							detail="Jobs here run as this workspace, whether they compute in the cloud or on your machine."
						/>
					) : null}
				</>
			)}

			{payload.jobs.some(
				(job) =>
					hourly.has(job.id) &&
					!job.expired &&
					!paused.has(job.packageId) &&
					!isDetail,
			) ||
			(isDetail &&
				detail &&
				hourly.has(detail.id) &&
				!detail.expired &&
				!paused.has(detail.packageId)) ? (
				<Alert tone="info">
					Jobs marked hourly are limited to one run per hour while the credit
					balance is zero and auto-refill is off. Their original schedules
					resume automatically when credits return.
				</Alert>
			) : null}
			{orgSlug &&
				idleJobs
					.filter((job) => !isDetail || detail?.packageId === job.id)
					.map((job) => (
						<Alert key={job.id} tone="info">
							<div
								css={{
									display: 'flex',
									alignItems: 'center',
									justifyContent: 'space-between',
									flexWrap: 'wrap',
									gap: spacing.sm,
								}}
							>
								<span>
									<strong>{job.name}</strong>
									{job.pausedAt
										? ' scheduled jobs and triggers are paused after inactivity.'
										: ' scheduled jobs and triggers will pause after 10 days without use, at least 3 days after the warning.'}
								</span>
								{job.canManage && (
									<Button
										type="button"
										disabled={isMutating}
										onClick={() =>
											keepMutation.mutate({
												orgSlug,
												packageId: job.id,
												warnedAt: job.warnedAt,
											})
										}
									>
										{job.pausedAt ? 'Resume jobs' : 'Keep running'}
									</Button>
								)}
							</div>
						</Alert>
					))}
			{keepMutation.isError ? (
				<AccountManagementMessage tone="error">
					Could not update jobs. Try again.
				</AccountManagementMessage>
			) : null}
			{message ? (
				<AccountManagementMessage
					tone={messageTone === 'error' ? 'error' : 'info'}
				>
					{message}
				</AccountManagementMessage>
			) : null}

			{isDetail ? (
				detail ? (
					renderAccountJobDetail({
						hourlyLimited: hourly.has(detail.id) && !detail.expired,
						pausedForInactivity:
							paused.has(detail.packageId) &&
							detail.enabled &&
							!detail.killSwitchEnabled &&
							!detail.expired,
						work: filters.work,
						actorKey,
						username,
						orgSlug,
						currentHref,
						detail,
						isMutating,
						runJobAction: (input) =>
							postAction({
								...input,
								write: () => runMutation.mutateAsync({ id: input.id, orgSlug }),
							}),
						setKillSwitchAction: (input) =>
							postAction({
								...input,
								write: () =>
									killMutation.mutateAsync({
										id: input.id,
										killSwitchEnabled: input.killSwitchEnabled,
										orgSlug,
									}),
							}),
					})
				) : showJobNotFound ? (
					renderJobDetailPlaceholder(
						'Job not found',
						'This job does not exist for this account or is unavailable.',
					)
				) : null
			) : (
				<>
					<RecordTable
						ariaLabel="Scheduled jobs"
						onNavigate={() => {
							showMessage(null)
						}}
						countLabel={`${filteredJobs.length} of ${jobs.length} shown`}
						// A package filter or a later page can be empty while jobs exist.
						// A search or view in the address keeps its control, to clear it.
						collectionEmpty={
							jobs.length === 0 &&
							!filters.work &&
							!search &&
							view === 'active' &&
							payload.page === 1
						}
						emptyLabel={
							listEmptyMessage ?? 'No jobs match the current filters.'
						}
						toolbar={
							<>
								<RecordTableSearch
									label="Search jobs"
									placeholder="Search jobs"
									value={filters.q ?? ''}
									onInput={(value) => {
										return updateFilters({ search: value })
									}}
								/>
								<RecordTableSelect
									label="Jobs view filter"
									value={view}
									onChange={(value) => {
										if (
											value !== 'active' &&
											value !== 'history' &&
											value !== 'all'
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
							</>
						}
						columns={[
							{ key: 'name', label: 'Job', primary: true },
							{ key: 'status', label: 'Status' },
							{ key: 'schedule', label: 'Schedule' },
							{ key: 'package', label: 'Package' },
							{ key: 'flags', label: 'Flags' },
							{ key: 'runs', label: 'Runs', align: 'end', sortType: 'number' },
						]}
						dataControls={{
							pageSize: false,
							// Sorting one page of many would mislead.
							sorting: payload.page === 1 && !payload.hasNextPage,
							visibilityKey: 'jobs',
							exportName: 'jobs',
						}}
						rows={filteredJobs.map((item) => {
							const status =
								paused.has(item.packageId) &&
								item.enabled &&
								!item.killSwitchEnabled &&
								!item.expired
									? 'Paused for inactivity'
									: hourly.has(item.id) && !item.expired
										? 'Hourly limit'
										: statusLabel(item)
							return {
								id: item.id,
								href: isMutating
									? undefined
									: jobsRoute.buildDetailHref(
											item.id,
											getCurrentSearch(),
											currentHref,
										),
								cells: {
									name: <span css={clampedCellCss}>{item.name}</span>,
									status: (
										<span
											css={{ color: statusColor(item) }}
											title={
												item.enabled
													? undefined
													: (item.disabledReason ?? undefined)
											}
										>
											{status}
										</span>
									),
									schedule: (
										<span css={clampedCellCss}>{item.scheduleSummary}</span>
									),
									package: (
										<span css={clampedCellCss}>{packageLabel(item)}</span>
									),
									flags: (
										<RecordChips
											items={item.expired ? ['Expired'] : []}
											empty="—"
										/>
									),
									runs: String(item.runCount),
								},
								values: {
									name: item.name,
									status,
									schedule: item.scheduleSummary,
									package: packageLabel(item),
									flags: item.expired ? 'Expired' : '',
									runs: item.runCount,
								},
							}
						})}
					/>
					{payload.page > 1 || payload.hasNextPage ? (
						<nav aria-label="Jobs pages" css={inlineCss('md')}>
							{payload.page > 1 ? (
								<SiteLink href={jobsPageHref(currentHref, payload.page - 1)}>
									Previous {payload.pageSize} jobs
								</SiteLink>
							) : null}
							{payload.hasNextPage ? (
								<SiteLink href={jobsPageHref(currentHref, payload.page + 1)}>
									Next {payload.pageSize} jobs
								</SiteLink>
							) : null}
						</nav>
					) : null}
				</>
			)}
		</AccountManagementShell>
	)
}

function optimisticJobs(
	data: JobsPagePayload,
	body: { id: string; killSwitchEnabled: boolean },
): JobsPagePayload {
	const update = <T extends AccountJobListItem>(job: T): T => {
		if (job.id !== body.id) return job
		return { ...job, killSwitchEnabled: body.killSwitchEnabled }
	}
	return {
		...data,
		jobs: data.jobs.map(update),
		selectedJob: data.selectedJob && update(data.selectedJob),
	}
}

function jobsPageHref(currentHref: string, page: number) {
	const url = new URL(currentHref, 'http://localhost')
	url.searchParams.delete('selected')
	if (page > 1) url.searchParams.set('page', String(page))
	else url.searchParams.delete('page')
	return `${url.pathname}${url.search}`
}
