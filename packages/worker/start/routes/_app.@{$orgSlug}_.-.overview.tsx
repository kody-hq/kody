/** @jsxImportSource @emotion/react */
import { createFileRoute } from '@tanstack/react-router'
import {
	loadOrgOverview,
	loadOrgOverviewBilling,
	loadOrgOverviewSkills,
} from '#start/server/org-management'
import { createPageQuery, loadPageQuery, usePageQuery } from '../page-query.ts'
import { WorkspaceOverview } from '../pages/workspace-overview.tsx'
import { PageSection } from '../components/page-section.tsx'
import {
	WorkspaceBillingPanel,
	WorkspaceBillingPlaceholder,
} from '../pages/workspace-charts.tsx'
import {
	SkillMetricsPanel,
	SkillMetricsPlaceholder,
} from '../pages/skill-metrics.tsx'

const overviewPolicy = { staleTime: 10_000, freshAuthorization: true }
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
const skillsQuery = createPageQuery(
	'loadOrgOverviewSkills',
	loadOrgOverviewSkills,
	overviewPolicy,
)

export const Route = createFileRoute('/_app/@{$orgSlug}_/-/overview')({
	staticData: {
		navigation: { rail: 'workspace', item: 'overview' },
		orgScope: {},
	},
	shouldReload: ({ context }) => !context.inPlaceNavigation,
	loader: ({ context, params, preload, route }) => {
		const input = { slug: params.orgSlug }
		return loadPageQuery(
			context.queryClient,
			pageQuery(context.actorKey, input),
			preload,
			{
				sections: [
					billingQuery(context.actorKey, input),
					skillsQuery(context.actorKey, input),
				],
				route,
			},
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
			billingSection={
				data.canReadBilling ? (
					<PageSection
						query={billingQuery(actorKey, input)}
						label="Billing"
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
			skillsSection={
				<PageSection
					query={skillsQuery(actorKey, input)}
					label="Skill reads"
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
