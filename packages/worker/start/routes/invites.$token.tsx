import { createFileRoute } from '@tanstack/react-router'
import { resolveDocumentHead } from '#universal/document-head.ts'
import { loadOrgDirectInvite } from '#start/server/org-management'
import { OrgDirectInvitePage } from '../pages/org-direct-invite.tsx'
export const Route = createFileRoute('/invites/$token')({
	staticData: { sessionVerification: 'page-data' },
	preload: false,
	staleTime: 0,
	loader: ({ params }) =>
		loadOrgDirectInvite({ data: { token: params.token } }),
	head: ({ loaderData, params }) => ({
		meta: [
			{
				title: resolveDocumentHead(
					'orgDirectInvite',
					`/invites/${encodeURIComponent(params.token)}`,
					{ orgDirectInvite: loaderData },
				).title,
			},
		],
	}),
	component: Page,
})
function Page() {
	const data = Route.useLoaderData()
	const { actorKey } = Route.useRouteContext()
	const { token } = Route.useParams()
	return <OrgDirectInvitePage key={`${actorKey}:${token}`} data={data} />
}
