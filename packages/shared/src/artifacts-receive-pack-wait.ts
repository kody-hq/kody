// effect-edge: ReadableStream pull/cancel callbacks must return Promises
import * as Clock from 'effect/Clock'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import { runEdge } from './effect/edge.ts'
import { legacy } from './effect/legacy.ts'
import { outbound, outboundCause } from './effect/outbound.ts'

/**
 * Bounded wait helpers for Cloudflare Artifacts receive-pack lock contention.
 *
 * Artifacts serializes receive-pack per repository and reports
 * `artifacts_git_receive_pack_busy` when another pack is in flight, either as
 * an HTTP error body or in-band as HTTP 200 with a sideband fatal (band 3)
 * pkt-line. Kody's smart-HTTP proxy holds the client connection and retries
 * upstream instead of rejecting immediately. The isolate-local FIFO gate keeps
 * same-isolate waiters ordered; `RepoPushQueueV1` (kody-push-queue) provides
 * global per-repo FIFO for flagged repos.
 */

/** Total wall time spent waiting/retrying busy before returning 503. */
export const artifactsReceivePackWaitBudgetMs = 45_000

/**
 * Backoff steps between busy retries (full jitter applied per step).
 * Kept short so a free lock is claimed quickly under multi-agent push storms.
 */
export const artifactsReceivePackBusyBackoffMs = [
	50, 100, 200, 400, 800, 1_600, 3_200,
] as const

export const artifactsReceivePackBodyLimitBytes = 40 * 1024 * 1024

/** Upstream Artifacts lock-contention code observed on concurrent receive-pack. */
export const artifactsGitReceivePackBusyCode = 'artifacts_git_receive_pack_busy'
export const artifactsReceivePackBusyRetryAfterSeconds = 5
export const repositoryBusyRetryMessage = 'repository busy, retry'

export class ReceivePackWaitTimeoutError extends Error {
	constructor(message = 'receive-pack wait timed out') {
		super(message)
		this.name = 'ReceivePackWaitTimeoutError'
	}
}

export class ReceivePackBodyTooLargeError extends Error {
	constructor(limitBytes: number) {
		super(`receive-pack body exceeds ${limitBytes} byte buffer limit`)
		this.name = 'ReceivePackBodyTooLargeError'
	}
}

export class ReceivePackBodyTimeoutError extends Error {
	constructor(message = 'receive-pack body read timed out') {
		super(message)
		this.name = 'ReceivePackBodyTimeoutError'
	}
}

type GateWaiter = { granted: boolean; grant: () => void }

type GateEntry = {
	running: boolean
	queue: Array<GateWaiter>
}

/** Isolate-local FIFO gates keyed by artifact source id (or equivalent). */
const receivePackGates = new Map<string, GateEntry>()

function getGate(key: string): GateEntry {
	const existing = receivePackGates.get(key)
	if (existing) return existing
	const created: GateEntry = { running: false, queue: [] }
	receivePackGates.set(key, created)
	return created
}

/**
 * Acquire exclusive access for `key` in FIFO order. Fails with
 * `ReceivePackWaitTimeoutError` when `timeoutMs` elapses before the turn.
 */
export const acquireReceivePackGate = (
	key: string,
	timeoutMs: number,
): Effect.Effect<void, ReceivePackWaitTimeoutError> =>
	Effect.suspend(() => {
		const gate = getGate(key)
		if (!gate.running && gate.queue.length === 0) {
			gate.running = true
			return Effect.void
		}
		return Effect.callback<void>((resume) => {
			const waiter: GateWaiter = {
				granted: false,
				grant: () => {
					waiter.granted = true
					resume(Effect.void)
				},
			}
			gate.queue.push(waiter)
			return Effect.sync(() => {
				if (waiter.granted) {
					releaseReceivePackGate(key)
					return
				}
				const index = gate.queue.indexOf(waiter)
				if (index >= 0) gate.queue.splice(index, 1)
				if (gate.queue.length === 0 && !gate.running) {
					receivePackGates.delete(key)
				}
			})
		}).pipe(
			Effect.timeoutOrElse({
				duration: Duration.millis(Math.max(0, timeoutMs)),
				orElse: () => Effect.fail(new ReceivePackWaitTimeoutError()),
			}),
		)
	})

export function releaseReceivePackGate(key: string) {
	const gate = receivePackGates.get(key)
	if (!gate) return
	const next = gate.queue.shift()
	if (next) {
		gate.running = true
		next.grant()
		return
	}
	gate.running = false
	receivePackGates.delete(key)
}

/**
 * Run `fn` while holding the per-key FIFO gate. Always releases once the turn
 * was acquired, including when `fn` fails.
 */
export const withReceivePackGate = <T>(
	key: string,
	timeoutMs: number,
	fn: () => Promise<T>,
): Effect.Effect<T, unknown> =>
	Effect.acquireUseRelease(
		acquireReceivePackGate(key, timeoutMs),
		() => legacy('artifacts-receive-pack.gated', fn),
		() => Effect.sync(() => releaseReceivePackGate(key)),
	)

export function computeReceivePackBusyBackoffMs(
	attemptIndex: number,
	backoffMs: ReadonlyArray<number> = artifactsReceivePackBusyBackoffMs,
	random: () => number = Math.random,
) {
	const capped =
		backoffMs[Math.min(attemptIndex, backoffMs.length - 1)] ??
		backoffMs[backoffMs.length - 1] ??
		50
	// `Math.random` is in [0, 1); clamp so injectable RNGs cannot exceed the step.
	const unit = Math.min(Math.max(random(), 0), 0.999_999_999)
	return Math.floor(unit * (capped + 1))
}

export const defaultReceivePackSleep = (ms: number) =>
	Effect.sleep(Duration.millis(ms))

const streamCall = <A>(operation: string, call: () => PromiseLike<A>) =>
	outbound(operation, call, { timeout: Duration.infinity }).pipe(
		Effect.mapError(outboundCause),
	)

const releaseReaderLock = (reader: ReadableStreamDefaultReader<Uint8Array>) =>
	Result.isSuccess(Result.try(() => reader.releaseLock()))

/**
 * Buffer a request body up to `limitBytes` so receive-pack can be retried on
 * Artifacts busy. Fails with `ReceivePackBodyTooLargeError` when the stream
 * exceeds the limit.
 */
export const readReceivePackBodyWithLimit = Effect.fn(
	'artifacts-receive-pack.readReceivePackBodyWithLimit',
)(function* (
	body: ReadableStream<Uint8Array> | null,
	limitBytes = artifactsReceivePackBodyLimitBytes,
	timeoutMs?: number,
): Effect.fn.Return<Uint8Array, unknown> {
	if (!body) return new Uint8Array()
	const reader = body.getReader()
	const cancelQuietly = streamCall('artifacts-receive-pack.bodyCancel', () =>
		reader.cancel(),
	).pipe(Effect.ignore)
	const chunks: Array<Uint8Array> = []
	let total = 0
	const readAll = Effect.gen(function* () {
		for (;;) {
			const { done, value } = yield* streamCall(
				'artifacts-receive-pack.bodyRead',
				() => reader.read(),
			)
			if (done) return
			total += value.byteLength
			if (total > limitBytes) {
				yield* cancelQuietly
				return yield* Effect.fail(new ReceivePackBodyTooLargeError(limitBytes))
			}
			chunks.push(value)
		}
	})
	// Bound the whole read so a stalled upload cannot hold the gate forever.
	const bounded =
		timeoutMs === undefined
			? readAll
			: readAll.pipe(
					Effect.timeoutOrElse({
						duration: Duration.millis(Math.max(0, timeoutMs)),
						orElse: () =>
							cancelQuietly.pipe(
								Effect.andThen(Effect.fail(new ReceivePackBodyTimeoutError())),
							),
					}),
				)
	yield* bounded.pipe(
		Effect.ensuring(Effect.sync(() => releaseReaderLock(reader))),
	)
	if (chunks.length === 0) return new Uint8Array()
	if (chunks.length === 1) return chunks[0]!
	const merged = new Uint8Array(total)
	let offset = 0
	for (const chunk of chunks) {
		merged.set(chunk, offset)
		offset += chunk.byteLength
	}
	return merged
})

/** Floor for how long a 2xx result may take to show its first pkt-line. */
export const receivePackInBandSniffMinTimeoutMs = 30_000

/**
 * Call `send` until it returns a non-busy response or the wait budget expires.
 * Busy response bodies are consumed via `readBusyBody` before the next attempt.
 * Each attempt gets its own signal, aborted once that attempt is judged busy,
 * so a busy attempt's upload never overlaps the retry.
 */
export const waitOutReceivePackBusy = Effect.fn(
	'artifacts-receive-pack.waitOutReceivePackBusy',
)(function* (input: {
	deadlineMs: number
	send: (attempt: number, signal: AbortSignal) => Promise<Response>
	isBusy: (response: Response, bodyText: string) => boolean
	readBusyBody: (response: Response) => Promise<string>
	backoffMs?: ReadonlyArray<number>
	sleep?: (ms: number) => Promise<void>
	now?: () => number
	random?: () => number
}): Effect.fn.Return<
	{ kind: 'response'; response: Response } | { kind: 'timeout' },
	unknown
> {
	const backoffMs = input.backoffMs ?? artifactsReceivePackBusyBackoffMs
	const injectedSleep = input.sleep
	const sleep = (ms: number) =>
		injectedSleep
			? legacy('artifacts-receive-pack.sleep', () => injectedSleep(ms))
			: defaultReceivePackSleep(ms)
	const injectedNow = input.now
	const now = injectedNow ? Effect.sync(injectedNow) : Clock.currentTimeMillis
	const random = input.random ?? Math.random

	for (let attempt = 0; ; attempt += 1) {
		// Never start a new upstream attempt once the wait budget is spent (e.g.
		// the gate turn arrived right at the deadline). An attempt already in
		// flight is not aborted: cancelling a partially-applied pack is worse.
		if ((yield* now) >= input.deadlineMs) {
			return { kind: 'timeout' }
		}
		const attemptController = new AbortController()
		const response = yield* legacy('artifacts-receive-pack.send', () =>
			input.send(attempt, attemptController.signal),
		)
		if (response.ok) {
			// Artifacts reports lock contention in-band: HTTP 200 whose
			// receive-pack result is a sideband fatal (band 3) busy packet.
			const sniffed = yield* sniffInBandReceivePackBusy(response, {
				timeoutMs: Math.max(
					input.deadlineMs - (yield* now),
					receivePackInBandSniffMinTimeoutMs,
				),
			})
			if (!sniffed.busy) {
				return { kind: 'response', response: sniffed.response }
			}
		} else {
			const bodyText = yield* legacy(
				'artifacts-receive-pack.readBusyBody',
				() => input.readBusyBody(response),
			)
			if (!input.isBusy(response, bodyText)) {
				return {
					kind: 'response',
					response: new Response(bodyText, {
						status: response.status,
						statusText: response.statusText,
						headers: response.headers,
					}),
				}
			}
		}
		attemptController.abort()
		const remaining = input.deadlineMs - (yield* now)
		if (remaining <= 0) {
			return { kind: 'timeout' }
		}
		const delay = Math.min(
			remaining,
			computeReceivePackBusyBackoffMs(attempt, backoffMs, random),
		)
		if (delay > 0) {
			yield* sleep(delay)
		}
		if ((yield* now) >= input.deadlineMs) {
			return { kind: 'timeout' }
		}
	}
})

export const plainRepoGitHttpErrorBodyReadLimitBytes = 64 * 1024

/** Read up to `limitBytes` of an error response for busy-code sniffing. */
export const readCappedResponseText = Effect.fn(
	'artifacts-receive-pack.readCappedResponseText',
)(function* (
	response: Response,
	limitBytes = plainRepoGitHttpErrorBodyReadLimitBytes,
) {
	if (!response.body) return ''
	const reader = response.body.getReader()
	const decoder = new TextDecoder()
	let result = ''
	let totalBytes = 0
	const readLoop = Effect.gen(function* () {
		while (totalBytes < limitBytes) {
			const chunk = yield* Effect.result(
				streamCall('artifacts-receive-pack.errorBodyRead', () => reader.read()),
			)
			// Partial body is still useful when the upstream stream errors mid-read.
			if (Result.isFailure(chunk)) break
			if (chunk.success.done) break
			totalBytes += chunk.success.value.byteLength
			result += decoder.decode(chunk.success.value, { stream: true })
		}
	})
	yield* readLoop.pipe(
		Effect.ensuring(
			Effect.suspend(() =>
				releaseReaderLock(reader)
					? Effect.void
					: streamCall('artifacts-receive-pack.errorBodyCancel', () =>
							reader.cancel(),
						).pipe(Effect.ignore),
			),
		),
	)
	return result
})

/** Prefix of a 2xx receive-pack result inspected for an in-band busy packet. */
export const receivePackInBandSniffLimitBytes = 64 * 1024

const busyPacketBytes = new TextEncoder().encode(
	artifactsGitReceivePackBusyCode,
)

type PktLineScan =
	| { kind: 'busy' }
	| { kind: 'not-busy' }
	| { kind: 'need-more' }

function containsBytes(haystack: Uint8Array, needle: Uint8Array) {
	outer: for (let i = 0; i + needle.length <= haystack.length; i += 1) {
		for (let j = 0; j < needle.length; j += 1) {
			if (haystack[i + j] !== needle[j]) continue outer
		}
		return true
	}
	return false
}

function parseHexLength(bytes: Uint8Array, offset: number) {
	let value = 0
	for (let i = 0; i < 4; i += 1) {
		const code = bytes[offset + i]!
		const digit =
			code >= 0x30 && code <= 0x39
				? code - 0x30
				: code >= 0x61 && code <= 0x66
					? code - 0x57
					: code >= 0x41 && code <= 0x46
						? code - 0x37
						: -1
		if (digit < 0) return null
		value = value * 16 + digit
	}
	return value
}

/**
 * Scan leading pkt-lines of a receive-pack result. Busy is a band-3 (fatal)
 * or `ERR ` packet carrying the Artifacts busy code; band-2 progress is
 * skipped; any other packet means the push was accepted for processing.
 */
export function scanReceivePackResultForBusy(bytes: Uint8Array): PktLineScan {
	let offset = 0
	while (offset + 4 <= bytes.length) {
		const length = parseHexLength(bytes, offset)
		if (length === null) return { kind: 'not-busy' }
		if (length < 4) {
			// flush / delim / response-end: the result ended without busy.
			return { kind: 'not-busy' }
		}
		if (offset + length > bytes.length) return { kind: 'need-more' }
		const payload = bytes.subarray(offset + 4, offset + length)
		const band = payload[0]
		if (band === 2) {
			offset += length
			continue
		}
		const isFatal =
			band === 3 ||
			(payload.length >= 4 &&
				payload[0] === 0x45 &&
				payload[1] === 0x52 &&
				payload[2] === 0x52 &&
				payload[3] === 0x20)
		return isFatal && containsBytes(payload, busyPacketBytes)
			? { kind: 'busy' }
			: { kind: 'not-busy' }
	}
	return { kind: 'need-more' }
}

function concatBytes(chunks: Array<Uint8Array>, total: number) {
	if (chunks.length === 1) return chunks[0]!
	const merged = new Uint8Array(total)
	let offset = 0
	for (const chunk of chunks) {
		merged.set(chunk, offset)
		offset += chunk.byteLength
	}
	return merged
}

/**
 * Inspect the head of a 2xx receive-pack result for an in-band busy packet.
 * Non-busy results are returned with an equivalent body (sniffed prefix plus
 * the untouched remainder of the upstream stream). When the first decisive
 * packet does not arrive within `timeoutMs`, the result is passed through as
 * not busy so a stalled upstream never holds the caller's FIFO turn.
 */
export const sniffInBandReceivePackBusy = Effect.fn(
	'artifacts-receive-pack.sniffInBandReceivePackBusy',
)(function* (
	response: Response,
	options: { limitBytes?: number; timeoutMs?: number } = {},
): Effect.fn.Return<
	{ busy: true } | { busy: false; response: Response },
	unknown
> {
	if (!response.body) return { busy: false, response }
	const limitBytes = options.limitBytes ?? receivePackInBandSniffLimitBytes
	const reader = response.body.getReader()
	const chunks: Array<Uint8Array> = []
	let total = 0
	let done = false
	let verdict: PktLineScan = { kind: 'need-more' }
	let pendingRead: Promise<ReadableStreamReadResult<Uint8Array>> | null = null
	const sniff = Effect.gen(function* () {
		while (verdict.kind === 'need-more' && total < limitBytes) {
			const read = reader.read()
			pendingRead = read
			const result = yield* streamCall(
				'artifacts-receive-pack.sniffRead',
				() => read,
			)
			pendingRead = null
			if (result.done) {
				done = true
				return
			}
			chunks.push(result.value)
			total += result.value.byteLength
			verdict = scanReceivePackResultForBusy(concatBytes(chunks, total))
		}
	})
	yield* options.timeoutMs === undefined
		? sniff
		: sniff.pipe(
				Effect.timeoutOrElse({
					duration: Duration.millis(Math.max(0, options.timeoutMs)),
					orElse: () => Effect.void,
				}),
			)
	if ((verdict as PktLineScan).kind === 'busy') {
		// busy body already consumed or upstream closed
		yield* streamCall('artifacts-receive-pack.sniffCancel', () =>
			reader.cancel(),
		).pipe(Effect.ignore)
		return { busy: true }
	}
	const prefix = concatBytes(chunks, total)
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			if (prefix.byteLength > 0) controller.enqueue(prefix)
			if (done) controller.close()
		},
		pull: (controller) =>
			runEdge(
				Effect.gen(function* () {
					const read = pendingRead ?? reader.read()
					pendingRead = null
					const result = yield* streamCall(
						'artifacts-receive-pack.bodyPull',
						() => read,
					)
					if (result.done) {
						controller.close()
						return
					}
					controller.enqueue(result.value)
				}),
			),
		cancel: (reason) =>
			runEdge(
				streamCall('artifacts-receive-pack.bodyCancel', () =>
					reader.cancel(reason),
				),
			),
	})
	return {
		busy: false,
		response: new Response(body, {
			status: response.status,
			statusText: response.statusText,
			headers: response.headers,
		}),
	}
})

export function isArtifactsGitReceivePackBusyResponse(input: {
	status: number
	bodyText: string
}) {
	if (input.status >= 200 && input.status < 300) return false
	return input.bodyText.includes(artifactsGitReceivePackBusyCode)
}

export function repositoryBusyRetryResponse(
	retryAfterSeconds = artifactsReceivePackBusyRetryAfterSeconds,
) {
	return new Response(repositoryBusyRetryMessage, {
		status: 503,
		headers: {
			'Cache-Control': 'no-store',
			'Content-Type': 'text/plain; charset=utf-8',
			'Retry-After': String(retryAfterSeconds),
		},
	})
}
