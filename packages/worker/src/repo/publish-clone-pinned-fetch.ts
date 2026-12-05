const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

/**
 * The remote cannot serve a depth-1 pack for the pinned commit (missing
 * capability, rejected want, or an unexpected response). Callers fall back to
 * the branch clone, which keeps the old behavior and its error messages.
 */
export class PinnedFetchUnsupportedError extends Error {
	constructor(message: string) {
		super(`pinned commit fetch unsupported: ${message}`)
		this.name = 'PinnedFetchUnsupportedError'
	}
}

function pktLine(line: string) {
	const payload = textEncoder.encode(line)
	const length = (payload.byteLength + 4).toString(16).padStart(4, '0')
	const out = new Uint8Array(payload.byteLength + 4)
	out.set(textEncoder.encode(length), 0)
	out.set(payload, 4)
	return out
}

function concatBytes(parts: Array<Uint8Array>) {
	let size = 0
	for (const part of parts) size += part.byteLength
	const out = new Uint8Array(size)
	let offset = 0
	for (const part of parts) {
		out.set(part, offset)
		offset += part.byteLength
	}
	return out
}

/**
 * Protocol-v1 upload-pack request for exactly one commit at depth 1:
 * `want <sha>`, `deepen 1`, flush, `done`.
 */
export function buildPinnedCommitUploadPackRequest(input: {
	commit: string
	capabilities: Array<string>
}) {
	return concatBytes([
		pktLine(`want ${input.commit} ${input.capabilities.join(' ')}\n`),
		pktLine('deepen 1\n'),
		textEncoder.encode('0000'),
		pktLine('done\n'),
	])
}

/**
 * Incremental reader for a side-band upload-pack response. Pack bytes are kept
 * as received chunks and joined once at the end, so the response is never
 * collected and then copied again before indexing.
 */
export function createPinnedPackReader() {
	let pending: Uint8Array = new Uint8Array(0)
	let inPack = false
	let packEnded = false
	const shallows: Array<string> = []
	let packChunks: Array<Uint8Array> = []

	function readPackets() {
		let offset = 0
		while (pending.byteLength - offset >= 4) {
			const lengthHex = textDecoder.decode(pending.subarray(offset, offset + 4))
			if (!/^[0-9a-f]{4}$/i.test(lengthHex)) {
				throw new PinnedFetchUnsupportedError('malformed pkt-line')
			}
			const length = Number.parseInt(lengthHex, 16)
			if (packEnded) {
				throw new PinnedFetchUnsupportedError('data after pack flush')
			}
			if (length < 4) {
				if (inPack) packEnded = true
				offset += 4
				continue
			}
			if (pending.byteLength - offset < length) break
			const payload = pending.subarray(offset + 4, offset + length)
			offset += length
			if (inPack) {
				const band = payload[0]
				if (band === 1) packChunks.push(payload.slice(1))
				else if (band === 3) {
					throw new PinnedFetchUnsupportedError(
						textDecoder.decode(payload.subarray(1)).trim(),
					)
				} else if (band !== 2) {
					throw new PinnedFetchUnsupportedError('unexpected side-band packet')
				}
				continue
			}
			const line = textDecoder.decode(payload).trimEnd()
			if (line.startsWith('shallow ')) {
				shallows.push(line.slice('shallow '.length))
			} else if (line.startsWith('unshallow ')) {
				// A fresh repository has nothing to unshallow.
			} else if (line === 'NAK' || line.startsWith('ACK ')) {
				inPack = true
			} else if (line.startsWith('ERR ')) {
				throw new PinnedFetchUnsupportedError(line.slice('ERR '.length))
			} else {
				throw new PinnedFetchUnsupportedError('unexpected upload-pack line')
			}
		}
		pending = pending.slice(offset)
	}

	return {
		push(chunk: Uint8Array) {
			pending = pending.byteLength === 0 ? chunk : concatBytes([pending, chunk])
			readPackets()
		},
		/** Joins the pack once and drops the received chunks. */
		finish() {
			if (pending.byteLength > 0) {
				throw new PinnedFetchUnsupportedError('truncated pkt-line')
			}
			const pack = concatBytes(packChunks)
			packChunks = []
			if (
				pack.byteLength < 32 ||
				textDecoder.decode(pack.subarray(0, 4)) !== 'PACK'
			) {
				throw new PinnedFetchUnsupportedError('response carried no pack')
			}
			if (
				new DataView(pack.buffer, pack.byteOffset + 4, 4).getUint32(0) !== 2
			) {
				throw new PinnedFetchUnsupportedError('unsupported pack version')
			}
			if (!packEnded) {
				throw new PinnedFetchUnsupportedError('response ended before flush')
			}
			return { pack, shallows }
		},
	}
}

/** Pack files are named after their trailing SHA-1 checksum. */
export function packChecksumHex(pack: Uint8Array) {
	let hex = ''
	for (const byte of pack.subarray(pack.byteLength - 20)) {
		hex += byte.toString(16).padStart(2, '0')
	}
	return hex
}
