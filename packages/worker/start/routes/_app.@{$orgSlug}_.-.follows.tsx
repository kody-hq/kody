/** @jsxImportSource @emotion/react */
import { createFileRoute } from '@tanstack/react-router'
import { usePageQuery } from '../page-query.ts'
import { staticDocumentHead } from '../components/document-head.ts'
import { orgFollowsQuery } from '../follows-query.ts'
import { OrgFollowsPage } from '../pages/org-follows.tsx'

export const Route = createFileRoute('/_app/@{$orgSlug}_/-/follows')({
	staticData: {
		sessionVerification: 'page-data',
		presentationSearchKeys: ['follow'],
		workspaceSwitch: { section: 'follows' },
		navigation: { rail: 'workspace', item: 'follows' },
		orgScope: { section: 'follows' },
	},
	shouldReload: ({ context }) => !context.inPlaceNavigation,
	loader: ({ context, params }) =>
		context.queryClient.ensureQueryData({
			...orgFollowsQuery(context.actorKey, params.orgSlug),
			revalidateIfStale: true,
		}),
	head: (context) => staticDocumentHead('orgFollows')(context),
	component: Page,
})

function Page() {
	const { actorKey, pageLocation } = Route.useRouteContext()
	const { orgSlug } = Route.useParams()
	const { data } = usePageQuery(orgFollowsQuery(actorKey, orgSlug))
	return (
		<OrgFollowsPage
			key={`${actorKey}:${orgSlug}`}
			data={data}
			currentHref={pageLocation.href}
		/>
	)
}
