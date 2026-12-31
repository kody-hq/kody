/** @jsxImportSource @emotion/react */
import { routes } from '#universal/routes.ts'
import { lazy, Suspense, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
	buildKinds,
	buildStates,
	buildsHref,
	type BuildFilters,
} from '#universal/builds.ts'
import {
	colors,
	mq,
	spacing,
	radius,
	typography,
} from '#universal/styles/tokens.ts'
import { buildListQuery, buildRepositoriesQuery } from '../builds-query.ts'
import { filteredPageQueryOptions, isPageAccessError } from '../page-query.ts'
import { useBuildStream } from './build-stream.ts'
import { useNow } from '../lib/use-now.ts'
import { useResourceLifetime } from '../lib/primitives.ts'
import { Button } from '../components/button.tsx'
import { Input, Select } from '../components/input.tsx'
import { SiteLink } from '../components/site-link.tsx'
import { TextLink } from '../components/text-link.tsx'
import { Tooltip } from '../components/tooltip.tsx'
import { Alert } from '../components/alert.tsx'
import { renderIcon } from '../components/icon.tsx'
import { AccountPageHeader } from './account-management-components.tsx'
import { RepositoryTabs } from './repository-tabs.tsx'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import { formatTimestamp } from '../components/local-timestamp.tsx'
import {
	buildRefLabel,
	duration,
	durationScale,
	elapsed,
	historySummary,
	phaseName,
	stateLabels,
	statusLabel,
	type BuildRun,
} from './build-pipeline.ts'
import {
	ellipsis,
	hairline,
	mono,
	muted,
	panel,
	row,
	stack,
	stateColor,
	Status,
} from './build-ui.tsx'

const CheckPicker = lazy(async () => ({
	default: (await import('./build-check-picker.tsx')).CheckPicker,
}))

export type BuildScope = {
	actorKey: string | null
	input: BuildFilters & { orgSlug: string }
}

export function BuildHistory({
	actorKey,
	input,
	currentHref,
}: BuildScope & { currentHref: string }) {
	const { orgSlug, ...filters } = input
	const client = useQueryClient()
	const [showPicker, setShowPicker] = useState(false)
	const older = Boolean(filters.before || filters.after)
	const query = useQuery({
		...filteredPageQueryOptions(buildListQuery(actorKey, input), [
			actorKey,
			orgSlug,
			'builds',
		]),
		throwOnError: (error, q) =>
			isPageAccessError(error) || q.state.data == null,
	})
	const { data } = query
	const stream = useBuildStream(
		actorKey,
		{ orgSlug, filters },
		Boolean(
			data &&
			!query.isPlaceholderData &&
			(!older || data.runs.some((run) => run.active)),
		),
	)
	const filtered = Boolean(
		filters.state || filters.kind || filters.q || filters.period,
	)
	const latest = { ...filters, before: undefined, after: undefined }
	return (
		<>
			<AccountPageHeader
				title="Repositories"
				currentHref={currentHref}
				actions={
					<>
						<Button
							variant="ghost"
							iconOnly
							aria-label="Refresh builds"
							title="Refresh builds"
							pending={query.isFetching}
							onClick={() => void query.refetch()}
						>
							{renderIcon('refresh')}
						</Button>
						{data?.canPublish ? (
							<Button
								onClick={() => {
									// Load the options in parallel with the dialog code.
									void client.prefetchQuery(
										buildRepositoriesQuery(actorKey, orgSlug),
									)
									setShowPicker(true)
								}}
							>
								{renderIcon('play')}Run checks
							</Button>
						) : null}
					</>
				}
			/>
			<RepositoryTabs active="builds" orgSlug={orgSlug}>
				<section
					aria-label="Builds"
					css={{ ...stack, paddingTop: spacing.md, overflowWrap: 'anywhere' }}
				>
					{filters.repo ? (
						<div css={row}>
							<TextLink
								tone="inherit"
								href={buildsHref(orgSlug, { ...latest, repo: undefined })}
							>
								{renderIcon('arrow-left')} All repositories
							</TextLink>
							<span aria-hidden css={muted}>
								/
							</span>
							<TextLink
								href={routes.communityPackage.href({
									username: orgSlug,
									kodyId: filters.repo,
								})}
								title="Open repository"
							>
								{filters.repo}
							</TextLink>
						</div>
					) : null}
					<HistoryFilters orgSlug={orgSlug} filters={filters} />
					{stream.isOffline ? (
						<Alert tone="warning" role="status">
							Offline. Live updates will resume when you reconnect.
						</Alert>
					) : query.isRefetchError || stream.isError ? (
						<Alert tone="warning" role="alert">
							Could not refresh builds. Showing the last update.{' '}
							<Button
								variant="secondary"
								size="xs"
								pending={query.isFetching}
								onClick={() => {
									void query.refetch()
									if (stream.isError) void stream.refetch()
								}}
							>
								Try again
							</Button>
						</Alert>
					) : null}
					{showPicker ? (
						<Suspense fallback={<LoadingIndicator label="Opening checks" />}>
							<CheckPicker
								actorKey={actorKey}
								input={input}
								close={() => setShowPicker(false)}
							/>
						</Suspense>
					) : null}
					{!data ? (
						<LoadingIndicator label="Loading builds" />
					) : (
						<div
							aria-busy={query.isPlaceholderData}
							css={{ ...stack, opacity: query.isPlaceholderData ? 0.6 : 1 }}
						>
							{data.runs.length ? (
								<HistoryResults
									runs={data.runs}
									orgSlug={orgSlug}
									filters={filters}
									asOf={data.asOf}
								/>
							) : (
								<div
									css={{
										...panel,
										...stack,
										padding: spacing.xl,
										justifyItems: 'center',
										textAlign: 'center',
									}}
								>
									<strong>
										{older || data.nextCursor
											? 'No builds on this page.'
											: filtered
												? 'No builds match these filters.'
												: 'No builds yet.'}
									</strong>
									{older || filtered ? (
										<TextLink
											href={buildsHref(
												orgSlug,
												older ? latest : { repo: filters.repo },
											)}
										>
											{older ? 'Latest builds' : 'Clear filters'}
										</TextLink>
									) : (
										<span css={muted}>
											Push a commit or run <code>kody dev check</code> from a
											package.
										</span>
									)}
								</div>
							)}
							{data.previousCursor || data.nextCursor || older ? (
								<nav aria-label="Build history pages" css={row}>
									{older ? (
										<TextLink href={buildsHref(orgSlug, latest)}>
											Latest builds
										</TextLink>
									) : null}
									<div css={{ flex: 1 }} />
									{data.previousCursor ? (
										<Button
											variant="secondary"
											href={buildsHref(orgSlug, {
												...latest,
												after: data.previousCursor,
											})}
										>
											{renderIcon('chevron-left')}Newer
										</Button>
									) : null}
									{data.nextCursor ? (
										<Button
											variant="secondary"
											href={buildsHref(orgSlug, {
												...latest,
												before: data.nextCursor,
											})}
										>
											Older{renderIcon('chevron-right')}
										</Button>
									) : null}
								</nav>
							) : null}
						</div>
					)}
				</section>
			</RepositoryTabs>
		</>
	)
}

function HistoryFilters({
	orgSlug,
	filters,
}: {
	orgSlug: string
	filters: BuildFilters
}) {
	const navigate = useNavigate()
	const [draft, setDraft] = useState(filters.q ?? '')
	const [previous, setPrevious] = useState(filters.q)
	if (previous !== filters.q) {
		setPrevious(filters.q)
		setDraft(filters.q ?? '')
	}
	const searchHref =
		draft.trim() === (filters.q ?? '')
			? null
			: buildsHref(orgSlug, {
					...filters,
					q: draft.trim(),
					before: undefined,
					after: undefined,
				})
	useResourceLifetime(() => {
		if (!searchHref) return () => {}
		const timer = setTimeout(
			() =>
				void navigate({ href: searchHref, replace: true, resetScroll: false }),
			200,
		)
		return () => clearTimeout(timer)
	}, [searchHref, navigate])
	function apply(values: BuildFilters, replace = false) {
		const next = {
			...filters,
			q: draft.trim(),
			...values,
			before: undefined,
			after: undefined,
		}
		void navigate({
			href: buildsHref(orgSlug, next),
			replace,
			resetScroll: false,
		})
	}
	return (
		<div
			css={{
				...row,
				'& select': { width: 'auto', flex: '0 1 auto', minWidth: 0 },
				[mq.mobile]: {
					'& select': { flex: '1 1 7em', width: '100%' },
					'& input': { flexBasis: '100%' },
				},
			}}
		>
			<Input
				type="search"
				size="sm"
				value={draft}
				maxLength={256}
				spellCheck={false}
				aria-label="Find builds"
				placeholder="Repo, branch, tag, commit or run ID"
				css={{ flex: '1 1 15em', minWidth: 0 }}
				onKeyDown={(e) => {
					if (e.key === 'Enter') apply({ q: draft.trim() }, true)
					if (e.key === 'Escape' && draft) {
						e.preventDefault()
						setDraft('')
						apply({ q: undefined }, true)
					}
				}}
				onChange={(e) => setDraft(e.currentTarget.value)}
			/>
			<Select
				size="sm"
				aria-label="Build status"
				value={filters.state ?? ''}
				onChange={(e) =>
					apply({ state: buildStates.find((k) => k === e.target.value) })
				}
			>
				<option value="">All statuses</option>
				{buildStates.map((state) => (
					<option value={state} key={state}>
						{stateLabels[state]}
					</option>
				))}
			</Select>
			<Select
				size="sm"
				aria-label="Build type"
				value={filters.kind ?? ''}
				onChange={(e) =>
					apply({ kind: buildKinds.find((k) => k === e.target.value) })
				}
			>
				<option value="">All types</option>
				{buildKinds.map((kind) => (
					<option key={kind}>{kind}</option>
				))}
			</Select>
			<Select
				size="sm"
				aria-label="Time range"
				value={filters.period ?? ''}
				onChange={(e) =>
					apply({
						period: (e.target.value || undefined) as BuildFilters['period'],
					})
				}
			>
				<option value="">Any time</option>
				<option value="24h">Last 24 hours</option>
				<option value="7d">Last 7 days</option>
				<option value="30d">Last 30 days</option>
			</Select>
			{filters.q || filters.state || filters.kind || filters.period ? (
				<Button
					variant="ghost"
					onClick={() => {
						setDraft('')
						apply({
							state: undefined,
							kind: undefined,
							period: undefined,
							q: undefined,
						})
					}}
				>
					Clear
				</Button>
			) : null}
		</div>
	)
}

type ResultsProps = {
	runs: Array<BuildRun>
	orgSlug: string
	filters: BuildFilters
	asOf: number
}
function HistoryResults({ runs, orgSlug, filters, asOf }: ResultsProps) {
	const now = useNow(runs.some((r) => r.active) ? 1000 : null, asOf)
	const [highlight, setHighlight] = useState<string | null>(null)
	const { passed, decided, median } = historySummary(runs)
	const [preferLog, setPreferLog] = useState<boolean>()
	const axis = durationScale(
		runs.map((r) => elapsed(r, now) ?? 0),
		preferLog,
	)
	const statusFilters = buildStates
		.map((state) => ({
			state,
			count: runs.filter((run) => run.state === state).length,
		}))
		.filter((item) => item.count)
	const hover = (id: string) => ({
		onMouseEnter: () => setHighlight(id),
		onMouseLeave: () => setHighlight(null),
		onFocus: () => setHighlight(id),
		onBlur: () => setHighlight(null),
	})
	return (
		<>
			{runs.length >= 3 ? (
				<div css={{ ...panel, ...stack, padding: spacing.md, gap: spacing.sm }}>
					<div css={{ ...row, ...muted, gap: spacing.md }}>
						<strong css={{ color: colors.text }}>Build duration</strong>
						{median != null ? <span>Median {duration(median)}</span> : null}
						{decided > 0 && !filters.state ? (
							<span
								title={
									passed + ' of ' + decided + ' completed builds succeeded'
								}
							>
								{Math.round((100 * passed) / decided)}% passed
							</span>
						) : null}
						{axis.skewed ? (
							<Button
								size="xs"
								variant={axis.logarithmic ? 'secondary' : 'ghost'}
								aria-pressed={axis.logarithmic}
								title={
									axis.logarithmic
										? 'Use a linear scale'
										: 'Show differences between shorter builds'
								}
								onClick={() => setPreferLog(!axis.logarithmic)}
							>
								Log scale
							</Button>
						) : null}
						<div
							css={{
								...row,
								marginLeft: 'auto',
								[mq.mobile]: { marginLeft: 0 },
							}}
						>
							{statusFilters.map(({ state, count }) => (
								<SiteLink
									key={state}
									preload={false}
									href={buildsHref(orgSlug, {
										...filters,
										before: undefined,
										after: undefined,
										state: filters.state === state ? undefined : state,
									})}
									title={
										filters.state === state
											? 'Show all statuses'
											: 'Only ' + stateLabels[state].toLowerCase() + ' builds'
									}
									css={{
										...row,
										gap: spacing.xs,
										color: colors.textMuted,
										textDecoration:
											filters.state === state ? 'underline' : 'none',
										'&:hover': { textDecoration: 'underline' },
									}}
								>
									<span
										aria-hidden
										css={{
											width: 8,
											height: 8,
											borderRadius: 2,
											background: stateColor[state],
										}}
									/>
									{count} {stateLabels[state].toLowerCase()}
								</SiteLink>
							))}
						</div>
					</div>
					<div
						css={{
							display: 'grid',
							gridTemplateColumns: 'max-content minmax(0,1fr)',
							columnGap: spacing.md,
							rowGap: spacing.sm,
						}}
					>
						<div
							aria-hidden
							css={{
								...mono,
								fontSize: typography.fontSize.xs,
								display: 'flex',
								flexDirection: 'column',
								justifyContent: 'space-between',
								textAlign: 'right',
								color: colors.textMuted,
							}}
						>
							<span>{duration(axis.max)}</span>
							<span>{duration(axis.middle)}</span>
							<span>0</span>
						</div>
						<nav
							aria-label="Build duration, oldest to newest"
							css={{
								display: 'flex',
								alignItems: 'stretch',
								height: 88,
								gap: 2,
								borderBottom: hairline,
								backgroundImage:
									'linear-gradient(to bottom,' +
									colors.borderSubtle +
									' 1px,transparent 1px)',
								backgroundSize: '100% 50%',
							}}
						>
							{runs.toReversed().map((run, i) => {
								const time = elapsed(run, now)
								const tooltip = 'build-chart-' + i
								const label = [
									run.repo ?? 'Uploaded tree',
									run.kind,
									statusLabel(run),
									time != null ? duration(time) : null,
								]
									.filter(Boolean)
									.join(' · ')
								return (
									<SiteLink
										key={run.id}
										href={buildsHref(orgSlug, filters, run.id)}
										preload={false}
										{...hover(run.id)}
										aria-label={label}
										aria-describedby={tooltip}
										css={{
											position: 'relative',
											display: 'flex',
											justifyContent: 'center',
											alignItems: 'end',
											flex: 1,
											minWidth: 0,
											background:
												highlight === run.id ? colors.primarySoft : undefined,
											borderRadius: radius.sm,
										}}
									>
										<span
											aria-hidden
											css={{
												width: '80%',
												maxWidth: 54,
												height: axis.height(time ?? 0) + '%',
												minHeight: 3,
												background: stateColor[run.state],
												backgroundImage:
													run.state === 'active' || run.state === 'failed'
														? 'repeating-linear-gradient(120deg,transparent 0 5px,rgba(255,255,255,0.23) 5px 7px)'
														: undefined,
												opacity:
													highlight && highlight !== run.id ? 0.55 : 0.92,
												borderRadius: '3px 3px 1px 1px',
											}}
										/>
										<Tooltip
											id={tooltip}
											align={
												i < runs.length / 3
													? 'start'
													: i >= (runs.length * 2) / 3
														? 'end'
														: 'center'
											}
										>
											{label}
											<br />
											{formatTimestamp(run.created)}
										</Tooltip>
									</SiteLink>
								)
							})}
						</nav>
						<div
							css={{
								...row,
								...muted,
								justifyContent: 'space-between',
								gridColumn: 2,
								fontSize: typography.fontSize.xs,
							}}
						>
							<span>Oldest</span>
							<span>Newest</span>
						</div>
					</div>
				</div>
			) : null}
			<div css={panel}>
				{runs.map((run) => {
					const ms = elapsed(run, now)
					const progress = run.progress
					const subtitle =
						run.active && progress
							? progress.message
							: run.state === 'failed'
								? run.error || progress?.message
								: run.state === 'skipped' && progress
									? phaseName(progress.phase)
									: null
					return (
						<div
							key={run.id}
							{...hover(run.id)}
							css={{
								display: 'flex',
								alignItems: 'center',

								'&:not(:first-of-type)': { borderTop: hairline },
								background:
									highlight === run.id ? colors.primarySoftest : undefined,
							}}
						>
							<SiteLink
								href={buildsHref(orgSlug, filters, run.id)}
								preload={false}
								css={{
									display: 'grid',
									gridTemplateColumns: 'minmax(9em,16%) minmax(0,1fr) auto',
									gap: spacing.md,
									alignItems: 'center',
									textDecoration: 'none',
									color: colors.text,
									flex: 1,
									minWidth: 0,
									padding: spacing.md,
									[mq.mobile]: {
										gridTemplateColumns: '1fr auto',
										gap: spacing.xs,
										'& > div': { gridRow: 1, gridColumn: '1/-1' },
									},
								}}
							>
								<Status run={run} />
								<div css={{ minWidth: 0 }}>
									<div css={row}>
										<strong css={ellipsis}>
											{run.repo ?? 'Uploaded tree'}
										</strong>
										<span css={muted}>{run.kind}</span>
										{progress?.gitRef ? (
											<span
												css={{ ...mono, ...ellipsis }}
												title={progress.gitRef}
											>
												{buildRefLabel(progress.gitRef)}
											</span>
										) : null}
										<span css={{ ...mono, color: colors.textMuted }}>
											{run.commit?.slice(0, 9) ?? run.id.slice(-10)}
										</span>
									</div>
									<div css={{ ...muted, ...ellipsis, marginTop: spacing.xs }}>
										{formatTimestamp(run.created)}
										{subtitle ? (
											<span
												title={subtitle}
												css={{
													'&::before': { content: '" · "' },
													[mq.mobile]: {
														...ellipsis,
														display: 'block',
														'&::before': { content: 'none' },
													},
												}}
											>
												{subtitle}
											</span>
										) : null}
									</div>
								</div>
								<span css={{ ...mono, textAlign: 'right' }}>
									{ms !== null ? duration(ms) : null}
								</span>
							</SiteLink>
							{!filters.repo && run.repo ? (
								<Button
									size="xs"
									iconOnly
									variant="ghost"
									aria-label={'Only ' + run.repo + ' builds'}
									title={'Only ' + run.repo + ' builds'}
									href={buildsHref(orgSlug, {
										...filters,
										repo: run.repo,
										before: undefined,
										after: undefined,
									})}
									css={{ marginRight: spacing.sm }}
								>
									{renderIcon('filter')}
								</Button>
							) : null}
						</div>
					)
				})}
			</div>
		</>
	)
}
