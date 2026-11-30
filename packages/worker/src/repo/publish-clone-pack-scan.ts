import type { Inflate as PakoInflate } from 'pako'

type Inflate = typeof PakoInflate
/** pako's Inflate stream state, which @types/pako leaves out. */
type InflateState = { ended: boolean; strm: { avail_in: number } }

export type TrackedFileSize = { path: string; bytes: number }

export const publishCloneLimitPhrase = 'over the publish clone limit'

export function isExternalPublishCloneTooLargeMessage(message: string) {
	return message.includes(publishCloneLimitPhrase)
}

type TreeEntry = { mode: string; name: string; oid: string }

const packObjectTypes: Record<number, string> = {
	1: 'commit',
	2: 'tree',
	3: 'blob',
	4: 'tag',
}
const ofsDeltaType = 6
const refDeltaType = 7
const textDecoder = new TextDecoder()

/** Streaming SHA-1 for git object ids; one object is hashed at a time. */
class Sha1 {
	#h = new Uint32Array([
		0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0,
	])
	#block = new Uint8Array(64)
	#blockLength = 0
	#totalBytes = 0
	#w = new Uint32Array(80)

	update(input: Uint8Array | string) {
		const bytes =
			typeof input === 'string' ? new TextEncoder().encode(input) : input
		this.#totalBytes += bytes.byteLength
		let offset = 0
		if (this.#blockLength > 0) {
			const take = Math.min(64 - this.#blockLength, bytes.byteLength)
			this.#block.set(bytes.subarray(0, take), this.#blockLength)
			this.#blockLength += take
			offset = take
			if (this.#blockLength < 64) return
			this.#compress(this.#block, 0)
			this.#blockLength = 0
		}
		for (; offset + 64 <= bytes.byteLength; offset += 64) {
			this.#compress(bytes, offset)
		}
		this.#block.set(bytes.subarray(offset), 0)
		this.#blockLength = bytes.byteLength - offset
	}

	digestHex() {
		const bitLength = this.#totalBytes * 8
		const padding = new Uint8Array(
			this.#blockLength < 56 ? 64 - this.#blockLength : 128 - this.#blockLength,
		)
		padding[0] = 0x80
		const view = new DataView(padding.buffer)
		view.setUint32(padding.byteLength - 8, Math.floor(bitLength / 2 ** 32))
		view.setUint32(padding.byteLength - 4, bitLength >>> 0)
		this.update(padding)
		let hex = ''
		for (const word of this.#h) hex += word.toString(16).padStart(8, '0')
		return hex
	}

	#compress(bytes: Uint8Array, offset: number) {
		const w = this.#w
		for (let i = 0; i < 16; i++) {
			const j = offset + i * 4
			w[i] =
				(bytes[j]! << 24) |
				(bytes[j + 1]! << 16) |
				(bytes[j + 2]! << 8) |
				bytes[j + 3]!
		}
		for (let i = 16; i < 80; i++) {
			const x = w[i - 3]! ^ w[i - 8]! ^ w[i - 14]! ^ w[i - 16]!
			w[i] = (x << 1) | (x >>> 31)
		}
		let [a, b, c, d, e] = this.#h as unknown as [
			number,
			number,
			number,
			number,
			number,
		]
		for (let i = 0; i < 80; i++) {
			const f =
				i < 20
					? ((b & c) | (~b & d)) + 0x5a827999
					: i < 40
						? (b ^ c ^ d) + 0x6ed9eba1
						: i < 60
							? ((b & c) | (b & d) | (c & d)) + 0x8f1bbcdc
							: (b ^ c ^ d) + 0xca62c1d6
			const t = (((a << 5) | (a >>> 27)) + f + e + w[i]!) | 0
			e = d
			d = c
			c = (b << 30) | (b >>> 2)
			b = a
			a = t
		}
		const h = this.#h
		h[0] = h[0]! + a
		h[1] = h[1]! + b
		h[2] = h[2]! + c
		h[3] = h[3]! + d
		h[4] = h[4]! + e
	}
}

function concatBytes(a: Uint8Array, b: Uint8Array) {
	if (a.byteLength === 0) return b
	const out = new Uint8Array(a.byteLength + b.byteLength)
	out.set(a, 0)
	out.set(b, a.byteLength)
	return out
}

function toHex(bytes: Uint8Array) {
	let hex = ''
	for (const byte of bytes) hex += byte.toString(16).padStart(2, '0')
	return hex
}

function parseTree(content: Uint8Array) {
	const entries: Array<TreeEntry> = []
	let index = 0
	while (index < content.byteLength) {
		const space = content.indexOf(0x20, index)
		const nul = content.indexOf(0x00, space)
		if (space === -1 || nul === -1) break
		entries.push({
			mode: textDecoder.decode(content.subarray(index, space)),
			name: textDecoder.decode(content.subarray(space + 1, nul)),
			oid: toHex(content.subarray(nul + 1, nul + 21)),
		})
		index = nul + 21
	}
	return entries
}

/**
 * Reads a git-upload-pack response as it streams in and records the size of
 * every blob and the paths that reach it, holding only one object's inflate
 * state at a time. Publish uses it to name the largest tracked files when a
 * clone is too big to materialize.
 */
export function createUploadPackScanner(input: { Inflate: Inflate }) {
	let responseBytes = 0
	let pktPending: Uint8Array = new Uint8Array(0)
	let packPending: Uint8Array = new Uint8Array(0)
	let headerRead = false
	let remainingObjects = 0
	let failed = false
	let current: {
		type: string | null
		size: number
		inflator: InstanceType<Inflate>
		hash: Sha1 | null
		chunks: Array<Uint8Array> | null
	} | null = null
	const trees = new Map<string, Array<TreeEntry>>()
	const blobSizes = new Map<string, number>()
	let rootTree: string | null = null

	function finishObject() {
		const object = current
		current = null
		remainingObjects--
		if (!object?.hash || !object.type) return
		const oid = object.hash.digestHex()
		if (object.type === 'blob') {
			blobSizes.set(oid, object.size)
			return
		}
		const content = concatChunks(object.chunks ?? [])
		if (object.type === 'tree') {
			trees.set(oid, parseTree(content))
		} else if (object.type === 'commit' && rootTree === null) {
			const match = /^tree ([0-9a-f]{40})/.exec(textDecoder.decode(content))
			rootTree = match?.[1] ?? null
		}
	}

	function concatChunks(chunks: Array<Uint8Array>) {
		let size = 0
		for (const chunk of chunks) size += chunk.byteLength
		const out = new Uint8Array(size)
		let offset = 0
		for (const chunk of chunks) {
			out.set(chunk, offset)
			offset += chunk.byteLength
		}
		return out
	}

	function startObject(bytes: Uint8Array) {
		let index = 0
		let byte = bytes[index++]!
		const type = (byte >> 4) & 0b111
		let size = byte & 0b1111
		let shift = 4
		while (byte & 0x80) {
			if (index >= bytes.byteLength) return null
			byte = bytes[index++]!
			size += (byte & 0x7f) * 2 ** shift
			shift += 7
		}
		if (type === ofsDeltaType) {
			do {
				if (index >= bytes.byteLength) return null
				byte = bytes[index++]!
			} while (byte & 0x80)
		} else if (type === refDeltaType) {
			index += 20
			if (index > bytes.byteLength) return null
		}
		const objectType = packObjectTypes[type] ?? null
		const hash = objectType ? new Sha1() : null
		hash?.update(`${objectType} ${size}\0`)
		const chunks: Array<Uint8Array> | null =
			objectType === 'tree' || objectType === 'commit' ? [] : null
		const inflator = new input.Inflate()
		inflator.onData = (chunk) => {
			const data = chunk as Uint8Array
			hash?.update(data)
			chunks?.push(data.slice())
		}
		inflator.onEnd = function (this: InstanceType<Inflate>, status: number) {
			this.err = status
		}
		current = { type: objectType, size, inflator, hash, chunks }
		return index
	}

	function feedPack(bytes: Uint8Array) {
		let data = bytes
		while (data.byteLength > 0 && !failed) {
			if (current) {
				const { inflator } = current
				const state = inflator as unknown as InflateState
				inflator.push(data, false)
				if (inflator.err) {
					failed = true
					return
				}
				if (!state.ended) return
				data = data.subarray(data.byteLength - state.strm.avail_in)
				finishObject()
				continue
			}
			packPending = concatBytes(packPending, data)
			data = new Uint8Array(0)
			if (!headerRead) {
				if (packPending.byteLength < 12) return
				if (textDecoder.decode(packPending.subarray(0, 4)) !== 'PACK') {
					failed = true
					return
				}
				remainingObjects = new DataView(
					packPending.buffer,
					packPending.byteOffset + 8,
					4,
				).getUint32(0)
				headerRead = true
				packPending = packPending.subarray(12)
			}
			if (remainingObjects <= 0 || packPending.byteLength === 0) return
			const consumed = startObject(packPending)
			if (consumed === null) return
			data = packPending.subarray(consumed)
			packPending = new Uint8Array(0)
		}
	}

	function feedPktLines() {
		let offset = 0
		while (pktPending.byteLength - offset >= 4) {
			const length = Number.parseInt(
				textDecoder.decode(pktPending.subarray(offset, offset + 4)),
				16,
			)
			if (!Number.isFinite(length)) {
				failed = true
				return
			}
			if (length < 4) {
				offset += 4
				continue
			}
			if (pktPending.byteLength - offset < length) break
			const payload = pktPending.subarray(offset + 4, offset + length)
			if (payload[0] === 1) feedPack(payload.subarray(1))
			offset += length
		}
		pktPending = pktPending.slice(offset)
	}

	return {
		/** Feeds one chunk of the raw upload-pack response body. */
		push(chunk: Uint8Array) {
			responseBytes += chunk.byteLength
			if (failed) return
			pktPending = concatBytes(pktPending, chunk)
			feedPktLines()
		},
		get responseBytes() {
			return responseBytes
		},
		/** Tracked files under the first commit's tree, largest first. */
		largestFiles(limit: number): Array<TrackedFileSize> {
			if (rootTree === null) return []
			const files: Array<TrackedFileSize> = []
			const walk = (treeOid: string, prefix: string) => {
				for (const entry of trees.get(treeOid) ?? []) {
					const path = `${prefix}${entry.name}`
					if (entry.mode === '40000') {
						walk(entry.oid, `${path}/`)
						continue
					}
					const bytes = blobSizes.get(entry.oid)
					if (bytes !== undefined) files.push({ path, bytes })
				}
			}
			walk(rootTree, '')
			return files.sort((a, b) => b.bytes - a.bytes).slice(0, limit)
		},
	}
}
