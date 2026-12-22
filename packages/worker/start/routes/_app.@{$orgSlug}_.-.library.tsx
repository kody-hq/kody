/** @jsxImportSource @emotion/react */
import { createFileRoute } from '@tanstack/react-router'
import { loadPageQuery, usePageQuery } from '../page-query.ts'
import { workspaceLibraryQuery } from '../workspace-library-query.ts'
import { WorkspaceLibrary } from '../pages/workspace-library.tsx'

export const Route = createFileRoute('/_app/@{$orgSlug}_/-/library')({
	staticData: {
		sessionVerification: 'page-data',
		workspaceSwitch: { section: 'library' },
		navigation: { rail: 'workspace', item: 'library' },
		orgScope: { section: 'library' },
	},
	validateSearch: (search: Record<string, unknown>) => ({
		work: typeof search.work === 'string' ? search.work : undefined,
	}),
	shouldReload: ({ context }) => !context.inPlaceNavigation,
	loader: ({ context, params, preload }) =>
		loadPageQuery(
			context.queryClient,
			workspaceLibraryQuery(context.actorKey, { slug: params.orgSlug }),
			preload,
		),
	head: () => ({ meta: [{ title: 'Library' }] }),
	component: Page,
})

function Page() {
	const { actorKey } = Route.useRouteContext()
	const { orgSlug } = Route.useParams()
	const { data } = usePageQuery(
		workspaceLibraryQuery(actorKey, { slug: orgSlug }),
	)
	return (
		<WorkspaceLibrary
			slug={orgSlug}
			data={data}
			selected={Route.useSearch().work}
		/>
	)
}
