/** @jsxImportSource @emotion/react */
import { staticDocumentHead } from '../components/document-head.ts'
import { createFileRoute } from '@tanstack/react-router'
import { loadFilesFeature } from '#start/server/features-files'
import { createPageQuery, loadPageQuery, usePageQuery } from '../page-query.ts'
import { FeaturePage } from '../pages/features.tsx'
import { FilesFeature } from '../pages/features/files.tsx'

// The pick stays put for the visit; a refetch would swap the hero's agents.
const pageQuery = createPageQuery('loadFilesFeature', loadFilesFeature, {
	staleTime: Infinity,
})

export const Route = createFileRoute('/features_/files')({
	staticData: { shell: { gutters: 'page' }, sessionVerification: 'public' },
	context: () => ({ pageQueryInput: undefined }),
	loader: async ({ context, preload }) => {
		await loadPageQuery(
			context.queryClient,
			pageQuery(context.actorKey, context.pageQueryInput),
			preload,
		)
	},
	head: staticDocumentHead('featureFiles'),
	component: FilesFeatureRoute,
})

function FilesFeatureRoute() {
	const { actorKey, pageQueryInput } = Route.useRouteContext()
	const { agents } = usePageQuery(pageQuery(actorKey, pageQueryInput)).data
	return (
		<FeaturePage>
			<FilesFeature agents={agents} />
		</FeaturePage>
	)
}
