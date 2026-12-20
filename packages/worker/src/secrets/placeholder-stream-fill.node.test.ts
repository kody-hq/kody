import { expect, test } from 'vitest'
import { EncodedPlaceholderError } from './encoded-placeholder.ts'
import {
	createPlaceholderFillStream,
	EmptiedBodyError,
} from './placeholder-stream-fill.ts'

function encode(text: string) {
	return new TextEncoder().encode(text)
}

function decode(bytes: Uint8Array) {
	return new TextDecoder().decode(bytes)
}

async function readAll(stream: ReadableStream<Uint8Array>) {
	const reader = stream.getReader()
	const chunks: Array<Uint8Array> = []
	for (;;) {
		const { done, value } = await reader.read()
		if (done) break
		chunks.push(value)
	}
	let length = 0
	for (const chunk of chunks) length += chunk.byteLength
	const bytes = new Uint8Array(length)
	let offset = 0
	for (const chunk of chunks) {
		bytes.set(chunk, offset)
		offset += chunk.byteLength
	}
	return bytes
}

function chunkedStream(parts: ReadonlyArray<string>) {
	return new ReadableStream<Uint8Array>({
		start(controller) {
			for (const part of parts) controller.enqueue(encode(part))
			controller.close()
		},
	})
}

test('stream fill joins a placeholder split across chunks', async () => {
	const replacements = new Map([['{{secret:token}}', 's3cret']])
	const fill = createPlaceholderFillStream({
		source: chunkedStream(['hello {{sec', 'ret:token}} world']),
		format: 'text',
		replacements,
		resolve: async () => [],
	})
	const body = decode(await readAll(fill.stream))
	await fill.done
	expect(body).toBe('hello s3cret world')
	expect(fill.substitutedValues).toContain('s3cret')
})

test('JSON escape skips are counted once across chunk boundaries without changing bytes', async () => {
	const body =
		String.raw`{"body":"\u007b\u007bsecret:ignored ` +
		String.raw`\u007b\u007bsecret:quoted\u007d\u007d"}`
	for (const parts of [[body], [...body]]) {
		let skips = 0
		const fill = createPlaceholderFillStream({
			source: chunkedStream(parts),
			format: 'json',
			replacements: new Map(),
			resolve: async () => [],
			onEncodedPlaceholderSkipped: () => skips++,
		})
		expect(decode(await readAll(fill.stream))).toBe(body)
		await fill.done
		expect(skips).toBe(1)
	}
})

test('long escaped JSON placeholders count only after closing, without holding back body bytes', async () => {
	const name = 'x'.repeat(5000)
	const prefix = String.raw`{"body":"\u007b\u007bsecret:${name}`
	const parts = [prefix, String.raw`\u007d\u0`, '07d"}']
	let skips = 0
	const fill = createPlaceholderFillStream({
		source: chunkedStream(parts),
		format: 'json',
		replacements: new Map(),
		resolve: async () => [],
		onEncodedPlaceholderSkipped: () => skips++,
	})
	const reader = fill.stream.getReader()
	expect(decode((await reader.read()).value!)).toBe(prefix)
	expect(skips).toBe(0)
	let suffix = ''
	for (;;) {
		const { done, value } = await reader.read()
		if (done) break
		suffix += decode(value)
	}
	await fill.done
	expect(suffix).toBe(parts.slice(1).join(''))
	expect(skips).toBe(1)
})

test('stream fill holds a later literal opener after an earlier percent fragment', async () => {
	const replacements = new Map([['{{secret:token}}', 'ok']])
	const fill = createPlaceholderFillStream({
		source: chunkedStream(['price=100% {{sec', 'ret:token}}']),
		format: 'text',
		replacements,
		resolve: async () => [],
	})
	expect(decode(await readAll(fill.stream))).toBe('price=100% ok')
	await fill.done
})

test.each([
	['secret:' + 'x'.repeat(5000) + '!', 0],
	['secret:x|ref=' + 'a'.repeat(5000) + '.', 0],
	['secret/provider:' + 'ref/'.repeat(1100) + 'field', 0],
	['secret/provider:' + 'ref/'.repeat(1100) + 'actual-id', 1],
	['secret/vault:' + 'x'.repeat(5000) + '%3Cfield%3E', 0],
	['secret/vault:' + 'x'.repeat(5000), 1],
] as const)(
	'validates an oversized escaped JSON reference before counting it',
	async (reference, expected) => {
		const parts = [
			String.raw`{"body":"\u007b\u007b`,
			...reference.match(/.{1,256}/g)!,
			String.raw`\u007d\u007d"}`,
		]
		let skips = 0
		const fill = createPlaceholderFillStream({
			source: chunkedStream(parts),
			format: 'json',
			replacements: new Map(),
			resolve: async () => [],
			onEncodedPlaceholderSkipped: () => skips++,
		})
		expect(decode(await readAll(fill.stream))).toBe(parts.join(''))
		await fill.done
		expect(skips).toBe(expected)
	},
)

test('stream fill fills a multipart text part', async () => {
	const boundary = '----Bound'
	const replacements = new Map([['{{secret:token}}', 'filled-token']])
	const part = [
		`--${boundary}`,
		'Content-Disposition: form-data; name="payload"',
		'',
		'Bearer {{secret:token}}',
		`--${boundary}--`,
		'',
	].join('\r\n')
	const fill = createPlaceholderFillStream({
		source: chunkedStream([part.slice(0, 40), part.slice(40)]),
		format: 'multipart',
		replacements,
		resolve: async () => [],
	})
	expect(decode(await readAll(fill.stream))).toContain('Bearer filled-token')
	await fill.done
})

test('stream fill JSON-escapes values', async () => {
	const replacements = new Map([['{{secret:token}}', 'say "hi"']])
	const fill = createPlaceholderFillStream({
		source: chunkedStream(['{"a":"{{secret:token}}"}']),
		format: 'json',
		replacements,
		resolve: async () => [],
	})
	expect(decode(await readAll(fill.stream))).toBe('{"a":"say \\"hi\\""}')
	await fill.done
})

test.each([
	{ chunks: ['%7B%7Bsecret%3Atoken%7D%7D'] },
	{ chunks: ['%7B%7Bsec', 'ret%3Atoken%7D%7D'] },
])(
	'only form bodies can fill percent-encoded placeholders in $chunks',
	async ({ chunks }) => {
		const text = createPlaceholderFillStream({
			source: chunkedStream(chunks),
			format: 'text',
			replacements: new Map(),
			resolve: async () => [],
		})
		await expect(readAll(text.stream)).rejects.toBeInstanceOf(
			EncodedPlaceholderError,
		)
		const form = createPlaceholderFillStream({
			source: chunkedStream(
				chunks.map((chunk, index) => (index === 0 ? 'q=' + chunk : chunk)),
			),
			format: 'form',
			replacements: new Map([['{{secret:token}}', 'a b']]),
			allowPercentEncoded: true,
			resolve: async () => [],
		})
		expect(decode(await readAll(form.stream))).toBe('q=a+b')
		await form.done
	},
)

test('stream fill refuses base64 placeholders in form bodies', async () => {
	const opener = btoa('{{secret:')
	const fill = createPlaceholderFillStream({
		source: chunkedStream([`q=${opener}`]),
		format: 'form',
		replacements: new Map(),
		allowPercentEncoded: true,
		resolve: async () => [],
	})
	await expect(readAll(fill.stream)).rejects.toBeInstanceOf(
		EncodedPlaceholderError,
	)
})

test('stream fill UTF-8 encodes non-ASCII secrets', async () => {
	const replacements = new Map([['{{secret:token}}', 'café']])
	const fill = createPlaceholderFillStream({
		source: chunkedStream(['x={{secret:token}}']),
		format: 'text',
		replacements,
		resolve: async () => [],
	})
	const bytes = await readAll(fill.stream)
	await fill.done
	expect(decode(bytes)).toBe('x=café')
	expect([...bytes]).toEqual([...encode('x=café')])
})

test('stream fill settles done when the consumer cancels', async () => {
	const fill = createPlaceholderFillStream({
		source: chunkedStream(['{{secret:token}}', ' and more']),
		format: 'text',
		replacements: new Map([['{{secret:token}}', 'x']]),
		resolve: async () => [],
	})
	const reader = fill.stream.getReader()
	await reader.read()
	await reader.cancel()
	await expect(fill.done).resolves.toBeUndefined()
})

test.each([
	{
		chunks: ['Bearer {{secret:token}}'],
		value: '{{secret:apiKey}}',
		expected: 'Bearer {{secret:apiKey}}',
		format: 'text',
	},
	{
		chunks: ['{{secret:token}}', ' and {{secret:apiKey}}'],
		value: '{{secret:apiKey}}',
		expected: '{{secret:apiKey}} and api-key-value',
		format: 'text',
	},
	{
		chunks: ['{{secret:token}}', 'Key}} suffix'],
		value: 'prefix-{{secret:api',
		expected: 'prefix-{{secret:apiKey}} suffix',
		format: 'text',
	},
	{
		chunks: ['A={{secret:token}}', 't:apiKey}}'],
		value: '{{secre',
		expected: 'A={{secret:apiKey}}',
		format: 'text',
	},
	{
		chunks: ['{"a":"', '{{secret:token}}', '"}'],
		value: 'say "{{secret:apiKey}}"',
		expected: '{"a":"say \\"{{secret:apiKey}}\\""}',
		format: 'json',
	},
] as const)(
	'stream fill only expands source placeholders in $format chunks $chunks',
	async ({ chunks, value, expected, format }) => {
		const fill = createPlaceholderFillStream({
			source: chunkedStream(chunks),
			format,
			replacements: new Map([
				['{{secret:token}}', value],
				['{{secret:apiKey}}', 'api-key-value'],
			]),
			resolve: async () => [],
		})
		expect(decode(await readAll(fill.stream))).toBe(expected)
		await fill.done
	},
)

test('stream fill multipart keeps nested placeholders in part values literal', async () => {
	const boundary = '----bound'
	const replacements = new Map([
		['{{secret:token}}', 'prefix-{{secret:api'],
		['{{secret:apiKey}}', 'api-key-value'],
	])
	const part = [
		`--${boundary}`,
		'Content-Disposition: form-data; name="payload"',
		'',
		'Bearer {{secret:token}}',
		`--${boundary}--`,
		'',
	].join('\r\n')
	// Split so the filled value's unclosed opener would recombine with the
	// remainder of the part if carry re-scanned substituted bytes.
	const splitAt = part.indexOf('{{secret:token}}') + '{{secret:token}}'.length
	const fill = createPlaceholderFillStream({
		source: chunkedStream([
			part.slice(0, splitAt),
			'Key}}' + part.slice(splitAt),
		]),
		format: 'multipart',
		replacements,
		resolve: async () => [],
	})
	const body = decode(await readAll(fill.stream))
	expect(body).toContain('Bearer prefix-{{secret:apiKey}}')
	expect(body).not.toContain('api-key-value')
	await fill.done
})

test('stream fill forwards bodies around 512 KiB byte for byte', async () => {
	for (const size of [524_287, 524_288, 524_289, 1_048_576]) {
		const placeholder = '{{secret:token}}'
		const pad = 'x'.repeat(size - placeholder.length)
		const fill = createPlaceholderFillStream({
			source: new Blob([`${placeholder}${pad}`]).stream(),
			format: 'text',
			replacements: new Map([[placeholder, 's3cret']]),
			resolve: async () => [],
		})
		const body = await readAll(fill.stream)
		await fill.done
		expect(body.byteLength).toBe(size - placeholder.length + 's3cret'.length)
		expect(decode(body.subarray(0, 6))).toBe('s3cret')
	}
})

test('stream fill fails loudly instead of forwarding a non-empty body empty', async () => {
	const fill = createPlaceholderFillStream({
		source: chunkedStream(['{{secret:token}}']),
		format: 'text',
		replacements: new Map([['{{secret:token}}', '']]),
		resolve: async () => [],
	})
	await expect(readAll(fill.stream)).rejects.toBeInstanceOf(EmptiedBodyError)
	await expect(fill.done).rejects.toThrow(/would have forwarded it empty/)
})
