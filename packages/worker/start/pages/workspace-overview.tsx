/** @jsxImportSource @emotion/react */
import { WorkspaceAppContext } from '../workspace-layout-context.ts'
import { WorkspaceWelcome } from './workspace-navigation-guide.tsx'
import { Stack } from '../components/layout.tsx'
import { EntityExplainer, resolveEntityExplainer } from './entity-explainer.tsx'
import { WorkspaceCharts } from './workspace-charts.tsx'
import type { CSSObject } from '@emotion/react'
import { useContext, type ReactNode } from 'react'
import type { AccountActivityRunListItem } from '#app/account-activity-data.ts'
import type {
	OverviewRunHistory,
	OverviewUpcomingJob,
} from '#app/workspace-overview-data.ts'
import type { PublicProfilePackageItem } from '#universal/community-public-types.ts'
import { AccountManagementShell } from './account-management-components.tsx'
import { SiteLink } from '../components/site-link.tsx'
import { TextLink } from '../components/text-link.tsx'
import { Button } from '../components/button.tsx'
import { IdentityIconMark } from '../components/identity-icon-mark.tsx'
import { routes } from '#universal/routes.ts'
import { workspaceAppKey } from '#universal/workspace-apps.ts'
import { RunHistoryAccessNotice } from '../components/run-history-access-notice.tsx'
import { formatTimestamp } from '../components/local-timestamp.tsx'
import { renderIcon, type IconName } from '../components/icon.tsx'
import {
	runDisplayName,
	statusColor,
	statusLabel,
} from './account-activity-shared.ts'
import {
	dashboardPanelCss,
	dashboardHeaderCss,
	dashboardHeadingCss,
	dashboardLinkCss,
	dashboardIconCss,
} from './workspace-dashboard-styles.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'

type OverviewData = {
	/** Null when the viewer lacks org-wide job:read. */
	runHistory: OverviewRunHistory | null
	slug: string
	/** Apps the viewer can open, last opened first, then newest updatedAt. */
	apps: Array<
		PublicProfilePackageItem & { appHref: string; appId?: string | null }
	>
	canReadBilling: boolean
}

export function WorkspaceOverview({
	data,
	billingSection,
	runLocationsSection,
	recentActivitySection,
	repositoriesSection,
	upcomingJobsSection,
	skillsSection,
}: {
	data: OverviewData
	billingSection: ReactNode
	runLocationsSection: ReactNode
	recentActivitySection: (activity: string) => ReactNode
	repositoriesSection: (base: string) => ReactNode
	upcomingJobsSection: (base: string) => ReactNode
	skillsSection: ReactNode
}) {
	const launcher = useContext(WorkspaceAppContext)
	const explainer = resolveEntityExplainer('overview')
	const base = `/@${encodeURIComponent(data.slug)}/-`
	const activity = `${base}/activity?view=recent&status=all&triage=all`
	const runHistory = data.runHistory
	return (
		<AccountManagementShell layout="dashboard" currentHref={`${base}/overview`}>
			<div
				css={dashboardCss}
				data-workspace-overview
				data-testid="workspace-dashboard"
			>
				<div css={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
					<h1 css={{ margin: 0, fontSize: '1.5rem', lineHeight: 1.3 }}>
						Overview
					</h1>
					{explainer ? <EntityExplainer copy={explainer} /> : null}
				</div>
				<WorkspaceWelcome />
				<section css={appsSectionCss} aria-labelledby="overview-apps">
					<div css={appsHeaderCss}>
						<h2 id="overview-apps" css={headingCss}>
							Apps
						</h2>
						<SiteLink href={`${base}/apps`} css={moreCss}>
							Show all
						</SiteLink>
					</div>
					{data.apps.length ? (
						<ul
							css={appRailCss}
							aria-label="Recent apps"
							data-testid="overview-recent-apps"
						>
							{data.apps.map((app) => (
								<li key={workspaceAppKey(app)} css={appTileCss}>
									<a
										href={app.appHref}
										{...launcher?.link(app)}
										css={appLinkCss}
									>
										<IdentityIconMark
											name={app.name}
											iconUrl={app.iconUrl}
											size="detail"
										/>
										<span css={appNameCss} title={app.name}>
											{app.name}
										</span>
									</a>
									{app.canOpenDetail !== false ? (
										<Button
											href={routes.communityPackage.href({
												username: data.slug,
												kodyId: app.kodyId,
											})}
											variant="ghost"
											size="xs"
											iconOnly
											aria-label={`View ${app.name} package`}
											title="View package"
											css={appPackageLinkCss}
										>
											{renderIcon('settings')}
										</Button>
									) : null}
								</li>
							))}
						</ul>
					) : (
						<div css={appsEmptyCss}>
							<p>No apps yet.</p>
							<TextLink href={`${base}/apps`}>
								Ask your agent to build one
							</TextLink>
						</div>
					)}
				</section>
				{runHistory ? (
					<Stack as="section" gap="md" aria-labelledby="execution-summary">
						<h2 id="execution-summary" css={headingCss}>
							Executions <span css={mutedCss}>Last 7 days</span>
						</h2>
						<div css={summaryCss}>
							{[
								{
									label: 'Total runs',
									icon: 'play' as const,
									value: runHistory.summary.total,
									href: activity,
								},
								{
									label: 'Running',
									icon: 'refresh' as const,
									value: runHistory.summary.running,
									href: `${base}/activity?view=recent&status=running&triage=all`,
								},
								{
									label: 'Open errors',
									icon: 'warning-triangle' as const,
									hint: 'Untriaged, all retained',
									value: runHistory.summary.errors,
									href: `${base}/activity?view=errors&status=error&triage=open`,
								},
							].map((item) => (
								<SiteLink key={item.label} href={item.href} css={metricCss}>
									<span
										css={{
											...dashboardIconCss,
											...(item.label === 'Open errors' && item.value > 0
												? {
														color: colors.danger,
														background: `color-mix(in srgb, ${colors.danger} 10%, transparent)`,
													}
												: {}),
										}}
									>
										{renderIcon(item.icon, { size: '1.15rem' })}
									</span>
									<span css={metricCopyCss}>
										{/* Labels stay one line so the numbers line up across cards. */}
										<span css={mutedCss}>{item.label}</span>
										<strong
											css={{
												fontSize: '1.9rem',
												fontVariantNumeric: 'tabular-nums',
												letterSpacing: '-0.04em',
												fontWeight: 650,
												lineHeight: 1.2,
											}}
										>
											{item.value.toLocaleString('en-US')}
										</strong>
										{'hint' in item && item.hint ? (
											<span css={hintCss}>{item.hint}</span>
										) : null}
									</span>
								</SiteLink>
							))}
						</div>
					</Stack>
				) : (
					<RunHistoryAccessNotice orgSlug={data.slug} />
				)}

				<WorkspaceCharts charts={runHistory?.charts ?? null} base={base} />
				{runLocationsSection}
				<div css={columnsCss}>
					<div css={stackCss}>
						<section css={panelCss} aria-labelledby="recent-repositories">
							<div css={panelHeaderCss}>
								<h2 id="recent-repositories" css={headingCss}>
									{renderIcon('box')} Recent repositories
								</h2>
								<SiteLink href={`${base}/repositories`} css={moreCss}>
									View all
								</SiteLink>
							</div>
							{repositoriesSection(base)}
						</section>
						<section css={panelCss} aria-labelledby="recent-activity">
							<div css={panelHeaderCss}>
								<h2 id="recent-activity" css={headingCss}>
									{renderIcon('chart')} Recent activity
								</h2>
								<SiteLink href={activity} css={moreCss}>
									View all
								</SiteLink>
							</div>
							{!runHistory ? (
								<p css={emptyCss}>
									Recent runs need read access to jobs across this organization.
								</p>
							) : (
								recentActivitySection(activity)
							)}
						</section>
					</div>
					<div
						css={{
							...stackCss,
							'@media (min-width: 601px) and (max-width: 1100px)': {
								gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
								alignItems: 'start',
							},
						}}
					>
						{skillsSection}
						<section css={panelCss} aria-labelledby="upcoming-jobs">
							<div css={panelHeaderCss}>
								<h2 id="upcoming-jobs" css={headingCss}>
									{renderIcon('clock')} Upcoming jobs
								</h2>
								<SiteLink href={`${base}/jobs`} css={moreCss}>
									View all
								</SiteLink>
							</div>
							{upcomingJobsSection(base)}
						</section>
					</div>
				</div>
				{data.canReadBilling ? billingSection : null}
			</div>
		</AccountManagementShell>
	)
}

const dashboardCss: CSSObject = {
	display: 'grid',
	gap: spacing.lg,
	'& a:focus-visible': {
		outline: `2px solid ${colors.primary}`,
		outlineOffset: 3,
	},
}
const columnsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1.6fr) minmax(16rem, 1fr)',
	alignItems: 'start',
	gap: spacing.lg,
	'@media (max-width: 1100px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const stackCss: CSSObject = { display: 'grid', gap: spacing.lg, minWidth: 0 }
const headingCss: CSSObject = {
	...dashboardHeadingCss,
	flexWrap: 'wrap',
}
const mutedCss: CSSObject = {
	fontSize: '0.8rem',
	fontWeight: 400,
	color: colors.textMuted,
}
const hintCss: CSSObject = {
	color: colors.textMuted,
	fontSize: typography.fontSize.xs,
}
const summaryCss: CSSObject = {
	display: 'grid',
	// Always three metrics: one row of three, so a tablet width never leaves
	// one card alone on a second row.
	gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
	gap: spacing.md,
	'@media (max-width: 600px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
}
const metricCopyCss: CSSObject = {
	display: 'grid',
	gap: spacing.xs,
	minWidth: 0,
}
const metricCss: CSSObject = {
	...dashboardPanelCss,
	display: 'flex',
	// Top-aligned, so a card with a hint keeps its label and number level
	// with its neighbours.
	alignItems: 'flex-start',
	gap: spacing.md,
	padding: spacing.lg,
	color: colors.text,
	textDecoration: 'none',
	'&:hover': {
		borderColor: `color-mix(in srgb, ${colors.primary} 20%, transparent)`,
	},
	'@media (max-width: 600px)': { padding: spacing.md, gap: spacing.md },
}
const panelCss = dashboardPanelCss
const panelHeaderCss = dashboardHeaderCss
const moreCss = dashboardLinkCss
const listCss: CSSObject = {
	listStyle: 'none',
	margin: 0,
	padding: 0,
	'& > li + li': { borderTop: `1px solid ${colors.borderSubtle}` },
}
const rowCss: CSSObject = {
	display: 'flex',
	gap: spacing.md,
	alignItems: 'center',
	padding: `${spacing.md} ${spacing.lg}`,
	color: colors.text,
	textDecoration: 'none',
	'&:hover': { background: colors.primarySoftest },
}
const appsSectionCss: CSSObject = {
	display: 'grid',
	gap: spacing.sm,
	minWidth: 0,
	paddingBottom: spacing.lg,
	borderBottom: `1px solid ${colors.border}`,
}
const appsHeaderCss: CSSObject = {
	display: 'flex',
	alignItems: 'baseline',
	gap: spacing.md,
}
const appRailCss: CSSObject = {
	display: 'flex',
	gap: spacing.sm,
	margin: 0,
	padding: `${spacing.xs} ${spacing.xs} ${spacing.sm}`,
	listStyle: 'none',
	overflowX: 'auto',
	overscrollBehaviorX: 'contain',
	scrollbarWidth: 'thin',
}
const appTileCss: CSSObject = {
	position: 'relative',
	flex: '0 0 142px',
	borderRadius: '10px',
	'&:hover, &:focus-within': { background: colors.surface },
	'@media (max-width: 700px)': { flexBasis: '120px' },
}
const appLinkCss: CSSObject = {
	display: 'flex',
	flexDirection: 'column',
	alignItems: 'center',
	gap: spacing.sm,
	minHeight: '106px',
	padding: `${spacing.sm} ${spacing.xs}`,
	borderRadius: '10px',
	color: colors.text,
	textAlign: 'center',
	textDecoration: 'none',
}
const appNameCss: CSSObject = {
	display: '-webkit-box',
	WebkitBoxOrient: 'vertical',
	WebkitLineClamp: 2,
	overflow: 'hidden',
	fontSize: '0.875rem',
	overflowWrap: 'anywhere',
}
const appPackageLinkCss: CSSObject = {
	position: 'absolute',
	top: '3px',
	right: '3px',
	opacity: 0,
	'li:hover > &, li:focus-within > &': { opacity: 1 },
	'@media (hover: none)': { opacity: 1 },
}
const copyCss: CSSObject = {
	display: 'grid',
	gap: spacing.xs,
	flex: 1,
	minWidth: 0,
	overflowWrap: 'anywhere',
}
const nameCss: CSSObject = {
	fontSize: '0.875rem',
	fontWeight: 600,
	overflow: 'hidden',
	textOverflow: 'ellipsis',
	whiteSpace: 'nowrap',
}
const iconCss = dashboardIconCss
const statusCss: CSSObject = {
	padding: `${spacing.xs} ${spacing.sm}`,
	borderRadius: '0.5rem',
	fontSize: '0.8rem',
	fontWeight: 550,
	flexShrink: 0,
}
const emptyCss: CSSObject = {
	margin: 0,
	padding: spacing.md,
	fontSize: '0.875rem',
	color: colors.textMuted,
	'& p': { margin: `0 0 ${spacing.sm}` },
}

/*
 * A loaded panel keeps the block size reserved for its rows (the overview is
 * CLS-gated), so an empty one centers its message in that space instead of
 * leaving a blank card under a single line.
 */
const panelEmptyCss: CSSObject = {
	display: 'grid',
	placeContent: 'center',
	justifyItems: 'center',
	gap: spacing.sm,
	padding: spacing.xl,
	textAlign: 'center',
	fontSize: '0.875rem',
	color: colors.textMuted,
	'& p': { margin: 0 },
}

function PanelEmpty(props: { icon: IconName; children: ReactNode }) {
	return (
		<div css={panelEmptyCss}>
			<span aria-hidden="true" css={iconCss}>
				{renderIcon(props.icon, { size: '1.2rem' })}
			</span>
			{props.children}
		</div>
	)
}

export function WorkspaceRecentRuns({
	runs,
	activity,
}: {
	runs: Array<AccountActivityRunListItem>
	activity: string
}) {
	return runs.length ? (
		<ul css={listCss}>
			{runs.map((run) => (
				<li key={run.id}>
					<SiteLink
						href={`${activity}&selected=${encodeURIComponent(run.id)}`}
						css={rowCss}
					>
						<span css={copyCss}>
							<strong css={nameCss} title={runDisplayName(run)}>
								{runDisplayName(run)}
							</strong>
							<span css={mutedCss}>{formatTimestamp(run.startedAt)}</span>
						</span>
						<span
							css={
								run.status === 'success'
									? { ...statusCss, color: colors.textMuted }
									: {
											...statusCss,
											color: statusColor(run.status),
											background: `color-mix(in srgb, ${statusColor(run.status)} 8%, transparent)`,
										}
							}
						>
							{statusLabel(run.status)}
						</span>
					</SiteLink>
				</li>
			))}
		</ul>
	) : (
		<PanelEmpty icon="chart">
			<p>No executions in the last 7 days.</p>
		</PanelEmpty>
	)
}

export function WorkspaceRecentRepositories({
	repositories,
	base,
	slug,
}: {
	repositories: Array<PublicProfilePackageItem>
	base: string
	slug: string
}) {
	return repositories.length ? (
		<ul css={listCss}>
			{repositories.map((repo) => (
				<li key={repo.kodyId}>
					<SiteLink
						href={`/@${encodeURIComponent(slug)}/${encodeURIComponent(repo.kodyId)}`}
						css={rowCss}
					>
						<span aria-hidden="true" css={iconCss}>
							{renderIcon('box', { size: '1.2rem' })}
						</span>
						<span css={copyCss}>
							<strong css={nameCss} title={repo.name}>
								{repo.name}
							</strong>
							<span css={mutedCss}>
								Updated {formatTimestamp(repo.updatedAt)}
							</span>
						</span>
						<span css={mutedCss}>{repo.isPrivate ? 'Private' : 'Public'}</span>
					</SiteLink>
				</li>
			))}
		</ul>
	) : (
		<PanelEmpty icon="box">
			<p>No repositories yet.</p>
			<TextLink href={`${base}/agents`}>
				Connect an agent to start building
			</TextLink>
		</PanelEmpty>
	)
}

export function WorkspaceUpcomingJobs({
	upcomingJobs,
	base,
}: {
	upcomingJobs: Array<OverviewUpcomingJob>
	base: string
}) {
	return upcomingJobs.length ? (
		<ul css={listCss}>
			{upcomingJobs.map((job) => (
				<li key={job.id}>
					<SiteLink
						href={`${base}/jobs?selected=${encodeURIComponent(job.id)}`}
						css={rowCss}
					>
						<span css={copyCss}>
							<strong css={nameCss} title={job.name}>
								{job.name}
							</strong>
							<span css={mutedCss}>
								{job.dueNow ? 'Due now' : formatTimestamp(job.nextRunAt)}
							</span>
							<span css={mutedCss}>{job.scheduleSummary}</span>
						</span>
					</SiteLink>
				</li>
			))}
		</ul>
	) : (
		<PanelEmpty icon="clock">
			<p>No jobs scheduled.</p>
		</PanelEmpty>
	)
}

const appsEmptyCss: CSSObject = {
	...emptyCss,
	padding: `${spacing.sm} 0`,
}
