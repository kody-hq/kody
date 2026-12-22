import { expect, test } from 'vitest'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { parseChunk } from './media-chunks.ts'

function input() {
	return {
		upload_id: crypto.randomUUID(),
		media_type: 'video/webm',
		name: 'Meeting 01.webm',
		offset: 0,
		content: 'AP8=',
		final: true,
	}
}

test('accepts arbitrary binary data through the exact transfer and file limits', () => {
	const room = crypto.randomUUID()
	const bytes = Buffer.alloc(192 * 1024, 255)
	bytes[0] = 0
	const chunk = {
		...input(),
		offset: 1024 ** 3 - bytes.length,
		content: bytes.toString('base64'),
	}
	expect(Buffer.from(parseChunk(room, chunk).bytes).equals(bytes)).toBe(true)
	expect(() =>
		parseChunk(room, { ...chunk, offset: chunk.offset + 1 }),
	).toThrow(McpCallerError)
	expect(() =>
		parseChunk(room, {
			...chunk,
			offset: 0,
			content: Buffer.alloc(bytes.length + 1).toString('base64'),
		}),
	).toThrow(McpCallerError)
	expect(parseChunk(room, { ...chunk, content: '' }).bytes).toHaveLength(0)
})

test('rejects malformed or ambiguous chunks and unsafe metadata as caller errors', () => {
	const room = crypto.randomUUID()
	const valid = input()
	expect(parseChunk(room, valid).bytes).toEqual(new Uint8Array([0, 255]))
	for (const invalid of [
		{ content: '!!!!' },
		{ content: 'AP8' },
		{ content: 'AP9=' },
		{ content: 'AP8=\n' },
		{ content: '', final: false },
		{ name: '..' },
		{ name: '../nested' },
		{ name: 'x\\nested' },
		{ name: 'bad\u0000name' },
		{ media_type: 'text/plain\nX-Header: value' },
		{ upload_id: '../other-room' },
		{ room_id: crypto.randomUUID() },
		{ offset: 0.5 },
		{ offset: -1 },
	]) {
		expect(() => parseChunk(room, { ...valid, ...invalid })).toThrow(
			McpCallerError,
		)
	}
})
