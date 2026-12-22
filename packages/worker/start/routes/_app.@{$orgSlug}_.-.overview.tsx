/** @jsxImportSource @emotion/react */
import { createFileRoute } from '@tanstack/react-router'
import {
	loadOrgOverview,
	loadOrgOverviewBilling,
	loadOrgOverviewRecentRuns,
	loadOrgOverviewRepositories,
	loadOrgOverviewUpcomingJobs,
	loadOrgOverviewRunLocations,
	loadOrgOverviewSkills,
} from '#start/server/org-management'
import { createPageQuery, loadPageQuery, usePageQuery } from '../page-query.ts'
import {
	WorkspaceOverview,
	WorkspaceRecentRuns,
	WorkspaceRecentRepositories,
	WorkspaceUpcomingJobs,
} from '../pages/workspace-overview.tsx'
import { WorkspaceRunLocations } from '../pages/workspace-run-locations.tsx'
import { PageSection } from '../components/page-section.tsx'
import {
	WorkspaceBillingPanel,
	WorkspaceBillingPlaceholder,
} from '../pages/workspace-charts.tsx'
import {
	SkillMetricsPanel,
	SkillMetricsPlaceholder,
} from '../pages/skill-metrics.tsx'

const overviewPolicy = { staleTime: 10_000 }
const pageQuery = createPageQuery(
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

export const Route = createFileRoute('/_app/@{$orgSlug}_/-/overview')({
	staticData: {
		sessionVerification: 'page-data',
		workspaceSwitch: { section: 'overview' },
		navigation: { rail: 'workspace', item: 'overview' },
		orgScope: {},
	},
	shouldReload: ({ context }) => !context.inPlaceNavigation,
	loader: ({ context, params, preload }) => {
		const input = { slug: params.orgSlug }
		return loadPageQuery(
			context.queryClient,
			pageQuery(context.actorKey, input),
			preload,
		)
	},
	component: Page,
	head: () => ({ meta: [{ title: 'Overview' }] }),
})

function Page() {
	const params = Route.useParams()
	const { actorKey } = Route.useRouteContext()
	const input = { slug: params.orgSlug }
	const { data } = usePageQuery(pageQuery(actorKey, input))
	return (
		<WorkspaceOverview
			data={data}
			repositoriesSection={(base) => (
				<PageSection
					query={recentRepositoriesQuery(actorKey, input)}
					label="Recent repositories"
					loadWhenVisible
					minBlockSize="29rem"
					placeholder={null}
				>
					{(repositories) => (
						<WorkspaceRecentRepositories
							repositories={repositories}
							base={base}
							slug={data.slug}
						/>
					)}
				</PageSection>
			)}
			upcomingJobsSection={(base) => (
				<PageSection
					query={upcomingJobsQuery(actorKey, input)}
					label="Upcoming jobs"
					loadWhenVisible
					minBlockSize="26rem"
					placeholder={null}
				>
					{(upcomingJobs) => (
						<WorkspaceUpcomingJobs upcomingJobs={upcomingJobs} base={base} />
					)}
				</PageSection>
			)}
			recentActivitySection={(activity) => (
				<PageSection
					query={recentRunsQuery(actorKey, input)}
					label="Recent activity"
					loadWhenVisible
					minBlockSize="29rem"
					placeholder={null}
				>
					{(runs) => <WorkspaceRecentRuns runs={runs} activity={activity} />}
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
	)
}
