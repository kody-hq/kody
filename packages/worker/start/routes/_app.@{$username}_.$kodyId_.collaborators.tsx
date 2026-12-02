import { PackageNoAccessPage } from '../components/package-no-access-page.tsx'
import { createFileRoute } from '@tanstack/react-router'
import { ensurePageQuery, loadPageQuery, usePageQuery } from '../page-query.ts'
import { collaboratorsPageQuery as pageQuery } from '../package-collaborators-query.ts'
import { PackageCollaboratorsRoute } from '../pages/package-collaborators.tsx'
import { documentHead } from '../components/document-head.ts'
import { packageInviteLinksQuery } from '../package-collaborators-invite-links-query.ts'
import { PageSection } from '../components/page-section.tsx'
import {
	PackageInviteLinksPanel,
	PackageInviteLinksPlaceholder,
} from '../pages/package-collaborators-invite-links.tsx'
export const Route = createFileRoute(
	'/_app/@{$username}_/$kodyId_/collaborators',
)({
	staticData: {
		workspaceLayout: 'resource',
		shell: { gutters: 'page' },
	},
	context: ({ params }) => ({
		pageQueryInput: { username: params.username, kodyId: params.kodyId },
	}),
	loader: async ({ context, preload, route }) => {
		const options = pageQuery(context.actorKey, context.pageQueryInput)
		const result = await ensurePageQuery(context.queryClient, options, preload)
		const canManageLinks = result.kind === 'page'
		return loadPageQuery(context.queryClient, options, preload, {
			sections: canManageLinks
				? [packageInviteLinksQuery(context.actorKey, context.pageQueryInput)]
				: [],
			route,
		})
	},
	head: ({ loaderData }) => documentHead(loaderData?.head),
	component: Page,
})
function Page() {
	const { actorKey, pageQueryInput } = Route.useRouteContext()
	const result = usePageQuery(pageQuery(actorKey, pageQueryInput)).data
	if (result.kind === 'no_access') return <PackageNoAccessPage {...result} />
	const { payload } = result
	const inviteLinksQuery = packageInviteLinksQuery(actorKey, pageQueryInput)
	return (
		<PackageCollaboratorsRoute
			key={`${pageQueryInput.username}/${pageQueryInput.kodyId}`}
			payload={payload}
			actorKey={actorKey}
			inviteLinks={
				<PageSection
					query={inviteLinksQuery}
					label="Invite links"
					minBlockSize="30rem"
					placeholder={<PackageInviteLinksPlaceholder />}
				>
					{(links) => (
						<PackageInviteLinksPanel
							username={pageQueryInput.username}
							kodyId={pageQueryInput.kodyId}
							orgSlug={payload.view.org.slug}
							personal={payload.view.org.personal}
							actorKey={actorKey}
							links={links}
							queryKey={inviteLinksQuery.queryKey}
						/>
					)}
				</PageSection>
			}
		/>
	)
}
