import { expect, test } from 'vitest'
import { readRetainedBundleMetadata } from './retained-bundle-metadata.ts'

function read(text: string, chunkSize = text.length) {
	const bytes = new TextEncoder().encode(text)
	let offset = 0
	const kv = {
		get: async () =>
			new ReadableStream({
				pull(controller) {
					if (offset >= bytes.length) controller.close()
					else {
						controller.enqueue(bytes.subarray(offset, offset + chunkSize))
						offset += chunkSize
					}
				},
			}),
	} as unknown as KVNamespace
	return readRetainedBundleMetadata(
		kv,
		'retained',
		new AbortController().signal,
	)
}

test('projects metadata regardless of field order and stream boundaries', async () => {
	expect(
		await read(
			String.raw`{"modules":{"nested":[null,2.4e-3,{"body":"é\u1234\\\""}]},"\u0073ourceId":"src","dependencies":[{"sourceId":"dep","publishedCommit":"old"}],"version":1}`,
			1,
		),
	).toEqual({
		modules: {},
		sourceId: 'src',
		dependencies: [{ sourceId: 'dep', publishedCommit: 'old' }],
		version: 1,
	})
})

test.each([
	'{"modules":{"nested":[1,]},"dependencies":[]}',
	'{"modules":{"nested":"\\q"},"dependencies":[]}',
	'{"dependencies":[],"dependencies":[{}]}',
	'{"dependencies":[],"modules":{}} null',
])('refuses malformed or ambiguous bundle data: %s', async (payload) => {
	await expect(read(payload, 3)).rejects.toThrow('Invalid retained bundle JSON')
})

test.each([
	{ sourceId: 'x'.repeat(4 * 1024) },
	{ dependencies: [{ publishedCommit: 'x'.repeat(128 * 1024) }] },
])('refuses oversized captured metadata', async (metadata) => {
	await expect(read(JSON.stringify(metadata), 4096)).rejects.toThrow(
		'metadata exceeds its read budget',
	)
})

test('validates deeply nested JSON modules without collecting their contents', async () => {
	const open = '{"nested":['.repeat(128)
	const close = ']}'.repeat(128)
	const payload = `{"modules":{"data.json":{"json":${open}null${close}}},"dependencies":[]}`
	expect(await read(payload, 7)).toEqual({ modules: {}, dependencies: [] })
	await expect(read(payload.replace('null]', 'null}'), 7)).rejects.toThrow(
		'Invalid retained bundle JSON',
	)
})

test('bounds the nesting stack of skipped module data', async () => {
	const depth = 17 * 1024
	const payload = `{"modules":{"data.json":{"json":${'['.repeat(depth)}null${']'.repeat(depth)}}},"dependencies":[]}`
	await expect(read(payload, 1024)).rejects.toThrow(
		'exceeds its nesting budget',
	)
})
