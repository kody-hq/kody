/** @jsxImportSource @emotion/react */

import { SiteLink } from '../components/site-link.tsx'
import { dashboardLinkCss } from './workspace-dashboard-styles.ts'
import {
	loadOrgOverview,
	loadOrgOverviewBilling,
	loadOrgOverviewRecentRuns,
	loadOrgOverviewRepositories,
	loadOrgOverviewUpcomingJobs,
	loadOrgOverviewRunLocations,
	loadOrgOverviewSkills,
} from '#start/server/org-management'
import { createPageQuery } from '../page-query.ts'
import {
	WorkspaceOverview,
	WorkspaceApps,
	WorkspaceRecentRuns,
	WorkspaceRecentRepositories,
	WorkspaceUpcomingJobs,
} from './workspace-overview.tsx'
import { WorkspaceRunLocations } from './workspace-run-locations.tsx'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import { PageSection } from '../components/page-section.tsx'
import {
	WorkspaceBillingPanel,
	WorkspaceBillingPlaceholder,
} from './workspace-charts.tsx'
import { SkillMetricsPanel, SkillMetricsPlaceholder } from './skill-metrics.tsx'

const overviewPolicy = { staleTime: 10_000 }
export const homeOverviewQuery = createPageQuery(
	'loadOrgOverview',
	loadOrgOverview,
	overviewPolicy,
)
const billingQuery = createPageQuery(
	'loadOrgOverviewBilling',
	loadOrgOverviewBilling,
	overviewPolicy,
)
const runLocationsQuery = createPageQuery(
	'loadOrgOverviewRunLocations',
	loadOrgOverviewRunLocations,
	overviewPolicy,
)
const skillsQuery = createPageQuery(
	'loadOrgOverviewSkills',
	loadOrgOverviewSkills,
	overviewPolicy,
)
const recentRunsQuery = createPageQuery(
	'loadOrgOverviewRecentRuns',
	loadOrgOverviewRecentRuns,
	overviewPolicy,
)
const recentRepositoriesQuery = createPageQuery(
	'loadOrgOverviewRepositories',
	loadOrgOverviewRepositories,
	overviewPolicy,
)
const upcomingJobsQuery = createPageQuery(
	'loadOrgOverviewUpcomingJobs',
	loadOrgOverviewUpcomingJobs,
	overviewPolicy,
)

type HomeSectionProps = { slug: string; actorKey: string | null }

export function HomeApps({ slug, actorKey }: HomeSectionProps) {
	return (
		<PageSection
			query={homeOverviewQuery(actorKey, { slug })}
			label="Apps"
			minBlockSize="0"
			placeholder={<LoadingIndicator label="Loading apps" />}
		>
			{(data) => <WorkspaceApps data={data} />}
		</PageSection>
	)
}

export function HomeRepositories({ slug, actorKey }: HomeSectionProps) {
	const input = { slug }
	const base = '/@' + encodeURIComponent(slug) + '/-'
	return (
		<div>
			<SiteLink href={base + '/repositories'} css={dashboardLinkCss}>
				All repositories
			</SiteLink>
			<PageSection
				query={recentRepositoriesQuery(actorKey, input)}
				label="Recent repositories"
				minBlockSize="0"
				placeholder={<LoadingIndicator label="Loading recent repositories" />}
			>
				{(repositories) => (
					<WorkspaceRecentRepositories
						repositories={repositories}
						base={base}
						slug={slug}
					/>
				)}
			</PageSection>
		</div>
	)
}

export function HomeOverview({ slug, actorKey }: HomeSectionProps) {
	const input = { slug }
	return (
		<PageSection
			query={homeOverviewQuery(actorKey, input)}
			label="Workspace activity"
			minBlockSize="0"
			placeholder={<LoadingIndicator label="Loading workspace activity" />}
		>
			{(data) => (
				<WorkspaceOverview
					data={data}
					upcomingJobsSection={(base) => (
						<PageSection
							query={upcomingJobsQuery(actorKey, input)}
							label="Upcoming jobs"
							loadWhenVisible
							minBlockSize="10rem"
							placeholder={null}
						>
							{(upcomingJobs) => (
								<WorkspaceUpcomingJobs
									upcomingJobs={upcomingJobs}
									base={base}
								/>
							)}
						</PageSection>
					)}
					recentActivitySection={(activity) => (
						<PageSection
							query={recentRunsQuery(actorKey, input)}
							label="Recent activity"
							loadWhenVisible
							minBlockSize="10rem"
							placeholder={null}
						>
							{(runs) => (
								<WorkspaceRecentRuns runs={runs} activity={activity} />
							)}
						</PageSection>
					)}
					billingSection={
						data.canReadBilling ? (
							<PageSection
								query={billingQuery(actorKey, input)}
								label="Billing"
								loadWhenVisible
								minBlockSize="22rem"
								placeholder={<WorkspaceBillingPlaceholder />}
							>
								{({ billing }) => (
									<WorkspaceBillingPanel
										billing={billing}
										base={`/@${encodeURIComponent(data.slug)}/-`}
									/>
								)}
							</PageSection>
						) : null
					}
					runLocationsSection={
						data.runHistory ? (
							<PageSection
								query={runLocationsQuery(actorKey, input)}
								label="Run locations"
								minBlockSize="clamp(24rem, calc(43rem - 28vw), 35rem)"
								placeholder={null}
								loadWhenVisible
							>
								{(locations) =>
									locations ? (
										<WorkspaceRunLocations
											locations={locations}
											orgSlug={data.slug}
										/>
									) : null
								}
							</PageSection>
						) : null
					}
					skillsSection={
						<PageSection
							query={skillsQuery(actorKey, input)}
							label="Skill reads"
							loadWhenVisible
							minBlockSize="18rem"
							placeholder={<SkillMetricsPlaceholder />}
						>
							{({ skillMetrics }) => (
								<SkillMetricsPanel
									metrics={skillMetrics}
									href={`/@${encodeURIComponent(data.slug)}/-/skills`}
									compact
								/>
							)}
						</PageSection>
					}
				/>
			)}
		</PageSection>
	)
}
