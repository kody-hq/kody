import { createPageQuery } from './page-query.ts'
import { loadFilesPage, readFilePreview } from '#start/server/files'
import type { PageResource } from './page-resources.ts'

export const filesPageResources = [
	'loadFilesPage',
] as const satisfies ReadonlyArray<PageResource>
export const filesAccessResources = [
	'loadFilesPage',
	'readFilePreview',
] as const satisfies ReadonlyArray<PageResource>

export const filesPageQuery = createPageQuery('loadFilesPage', loadFilesPage, {
	staleTime: 0,
})

type PreviewInput = {
	orgSlug: string
	fileId: string
	version?: string | null
}

export const filesDocumentQuery = createPageQuery(
	'readFilePreview',
	({
		data: { orgSlug, fileId },
		signal,
	}: {
		data: PreviewInput
		signal: AbortSignal
	}) => readFilePreview({ data: { orgSlug, fileId }, signal }),
	{ staleTime: 0 },
)

export const filesEmbedQuery = createPageQuery(
	'readFilePreview',
	async ({
		data: { orgSlug, fileId },
		signal,
	}: {
		data: PreviewInput & { embed: true }
		signal: AbortSignal
	}) => (await readFilePreview({ data: { orgSlug, fileId }, signal })).file,
	{ staleTime: 0 },
)
