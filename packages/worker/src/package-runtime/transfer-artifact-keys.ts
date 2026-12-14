const prefix = 'org-transfer-artifacts:'

export function transferArtifactKey(key: string, transferId?: string | null) {
	return transferId == null
		? key
		: `${prefix}${encodeURIComponent(transferId)}:${key}`
}

export function transferIdFromArtifactKey(key: string | undefined) {
	if (!key?.startsWith(prefix)) return undefined
	const end = key.indexOf(':', prefix.length)
	return end === -1
		? undefined
		: decodeURIComponent(key.slice(prefix.length, end))
}
