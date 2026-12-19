import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { EventSourceParserStream } from 'eventsource-parser/stream'
import { expect, test } from 'vitest'
import {
	createSseResponseTracker,
	DEFAULT_SSE_GUARD_LIMITS,
	extractJsonRpcRequestIds,
	guardLegacyLaneSseResponse,
	ORPHANED_REQUEST_ERROR_MESSAGE,
} from './sse-response-guard.ts'

const encoder = new TextEncoder()

function createSseResponse(
	events: Array<string>,
	headers: Record<string, string> = {},
): Response {
	return new Response(events.join(''), {
		status: 200,
		headers: { 'Content-Type': 'text/event-stream', ...headers },
	})
}

function createChunkedBytesResponse(
	bytes: Uint8Array,
	chunkSize: number,
	headers: Record<string, string> = {},
): Response {
	let offset = 0
	const stream = new ReadableStream<Uint8Array>({
		pull(controller) {
			if (offset >= bytes.byteLength) {
				controller.close()
				return
			}
			const end =
				chunkSize === Number.POSITIVE_INFINITY
					? bytes.byteLength
					: Math.min(offset + chunkSize, bytes.byteLength)
			controller.enqueue(bytes.slice(offset, end))
			offset = end
		},
	})
	return new Response(stream, {
		status: 200,
		headers: { 'Content-Type': 'text/event-stream', ...headers },
	})
}

function formatSseEvent(payload: unknown, eol = '\n'): string {
	return `event: message${eol}data: ${JSON.stringify(payload)}${eol}${eol}`
}

async function readAllBytes(response: Response): Promise<Uint8Array> {
	return new Uint8Array(await response.arrayBuffer())
}

async function parseSseEvents(
	bytes: Uint8Array,
): Promise<Array<{ event: string | undefined; data: string }>> {
	const events: Array<{ event: string | undefined; data: string }> = []
	const text = new TextDecoder('utf-8').decode(bytes)
	const stream = new ReadableStream<string>({
		start(controller) {
			controller.enqueue(text)
			controller.close()
		},
	}).pipeThrough(new EventSourceParserStream())

	const reader = stream.getReader()
	for (;;) {
		const { done, value } = await reader.read()
		if (done) break
		events.push({ event: value.event, data: value.data })
	}
	return events
}

async function parseSseJsonPayloads(
	response: Response,
): Promise<Array<unknown>> {
	const bytes = await readAllBytes(response)
	const events = await parseSseEvents(bytes)
	const payloads: Array<unknown> = []
	for (const ev of events) {
		if (!ev.event || ev.event === 'message') {
			try {
				payloads.push(JSON.parse(ev.data))
			} catch {
				// non-JSON event data
			}
		}
	}
	return payloads
}

function createDiagnosticRecorder() {
	const entries: Array<string> = []
	const diagnostics: Pick<Console, 'info'> = {
		info(message?: unknown) {
			entries.push(String(message))
		},
	}
	return { entries, diagnostics }
}

test('extractJsonRpcRequestIds keeps valid string/number request ids and skips notifications, responses, invalid ids, and non-objects', () => {
	const cases: Array<[unknown, Array<string | number>]> = [
		[
			{
				jsonrpc: '2.0',
				method: 'tools/call',
				id: 42,
				params: { name: 'execute' },
			},
			[42],
		],
		[
			[
				{ jsonrpc: '2.0', method: 'tools/call', id: 1, params: {} },
				{ jsonrpc: '2.0', method: 'tools/call', id: 'abc', params: {} },
			],
			[1, 'abc'],
		],
		[
			[
				{ jsonrpc: '2.0', method: 'tools/call', id: 1, params: {} },
				{ jsonrpc: '2.0', method: 'notifications/progress', params: {} },
			],
			[1],
		],
		[
			[
				{ jsonrpc: '2.0', id: 1, result: {} },
				{ jsonrpc: '2.0', method: 'tools/call', id: 2, params: {} },
			],
			[2],
		],
		[
			[
				{ jsonrpc: '2.0', method: 'tools/call', id: null },
				{ jsonrpc: '2.0', method: 'tools/call', id: true },
				{ jsonrpc: '2.0', method: 'tools/call', id: Number.NaN },
				{ jsonrpc: '2.0', method: 'tools/call', id: Number.POSITIVE_INFINITY },
				{ jsonrpc: '2.0', method: 'tools/call', id: { nested: 1 } },
				{ jsonrpc: '2.0', method: 'tools/call', id: 0 },
			],
			[0],
		],
		[undefined, []],
		['not json', []],
	]
	expect(cases.map(([body]) => extractJsonRpcRequestIds(body))).toEqual(
		cases.map(([, ids]) => ids),
	)
})

test('guardLegacyLaneSseResponse passes through non-SSE, non-200, null body, and empty-id streams unchanged', () => {
	const json = new Response(JSON.stringify({ error: 'bad' }), {
		status: 400,
		headers: { 'Content-Type': 'application/json' },
	})
	expect(guardLegacyLaneSseResponse([1], json)).toBe(json)

	const okJson = new Response(JSON.stringify({ ok: true }), {
		status: 200,
		headers: { 'Content-Type': 'application/json' },
	})
	expect(guardLegacyLaneSseResponse([1], okJson)).toBe(okJson)

	const accepted = new Response(null, { status: 202 })
	expect(guardLegacyLaneSseResponse([1], accepted)).toBe(accepted)

	const sse = createSseResponse([])
	expect(guardLegacyLaneSseResponse([], sse)).toBe(sse)

	const emptyBody = new Response(null, {
		status: 200,
		headers: { 'Content-Type': 'text/event-stream' },
	})
	expect(guardLegacyLaneSseResponse([1], emptyBody)).toBe(emptyBody)
})

test('guards case-insensitive Content-Type with parameters and preserves response metadata', async () => {
	const response = new Response(': keepalive\r\n\r\n', {
		status: 200,
		statusText: 'OK',
		headers: {
			'Content-Type': 'TEXT/EVENT-STREAM; charset=utf-8',
			'mcp-session-id': 'sess-123',
			'Cache-Control': 'no-cache',
		},
	})
	const guarded = guardLegacyLaneSseResponse([42], response)
	expect(guarded.status).toBe(200)
	expect(guarded.statusText).toBe('OK')
	expect(guarded.headers.get('Content-Type')).toBe(
		'TEXT/EVENT-STREAM; charset=utf-8',
	)
	expect(guarded.headers.get('mcp-session-id')).toBe('sess-123')
	expect(guarded.headers.get('Cache-Control')).toBe('no-cache')

	const payloads = await parseSseJsonPayloads(guarded)
	expect(payloads).toEqual([
		{
			jsonrpc: '2.0',
			id: 42,
			error: {
				code: -32603,
				message: ORPHANED_REQUEST_ERROR_MESSAGE,
			},
		},
	])
	expect(ORPHANED_REQUEST_ERROR_MESSAGE).not.toContain('Please retry')
})

test('handles CRLF, CR, LF, mixed terminators, no optional space, multiline data, BOM, and split multibyte UTF-8 across chunk sizes 1, 7, and whole while preserving exact bytes', async () => {
	const chunkSizes = [1, 7, Number.POSITIVE_INFINITY]
	const bom = new Uint8Array([0xef, 0xbb, 0xbf])

	const wireText = [
		': initial comment\r\n',
		'id: evt-1\r\n',
		'retry: 3000\r\n',
		'x-ignored: value\r\n',
		'barefield\r\n',
		// Event 1: CRLF + no optional space + multibyte UTF-8
		'event:message\r\n',
		'data:{"jsonrpc":"2.0","id":1,"result":{"text":"café 🚀 日本語"}}\r\n\r\n',
		// Event 2: CR-only terminators + multiple leading spaces (only first stripped)
		'event: message\r',
		'data:  {"jsonrpc":"2.0","id":2,"result":{"ok":true}}\r\r',
		// Event 3: multiline data + mixed terminators (LF + CRLF)
		'data: {"jsonrpc":"2.0",\n',
		'data: "id":"3",\r\n',
		'data: "result":{"lines":true}}\r\n\n',
		// Event 4: non-message event overridden by message event in same block
		'event: verylongcustomtype\n',
		'event: message\n',
		'data: {"jsonrpc":"2.0","id":4,"error":{"code":-32602,"message":"bad"}}\n\r\n',
	].join('')

	const bodyBytes = encoder.encode(wireText)
	const fullInput = new Uint8Array(bom.byteLength + bodyBytes.byteLength)
	fullInput.set(bom, 0)
	fullInput.set(bodyBytes, bom.byteLength)

	for (const chunkSize of chunkSizes) {
		const { entries, diagnostics } = createDiagnosticRecorder()
		const response = createChunkedBytesResponse(fullInput, chunkSize)
		const guarded = guardLegacyLaneSseResponse([1, 2, '3', 4], response, {
			diagnostics,
		})
		const outputBytes = await readAllBytes(guarded)

		// Exact byte-for-byte preservation (no false -32603 appended, no re-encoding)
		expect(outputBytes).toEqual(fullInput)
		expect(entries).toEqual([])
	}
})

test('distinguishes string vs number request IDs and preserves exact ID type in synthetic errors', async () => {
	const events = [
		formatSseEvent(
			{ jsonrpc: '2.0', id: 1, result: { kind: 'number' } },
			'\r\n',
		),
		formatSseEvent(
			{ jsonrpc: '2.0', id: '2', result: { kind: 'string' } },
			'\r\n',
		),
	]
	const response = createSseResponse(events)
	const guarded = guardLegacyLaneSseResponse([1, '1', 2, '2'], response)
	const payloads = await parseSseJsonPayloads(guarded)

	expect(payloads).toEqual([
		{ jsonrpc: '2.0', id: 1, result: { kind: 'number' } },
		{ jsonrpc: '2.0', id: '2', result: { kind: 'string' } },
		{
			jsonrpc: '2.0',
			id: '1',
			error: { code: -32603, message: ORPHANED_REQUEST_ERROR_MESSAGE },
		},
		{
			jsonrpc: '2.0',
			id: 2,
			error: { code: -32603, message: ORPHANED_REQUEST_ERROR_MESSAGE },
		},
	])
})

test('handles JSON-RPC batch responses, partial batches, duplicate request IDs, notifications, and server requests', async () => {
	const events = [
		// Notification with matching progressToken must not answer id 1
		formatSseEvent({
			jsonrpc: '2.0',
			method: 'notifications/progress',
			params: { progressToken: 1, progress: 50 },
		}),
		// Server-to-client request with same id must not answer client request id 1
		formatSseEvent({
			jsonrpc: '2.0',
			id: 1,
			method: 'sampling/createMessage',
			params: {},
		}),
		// Non-message event type must not answer id 1
		'event: custom\ndata: {"jsonrpc":"2.0","id":1,"result":{"ignored":true}}\n\n',
		// Batch answering id 2 (result: null) and id 'a' (error)
		formatSseEvent([
			{ jsonrpc: '2.0', id: 2, result: null },
			{
				jsonrpc: '2.0',
				id: 'a',
				error: { code: -32001, message: 'denied' },
			},
		]),
	]
	const response = createSseResponse(events)
	const guarded = guardLegacyLaneSseResponse([1, 1, 2, 'a', 3], response)
	const payloads = await parseSseJsonPayloads(guarded)

	const synthetic = payloads.filter(
		(p): p is { id: string | number; error: { code: number } } =>
			typeof p === 'object' &&
			p !== null &&
			'error' in p &&
			(p as { error?: { code?: number } }).error?.code === -32603,
	)
	expect(synthetic.map((p) => p.id)).toEqual([1, 3])
})

test('proves bounded retention deterministically on sustained CRLF heartbeat streams and oversized comments/fields', async () => {
	for (const chunkSize of [1, 7, Number.POSITIVE_INFINITY]) {
		const tracker = createSseResponseTracker([1])
		const heartbeatStream = ': keepalive\r\n\r\n'.repeat(2_000)
		let peakRetained = 0

		if (chunkSize === Number.POSITIVE_INFINITY) {
			tracker.feed(heartbeatStream)
			peakRetained = Math.max(peakRetained, tracker.retainedChars)
		} else {
			for (let i = 0; i < heartbeatStream.length; i += chunkSize) {
				tracker.feed(heartbeatStream.slice(i, i + chunkSize))
				peakRetained = Math.max(peakRetained, tracker.retainedChars)
			}
		}

		expect(peakRetained).toBe(0)
		expect(tracker.degraded).toBe(false)
		expect(tracker.pendingCount).toBe(1)

		// Long comment (64 KiB) and long ignored field (64 KiB) stay bounded and do not degrade
		tracker.feed(`:${'x'.repeat(65_536)}\r\n`)
		peakRetained = Math.max(peakRetained, tracker.retainedChars)
		tracker.feed(`id: ${'y'.repeat(65_536)}\r\n`)
		peakRetained = Math.max(peakRetained, tracker.retainedChars)
		tracker.feed(`${'z'.repeat(1_024)}: ignored\r\n\r\n`)
		peakRetained = Math.max(peakRetained, tracker.retainedChars)

		expect(peakRetained).toBeLessThanOrEqual(
			DEFAULT_SSE_GUARD_LIMITS.maxLinePrefixChars,
		)
		expect(tracker.degraded).toBe(false)

		tracker.feed(
			'event: message\r\ndata: {"jsonrpc":"2.0","id":1,"result":{"ok":true}}\r\n\r\n',
		)
		expect(tracker.pendingCount).toBe(0)
		expect(tracker.retainedChars).toBe(0)
	}

	// End-to-end sustained CRLF heartbeats followed by EOF yields one -32603
	const heartbeats = ': keepalive\r\n\r\n'.repeat(5_000)
	const guarded = guardLegacyLaneSseResponse(
		[9],
		createSseResponse([heartbeats]),
	)
	const payloads = await parseSseJsonPayloads(guarded)
	expect(payloads).toEqual([
		{
			jsonrpc: '2.0',
			id: 9,
			error: { code: -32603, message: ORPHANED_REQUEST_ERROR_MESSAGE },
		},
	])
})

test('preserves multiline responses across buffer growth, split characters and large comments', async () => {
	const id = 'response-🔵'
	const tracker = createSseResponseTracker([id])
	const prefix = 'data: {"jsonrpc":"2.0","result":['
	tracker.feed(prefix + '\n')
	const values = Array.from({ length: 256 }, (_, index) =>
		JSON.stringify(String(index).padStart(20, '0')),
	)
	for (const value of values) {
		tracker.feed(`data: ${value},\n:${'x'.repeat(8192)}\n`)
	}
	expect(tracker.retainedChars).toBeLessThan(7000)
	expect(tracker.pendingCount).toBe(1)
	const suffix = `data: null],"id":${JSON.stringify(id)}}\n\n`
	for (const unit of suffix.split('')) tracker.feed(unit)
	expect(tracker.degraded).toBe(false)
	expect(tracker.pendingCount).toBe(0)
	expect(tracker.retainedChars).toBe(0)

	// The first decoder window ends partway through the multibyte character.
	const start = 'data: {"jsonrpc":"2.0","result":"'
	const wire = encoder.encode(
		start +
			'a'.repeat(16 * 1024 - 1 - start.length) +
			`🔵","id":${JSON.stringify(id)}}\n\n`,
	)
	const guarded = guardLegacyLaneSseResponse(
		[id, 42],
		createChunkedBytesResponse(wire, Infinity),
	)
	const result = await readAllBytes(guarded)
	expect(result.subarray(0, wire.length)).toEqual(wire)
	const events = await parseSseEvents(result)
	expect(events.map((event) => JSON.parse(event.data).id)).toEqual([id, 42])
})

test('never splices synthetic errors into unfinished lines, unfinished events, incomplete comments, or truncated UTF-8', async () => {
	const incompleteCases: Array<[string, Uint8Array]> = [
		[
			'mid-line data',
			encoder.encode('event: message\ndata: {"jsonrpc":"2.0","id":1'),
		],
		[
			'unfinished event missing blank line',
			encoder.encode(
				'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n',
			),
		],
		[
			'unfinished event after CRLF',
			encoder.encode(
				'event: message\r\ndata: {"jsonrpc":"2.0","id":1,"result":{"ok":true}}\r\n',
			),
		],
		['mid-comment without newline', encoder.encode(': keepal')],
		[
			'truncated multibyte UTF-8 at EOF',
			new Uint8Array([...encoder.encode(': ok\n'), 0xf0, 0x9f]),
		],
	]

	for (const [, rawBytes] of incompleteCases) {
		const { entries, diagnostics } = createDiagnosticRecorder()
		const response = createChunkedBytesResponse(rawBytes, 7)
		const guarded = guardLegacyLaneSseResponse([1], response, { diagnostics })
		const outputBytes = await readAllBytes(guarded)

		// Exact original bytes preserved — no spliced error, no blank line injected
		expect(outputBytes).toEqual(rawBytes)
		expect(entries).toHaveLength(1)
		expect(entries[0]).toContain('unclean_stream_end')
	}
})

test('degrades conservatively on oversized legitimate responses without buffering or truncating them', async () => {
	const largeText = 'A'.repeat(
		DEFAULT_SSE_GUARD_LIMITS.maxEventDataChars + 32_768,
	)
	const largeWire = formatSseEvent(
		{ jsonrpc: '2.0', id: 1, result: { blob: largeText } },
		'\r\n',
	)
	const largeBytes = encoder.encode(largeWire)

	// Deterministic retention bound check on the tracker
	const tracker = createSseResponseTracker([1])
	let peakRetained = 0
	for (let i = 0; i < largeWire.length; i += 4096) {
		tracker.feed(largeWire.slice(i, i + 4096))
		peakRetained = Math.max(peakRetained, tracker.retainedChars)
	}
	expect(peakRetained).toBeLessThanOrEqual(
		DEFAULT_SSE_GUARD_LIMITS.maxEventDataChars,
	)
	expect(tracker.degraded).toBe(true)
	expect(tracker.degradedReason).toBe('tracking_degraded_oversized_event')
	expect(tracker.retainedChars).toBe(0)

	// End-to-end guard preserves every byte and does not emit a duplicate -32603
	const { entries, diagnostics } = createDiagnosticRecorder()
	const guarded = guardLegacyLaneSseResponse(
		[1],
		createChunkedBytesResponse(largeBytes, 16_384),
		{ diagnostics },
	)
	const outputBytes = await readAllBytes(guarded)
	expect(outputBytes).toEqual(largeBytes)
	expect(entries).toHaveLength(1)
	expect(entries[0]).toContain('tracking_degraded_oversized_event')
	expect(entries[0]).not.toContain('AAAA')
})

test('degrades conservatively on malformed JSON or invalid JSON-RPC in message events', async () => {
	const malformedCases = [
		'event: message\ndata: {not valid json}\n\n',
		'event: message\ndata: {"foo":"bar"}\n\n',
		'event: message\ndata: []\n\n',
		'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{},"error":{"code":-1}}\n\n',
	]

	for (const wire of malformedCases) {
		const rawBytes = encoder.encode(wire)
		const { entries, diagnostics } = createDiagnosticRecorder()
		const guarded = guardLegacyLaneSseResponse(
			[1],
			createChunkedBytesResponse(rawBytes, 7),
			{ diagnostics },
		)
		const outputBytes = await readAllBytes(guarded)
		expect(outputBytes).toEqual(rawBytes)
		expect(entries).toHaveLength(1)
		expect(entries[0]).toContain('tracking_degraded_malformed_json')
	}
})

test('enforces pending ID count, ID length, and synthetic output byte bounds', async () => {
	// Exceeding maxTrackedRequestIds passes through unchanged
	const tooManyIds = Array.from({ length: 5 }, (_, i) => i + 1)
	const original = createSseResponse([': keepalive\n\n'])
	const rec1 = createDiagnosticRecorder()
	const passthrough1 = guardLegacyLaneSseResponse(tooManyIds, original, {
		diagnostics: rec1.diagnostics,
		limits: { maxTrackedRequestIds: 3 },
	})
	expect(passthrough1).toBe(original)
	expect(rec1.entries[0]).toContain('tracking_degraded_pending_id_limit')

	// Exceeding maxRequestIdLength passes through unchanged
	const longIdResponse = createSseResponse([': keepalive\n\n'])
	const rec2 = createDiagnosticRecorder()
	const passthrough2 = guardLegacyLaneSseResponse(
		['x'.repeat(50)],
		longIdResponse,
		{
			diagnostics: rec2.diagnostics,
			limits: { maxRequestIdLength: 16 },
		},
	)
	expect(passthrough2).toBe(longIdResponse)
	expect(rec2.entries[0]).toContain('tracking_degraded_pending_id_limit')

	// Exceeding maxSyntheticOutputBytes caps synthetic frames cleanly
	const rec3 = createDiagnosticRecorder()
	const singleFrameBytes = encoder.encode(
		`event: message\ndata: ${JSON.stringify({
			jsonrpc: '2.0',
			id: 1,
			error: { code: -32603, message: ORPHANED_REQUEST_ERROR_MESSAGE },
		})}\n\n`,
	).byteLength
	const capped = guardLegacyLaneSseResponse(
		[1, 2, 3],
		createSseResponse([': keepalive\n\n']),
		{
			diagnostics: rec3.diagnostics,
			limits: { maxSyntheticOutputBytes: singleFrameBytes + 10 },
		},
	)
	const payloads = await parseSseJsonPayloads(capped)
	expect(payloads).toHaveLength(1)
	expect(rec3.entries[0]).toContain('synthetic_output_limit_exceeded')
})

test('reports only low-cardinality failure classifications with no sensitive exception canary and stays fail-safe when diagnostics throws', async () => {
	const errorCases: Array<[unknown, string]> = [
		[
			new Error('CANARY_SECRET_ERR_9f8e7d payload={"token":"secret"} id=7'),
			'upstream_read_failed',
		],
		[new TypeError('CANARY_TYPE_ERR_9f8e7d'), 'upstream_read_type_error'],
		[
			new DOMException('CANARY_ABORT_ERR_9f8e7d', 'AbortError'),
			'upstream_read_aborted',
		],
	]

	for (const [upstreamError, expectedReason] of errorCases) {
		const { entries, diagnostics } = createDiagnosticRecorder()
		const readable = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(encoder.encode(': keepalive\r\n\r\n'))
			},
			pull() {
				throw upstreamError
			},
		})
		const response = new Response(readable, {
			status: 200,
			headers: { 'Content-Type': 'text/event-stream' },
		})
		const guarded = guardLegacyLaneSseResponse([7], response, { diagnostics })
		const payloads = await parseSseJsonPayloads(guarded)

		expect(payloads).toEqual([
			{
				jsonrpc: '2.0',
				id: 7,
				error: { code: -32603, message: ORPHANED_REQUEST_ERROR_MESSAGE },
			},
		])
		expect(entries).toHaveLength(1)
		expect(entries[0]).toContain(expectedReason)
		expect(entries[0]).not.toContain('CANARY_')
		expect(entries[0]).not.toContain('secret')
		expect(entries[0]).not.toContain('"id":7')
	}

	// Fail-safe diagnostics: a throwing diagnostics sink must not break the guarded response
	const brokenDiagnostics: Pick<Console, 'info'> = {
		info() {
			throw new Error('diagnostics sink failed')
		},
	}
	const readable = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(encoder.encode(': keepalive\n\n'))
		},
		pull() {
			throw new Error('CANARY_DO_NOT_LEAK')
		},
	})
	const guarded = guardLegacyLaneSseResponse(
		[11],
		new Response(readable, {
			status: 200,
			headers: { 'Content-Type': 'text/event-stream' },
		}),
		{ diagnostics: brokenDiagnostics },
	)
	const payloads = await parseSseJsonPayloads(guarded)
	expect(payloads).toEqual([
		{
			jsonrpc: '2.0',
			id: 11,
			error: { code: -32603, message: ORPHANED_REQUEST_ERROR_MESSAGE },
		},
	])
})

test('preserves client-paced backpressure without eager upstream reads', async () => {
	const chunks = [
		encoder.encode(': hb1\r\n\r\n'),
		encoder.encode(': hb2\r\n\r\n'),
		encoder.encode(
			formatSseEvent({ jsonrpc: '2.0', id: 1, result: { ok: true } }, '\r\n'),
		),
	]
	let pullCount = 0
	const upstream = new ReadableStream<Uint8Array>(
		{
			pull(controller) {
				const next = chunks[pullCount]
				pullCount++
				if (next) {
					controller.enqueue(next)
				} else {
					controller.close()
				}
			},
		},
		{ highWaterMark: 0 },
	)

	const guarded = guardLegacyLaneSseResponse(
		[1],
		new Response(upstream, {
			status: 200,
			headers: { 'Content-Type': 'text/event-stream' },
		}),
	)

	// No eager read before the client pulls
	await new Promise((resolve) => setTimeout(resolve, 20))
	expect(pullCount).toBe(0)

	const reader = guarded.body!.getReader()
	await reader.read()
	expect(pullCount).toBe(1)

	await reader.read()
	expect(pullCount).toBe(2)

	await reader.read()
	expect(pullCount).toBe(3)

	const eof = await reader.read()
	expect(eof.done).toBe(true)
})

test('handles client cancellation racing an outstanding upstream read with no synthetic writes or false diagnostics', async () => {
	const { entries, diagnostics } = createDiagnosticRecorder()
	let cancelReason: unknown = null
	let resolvePendingPull: (() => void) | null = null

	const upstream = new ReadableStream<Uint8Array>({
		pull() {
			return new Promise<void>((resolve) => {
				resolvePendingPull = resolve
			})
		},
		cancel(reason) {
			cancelReason = reason
			resolvePendingPull?.()
		},
	})

	const guarded = guardLegacyLaneSseResponse(
		[42],
		new Response(upstream, {
			status: 200,
			headers: { 'Content-Type': 'text/event-stream' },
		}),
		{ diagnostics },
	)

	const reader = guarded.body!.getReader()
	const pendingRead = reader.read()

	// Allow pull() to enter reader.read()
	await new Promise((resolve) => setTimeout(resolve, 10))

	// Cancel while the upstream read is still outstanding
	await reader.cancel('client-abort')
	const settled = await pendingRead

	expect(cancelReason).toBe('client-abort')
	expect(settled).toEqual({ done: true, value: undefined })
	expect(entries).toEqual([])
})

test('handles client cancellation racing an upstream read that rejects on cancel', async () => {
	const { entries, diagnostics } = createDiagnosticRecorder()
	let rejectPendingPull: ((reason?: unknown) => void) | null = null

	const upstream = new ReadableStream<Uint8Array>({
		pull() {
			return new Promise<void>((_resolve, reject) => {
				rejectPendingPull = reject
			})
		},
		cancel() {
			rejectPendingPull?.(new Error('upstream aborted by cancel'))
		},
	})

	const guarded = guardLegacyLaneSseResponse(
		[42],
		new Response(upstream, {
			status: 200,
			headers: { 'Content-Type': 'text/event-stream' },
		}),
		{ diagnostics },
	)

	const reader = guarded.body!.getReader()
	const pendingRead = reader.read()
	await new Promise((resolve) => setTimeout(resolve, 10))

	await reader.cancel('client-gone')
	const settled = await pendingRead

	expect(settled).toEqual({ done: true, value: undefined })
	expect(entries).toEqual([])
})

test('stops emitting remaining synthetic frames if client cancels mid-batch', async () => {
	const guarded = guardLegacyLaneSseResponse(
		[1, 2, 3],
		createSseResponse([': keepalive\n\n']),
	)
	const reader = guarded.body!.getReader()

	// Read keepalive
	const first = await reader.read()
	expect(first.done).toBe(false)

	// Read first synthetic frame (for id 1)
	const second = await reader.read()
	expect(second.done).toBe(false)
	expect(new TextDecoder().decode(second.value)).toContain('"id":1')

	// Cancel before reading synthetic frames for ids 2 and 3
	await reader.cancel('done-early')
	const afterCancel = await reader.read()
	expect(afterCancel).toEqual({ done: true, value: undefined })
})

test('SDK-level wire test: committed write followed by cut SSE response delivers one -32603 with verification guidance and no second effect or automatic retry', async () => {
	let fetchCalls = 0
	let committedWrites = 0
	const receivedMessages: Array<unknown> = []
	const transportErrors: Array<Error> = []

	const customFetch: typeof fetch = async (_input, init) => {
		fetchCalls++
		const parsedBody =
			typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
		const requestIds = extractJsonRpcRequestIds(parsedBody)

		// Simulate a write that commits server-side before the DO WebSocket drops mid-stream
		committedWrites++

		const progressEvent = formatSseEvent(
			{
				jsonrpc: '2.0',
				method: 'notifications/progress',
				params: { progressToken: 'tok-1', progress: 100, total: 100 },
			},
			'\r\n',
		)
		const cutUpstream = new Response(progressEvent, {
			status: 200,
			headers: {
				'Content-Type': 'text/event-stream',
				'mcp-session-id': 'legacy-sess-1',
			},
		})
		return guardLegacyLaneSseResponse(requestIds, cutUpstream)
	}

	const transport = new StreamableHTTPClientTransport(
		new URL('https://example.com/mcp'),
		{ fetch: customFetch },
	)

	let resolveTerminal: (() => void) | null = null
	const terminalReceived = new Promise<void>((resolve) => {
		resolveTerminal = resolve
	})

	transport.onmessage = (message) => {
		receivedMessages.push(message)
		if ('id' in message && message.id === 99) {
			resolveTerminal?.()
		}
	}
	transport.onerror = (error) => {
		transportErrors.push(error)
	}

	await transport.start()
	await transport.send({
		jsonrpc: '2.0',
		id: 99,
		method: 'tools/call',
		params: {
			name: 'execute',
			arguments: { code: 'await kody.writeRecord()' },
		},
	})
	await terminalReceived
	await transport.close()

	// Exactly one HTTP attempt and one committed effect — no automatic replay
	expect(fetchCalls).toBe(1)
	expect(committedWrites).toBe(1)
	expect(transportErrors).toEqual([])

	// Client received the progress notification plus exactly one terminal -32603 for id 99
	expect(receivedMessages).toEqual([
		{
			jsonrpc: '2.0',
			method: 'notifications/progress',
			params: { progressToken: 'tok-1', progress: 100, total: 100 },
		},
		{
			jsonrpc: '2.0',
			id: 99,
			error: {
				code: -32603,
				message: ORPHANED_REQUEST_ERROR_MESSAGE,
			},
		},
	])
	expect(ORPHANED_REQUEST_ERROR_MESSAGE).not.toContain('Please retry')
	expect(ORPHANED_REQUEST_ERROR_MESSAGE).toContain('may already have succeeded')
})
