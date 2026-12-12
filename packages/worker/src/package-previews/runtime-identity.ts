export const previewStoragePrefix = 'preview:'

export type PackagePreviewRuntimeIdentity = {
	id: string
	artifactDigest: string
	target?: 'prod'
	storageGeneration?: string
}

export function previewRuntimeStorageId(
	previewId: string,
	storageId: string,
	generation?: string,
) {
	return `${previewStoragePrefix}${encodeURIComponent(previewId)}:${generation ? `${generation}:` : ''}${encodeURIComponent(storageId)}`
}

export function generationFromPreviewStorageId(storageId: string) {
	const separator = storageId.indexOf(':', previewStoragePrefix.length)
	const end = storageId.indexOf(':', separator + 1)
	return separator >= 0 && end >= 0 ? storageId.slice(separator + 1, end) : null
}

export function previewIdFromRuntimeStorageId(storageId: string) {
	if (!storageId.startsWith(previewStoragePrefix)) return null
	const separator = storageId.indexOf(':', previewStoragePrefix.length)
	if (separator === -1) return null
	try {
		return decodeURIComponent(
			storageId.slice(previewStoragePrefix.length, separator),
		)
	} catch {
		return null
	}
}
