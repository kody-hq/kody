import { withIncidentNote } from '@kody-internal/shared/active-incidents.ts'
import { Buffer } from 'node:buffer'
import { isRecord } from '@kody-internal/shared/is-record.ts'
import {
	parseJsonText,
	reportHandledError,
} from '#worker/outbound/typed-failure.ts'

export const ORPHANED_REQUEST_ERROR_MESSAGE =
	'Internal error: the server connection closed before delivering a response. The operation may already have succeeded; check its status before repeating.'

export type SseGuardLimits = {
	/** Max characters retained for a field name prefix before `:`. */
	maxLinePrefixChars: number
	/** Max characters retained for a single SSE event's joined `data:` payload. */
	maxEventDataChars: number
	/** Max distinct JSON-RPC request IDs tracked per POST response. */
	maxTrackedRequestIds: number
	/** Max length of a single string JSON-RPC request ID. */
	maxRequestIdLength: number
	/** Max total UTF-8 bytes emitted as synthetic `-32603` frames per response. */
	maxSyntheticOutputBytes: number
}

export const DEFAULT_SSE_GUARD_LIMITS: Readonly<SseGuardLimits> = {
	maxLinePrefixChars: 32,
	maxEventDataChars: 256 * 1024,
	maxTrackedRequestIds: 128,
	maxRequestIdLength: 1024,
	maxSyntheticOutputBytes: 64 * 1024,
}

type SseGuardFailureReason =
	| 'upstream_read_aborted'
	| 'upstream_read_type_error'
	| 'upstream_read_failed'
	| 'tracking_degraded_oversized_event'
	| 'tracking_degraded_malformed_json'
	| 'tracking_degraded_pending_id_limit'
	| 'synthetic_output_limit_exceeded'
	| 'unclean_stream_end'

export type GuardLegacyLaneSseOptions = {
	production?: boolean
	diagnostics?: Pick<Console, 'info'>
	limits?: Partial<SseGuardLimits>
}

export type SseResponseTracker = {
	feed(text: string): void
	readonly degraded: boolean
	readonly degradedReason: SseGuardFailureReason | null
	readonly pendingCount: number
	readonly retainedChars: number
	hasUnfinishedData(): boolean
	getPendingIds(): Array<string | number>
	reset(): void
}

function isValidJsonRpcRequestId(value: unknown): value is string | number {
	return (
		typeof value === 'string' ||
		(typeof value === 'number' && Number.isFinite(value))
	)
}

function requestIdKey(id: string | number): string {
	if (typeof id === 'string') return `s:${id}`
	return `n:${Object.is(id, -0) ? '0' : String(id)}`
}

function isEventStreamContentType(header: string | null): boolean {
	if (!header) return false
	const mediaType = header.split(';', 1)[0]?.trim().toLowerCase()
	return mediaType === 'text/event-stream'
}

function resolveLimits(
	overrides?: Partial<SseGuardLimits>,
): Readonly<SseGuardLimits> {
	if (!overrides) return DEFAULT_SSE_GUARD_LIMITS
	return {
		maxLinePrefixChars:
			overrides.maxLinePrefixChars ??
			DEFAULT_SSE_GUARD_LIMITS.maxLinePrefixChars,
		maxEventDataChars:
			overrides.maxEventDataChars ?? DEFAULT_SSE_GUARD_LIMITS.maxEventDataChars,
		maxTrackedRequestIds:
			overrides.maxTrackedRequestIds ??
			DEFAULT_SSE_GUARD_LIMITS.maxTrackedRequestIds,
		maxRequestIdLength:
			overrides.maxRequestIdLength ??
			DEFAULT_SSE_GUARD_LIMITS.maxRequestIdLength,
		maxSyntheticOutputBytes:
			overrides.maxSyntheticOutputBytes ??
			DEFAULT_SSE_GUARD_LIMITS.maxSyntheticOutputBytes,
	}
}

/**
 * Extract JSON-RPC request IDs from a parsed body. Only messages with both
 * a `method` (indicating a request, not a response/notification) and a valid
 * `string | number` `id` are included.
 */
export function extractJsonRpcRequestIds(
	parsedBody: unknown,
): Array<string | number> {
	const messages = Array.isArray(parsedBody)
		? parsedBody.filter(isRecord)
		: isRecord(parsedBody)
			? [parsedBody]
			: []
	const ids: Array<string | number> = []
	for (const msg of messages) {
		if (
			typeof msg['method'] === 'string' &&
			isValidJsonRpcRequestId(msg['id'])
		) {
			ids.push(msg['id'])
		}
	}
	return ids
}

type LineState =
	| 'start'
	| 'field_name'
	| 'after_colon'
	| 'value'
	| 'discard_line'

type ActiveField = 'data' | 'event' | 'other'

const MESSAGE_EVENT_TYPE = 'message'
const OTHER_EVENT_TYPE = '__other__'
const decodeChunkBytes = 16 * 1024

function isJsonRpcErrorObject(value: unknown): boolean {
	return (
		isRecord(value) &&
		typeof value['code'] === 'number' &&
		Number.isFinite(value['code'])
	)
}

/**
 * Bounded incremental WHATWG Server-Sent Events tracker for JSON-RPC responses.
 *
 * Handles LF, CR, and CRLF line endings (including CRLF split across chunks),
 * single optional leading U+0020 space after `:`, multiline `data:` joining,
 * ignored comments and non-data fields, and `string` vs `number` ID type
 * distinctions.
 *
 * Degradation is conservative: if pending IDs exceed limits, a `message` event
 * payload exceeds `maxEventDataChars`, or a `message` event contains malformed
 * JSON/JSON-RPC, tracking stops and releases all retained buffers so the guard
 * never emits a duplicate terminal `-32603` response and never buffers
 * legitimate large responses.
 */
export function createSseResponseTracker(
	requestIds: ReadonlyArray<string | number>,
	limitOverrides?: Partial<SseGuardLimits>,
): SseResponseTracker {
	const limits = resolveLimits(limitOverrides)
	const pendingIds = new Map<string, string | number>()

	let degraded = false
	let degradedReason: SseGuardFailureReason | null = null

	let lineState: LineState = 'start'
	let currentField: ActiveField = 'other'
	let pendingCr = false
	let inUnfinishedLine = false
	let inUnfinishedEvent = false

	let fieldName = ''
	let eventType = ''
	let eventFieldBuf = ''
	let eventFieldOther = false
	// A substring can keep an entire decoded chunk (including skipped comments)
	// alive. Own the UTF-16 code units to preserve split surrogate pairs and
	// bound the retained storage even for one-character fragments.
	let data: Buffer | null = null
	let dataChars = 0
	let hasData = false

	function clearBuffers() {
		data = null
		dataChars = 0
		fieldName = ''
		eventFieldBuf = ''
		eventFieldOther = false
		eventType = ''
		hasData = false
	}

	function degrade(reason: SseGuardFailureReason) {
		degraded = true
		degradedReason = reason
		clearBuffers()
		pendingIds.clear()
	}

	for (const id of requestIds) {
		if (!isValidJsonRpcRequestId(id)) continue
		if (typeof id === 'string' && id.length > limits.maxRequestIdLength) {
			degrade('tracking_degraded_pending_id_limit')
			break
		}
		pendingIds.set(requestIdKey(id), id)
		if (pendingIds.size > limits.maxTrackedRequestIds) {
			degrade('tracking_degraded_pending_id_limit')
			break
		}
	}

	function appendData(chunk: string): boolean {
		if (dataChars + chunk.length > limits.maxEventDataChars) {
			degrade('tracking_degraded_oversized_event')
			return false
		}
		const end = (dataChars + chunk.length) * 2
		if (!data || data.length < end) {
			const capacity = Math.max(end, data ? data.length * 2 : 512)
			const next = Buffer.alloc(
				Math.min(capacity, limits.maxEventDataChars * 2),
			)
			data?.copy(next, 0, 0, dataChars * 2)
			data = next
		}
		data.write(chunk, dataChars * 2, 'utf16le')
		dataChars += chunk.length
		return true
	}

	function applySingleJsonRpcMessage(msg: unknown): boolean {
		if (!isRecord(msg) || msg['jsonrpc'] !== '2.0') return false

		const hasMethod = typeof msg['method'] === 'string'
		const hasResult = 'result' in msg
		const hasError = 'error' in msg

		if (hasMethod) {
			// Notification or server-to-client request: valid, does not answer a client request.
			return !hasResult && !hasError
		}

		// JSON-RPC 2.0 response must have exactly one of result or error.
		if (hasResult === hasError) return false
		if (hasError && !isJsonRpcErrorObject(msg['error'])) return false

		const id = msg['id']
		if (id === null) {
			return hasError
		}
		if (!isValidJsonRpcRequestId(id)) return false

		pendingIds.delete(requestIdKey(id))
		return true
	}

	function applyJsonRpcPayload(parsed: unknown): boolean {
		if (Array.isArray(parsed)) {
			if (parsed.length === 0) return false
			for (const item of parsed) {
				if (!applySingleJsonRpcMessage(item)) return false
			}
			return true
		}
		return applySingleJsonRpcMessage(parsed)
	}

	function dispatchEvent() {
		const shouldInspect =
			hasData && (eventType === '' || eventType === MESSAGE_EVENT_TYPE)
		const joined =
			shouldInspect && data ? data.toString('utf16le', 0, dataChars * 2) : ''
		clearBuffers()
		inUnfinishedEvent = false

		if (!shouldInspect || pendingIds.size === 0) return
		if (joined.trim().length === 0) return

		const parsed = parseJsonText(joined)
		if (parsed.kind !== 'ok') {
			degrade('tracking_degraded_malformed_json')
			return
		}
		if (!applyJsonRpcPayload(parsed.value)) {
			degrade('tracking_degraded_malformed_json')
		}
	}

	function feed(text: string): void {
		if (degraded || pendingIds.size === 0 || text.length === 0) return

		const len = text.length
		let i = 0

		while (i < len && !degraded && pendingIds.size > 0) {
			if (pendingCr) {
				pendingCr = false
				if (text.charCodeAt(i) === 10) {
					i++
					continue
				}
			}

			const ch = text.charCodeAt(i)

			if (lineState === 'start') {
				if (ch === 10) {
					dispatchEvent()
					i++
				} else if (ch === 13) {
					dispatchEvent()
					pendingCr = true
					i++
				} else if (ch === 58) {
					// Comment line: ignored without marking an unfinished event.
					lineState = 'discard_line'
					currentField = 'other'
					inUnfinishedLine = true
					i++
				} else {
					lineState = 'field_name'
					fieldName = ''
					inUnfinishedLine = true
					inUnfinishedEvent = true
				}
				continue
			}

			if (lineState === 'field_name') {
				const start = i
				while (i < len) {
					const c = text.charCodeAt(i)
					if (c === 10 || c === 13 || c === 58) break
					i++
				}
				if (fieldName.length + (i - start) > limits.maxLinePrefixChars) {
					fieldName = ''
					currentField = 'other'
					lineState = 'discard_line'
					continue
				}
				for (let j = start; j < i; j++) fieldName += text.charAt(j)

				if (i < len) {
					const delim = text.charCodeAt(i)
					if (delim === 58) {
						i++
						if (fieldName === 'data') {
							currentField = 'data'
							if (hasData && !appendData('\n')) return
							hasData = true
							lineState = 'after_colon'
						} else if (fieldName === 'event') {
							currentField = 'event'
							eventFieldBuf = ''
							eventFieldOther = false
							lineState = 'after_colon'
						} else {
							currentField = 'other'
							lineState = 'discard_line'
						}
						fieldName = ''
					} else {
						// Field with no colon has an empty string value.
						if (fieldName === 'data') {
							if (hasData && !appendData('\n')) return
							hasData = true
						} else if (fieldName === 'event') {
							eventType = ''
						}
						fieldName = ''
						lineState = 'start'
						inUnfinishedLine = false
						if (delim === 13) pendingCr = true
						i++
					}
				}
				continue
			}

			if (lineState === 'after_colon') {
				if (ch === 32) {
					lineState = 'value'
					i++
				} else if (ch === 10 || ch === 13) {
					if (currentField === 'event') {
						eventType = ''
						eventFieldBuf = ''
						eventFieldOther = false
					}
					currentField = 'other'
					lineState = 'start'
					inUnfinishedLine = false
					if (ch === 13) pendingCr = true
					i++
				} else {
					lineState = 'value'
				}
				continue
			}

			if (lineState === 'value') {
				const start = i
				while (i < len) {
					const c = text.charCodeAt(i)
					if (c === 10 || c === 13) break
					i++
				}
				const part = text.slice(start, i)
				if (part.length > 0) {
					if (currentField === 'data') {
						if (!appendData(part)) return
					} else if (currentField === 'event' && !eventFieldOther) {
						if (
							eventFieldBuf.length + part.length >
							MESSAGE_EVENT_TYPE.length
						) {
							eventFieldOther = true
							eventFieldBuf = ''
							lineState = 'discard_line'
							continue
						}
						eventFieldBuf += part
					}
				}

				if (i < len) {
					const eol = text.charCodeAt(i)
					if (currentField === 'event') {
						eventType = eventFieldOther ? OTHER_EVENT_TYPE : eventFieldBuf
						eventFieldBuf = ''
						eventFieldOther = false
					}
					currentField = 'other'
					lineState = 'start'
					inUnfinishedLine = false
					if (eol === 13) pendingCr = true
					i++
				}
				continue
			}

			// lineState === 'discard_line'
			while (i < len) {
				const c = text.charCodeAt(i)
				if (c === 10 || c === 13) break
				i++
			}
			if (i < len) {
				const eol = text.charCodeAt(i)
				if (currentField === 'event') {
					eventType = OTHER_EVENT_TYPE
					eventFieldBuf = ''
					eventFieldOther = false
				}
				currentField = 'other'
				lineState = 'start'
				inUnfinishedLine = false
				if (eol === 13) pendingCr = true
				i++
			}
		}
	}

	return {
		feed,
		get degraded() {
			return degraded
		},
		get degradedReason() {
			return degradedReason
		},
		get pendingCount() {
			return pendingIds.size
		},
		get retainedChars() {
			return (
				dataChars + fieldName.length + eventFieldBuf.length + eventType.length
			)
		},
		hasUnfinishedData() {
			return inUnfinishedLine || inUnfinishedEvent
		},
		getPendingIds() {
			return Array.from(pendingIds.values())
		},
		reset() {
			clearBuffers()
			pendingIds.clear()
			lineState = 'start'
			currentField = 'other'
			pendingCr = false
			inUnfinishedLine = false
			inUnfinishedEvent = false
		},
	}
}

function classifyUpstreamReadError(error: unknown): SseGuardFailureReason {
	if (error instanceof DOMException && error.name === 'AbortError') {
		return 'upstream_read_aborted'
	}
	if (error instanceof TypeError) {
		return 'upstream_read_type_error'
	}
	return 'upstream_read_failed'
}

function reportGuardDiagnostic(
	label: string,
	reason: SseGuardFailureReason,
	diagnostics: Pick<Console, 'info'> = console,
): { ok: true } | { ok: false; kind: 'diagnostics_failed' } {
	try {
		reportHandledError(label, reason, diagnostics)
		return { ok: true }
	} catch {
		return { ok: false, kind: 'diagnostics_failed' }
	}
}

/**
 * Wraps a legacy-lane SSE `Response` so that every JSON-RPC request ID
 * from the original POST body receives a protocol-appropriate `-32603`
 * error frame if the upstream stream ends unambiguously without answering it.
 *
 * **Why this exists:** the agents SDK's WebSocket-to-SSE bridge closes the
 * writer silently when the Durable Object WebSocket drops (edge timeout,
 * DO reset, transport.send failure). The MCP SDK's `Protocol._onrequest`
 * promise chain swallows the send error via `_onerror` (log-only), so no
 * JSON-RPC response ever reaches the client — the client sees "SSE stream
 * ended without a response".
 *
 * **Conservative degradation:** original upstream bytes, response metadata,
 * streaming, client-paced backpressure, and cancellation are preserved. If
 * tracking becomes unreliable (pending ID limits exceeded, oversized `message`
 * event exceeding `maxEventDataChars`, malformed JSON/JSON-RPC in a `message`
 * event, or stream ending mid-line/mid-event), the guard stops injecting
 * synthetic frames rather than risking a duplicate terminal answer, splicing
 * into an unfinished event, or inadvertently dispatching a partial event.
 *
 * Only 200 SSE streaming responses to POST requests with tracked IDs are
 * guarded; every other shape (non-200, non-SSE, non-POST, empty IDs) passes
 * through unchanged.
 * Remove when: MCP protocol metrics show no 2025-era lane traffic.
 */
export function guardLegacyLaneSseResponse(
	requestIds: Array<string | number>,
	response: Response,
	options: GuardLegacyLaneSseOptions = {},
): Response {
	if (
		requestIds.length === 0 ||
		response.status !== 200 ||
		!response.body ||
		!isEventStreamContentType(response.headers.get('Content-Type'))
	) {
		return response
	}

	const limits = resolveLimits(options.limits)
	const diagnostics = options.diagnostics ?? console
	const tracker = createSseResponseTracker(requestIds, limits)

	if (tracker.degraded) {
		if (tracker.degradedReason) {
			reportGuardDiagnostic(
				'guard-sse-response-tracking-degraded',
				tracker.degradedReason,
				diagnostics,
			)
		}
		return response
	}

	if (tracker.pendingCount === 0) {
		return response
	}

	const reader = response.body.getReader()
	const encoder = new TextEncoder()
	const decoder = new TextDecoder('utf-8')

	let cancelled = false
	let reportedDegradation = false
	let syntheticQueue: Array<Uint8Array> | null = null
	let syntheticIndex = 0

	function maybeReportDegradation() {
		if (!reportedDegradation && tracker.degraded && tracker.degradedReason) {
			reportedDegradation = true
			reportGuardDiagnostic(
				'guard-sse-response-tracking-degraded',
				tracker.degradedReason,
				diagnostics,
			)
		}
	}

	function enqueueNextSyntheticFrame(
		controller: ReadableStreamDefaultController<Uint8Array>,
	) {
		if (cancelled || !syntheticQueue) return
		if (syntheticIndex < syntheticQueue.length) {
			const frame = syntheticQueue[syntheticIndex]!
			syntheticIndex++
			controller.enqueue(frame)
			if (syntheticIndex >= syntheticQueue.length) {
				syntheticQueue = null
				controller.close()
			}
			return
		}
		syntheticQueue = null
		controller.close()
	}

	async function finishStream(
		controller: ReadableStreamDefaultController<Uint8Array>,
	) {
		if (cancelled) return
		maybeReportDegradation()
		if (tracker.degraded) {
			tracker.reset()
			controller.close()
			return
		}
		const remaining = tracker.getPendingIds()
		if (remaining.length === 0) {
			tracker.reset()
			controller.close()
			return
		}
		if (tracker.hasUnfinishedData()) {
			reportGuardDiagnostic(
				'guard-sse-response-unclean-end',
				'unclean_stream_end',
				diagnostics,
			)
			tracker.reset()
			controller.close()
			return
		}

		const message = options.production
			? await withIncidentNote(ORPHANED_REQUEST_ERROR_MESSAGE)
			: ORPHANED_REQUEST_ERROR_MESSAGE
		if (cancelled) return
		const frames: Array<Uint8Array> = []
		let totalBytes = 0
		for (const id of remaining) {
			const encoded = encoder.encode(formatSseErrorFrame(id, message))
			if (totalBytes + encoded.byteLength > limits.maxSyntheticOutputBytes) {
				reportGuardDiagnostic(
					'guard-sse-response-synthetic-limit',
					'synthetic_output_limit_exceeded',
					diagnostics,
				)
				break
			}
			totalBytes += encoded.byteLength
			frames.push(encoded)
		}
		tracker.reset()

		if (frames.length === 0) {
			controller.close()
			return
		}
		syntheticQueue = frames
		syntheticIndex = 0
		enqueueNextSyntheticFrame(controller)
	}

	async function readUpstreamChunk(): Promise<
		| { kind: 'ok'; done: boolean; value: Uint8Array | undefined }
		| { kind: 'error'; reason: SseGuardFailureReason }
	> {
		try {
			const { done, value } = await reader.read()
			return { kind: 'ok', done, value }
		} catch (error) {
			return { kind: 'error', reason: classifyUpstreamReadError(error) }
		}
	}

	const guarded = new ReadableStream<Uint8Array>(
		{
			async pull(controller) {
				if (cancelled) return
				if (syntheticQueue) {
					enqueueNextSyntheticFrame(controller)
					return
				}
				const readResult = await readUpstreamChunk()
				if (cancelled) return
				if (readResult.kind === 'error') {
					reportGuardDiagnostic(
						'guard-sse-response-upstream-read',
						readResult.reason,
						diagnostics,
					)
					if (!tracker.degraded) {
						const trailing = decoder.decode()
						if (trailing.length > 0) {
							tracker.feed(trailing)
						}
					}
					await finishStream(controller)
					return
				}
				if (readResult.done) {
					if (!tracker.degraded) {
						const trailing = decoder.decode()
						if (trailing.length > 0) {
							tracker.feed(trailing)
						}
					}
					await finishStream(controller)
					return
				}

				const value = readResult.value
				if (value) {
					for (
						let start = 0;
						start < value.byteLength;
						start += decodeChunkBytes
					) {
						if (tracker.degraded || tracker.pendingCount === 0) break
						const bytes = value.subarray(start, start + decodeChunkBytes)
						tracker.feed(decoder.decode(bytes, { stream: true }))
						maybeReportDegradation()
					}
					controller.enqueue(value)
				}
			},
			cancel(reason) {
				cancelled = true
				syntheticQueue = null
				tracker.reset()
				// A failed cancel only means the upstream is already gone.
				return reader.cancel(reason).catch(() => {})
			},
		},
		{ highWaterMark: 0 },
	)

	return new Response(guarded, {
		status: response.status,
		statusText: response.statusText,
		headers: response.headers,
	})
}

function formatSseErrorFrame(id: string | number, message: string): string {
	const payload = {
		jsonrpc: '2.0' as const,
		id,
		error: {
			code: -32603,
			message,
		},
	}
	return `event: message\ndata: ${JSON.stringify(payload)}\n\n`
}
