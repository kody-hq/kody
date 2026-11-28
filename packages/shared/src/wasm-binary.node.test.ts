import { expect, test } from 'vitest'
import {
	hasWasmBinaryHeader,
	readWasmBinaryInfo,
	WasmBinaryError,
} from './wasm-binary.ts'

const header = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]

function name(value: string) {
	const bytes = [...new TextEncoder().encode(value)]
	return [bytes.length, ...bytes]
}

function section(id: number, body: Array<number>) {
	return [id, body.length, ...body]
}

/** `(func (import "env" "log") (param i32))`, an `add` export, and memory. */
function moduleBytes(memoryFlags: number) {
	return new Uint8Array([
		...header,
		...section(
			1,
			[0x02, 0x60, 0x01, 0x7f, 0x00, 0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f],
		),
		...section(2, [0x01, ...name('env'), ...name('log'), 0x00, 0x00]),
		...section(3, [0x01, 0x01]),
		...section(5, [
			0x01,
			memoryFlags,
			0x01,
			...(memoryFlags & 0x01 ? [0x01] : []),
		]),
		...section(7, [
			0x02,
			...name('add'),
			0x00,
			0x01,
			...name('memory'),
			0x02,
			0x00,
		]),
		...section(10, [0x01, 0x07, 0x00, 0x20, 0x00, 0x20, 0x01, 0x6a, 0x0b]),
	])
}

test('reads imports and exports from a module the engine accepts', async () => {
	const bytes = moduleBytes(0x00)
	await WebAssembly.compile(bytes)
	expect(readWasmBinaryInfo(bytes)).toEqual({
		imports: [{ module: 'env', name: 'log', kind: 'function' }],
		exports: [
			{ name: 'add', kind: 'function' },
			{ name: 'memory', kind: 'memory' },
		],
		sharedMemory: false,
	})
})

test('flags shared memory, which Workers cannot run', () => {
	expect(readWasmBinaryInfo(moduleBytes(0x03)).sharedMemory).toBe(true)
})

test('rejects bytes without the WebAssembly header', () => {
	const bytes = new TextEncoder().encode('export default 1')
	expect(hasWasmBinaryHeader(bytes)).toBe(false)
	expect(() => readWasmBinaryInfo(bytes)).toThrow(WasmBinaryError)
})

test('rejects a section that runs past the end', () => {
	const bytes = new Uint8Array([...header, 0x07, 0x20, 0x01])
	expect(() => readWasmBinaryInfo(bytes)).toThrow(/past the end/)
})
