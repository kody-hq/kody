import { z } from 'zod'
import { publishOffloadLimits } from './policy.ts'

const chunk = z.string().regex(/^[0-9a-f]{64}$/)
const safeAssetPathSegment = /^[^.%/\\\p{Cc}][^%/\\\p{Cc}]*$/u

function isDirectAssetPath(path: string) {
	return (
		path.length <= 1024 &&
		path
			.split('/')
			.every(
				(segment) =>
					safeAssetPathSegment.test(segment) && !segment.endsWith('.'),
			)
	)
}

const asset = z.strictObject({
	path: z.string().refine(isDirectAssetPath, 'invalid asset path'),
	chunks: z.array(chunk).max(publishOffloadLimits.maxBlobsPerBuild),
	size: z.number().int().min(0).max(publishOffloadLimits.maxUploadBytes),
})

export const directAssetsDocumentSchema = z
	.strictObject({
		purpose: z.literal('direct_assets'),
		version: z.literal(1),
		files: z.array(asset).min(1).max(publishOffloadLimits.maxBlobsPerBuild),
	})
	.superRefine(({ files }, context) => {
		const paths = new Set<string>()
		let total = 0
		for (const [index, file] of files.entries()) {
			total += file.size
			if (paths.has(file.path)) {
				context.addIssue({
					code: 'custom',
					path: ['files', index, 'path'],
					message: 'duplicate asset path',
				})
			}
			paths.add(file.path)
			if (
				file.chunks.length !==
				Math.ceil(file.size / publishOffloadLimits.chunkBytes)
			) {
				context.addIssue({
					code: 'custom',
					path: ['files', index, 'chunks'],
					message: 'incorrect number of chunks',
				})
			}
		}
		if (total > publishOffloadLimits.maxUploadBytes) {
			context.addIssue({
				code: 'custom',
				path: ['files'],
				message: 'asset size limit exceeded',
			})
		}
	})
	.transform(({ files, purpose, version }) => ({
		purpose,
		version,
		files: files.toSorted((a, b) =>
			a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
		),
	}))

export type DirectAssetsDocument = z.infer<typeof directAssetsDocumentSchema>

export function hasDirectAssetChunkSizes(
	document: DirectAssetsDocument,
	sizes: ReadonlyMap<string, number>,
) {
	const { chunkBytes } = publishOffloadLimits
	return document.files.every(({ chunks, size }) =>
		chunks.every(
			(digest, index) =>
				sizes.get(digest) === Math.min(chunkBytes, size - index * chunkBytes),
		),
	)
}
