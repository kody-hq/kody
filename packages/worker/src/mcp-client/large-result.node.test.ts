import v8 from 'node:v8'
import { expect, test, vi } from 'vitest'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import {
	deduplicateMcpResult,
	isJsonMirrorOf,
	jsonPieces,
	mcpResultMaxStoredBytes,
	mcpResultRpcBudgetBytes,
	measureMcpResult,
	prepareMcpResult,
	utf8ByteLength,
	type McpResultStore,
} from './large-result.ts'
import { wrapDownstreamMcpToolResult } from '#mcp/downstream-mcp-result.ts'

const scope = { serverId: 'server-1', packageId: null }

function prepare(result: CallToolResult) {
	const saved: Array<{ json: string; bytes: number; chars: number }> = []
	const save = vi.fn<McpResultStore['save']>((input) => {
		saved.push({
			json: [...input.pieces()].join(''),
			bytes: input.bytes,
			chars: input.chars,
		})
		return { handle: 'result-id', expiresAt: Date.now() + 3_600_000 }
	})
	return {
		result: prepareMcpResult({ ...scope, result, store: { save } }),
		save,
		saved,
	}
}

/** Go's encoding/json: compact, with <, >, & and U+2028/9 escaped. */
function goJson(value: unknown) {
	return JSON.stringify(value)
		.replaceAll('<', '\\u003c')
		.replaceAll('>', '\\u003e')
		.replaceAll('&', '\\u0026')
		.replaceAll('\u2028', '\\u2028')
		.replaceAll('\u2029', '\\u2029')
}

test('jsonPieces matches JSON.stringify for JSON-shaped values', () => {
	for (const value of [
		null,
		true,
		0,
		-1.5e300,
		Number.NaN,
		'',
		'quote " slash \\ newline \n tab \t \u0001 😀 日本 \u2028',
		[],
		{},
		[1, undefined, 'x', null, { a: undefined, b: [[]] }],
		{ z: 1, a: { nested: ['<p>&amp;</p>'] }, skip: undefined },
		'\ud800 lone surrogate',
	]) {
		expect([...jsonPieces(value)].join('')).toBe(JSON.stringify(value))
	}
})

test('isJsonMirrorOf accepts compact, pretty and Go-escaped copies only', () => {
	const value = {
		html: '<div class="a">Tom & Jerry</div>\u2028',
		n: [1, 2.5, null, true],
		nested: { 日本: '😀' },
	}
	expect(isJsonMirrorOf(JSON.stringify(value), value)).toBe(true)
	expect(isJsonMirrorOf(JSON.stringify(value, null, 2), value)).toBe(true)
	expect(isJsonMirrorOf(`\n ${goJson(value)} \n`, value)).toBe(true)
	expect(isJsonMirrorOf(goJson({ ...value, n: [1, 2.5, null] }), value)).toBe(
		false,
	)
	expect(isJsonMirrorOf(goJson(value) + 'x', value)).toBe(false)
	expect(isJsonMirrorOf(goJson(value).slice(0, -1), value)).toBe(false)
	expect(isJsonMirrorOf('{"html":"\\u00"}', { html: '' })).toBe(false)
	expect(isJsonMirrorOf('Summary: 3 messages', value)).toBe(false)
	// Whitespace inside a string value is significant.
	expect(isJsonMirrorOf('{"a":"x "}', { a: 'x' })).toBe(false)
})

test('deduplicates only an exact JSON mirror; distinct text, media and errors stay', () => {
	const structuredContent = { messages: [{ body: '<b>hello</b>' }] }
	const content: CallToolResult['content'] = [
		{ type: 'text', text: goJson(structuredContent) },
		{ type: 'text', text: 'Important extra explanation' },
		{ type: 'image', data: 'YQ==', mimeType: 'image/png' },
	]
	const result = { structuredContent, content }
	expect(deduplicateMcpResult(result).content).toEqual(content.slice(1))
	expect(result.content).toHaveLength(3)
	expect(deduplicateMcpResult({ ...result, isError: true }).content).toEqual(
		content,
	)
	expect(
		deduplicateMcpResult({
			structuredContent,
			content: [{ type: 'text', text: '{not json' }],
		}).content,
	).toHaveLength(1)
})

const label = { kind: 'mcp-server' as const, label: 'mail:get_thread' }
/** Two-byte string whose structured clone alone exceeds the RPC budget. */
const overRpcBudget = () => '日'.repeat(mcpResultRpcBudgetBytes / 2 + 1024)
/** Text-only payload past the 4 MiB downstream text guard. */
const overTextGuard = () => 'x'.repeat(5 * 1024 * 1024)

test('small results stay unchanged and do not write storage', () => {
	const original = { content: [{ type: 'text' as const, text: 'ok' }] }
	const { result, save } = prepare(original)
	expect(result).toBe(original)
	expect(save).not.toHaveBeenCalled()
})

test('a structured result that fits returns whole, so execute code sees every field', () => {
	// The affected thread at message_limit 5: the text copy alone tripped the
	// 4 MiB guard. Deduplicated, the full object fits and returns inline.
	const structuredContent = {
		messages: Array.from({ length: 5 }, (_, n) => ({
			message_id: `m${n}`,
			body: '<p>&amp;お届け</p>'.repeat(100_000),
		})),
	}
	const thread = {
		structuredContent,
		content: [{ type: 'text' as const, text: goJson(structuredContent) }],
	}
	expect(() => wrapDownstreamMcpToolResult(thread, label)).toThrow(
		/exceeding text content limit/,
	)
	const { result, save } = prepare(thread)
	expect(save).not.toHaveBeenCalled()
	expect(result).toEqual({ structuredContent, content: [] })
	expect(wrapDownstreamMcpToolResult(result, label)).toEqual(structuredContent)

	// Multi-MiB structured results with no text copy already worked: unchanged.
	const noMirror = {
		structuredContent: { body: 'x'.repeat(10 * 1024 * 1024) },
		content: [],
	}
	expect(prepare(noMirror).result).toBe(noMirror)
})

test('a result over the RPC budget saves the exact deduplicated JSON and returns a marked head+tail preview', () => {
	const body = `HEAD-${overRpcBudget()}-TAIL`
	const structuredContent = { message_id: 'm1', body }
	const { result, saved } = prepare({
		structuredContent,
		content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
	})
	expect(saved[0]?.json).toBe(
		JSON.stringify({ structuredContent, content: [] }),
	)
	expect(saved[0]?.chars).toBe(saved[0]?.json.length)
	expect(saved[0]?.bytes).toBe(
		new TextEncoder().encode(saved[0]?.json).byteLength,
	)
	expect(result.structuredContent).toMatchObject({
		_kodyLargeResult: { handle: 'result-id', truncated: true },
		preview: { message_id: 'm1' },
	})
	const returned = JSON.stringify(result)
	expect(returned).toContain('HEAD-')
	expect(returned).toContain('-TAIL')
	expect(returned).toContain('omitted; read saved result')
	expect(returned.length).toBeLessThan(20_000)
	expect(result.content[0]).toMatchObject({
		type: 'text',
		text: expect.stringContaining('kody.mcpServerResultRead'),
	})
	expect(wrapDownstreamMcpToolResult(result, label)).toHaveProperty(
		'_kodyLargeResult',
	)
})

test('content the downstream guards would reject is saved instead, never dropped', () => {
	for (const original of [
		// Past the 4 MiB text guard (the message_limit 10 failure shape).
		{ content: [{ type: 'text' as const, text: overTextGuard() }] },
		// Media past the 512 KiB protocol content cap.
		{
			content: [
				{
					type: 'image' as const,
					mimeType: 'image/png',
					data: 'A'.repeat(1024 * 1024),
				},
			],
		},
		// Errors keep isError and their full text.
		{
			isError: true,
			content: [{ type: 'text' as const, text: overTextGuard() }],
		},
	]) {
		expect(() => wrapDownstreamMcpToolResult(original, label)).toThrow(
			/exceeding (text )?content limit/,
		)
		const prepared = prepare(original)
		expect(prepared.saved[0]?.json).toBe(JSON.stringify(original))
		expect(prepared.result.isError === true).toBe(original.isError === true)
		expect(() =>
			wrapDownstreamMcpToolResult(prepared.result, label),
		).not.toThrow()
	}
})

test('over-limit and storage failures are actionable and warn against replaying mutations', () => {
	expect(() =>
		prepare({
			content: [
				{ type: 'text', text: 'x'.repeat(mcpResultMaxStoredBytes + 1) },
			],
		}),
	).toThrow(/Narrow the query.*already run/)
	expect(() =>
		prepareMcpResult({
			...scope,
			result: { content: [{ type: 'text', text: overTextGuard() }] },
			store: {
				save() {
					throw new Error('disk full')
				},
			},
		}),
	).toThrow(/Do not automatically retry a mutating tool/)
})

test('utf8ByteLength matches TextEncoder, including surrogates', () => {
	for (const value of ['', 'abc', 'é', '日本語', '😀', '\ud800', 'a\udc00b']) {
		expect(utf8ByteLength(value)).toBe(
			new TextEncoder().encode(value).byteLength,
		)
	}
})

test('the clone estimate is an upper bound on the V8 serialized size', () => {
	for (const value of [
		{ content: [{ type: 'text', text: 'ascii '.repeat(10_000) }] },
		{ structuredContent: { body: '日本語😀'.repeat(10_000) } },
		{ structuredContent: { latin1: 'é\n"\\'.repeat(10_000) } },
		{
			structuredContent: {
				floats: Array.from({ length: 10_000 }, (_, n) => n + 0.5),
			},
		},
		{
			structuredContent: { ints: Array.from({ length: 10_000 }, (_, n) => -n) },
		},
		{
			structuredContent: {
				rows: Array.from({ length: 2_000 }, (_, n) => ({
					id: n,
					ok: n % 2 === 0,
					none: null,
					tags: ['a', 'ü'],
				})),
			},
		},
	]) {
		expect(measureMcpResult(value).cloneBytes).toBeGreaterThanOrEqual(
			v8.serialize(value).byteLength,
		)
	}
})

test('a numeric result small as JSON but large as a clone is saved', () => {
	const structuredContent = {
		values: Array.from({ length: 3_000_000 }, (_, n) => n % 10),
	}
	const json = JSON.stringify(structuredContent)
	expect(json.length).toBeLessThan(mcpResultRpcBudgetBytes)
	expect(prepare({ structuredContent, content: [] }).saved).toHaveLength(1)
})

test('preview traversal is bounded even for a wide nested result', () => {
	const { result } = prepare({
		content: [],
		structuredContent: {
			body: overRpcBudget(),
			rows: Array.from({ length: 1000 }, () =>
				Object.fromEntries(Array.from({ length: 100 }, (_, n) => [n, 'small'])),
			),
		},
	})
	expect(JSON.stringify(result).length).toBeLessThan(30_000)
})
