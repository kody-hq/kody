const headerBytes = 12
const checksumBytes = 20
// Stat fields, object id and flags, before the path.
const entryFixedBytes = 62
const signature = 0x44495243 // "DIRC"
const extendedFlag = 0x4000

async function sha1(bytes: Uint8Array) {
	return new Uint8Array(
		await crypto.subtle.digest('SHA-1', bytes as Uint8Array<ArrayBuffer>),
	)
}

export function sameBytes(left: Uint8Array, right: Uint8Array) {
	if (left.byteLength !== right.byteLength) return false
	for (let index = 0; index < left.byteLength; index += 1) {
		if (left[index] !== right[index]) return false
	}
	return true
}

/**
 * Drop the entries for `paths` from a git index file and return the new file.
 * Paths with no entry are skipped.
 *
 * This reads git's documented version 2 index layout (gitformat-index): a
 * 12-byte header, entries sorted by path and padded to 8 bytes, and a SHA-1 of
 * everything before it. Kept entries are copied byte for byte. Resolves to
 * null, and changes nothing, for anything else: another version, extensions
 * after the entries, extended flags, a bad checksum or a truncated file.
 */
export async function removeGitIndexEntries(
	index: Uint8Array,
	paths: ReadonlySet<string>,
) {
	const end = index.byteLength - checksumBytes
	if (end < headerBytes) return null
	const view = new DataView(index.buffer, index.byteOffset, index.byteLength)
	if (view.getUint32(0) !== signature || view.getUint32(4) !== 2) return null
	if (!sameBytes(await sha1(index.subarray(0, end)), index.subarray(end))) {
		return null
	}

	const count = view.getUint32(8)
	// Keep a leading byte order mark: it is part of the path.
	const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
	const kept: Array<Uint8Array> = []
	let keptCount = 0
	let keptBytes = 0
	let offset = headerBytes
	for (let entry = 0; entry < count; entry += 1) {
		const pathStart = offset + entryFixedBytes
		if (pathStart >= end) return null
		if (view.getUint16(offset + 60) & extendedFlag) return null
		const pathEnd = index.indexOf(0, pathStart)
		if (pathEnd === -1 || pathEnd >= end) return null
		// At least one NUL after the path, then NULs up to a multiple of 8.
		const next =
			offset + Math.ceil((entryFixedBytes + pathEnd - pathStart + 1) / 8) * 8
		if (next > end) return null
		for (let pad = pathEnd; pad < next; pad += 1) {
			if (index[pad] !== 0) return null
		}
		if (!paths.has(decoder.decode(index.subarray(pathStart, pathEnd)))) {
			kept.push(index.subarray(offset, next))
			keptCount += 1
			keptBytes += next - offset
		}
		offset = next
	}
	// Anything left before the checksum is an extension this does not rewrite.
	if (offset !== end) return null
	if (keptCount === count) return index

	const result = new Uint8Array(headerBytes + keptBytes + checksumBytes)
	result.set(index.subarray(0, headerBytes))
	new DataView(result.buffer).setUint32(8, keptCount)
	let written = headerBytes
	for (const entry of kept) {
		result.set(entry, written)
		written += entry.byteLength
	}
	result.set(await sha1(result.subarray(0, written)), written)
	return result
}
