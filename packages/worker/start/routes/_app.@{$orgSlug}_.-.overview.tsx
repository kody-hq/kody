/** @jsxImportSource @emotion/react */
import { createFileRoute } from '@tanstack/react-router'
import { isServer, useQuery } from '@tanstack/react-query'
import {
	loadOrgOverview,
	loadOrgOverviewBilling,
	loadOrgOverviewSkills,
} from '#start/server/org-management'
import {
	createPageQuery,
	ensurePageQuery,
	loadPageQuery,
	usePageQuery,
} from '../page-query.ts'
import { WorkspaceOverview } from '../pages/workspace-overview.tsx'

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
	loader: ({ context, params, preload }) => {
		const input = { slug: params.orgSlug }
		// Billing and skills fill in after the page commits. Start them with
		// the page read so they arrive about when it does.
		if (!isServer) {
			const client = context.queryClient
			const actorKey = context.actorKey
			for (const started of [
				ensurePageQuery(client, billingQuery(actorKey, input), preload),
				ensurePageQuery(client, skillsQuery(actorKey, input), preload),
			]) {
				started.catch(() => {
					// The card's own query shows the failure.
				})
			}
		}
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
	const billing = useQuery(billingQuery(actorKey, input))
	const skills = useQuery(skillsQuery(actorKey, input))
	return (
		<WorkspaceOverview
			data={data}
			billing={billing.data?.billing}
			skillMetrics={skills.data?.skillMetrics}
			cardErrors={{
				...(billing.isError
					? { billing: { retry: () => void billing.refetch() } }
					: {}),
				...(skills.isError
					? { skills: { retry: () => void skills.refetch() } }
					: {}),
			}}
		/>
	)
}
