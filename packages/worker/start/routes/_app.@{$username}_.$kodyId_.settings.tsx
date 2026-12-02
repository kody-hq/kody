/** @jsxImportSource @emotion/react */
import { PackageNoAccessPage } from '../components/package-no-access-page.tsx'
import {
	loadPageQuery,
	createPageQuery,
	ensurePageQuery,
	usePageQuery,
} from '../page-query.ts'
import { createFileRoute } from '@tanstack/react-router'
import { loadPackage } from '#start/server/public-data'
import { PackageSettingsRoute } from '../pages/package-settings.tsx'
import { renderMissingListing } from '../components/community-detail-sections.tsx'
import { packageWebhooksQuery } from '../package-webhooks-query.ts'
import { packageSessionInsightsQuery } from '../package-session-insights-query.ts'
import { documentHead } from '../components/document-head.ts'
import { PageSection } from '../components/page-section.tsx'
import {
	PackageSessionInsights,
	PackageSessionInsightsPlaceholder,
} from '../pages/package-session-insights.tsx'
const pageQuery = createPageQuery('loadPackage', loadPackage, {
	freshAuthorization: true,
})

export const Route = createFileRoute('/_app/@{$username}_/$kodyId_/settings')({
	staticData: {
		workspaceLayout: 'resource',
		shell: { gutters: 'page' },
	},
	loaderDeps: ({ search }) => search,
	context: ({ location, params }) => ({
		pageQueryInput: {
			...params,
			page: 'settings' as const,
			search: location.searchStr,
		},
	}),
	loader: async ({ context, preload, route }) => {
		const options = pageQuery(context.actorKey, context.pageQueryInput)
		const payload = await ensurePageQuery(context.queryClient, options, preload)
		// Webhook access depends on the package permission check above.
		const isPage = payload.kind === 'page'
		const [page] = await Promise.all([
			loadPageQuery(context.queryClient, options, preload, {
				sections: isPage
					? [
							packageSessionInsightsQuery(
								context.actorKey,
								context.pageQueryInput,
							),
						]
					: [],
				route,
			}),
			isPage
				? context.queryClient.prefetchQuery(
						packageWebhooksQuery(context.actorKey, {
							username: context.pageQueryInput.username,
							kodyId: context.pageQueryInput.kodyId,
						}),
					)
				: Promise.resolve(),
		])
		return page
	},
	head: ({ loaderData }) => documentHead(loaderData?.head),
	component: Page,
})
function Page() {
	const { actorKey, pageQueryInput } = Route.useRouteContext()
	const data = usePageData()
	if (data.kind === 'no_access') return <PackageNoAccessPage {...data} />
	if (data.kind !== 'page')
		return renderMissingListing(
			'Unauthorized',
			'You are not allowed to view this page.',
		)
	return (
		<PackageSettingsRoute
			key={`${data.data.username}/${data.data.kodyId}`}
			data={data.data}
			sessionInsights={
				<PageSection
					query={packageSessionInsightsQuery(actorKey, pageQueryInput)}
					label="Agent sessions"
					minBlockSize="14rem"
					placeholder={<PackageSessionInsightsPlaceholder />}
				>
					{(insights) => <PackageSessionInsights insights={insights} />}
				</PageSection>
			}
		/>
	)
}

function usePageData() {
	const { actorKey, pageQueryInput } = Route.useRouteContext()
	return usePageQuery(pageQuery(actorKey, pageQueryInput)).data
}
