/** @jsxImportSource @emotion/react */
import { PackageNoAccessPage } from '../components/package-no-access-page.tsx'
import { loadPageQuery, createPageQuery, usePageQuery } from '../page-query.ts'
import { createFileRoute } from '@tanstack/react-router'
import { loadPackage } from '#start/server/public-data'
import { loadPackageCreditAttribution } from '#start/server/package-credit-attribution'
import { PackageSettingsRoute } from '../pages/package-settings.tsx'
import { renderMissingListing } from '../components/community-detail-sections.tsx'
import { packageSessionInsightsQuery } from '../package-session-insights-query.ts'
import { documentHead } from '../components/document-head.ts'
import { PageSection } from '../components/page-section.tsx'
import { PackageCreditAttributionPanel } from '../pages/account-usage-where-it-went.tsx'
import {
	PackageSessionInsights,
	PackageSessionInsightsPlaceholder,
} from '../pages/package-session-insights.tsx'
const pageQuery = createPageQuery('loadPackage', loadPackage)
const creditQuery = createPageQuery(
	'loadPackageCreditAttribution',
	loadPackageCreditAttribution,
)

export const Route = createFileRoute('/_app/@{$username}_/$kodyId_/settings')({
	staticData: {
		sessionVerification: 'page-data',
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
	loader: ({ context, preload }) =>
		loadPageQuery(
			context.queryClient,
			pageQuery(context.actorKey, context.pageQueryInput),
			preload,
		),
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
			usage={
				data.data.viewerCanManage ? (
					<PageSection
						query={creditQuery(actorKey, {
							username: data.data.username,
							kodyId: data.data.kodyId,
						})}
						label="Package usage"
						loadWhenVisible
						minBlockSize="16rem"
						placeholder={null}
					>
						{(row) =>
							row ? <PackageCreditAttributionPanel row={row} /> : null
						}
					</PageSection>
				) : null
			}
			sessionInsights={
				<PageSection
					query={packageSessionInsightsQuery(actorKey, pageQueryInput)}
					label="Agent sessions"
					loadWhenVisible
					minBlockSize="19rem"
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
