/**
 * Reads a WebAssembly binary's header, import and export sections without
 * compiling it. Workers block compiling user bytes at request time, and the
 * import list is the only way a module can reach anything, so publish checks
 * and review labels read it from the bytes.
 */

export type WasmExternalKind =
	| 'function'
	| 'table'
	| 'memory'
	| 'global'
	| 'tag'

export type WasmImportEntry = {
	module: string
	name: string
	kind: WasmExternalKind
}

export type WasmExportEntry = { name: string; kind: WasmExternalKind }

export type WasmBinaryInfo = {
	imports: Array<WasmImportEntry>
	exports: Array<WasmExportEntry>
	/** A shared (threads) memory, imported or declared. */
	sharedMemory: boolean
}

/** Review label for one import: `module.name (kind)`. */
export function formatWasmImport(entry: WasmImportEntry) {
	return `${entry.module}.${entry.name} (${entry.kind})`
}

/** Review label for one export: `name (kind)`. */
export function formatWasmExport(entry: WasmExportEntry) {
	return `${entry.name} (${entry.kind})`
}

export class WasmBinaryError extends Error {
	override name = 'WasmBinaryError'
}

const externalKinds: ReadonlyArray<WasmExternalKind> = [
	'function',
	'table',
	'memory',
	'global',
	'tag',
]

const importSectionId = 2
const memorySectionId = 5
const exportSectionId = 7

/** First bytes of every WebAssembly binary: `\0asm` then version 1. */
export function hasWasmBinaryHeader(bytes: Uint8Array) {
	return (
		bytes.length >= 8 &&
		bytes[0] === 0x00 &&
		bytes[1] === 0x61 &&
		bytes[2] === 0x73 &&
		bytes[3] === 0x6d &&
		bytes[4] === 0x01 &&
		bytes[5] === 0x00 &&
		bytes[6] === 0x00 &&
		bytes[7] === 0x00
	)
}

export function readWasmBinaryInfo(bytes: Uint8Array): WasmBinaryInfo {
	if (!hasWasmBinaryHeader(bytes)) {
		throw new WasmBinaryError(
			'Not a WebAssembly binary: it must start with "\\0asm" and version 1.',
		)
	}
	const reader = new ByteReader(bytes, 8)
	const info: WasmBinaryInfo = { imports: [], exports: [], sharedMemory: false }
	while (!reader.done()) {
		const id = reader.byte()
		const size = reader.u32()
		const end = reader.offset + size
		if (end > bytes.length) {
			throw new WasmBinaryError(`WebAssembly section ${id} runs past the end.`)
		}
		const section = new ByteReader(bytes.subarray(0, end), reader.offset)
		if (id === importSectionId) readImports(section, info)
		else if (id === memorySectionId) {
			for (let count = section.u32(); count > 0; count--) {
				if (readLimits(section).shared) info.sharedMemory = true
			}
		} else if (id === exportSectionId) {
			for (let count = section.u32(); count > 0; count--) {
				const name = section.name()
				const kind = externalKind(section.byte())
				section.u32()
				info.exports.push({ name, kind })
			}
		}
		reader.offset = end
	}
	return info
}

function readImports(section: ByteReader, info: WasmBinaryInfo) {
	for (let count = section.u32(); count > 0; count--) {
		const module = section.name()
		const name = section.name()
		const kind = externalKind(section.byte())
		if (kind === 'function') section.u32()
		else if (kind === 'table') {
			readRefType(section)
			readLimits(section)
		} else if (kind === 'memory') {
			if (readLimits(section).shared) info.sharedMemory = true
		} else if (kind === 'global') {
			readRefType(section)
			section.byte()
		} else {
			section.byte()
			section.u32()
		}
		info.imports.push({ module, name, kind })
	}
}

function externalKind(code: number) {
	const kind = externalKinds[code]
	if (!kind) {
		throw new WasmBinaryError(`Unknown WebAssembly external kind ${code}.`)
	}
	return kind
}

/** Value or reference type; `(ref ht)` and `(ref null ht)` carry a heap type. */
function readRefType(reader: ByteReader) {
	const code = reader.byte()
	if (code === 0x63 || code === 0x64) reader.leb(64)
}

function readLimits(reader: ByteReader) {
	const flags = reader.byte()
	const bits = flags & 0x04 ? 64 : 32
	reader.leb(bits)
	if (flags & 0x01) reader.leb(bits)
	return { shared: (flags & 0x02) !== 0 }
}

class ByteReader {
	readonly bytes: Uint8Array
	offset: number

	constructor(bytes: Uint8Array, offset: number) {
		this.bytes = bytes
		this.offset = offset
	}

	done() {
		return this.offset >= this.bytes.length
	}

	byte() {
		const value = this.bytes[this.offset]
		if (value === undefined) {
			throw new WasmBinaryError('WebAssembly binary ends unexpectedly.')
		}
		this.offset++
		return value
	}

	/** Unsigned LEB128, at most `bits` wide; returns the low 32 bits. */
	leb(bits: number) {
		let result = 0
		let shift = 0
		for (let index = 0; index < Math.ceil(bits / 7); index++) {
			const value = this.byte()
			if (shift < 32) result |= (value & 0x7f) << shift
			if ((value & 0x80) === 0) return result >>> 0
			shift += 7
		}
		throw new WasmBinaryError('WebAssembly integer is too long.')
	}

	u32() {
		return this.leb(32)
	}

	name() {
		const length = this.u32()
		const end = this.offset + length
		if (end > this.bytes.length) {
			throw new WasmBinaryError('WebAssembly name runs past the end.')
		}
		const value = new TextDecoder('utf-8', { fatal: true }).decode(
			this.bytes.subarray(this.offset, end),
		)
		this.offset = end
		return value
	}
}
