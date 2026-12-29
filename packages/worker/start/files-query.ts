import { createPageQuery } from './page-query.ts'
import { readFilePreview } from '#start/server/files'
import { readFilesPage as loadFilesPage } from './files-page-read.ts'
import type { FileMetadata } from '#universal/files.ts'
import type { PageResource } from './page-resources.ts'

export const filesPageResources = [
	'loadFilesPage',
	'readFilesBatch',
] as const satisfies ReadonlyArray<PageResource>
export const filesAccessResources = [
	'loadFilesPage',
	'readFilesBatch',
	'readFilePreview',
] as const satisfies ReadonlyArray<PageResource>

export const filesPageQuery = createPageQuery('loadFilesPage', loadFilesPage, {
	staleTime: 0,
	restartPendingReads: true,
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

export function withLatestFileMetadata<T extends FileMetadata>(
	preview: T,
	listed: FileMetadata,
): T {
	if (
		preview.id !== listed.id ||
		(listed.metadataVersion ?? 0) <= (preview.metadataVersion ?? 0)
	)
		return preview
	return {
		...preview,
		name: listed.name,
		parentId: listed.parentId,
		metadataVersion: listed.metadataVersion,
		updatedAt: listed.updatedAt,
	}
}
