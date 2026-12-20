import { css, type TokenamiProperties } from '@tokenami/css'
import { Stack } from '../components/layout.tsx'
import { EntityExplainer, resolveEntityExplainer } from './entity-explainer.tsx'
import { WorkspaceCharts } from './workspace-charts.tsx'

import type { ReactNode } from 'react'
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
import { RunHistoryAccessNotice } from '../components/run-history-access-notice.tsx'
import { formatTimestamp } from '../components/local-timestamp.tsx'
import { renderIcon } from '../components/icon.tsx'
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
import { colors, spacing } from '#universal/styles/tokens.ts'

type OverviewData = {
	/** Null when the viewer lacks org-wide job:read. */
	runHistory: OverviewRunHistory | null
	slug: string
	/** Apps the viewer can open, last opened first, then newest updatedAt. */
	apps: Array<PublicProfilePackageItem & { appHref: string }>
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
	const explainer = resolveEntityExplainer('overview')
	const base = `/@${encodeURIComponent(data.slug)}/-`
	const activity = `${base}/activity?view=recent&status=all&triage=all`
	const runHistory = data.runHistory
	return (
		<AccountManagementShell layout="dashboard" currentHref={`${base}/overview`}>
			<div
				{...css(dashboardCss)}
				data-workspace-overview
				data-testid="workspace-dashboard"
			>
				<div
					{...css({
						'--display': 'flex',
						'--align-items': 'center',
						'--gap': spacing.sm,
					})}
				>
					<h1
						{...css({
							'--margin': 0,
							'--font-size': '1.5rem',
							'--line-height': 1.3,
						})}
					>
						Overview
					</h1>
					{explainer ? <EntityExplainer copy={explainer} /> : null}
				</div>
				<section {...css(appsSectionCss)} aria-labelledby="overview-apps">
					<div {...css(appsHeaderCss)}>
						<h2 id="overview-apps" {...headingProps}>
							Apps
						</h2>
						<SiteLink href={`${base}/apps`} {...css(moreCss)}>
							Show all
						</SiteLink>
					</div>
					{data.apps.length ? (
						<ul
							{...css(appRailCss)}
							aria-label="Recent apps"
							data-testid="overview-recent-apps"
						>
							{data.apps.map((app) => (
								<li key={app.kodyId} className={appTileClass}>
									<a href={app.appHref} className={appLinkClass}>
										<IdentityIconMark
											name={app.name}
											iconUrl={app.iconUrl}
											size="detail"
										/>
										<span
											data-clamp-lines="2"
											className={appNameClass}
											title={app.name}
										>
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
											{...css(appPackageLinkCss)}
										>
											{renderIcon('settings')}
										</Button>
									) : null}
								</li>
							))}
						</ul>
					) : (
						<div {...appsEmptyProps}>
							<p>No apps yet.</p>
							<TextLink href={`${base}/apps`}>
								Ask your agent to build one
							</TextLink>
						</div>
					)}
				</section>
				{runHistory ? (
					<Stack as="section" gap="md" aria-labelledby="execution-summary">
						<h2 id="execution-summary" {...headingProps}>
							Executions <span className={mutedClass}>Last 7 days</span>
						</h2>
						<div {...css(summaryCss)}>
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
								<SiteLink key={item.label} href={item.href} {...metricProps}>
									<span
										{...css(
											dashboardIconCss,
											item.label === 'Open errors' && item.value > 0
												? {
														'--color': colors.danger,
														'--background': `color-mix(in srgb, ${colors.danger} 10%, transparent)`,
													}
												: {},
										)}
									>
										{renderIcon(item.icon, { size: '1.15rem' })}
									</span>
									<span className={metricCopyClass}>
										<span className={mutedClass}>
											{item.label}
											{'hint' in item && item.hint ? (
												<span {...css(hintCss)}> · {item.hint}</span>
											) : null}
										</span>
										<strong
											{...css({
												'--font-size': '1.9rem',
												'--font-variant-numeric': 'tabular-nums',
												'--letter-spacing': '-0.04em',
												'--font-weight': 650,
												'--line-height': 1.2,
											})}
										>
											{item.value.toLocaleString('en-US')}
										</strong>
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
				<div {...css(columnsCss)}>
					<div {...css(stackCss)}>
						<section {...css(panelCss)} aria-labelledby="recent-repositories">
							<div {...css(panelHeaderCss)}>
								<h2 id="recent-repositories" {...headingProps}>
									{renderIcon('box')} Recent repositories
								</h2>
								<SiteLink href={`${base}/repositories`} {...css(moreCss)}>
									View all
								</SiteLink>
							</div>
							{repositoriesSection(base)}
						</section>
						<section {...css(panelCss)} aria-labelledby="recent-activity">
							<div {...css(panelHeaderCss)}>
								<h2 id="recent-activity" {...headingProps}>
									{renderIcon('chart')} Recent activity
								</h2>
								<SiteLink href={activity} {...css(moreCss)}>
									View all
								</SiteLink>
							</div>
							{!runHistory ? (
								<p {...css(emptyCss)}>
									Recent runs need read access to jobs across this organization.
								</p>
							) : (
								recentActivitySection(activity)
							)}
						</section>
					</div>
					<div
						{...css(stackCss, {
							'--medium-screen_grid-template-columns':
								'repeat(2, minmax(0, 1fr))',
							'--medium-screen_align-items': 'start',
						})}
					>
						{skillsSection}
						<section {...css(panelCss)} aria-labelledby="upcoming-jobs">
							<div {...css(panelHeaderCss)}>
								<h2 id="upcoming-jobs" {...headingProps}>
									{renderIcon('clock')} Upcoming jobs
								</h2>
								<SiteLink href={`${base}/jobs`} {...css(moreCss)}>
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

const dashboardCss: TokenamiProperties = {
	'--display': 'grid',
	'--gap': spacing.lg,
	'--{&_a:focus-visible}_outline': `2px solid ${colors.primary}`,
	'--{&_a:focus-visible}_outline-offset': '3px',
}
const columnsCss: TokenamiProperties = {
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1.6fr) minmax(16rem, 1fr)',
	'--align-items': 'start',
	'--gap': spacing.lg,
	'--max-1100_grid-template-columns': 'minmax(0, 1fr)',
}
const stackCss: TokenamiProperties = {
	'--display': 'grid',
	'--gap': spacing.lg,
	'--min-width': '0',
}
const headingProps = css(dashboardHeadingCss, {
	'--flex-wrap': 'wrap',
})
const [mutedClass] = css.compose({
	'--font-size': '0.8rem',
	'--font-weight': 400,
	'--color': 'var(--color_text-muted)',
})()
const hintCss: TokenamiProperties = { '--font-weight': 400, '--opacity': 0.85 }
const summaryCss: TokenamiProperties = {
	'--display': 'grid',
	'--grid-template-columns': 'repeat(auto-fit, minmax(min(100%, 16rem), 1fr))',
	'--gap': spacing.md,
	'--max-600_grid-template-columns': 'minmax(0, 1fr)',
}
const [metricCopyClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
	'--min-width': '0',
})()
const metricProps = css(dashboardPanelCss, {
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': spacing.md,
	'--padding': spacing.lg,
	'--color': colors.text,
	'--text-decoration': 'none',
	'--hover_border-color': `color-mix(in srgb, ${colors.primary} 20%, transparent)`,
	'--max-600_padding': spacing.md,
	'--max-600_gap': spacing.md,
})
const panelCss = dashboardPanelCss
const panelHeaderCss = dashboardHeaderCss
const moreCss = dashboardLinkCss
const [listClass] = css.compose({
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--{&>li+li}_border-top': '1px solid var(--color_border-subtle)',
})()
const [rowClass] = css.compose({
	'--display': 'flex',
	'--gap': 'var(--space_md)',
	'--align-items': 'center',
	'--padding': 'var(--space_md) var(--space_lg)',
	'--color': 'var(--color_text)',
	'--text-decoration': 'none',
	'--hover_background': 'var(--color_primary-softest)',
})()
const appsSectionCss: TokenamiProperties = {
	'--display': 'grid',
	'--gap': spacing.sm,
	'--min-width': '0',
	'--padding-bottom': spacing.lg,
	'--border-bottom': `1px solid ${colors.border}`,
}
const appsHeaderCss: TokenamiProperties = {
	'--display': 'flex',
	'--align-items': 'baseline',
	'--gap': spacing.md,
}
const appRailCss: TokenamiProperties = {
	'--display': 'flex',
	'--gap': spacing.sm,
	'--margin': 0,
	'--padding': `${spacing.xs} ${spacing.xs} ${spacing.sm}`,
	'--list-style': 'none',
	'--overflow-x': 'auto',
	'--overscroll-behavior-x': 'contain',
	'--scrollbar-width': 'thin',
}
const [appTileClass] = css.compose({
	'--position': 'relative',
	'--flex': '0 0 142px',
	'--border-radius': '10px',
	'--{&:hover,&:focus-within}_background': 'var(--color_surface)',
	'--max-700_flex-basis': '120px',
})()
const [appLinkClass] = css.compose({
	'--display': 'flex',
	'--flex-direction': 'column',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
	'--min-height': '106px',
	'--padding': 'var(--space_sm) var(--space_xs)',
	'--border-radius': '10px',
	'--color': 'var(--color_text)',
	'--text-align': 'center',
	'--text-decoration': 'none',
})()
const [appNameClass] = css.compose({
	'--display': '-webkit-box',
	'--overflow': 'hidden',
	'--font-size': '0.875rem',
	'--overflow-wrap': 'anywhere',
})()
const appPackageLinkCss: TokenamiProperties = {
	'--position': 'absolute',
	'--top': '3px',
	'--right': '3px',
	'--opacity': 0,
	'--{li:hover>&,li:focus-within>&}_opacity': 1,
	'--no-hover_opacity': 1,
}
const [copyClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
	'--flex': 1,
	'--min-width': '0',
	'--overflow-wrap': 'anywhere',
})()
const [nameClass] = css.compose({
	'--font-size': '0.875rem',
	'--font-weight': 600,
	'--overflow': 'hidden',
	'--text-overflow': 'ellipsis',
	'--white-space': 'nowrap',
})()
const iconCss = dashboardIconCss
const statusCss: TokenamiProperties = {
	'--padding': `${spacing.xs} ${spacing.sm}`,
	'--border-radius': '0.5rem',
	'--font-size': '0.8rem',
	'--font-weight': 550,
	'--flex-shrink': 0,
}
const emptyCss: TokenamiProperties = {
	'--margin': 0,
	'--padding': spacing.md,
	'--font-size': '0.875rem',
	'--color': colors.textMuted,
	'--{&_p}_margin': `0 0 ${spacing.sm}`,
}

export function WorkspaceRecentRuns({
	runs,
	activity,
}: {
	runs: Array<AccountActivityRunListItem>
	activity: string
}) {
	return runs.length ? (
		<ul className={listClass}>
			{runs.map((run) => (
				<li key={run.id}>
					<SiteLink
						href={`${activity}&selected=${encodeURIComponent(run.id)}`}
						className={rowClass}
					>
						<span className={copyClass}>
							<strong className={nameClass} title={runDisplayName(run)}>
								{runDisplayName(run)}
							</strong>
							<span className={mutedClass}>
								{formatTimestamp(run.startedAt)}
							</span>
						</span>
						<span
							{...css(statusCss, {
								'--color': statusColor(run.status),
								'--background': `color-mix(in srgb, ${statusColor(run.status)} 8%, transparent)`,
							})}
						>
							{statusLabel(run.status)}
						</span>
					</SiteLink>
				</li>
			))}
		</ul>
	) : (
		<p {...css(emptyCss)}>No executions in the last 7 days.</p>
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
		<ul className={listClass}>
			{repositories.map((repo) => (
				<li key={repo.kodyId}>
					<SiteLink
						href={`/@${encodeURIComponent(slug)}/${encodeURIComponent(repo.kodyId)}`}
						className={rowClass}
					>
						<span aria-hidden="true" {...css(iconCss)}>
							{renderIcon('box', { size: '1.2rem' })}
						</span>
						<span className={copyClass}>
							<strong className={nameClass} title={repo.name}>
								{repo.name}
							</strong>
							<span className={mutedClass}>
								Updated {formatTimestamp(repo.updatedAt)}
							</span>
						</span>
						<span className={mutedClass}>
							{repo.isPrivate ? 'Private' : 'Public'}
						</span>
					</SiteLink>
				</li>
			))}
		</ul>
	) : (
		<div {...css(emptyCss)}>
			<p>No repositories yet.</p>
			<TextLink href={`${base}/agents`}>
				Connect an agent to start building
			</TextLink>
		</div>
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
		<ul className={listClass}>
			{upcomingJobs.map((job) => (
				<li key={job.id}>
					<SiteLink
						href={`${base}/jobs?selected=${encodeURIComponent(job.id)}`}
						className={rowClass}
					>
						<span className={copyClass}>
							<strong className={nameClass} title={job.name}>
								{job.name}
							</strong>
							<span className={mutedClass}>
								{job.dueNow ? 'Due now' : formatTimestamp(job.nextRunAt)}
							</span>
							<span className={mutedClass}>{job.scheduleSummary}</span>
						</span>
					</SiteLink>
				</li>
			))}
		</ul>
	) : (
		<p {...css(emptyCss)}>No jobs scheduled.</p>
	)
}

const appsEmptyProps = css(emptyCss, {
	'--padding': `${spacing.sm} 0`,
})
