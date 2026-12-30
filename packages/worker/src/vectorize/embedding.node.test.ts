import * as fnv1a from '@kody-internal/shared/fnv1a.ts'
import { expect, test, vi } from 'vitest'
import {
	CAPABILITY_EMBEDDING_BATCH_SIZE,
	CAPABILITY_EMBEDDING_DIMENSIONS,
	CAPABILITY_EMBEDDING_MAX_INPUT_CHARS,
	CAPABILITY_EMBEDDING_MODEL,
	createTextEmbeddingCache,
	deterministicEmbedding,
	embedTextsForVectorize,
} from './embedding.ts'

vi.mock('@kody-internal/shared/fnv1a.ts', { spy: true })

function embeddingRow(seed: number) {
	return Array.from(
		{ length: CAPABILITY_EMBEDDING_DIMENSIONS },
		(_, index) => seed + index / 1_000,
	)
}

function aiEnv(
	run: (...args: Array<unknown>) => Promise<unknown>,
	extra: Partial<Env> & { AI_GATEWAY_ID?: string } = {},
) {
	return {
		SENTRY_ENVIRONMENT: 'production',
		AI: { run } as unknown as Ai,
		...extra,
	} as Env
}

test('embedding wrapper returns empty input without calling Workers AI', async () => {
	let called = false
	const env = aiEnv(async () => {
		called = true
		return { data: [embeddingRow(1)] }
	})

	await expect(embedTextsForVectorize(env, [])).resolves.toEqual([])
	expect(called).toBe(false)
})

test('embedding wrapper batches texts through AI Gateway and falls back to direct Workers AI when the gateway fails', async () => {
	const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {})
	const rows = [embeddingRow(1), embeddingRow(2)]
	const request = { text: ['alpha', 'beta'], pooling: 'cls' }
	for (const [gatewayId, gatewayFails, expectedCalls] of [
		[
			' gateway-123 ',
			false,
			[
				[
					CAPABILITY_EMBEDDING_MODEL,
					request,
					{
						gateway: { id: 'gateway-123', collectLog: false, skipCache: true },
					},
				],
			],
		],
		[
			'stale-gateway',
			true,
			[
				[
					CAPABILITY_EMBEDDING_MODEL,
					request,
					{
						gateway: {
							id: 'stale-gateway',
							collectLog: false,
							skipCache: true,
						},
					},
				],
				[CAPABILITY_EMBEDDING_MODEL, request, undefined],
			],
		],
	] as const) {
		const calls: Array<Array<unknown>> = []
		const env = aiEnv(
			async (...args) => {
				calls.push(args)
				if (gatewayFails && args[2]) throw new Error('gateway not found')
				return { data: rows, shape: [2, CAPABILITY_EMBEDDING_DIMENSIONS] }
			},
			{ AI_GATEWAY_ID: gatewayId },
		)
		await expect(
			embedTextsForVectorize(env, ['alpha', 'beta']),
		).resolves.toEqual(rows)
		expect(calls).toEqual(expectedCalls)
	}
	expect(consoleWarn).toHaveBeenCalledExactlyOnceWith(
		expect.stringContaining('retrying direct Workers AI'),
	)
	consoleWarn.mockRestore()
})

test('embedding wrapper chunks large batches and truncates long inputs', async () => {
	const calls: Array<Array<unknown>> = []
	const inputCount = CAPABILITY_EMBEDDING_BATCH_SIZE + 1
	const env = aiEnv(async (...args) => {
		calls.push(args)
		const payload = args[1] as { text: Array<string> }
		return {
			data: payload.text.map((_, index) =>
				embeddingRow(calls.length * 10 + index),
			),
			shape: [payload.text.length, CAPABILITY_EMBEDDING_DIMENSIONS],
		}
	})

	await expect(
		embedTextsForVectorize(env, [
			'x'.repeat(CAPABILITY_EMBEDDING_MAX_INPUT_CHARS + 500),
			...Array.from({ length: inputCount - 1 }, (_, index) => `text-${index}`),
		]),
	).resolves.toHaveLength(inputCount)

	expect(calls).toHaveLength(2)
	expect(
		calls.map((args) => (args[1] as { text: Array<string> }).text.length),
	).toEqual([CAPABILITY_EMBEDDING_BATCH_SIZE, 1])
	expect(
		(calls[0]![1] as { text: Array<string> }).text.every(
			(text) => text.length <= CAPABILITY_EMBEDDING_MAX_INPUT_CHARS,
		),
	).toBe(true)
})

test('embedding wrapper falls back deterministically outside production when AI is unavailable', async () => {
	const vars: { SENTRY_ENVIRONMENT: string } = {
		SENTRY_ENVIRONMENT: 'preview',
	}
	const env = vars as Env

	await expect(embedTextsForVectorize(env, ['alpha', 'beta'])).resolves.toEqual(
		[deterministicEmbedding('alpha'), deterministicEmbedding('beta')],
	)
})

test('embedding wrapper reports direct Workers AI failures and mismatched rows or dimensions', async () => {
	const short = CAPABILITY_EMBEDDING_DIMENSIONS - 1
	for (const [run, texts, error] of [
		[
			async () => {
				throw new Error('workers ai unavailable')
			},
			['alpha'],
			/ai-unavailable/,
		],
		[
			async () => ({
				data: [embeddingRow(1)],
				shape: [1, CAPABILITY_EMBEDDING_DIMENSIONS],
			}),
			['alpha', 'beta'],
			/row count mismatch/,
		],
		[
			async () => ({
				data: [Array.from({ length: short }, () => 0)],
				shape: [1, short],
			}),
			['alpha'],
			/shape mismatch/,
		],
	] as const) {
		await expect(
			embedTextsForVectorize(aiEnv(run), [...texts]),
		).rejects.toThrow(error)
	}
})

test('embedding diagnostics keep upstream messages and malformed response data out of warnings and errors', async () => {
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
	const text = 'private-sample-text'
	const fail = async (...args: Array<unknown>) => {
		throw new Error(
			args[2]
				? 'Gateway authentication is required for ' + text
				: 'Cannot embed ' + text,
		)
	}
	await expect(
		embedTextsForVectorize(aiEnv(fail, { AI_GATEWAY_ID: 'search' }), [text]),
	).rejects.toThrow(
		/^Workers AI embedding request failed after AI Gateway fallback\. Gateway error: ai-authentication-failed\. Direct error: ai-request-failed$/,
	)
	expect(warn).toHaveBeenCalledExactlyOnceWith(
		expect.stringContaining('ai-authentication-failed'),
	)
	expect(JSON.stringify(warn.mock.calls)).not.toContain(text)
	warn.mockRestore()
	await expect(embedTextsForVectorize(aiEnv(fail), [text])).rejects.toThrow(
		/^Workers AI embedding request failed: ai-request-failed$/,
	)
	const malformed = aiEnv(async () => ({
		data: [embeddingRow(1)],
		shape: [1, text],
	}))
	await expect(embedTextsForVectorize(malformed, [text])).rejects.toThrow(
		/^Workers AI embedding response shape mismatch: expected \[1, 384\]\.$/,
	)
})

test('a malformed direct embedding preserves the gateway category and only local parser details', async () => {
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
	const text = 'private-fallback-text'
	const env = aiEnv(
		async (...args) => {
			if (args[2]) throw new Error('429: temporarily busy for ' + text)
			return { data: [embeddingRow(1)], shape: [1, text] }
		},
		{ AI_GATEWAY_ID: 'search' },
	)
	await expect(embedTextsForVectorize(env, [text])).rejects.toThrow(
		/^Workers AI embedding request failed after AI Gateway fallback\. Gateway error: ai-rate-limited\. Direct error: Workers AI embedding response shape mismatch: expected \[1, 384\]\.$/,
	)
	expect(warn).toHaveBeenCalledExactlyOnceWith(
		expect.stringContaining('ai-rate-limited'),
	)
	expect(JSON.stringify(warn.mock.calls)).not.toContain(text)
	warn.mockRestore()
})

test('a malformed gateway embedding keeps safe row counts when the direct retry fails', async () => {
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
	const text = 'private-gateway-text'
	const env = aiEnv(
		async (...args) => {
			if (args[2]) return { data: [[text], [text]] }
			throw new Error('503 unavailable for ' + text)
		},
		{ AI_GATEWAY_ID: 'search' },
	)
	try {
		await expect(embedTextsForVectorize(env, [text])).rejects.toThrow(
			/^Workers AI embedding request failed after AI Gateway fallback\. Gateway error: Workers AI embedding response row count mismatch: expected 1, received 2\. Direct error: ai-unavailable$/,
		)
		expect(warn).toHaveBeenCalledExactlyOnceWith(
			expect.stringContaining('row count mismatch: expected 1, received 2.'),
		)
		expect(JSON.stringify(warn.mock.calls)).not.toContain(text)
	} finally {
		warn.mockRestore()
	}
})

test('createTextEmbeddingCache embeds each distinct text once and shares the pending promise', async () => {
	const texts: Array<Array<string>> = []
	const env = aiEnv(async (...args) => {
		const input = args[1] as { text?: Array<string> }
		texts.push([...(input.text ?? [])])
		return {
			data: (input.text ?? []).map((text) => deterministicEmbedding(text)),
			shape: [input.text?.length ?? 0, CAPABILITY_EMBEDDING_DIMENSIONS],
		}
	})
	const cache = createTextEmbeddingCache(env)

	const [first, again, other] = await Promise.all([
		cache.embedText('summarize inbox threads'),
		cache.embedText('summarize inbox threads'),
		cache.embedText('draft an email'),
	])

	expect(texts).toEqual([['summarize inbox threads'], ['draft an email']])
	expect(first).toEqual(again)
	expect(first).not.toEqual(other)
})

/** The original formula: hash the whole text again for every dimension. */
function rehashedEmbedding(text: string, dimensions: number) {
	const normalized = text.toLowerCase().trim()
	const values = Array.from({ length: dimensions }, (_, index) => {
		let hash = 2_166_136_261
		for (const unit of `${normalized}:${index}`.split('')) {
			hash = Math.imul(hash ^ unit.charCodeAt(0), 16_777_619)
		}
		return (hash >>> 0) / 2 ** 32 - 0.5
	})
	const norm = Math.sqrt(values.reduce((sum, value) => sum + value * value, 0))
	return values.map((value) => value / (norm || 1))
}

test.each([
	['empty', ''],
	['only whitespace', ' \n\t\u00a0 '],
	['mixed case with outer whitespace', '  List Open Issues\n'],
	['text that ends like a dimension suffix', 'server:12:3'],
	['accents', 'Déjà Vu ÅNGSTRÖM'],
	['lowercasing that changes length', 'İSTANBUL ΟΔΟΣ'],
	['surrogate pairs', '東京 😀 👩‍💻'],
	['lone surrogates', '\ud83d middle \ude00'],
	['null and highest code units', '\u0000 a \uffff'],
	['long text', 'Create an issue in the tracker. 😀\n'.repeat(300)],
])('deterministic embedding keeps its exact values: %s', (_name, text) => {
	expect(deterministicEmbedding(text)).toEqual(
		rehashedEmbedding(text, CAPABILITY_EMBEDDING_DIMENSIONS),
	)
	for (const dimensions of [0, 1, 11]) {
		expect(deterministicEmbedding(text, dimensions)).toEqual(
			rehashedEmbedding(text, dimensions),
		)
	}
})

test('deterministic embedding hashes the text once, not once per dimension', () => {
	const hash = vi.mocked(fnv1a.fnv1a32)
	hash.mockClear()
	const text = 'x'.repeat(10_000)

	deterministicEmbedding(text)

	const hashedLength = hash.mock.calls.reduce(
		(total, [input]) => total + input.length,
		0,
	)
	expect(hashedLength).toBeGreaterThanOrEqual(text.length)
	expect(hashedLength).toBeLessThan(text.length * 2)
})
