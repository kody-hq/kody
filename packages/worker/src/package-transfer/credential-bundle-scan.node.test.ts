import { expect, test } from 'vitest'
import { kvChunkMaxBytes } from '#worker/chunked-kv.ts'
import { createCredentialBundleScanner } from './credential-bundle-scan.ts'

function readParts(parts: Iterable<Uint8Array>) {
	const iterator = parts[Symbol.iterator]()
	return new ReadableStream<Uint8Array>({
		pull(controller) {
			const next = iterator.next()
			if (next.done) controller.close()
			else controller.enqueue(next.value)
		},
	})
}

test('detects exact literals and scoped placeholders across byte boundaries', async () => {
	const names = new Set(['EXAMPLE_KEY', 'OTHER', 'ignored', 'invalid', '例'])
	const scan = createCredentialBundleScanner({
		placeholderNames: names,
		literalNames: [...names],
	})
	const longName = 'x'.repeat(80_000)
	const input = [
		`{{secret:EXAMPLE_KEY|ref=${longName}}}`,
		`{{secret-basic:username=${longName},password=OTHER|scope=user}}`,
		'{{secret:ignored|scope=package}}',
		'{{secret:ignored|scope=session}}',
		`{{secret:invalid|ref=${longName}.}}`,
		'{{secret:broken{{{secret:OTHER}}',
		"'例'ignored' 'EXAMPLE_KEY_SUFFIX'",
	].join(' ')
	const bytes = new TextEncoder().encode(input)
	const kv = {
		get: async () =>
			readParts(
				(function* () {
					for (let i = 0; i < bytes.length; i += 11)
						yield bytes.subarray(i, i + 11)
				})(),
			),
	} as unknown as KVNamespace
	expect(await scan(kv, 'bundle', new AbortController().signal)).toEqual({
		placeholders: new Set(['EXAMPLE_KEY', 'OTHER']),
		userScoped: new Set(['OTHER']),
		literals: new Set(['例']),
	})
})

test('streams a chunked bundle and finds a credential spanning two KV values', async () => {
	const name = 'EXAMPLE_KEY'
	const scan = createCredentialBundleScanner({
		placeholderNames: new Set([name]),
		literalNames: [name],
	})
	const filler = new Uint8Array(64 * 1024).fill(120)
	const encode = (text: string) => new TextEncoder().encode(text)
	const prefix = encode('{{sec')
	const suffix = encode('ret:EXAMPLE_KEY}}')
	const chunkReads: Array<string> = []
	const kv = {
		getWithMetadata: async () => ({
			value: new Blob(['pointer']).stream(),
			metadata: {
				publishedPayloadChunks: 1,
				hash: 'a'.repeat(64),
				byteLength: kvChunkMaxBytes + 6 * 1024 * 1024,
			},
		}),
		get: async (key: string, type: string) => {
			expect(type).toBe('stream')
			const first = key.endsWith(':0')
			chunkReads.push(first ? 'first' : 'second')
			return readParts(
				(function* () {
					if (!first) yield suffix
					let left = first
						? kvChunkMaxBytes - prefix.length
						: 6 * 1024 * 1024 - suffix.length
					while (left > 0) {
						const length = Math.min(left, filler.length)
						yield filler.subarray(0, length)
						left -= length
					}
					if (first) yield prefix
				})(),
			)
		},
	} as unknown as KVNamespace
	expect(await scan(kv, 'bundle', new AbortController().signal)).toEqual({
		placeholders: new Set([name]),
		userScoped: new Set(),
		literals: new Set(),
	})
	expect(chunkReads).toEqual(['first', 'second'])
})
