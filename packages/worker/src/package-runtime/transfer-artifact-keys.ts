import { sha256 } from '@noble/hashes/sha2'
import { toHex } from '@kody-internal/shared/hex.ts'

const prefix = 'org-transfer-artifacts:'
const encoder = new TextEncoder()

export function transferArtifactKey(
	key: string,
	transferId?: string | null,
	suffixBytes = 0,
) {
	if (transferId == null) return key
	const namespace = `${prefix}${encodeURIComponent(transferId)}:`
	const scoped = namespace + key
	return encoder.encode(scoped).byteLength + suffixBytes <= 512
		? scoped
		: `${namespace}sha256:${toHex(sha256(encoder.encode(key)))}:`
}

export function transferIdFromArtifactKey(key: string | undefined) {
	if (!key?.startsWith(prefix)) return undefined
	const end = key.indexOf(':', prefix.length)
	return end === -1
		? undefined
		: decodeURIComponent(key.slice(prefix.length, end))
}
