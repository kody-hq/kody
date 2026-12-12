export const previewStoragePrefix = 'preview:'

export type PackagePreviewRuntimeIdentity = {
	id: string
	artifactDigest: string
}

export function previewRuntimeStorageId(previewId: string, storageId: string) {
	return `${previewStoragePrefix}${encodeURIComponent(previewId)}:${encodeURIComponent(storageId)}`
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
