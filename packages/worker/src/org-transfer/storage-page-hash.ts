import { sha256 } from '@noble/hashes/sha2'
import { toHex } from '@kody-internal/shared/hex.ts'

const encoder = new TextEncoder()

export function hashOrgTransferStoragePage(value: unknown) {
	const hash = sha256.create()
	frameStorageValue(value, (header, bytes) => {
		hash.update(header)
		hash.update(bytes)
	})
	return toHex(hash.digest())
}

export function measureOrgTransferStorageValue(value: unknown) {
	let size = 0
	frameStorageValue(value, (header, bytes) => {
		size += header.byteLength + bytes.byteLength
	})
	return size
}

function frameStorageValue(
	value: unknown,
	consume: (header: Uint8Array, bytes: Uint8Array) => void,
) {
	const seen = new Map<object, number>()
	const frame = (tag: string, bytes: Uint8Array) =>
		consume(encoder.encode(`${tag}:${bytes.byteLength}:`), bytes)
	const write = (tag: string, content = '') =>
		frame(tag, encoder.encode(content))
	const visit = (entry: unknown): void => {
		if (entry === null) return write('null')
		switch (typeof entry) {
			case 'undefined':
			case 'boolean':
			case 'string':
			case 'bigint':
				return write(typeof entry, String(entry))
			case 'number':
				return write('number', Object.is(entry, -0) ? '-0' : String(entry))
			case 'object':
				break
			default:
				throw new Error('Unsupported storage value for transfer verification.')
		}
		const previous = seen.get(entry)
		if (previous !== undefined) return write('ref', String(previous))
		seen.set(entry, seen.size)
		if (entry instanceof ArrayBuffer)
			return frame('buffer', new Uint8Array(entry))
		if (ArrayBuffer.isView(entry)) {
			write('view', entry.constructor.name)
			visit(entry.byteOffset)
			visit(entry.byteLength)
			return visit(entry.buffer)
		}
		if (entry instanceof Date) return write('date', String(entry.getTime()))
		if (entry instanceof RegExp) return write('regexp', entry.toString())
		if (entry instanceof Error) {
			write('error', entry.name)
			visit(entry.message)
			visit(entry.cause)
			return
		}
		if (entry instanceof Map) {
			write('map', String(entry.size))
			for (const [key, item] of entry) {
				visit(key)
				visit(item)
			}
			return
		}
		if (entry instanceof Set) {
			write('set', String(entry.size))
			for (const item of entry) visit(item)
			return
		}
		if (Array.isArray(entry)) write('array', String(entry.length))
		else if (Object.getPrototypeOf(entry) === Object.prototype) write('object')
		else throw new Error('Unsupported storage value for transfer verification.')
		const keys = Object.keys(entry)
		write('keys', String(keys.length))
		for (const key of keys) {
			write('key', key)
			visit((entry as Record<string, unknown>)[key])
		}
	}
	visit(value)
}
