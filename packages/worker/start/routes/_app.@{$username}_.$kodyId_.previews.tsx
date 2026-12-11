import { createFileRoute } from '@tanstack/react-router'
import { loadPageQuery, usePageQuery } from '../page-query.ts'
import { packagePreviewsPageQuery } from '../package-previews-query.ts'
import { PackagePreviewsPage } from '../pages/package-previews.tsx'

export const Route = createFileRoute('/_app/@{$username}_/$kodyId_/previews')({
	staticData: {
		sessionVerification: 'page-data',
		workspaceLayout: 'resource',
		shell: { gutters: 'page' },
	},
	context: ({ params }) => ({ pageQueryInput: params }),
	loader: ({ context, preload }) =>
		loadPageQuery(
			context.queryClient,
			packagePreviewsPageQuery(context.actorKey, context.pageQueryInput),
			preload,
		),
	head: () => ({
		meta: [
			{ title: 'Previews | Kody' },
			{ name: 'robots', content: 'noindex, nofollow' },
		],
	}),
	component: Page,
})

function Page() {
	const { actorKey, pageQueryInput } = Route.useRouteContext()
	const query = packagePreviewsPageQuery(actorKey, pageQueryInput)
	const { data } = usePageQuery(query)
	return (
		<PackagePreviewsPage
			key={JSON.stringify(query.queryKey)}
			data={data}
			queryKey={query.queryKey}
		/>
	)
}
