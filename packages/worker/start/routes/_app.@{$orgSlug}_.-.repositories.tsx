/** @jsxImportSource @emotion/react */
import { spacing } from '#universal/styles/tokens.ts'
import { Button } from '../components/button.tsx'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { createPageQuery, loadPageQuery, usePageQuery } from '../page-query.ts'
import { loadOrgRepositories } from '#start/server/org-management'
import {
	AccountManagementShell,
	AccountPageHeader,
} from '../pages/account-management-components.tsx'
import { ProfileRoute } from '../pages/profile.tsx'
import { OpenMergeRequests } from '../pages/workspace-open-merge-requests.tsx'
import { Tab, TabList, TabPanel, Tabs } from '../components/tabs.tsx'
import { routes } from '#universal/routes.ts'
const pageQuery = createPageQuery('loadOrgRepositories', loadOrgRepositories, {
	restartPendingReads: true,
})
export const Route = createFileRoute('/_app/@{$orgSlug}_/-/repositories')({
	staticData: {
		sessionVerification: 'page-data',
		presentationSearchKeys: [
			'q',
			'sort',
			'dir',
			'visibility',
			'listing',
			'hidden',
			'app',
			'package',
			'tab',
		],
		workspaceSwitch: { section: 'repositories' },
		navigation: { rail: 'workspace', item: 'repositories' },
		orgScope: { section: 'repositories' },
		shell: { gutters: 'page' },
	},
	validateSearch: (search: Record<string, unknown>) => search,
	loaderDeps: ({ search }) => ({
		limit: search.limit,
		q: search.limit != null ? search.q : undefined,
	}),
	beforeLoad: ({ params, location }) => ({
		pageQueryInput: {
			slug: params.orgSlug,
			includeSignifierCounts: false,
			includeOpenMergeRequests: true,
			...repositoryInput(location.searchStr),
		},
	}),
	shouldReload: ({ context }) => !context.inPlaceNavigation,
	loader: ({ context, preload }) =>
		loadPageQuery(
			context.queryClient,
			pageQuery(context.actorKey, context.pageQueryInput),
			preload,
		),
	head: () => ({ meta: [{ title: 'Repositories' }] }),
	component: Page,
})
function Page() {
	const { actorKey, pageQueryInput, pageLocation } = Route.useRouteContext()
	const { data } = usePageQuery(pageQuery(actorKey, pageQueryInput))
	const href = pageLocation.href
	const { orgSlug } = Route.useParams()
	const navigate = useNavigate()
	const activeTab =
		new URLSearchParams(pageLocation.searchStr).get('tab') ===
		'open-merge-requests'
			? 'open-merge-requests'
			: 'repositories'
	const requests = data.openMergeRequests ?? []
	const openMergeRequestCounts = new Map<string, number>()
	for (const { kodyId } of requests) {
		openMergeRequestCounts.set(
			kodyId,
			(openMergeRequestCounts.get(kodyId) ?? 0) + 1,
		)
	}
	return (
		<AccountManagementShell layout="list" currentHref={href}>
			<AccountPageHeader
				entity="repositories"
				title="Repositories"
				description="Every repository in this workspace, private ones included. Packages live here too: a package is a repository with a Kody package manifest. Your public profile shows visitors the public ones."
				currentHref={href}
				actions={
					<>
						<Button
							href={routes.community.href(null, {
								searchParams: new URLSearchParams({ org: orgSlug }),
							})}
							variant="secondary"
							data-testid="repositories-browse-community"
						>
							Fork a community package
						</Button>
						<Button
							href={routes.orgRepositoryNew.href({ orgSlug })}
							variant="primary"
							data-testid="repositories-new"
						>
							New repository
						</Button>
					</>
				}
			/>
			<Tabs
				variant="underline"
				activeTab={activeTab}
				onActiveTabChange={(tab) => {
					if (tab === activeTab) return
					void navigate({
						to: pageLocation.pathname,
						search: {
							...pageLocation.search,
							tab: tab === 'repositories' ? undefined : tab,
						},
						resetScroll: false,
					})
				}}
			>
				<TabList aria-label="Repository views">
					<Tab name="repositories">Repositories</Tab>
					<Tab name="open-merge-requests">Open Merge Requests</Tab>
				</TabList>
				<TabPanel name="repositories">
					<div css={{ paddingTop: spacing.md }}>
						{activeTab === 'repositories' ? (
							<ProfileRoute
								data={data}
								repositoryCountsOrg={orgSlug}
								openMergeRequestCounts={openMergeRequestCounts}
								currentHref={href}
								basePath={pageLocation.pathname}
							/>
						) : null}
					</div>
				</TabPanel>
				<TabPanel name="open-merge-requests">
					<div css={{ paddingTop: spacing.md }}>
						{activeTab === 'open-merge-requests' ? (
							<OpenMergeRequests
								username={data.profile.username}
								requests={requests}
							/>
						) : null}
					</div>
				</TabPanel>
			</Tabs>
		</AccountManagementShell>
	)
}

function repositoryInput(search: string) {
	const params = new URLSearchParams(search)
	const parsed = Number.parseInt(params.get('limit') ?? '', 10)
	return {
		query: params.has('limit') ? (params.get('q') ?? '').trim() : '',
		limit:
			Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 100) : undefined,
	}
}
