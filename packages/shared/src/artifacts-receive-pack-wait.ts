import { artifactsLimits } from './artifacts-limits.ts'

/**
 * Bounded wait helpers for Cloudflare Artifacts receive-pack lock contention.
 *
 * Artifacts serializes receive-pack per repository and reports
 * `artifacts_git_receive_pack_busy` when another pack is in flight, either as
 * an HTTP error body or in-band as HTTP 200 with a sideband fatal (band 3)
 * pkt-line. `RepoPushQueueV1` (kody-push-queue) sends one push per repo at a
 * time and uses these helpers to retry upstream instead of rejecting
 * immediately.
 */

/**
 * Backoff steps between busy retries (full jitter applied per step).
 * Kept short so a free lock is claimed quickly under multi-agent push storms.
 */
export const artifactsReceivePackBusyBackoffMs = [
	50, 100, 200, 400, 800, 1_600, 3_200,
] as const

/** Artifacts limits the entire push, including ref updates. Large packs stream from DO storage. */
export const artifactsReceivePackBodyLimitBytes = artifactsLimits.pushBytes

/** Upstream Artifacts lock-contention code observed on concurrent receive-pack. */
export const artifactsGitReceivePackBusyCode = 'artifacts_git_receive_pack_busy'
export const artifactsReceivePackBusyRetryAfterSeconds = 5
export const repositoryBusyRetryMessage = 'repository busy, retry'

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

export function defaultReceivePackSleep(ms: number) {
	return new Promise<void>((resolve) => setTimeout(resolve, ms))
}

/** Floor for how long a 2xx result may take to show its first pkt-line. */
export const receivePackInBandSniffMinTimeoutMs = 30_000

/**
 * Call `send` until it returns a non-busy response or the wait budget expires.
 * Busy response bodies are consumed via `readBusyBody` before the next attempt.
 * Each attempt gets its own signal, aborted once that attempt is judged busy,
 * so a busy attempt's upload never overlaps the retry.
 */
export async function waitOutReceivePackBusy(input: {
	deadlineMs: number
	send: (attempt: number, signal: AbortSignal) => Promise<Response>
	isBusy: (response: Response, bodyText: string) => boolean
	readBusyBody: (response: Response) => Promise<string>
	backoffMs?: ReadonlyArray<number>
	sleep?: (ms: number) => Promise<void>
	now?: () => number
	random?: () => number
}): Promise<{ kind: 'response'; response: Response } | { kind: 'timeout' }> {
	const backoffMs = input.backoffMs ?? artifactsReceivePackBusyBackoffMs
	const sleep = input.sleep ?? defaultReceivePackSleep
	const now = input.now ?? Date.now
	const random = input.random ?? Math.random

	for (let attempt = 0; ; attempt += 1) {
		// Never start a new upstream attempt once the wait budget is spent (e.g.
		// the queue turn arrived right at the deadline). An attempt already in
		// flight is not aborted: cancelling a partially-applied pack is worse.
		if (now() >= input.deadlineMs) {
			return { kind: 'timeout' }
		}
		const attemptController = new AbortController()
		const response = await input.send(attempt, attemptController.signal)
		if (response.ok) {
			// Artifacts reports lock contention in-band: HTTP 200 whose
			// receive-pack result is a sideband fatal (band 3) busy packet.
			const sniffed = await sniffInBandReceivePackBusy(response, {
				timeoutMs: Math.max(
					input.deadlineMs - now(),
					receivePackInBandSniffMinTimeoutMs,
				),
			})
			if (!sniffed.busy) {
				return { kind: 'response', response: sniffed.response }
			}
		} else {
			const bodyText = await input.readBusyBody(response)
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
		const remaining = input.deadlineMs - now()
		if (remaining <= 0) {
			return { kind: 'timeout' }
		}
		const delay = Math.min(
			remaining,
			computeReceivePackBusyBackoffMs(attempt, backoffMs, random),
		)
		if (delay > 0) {
			await sleep(delay)
		}
		if (now() >= input.deadlineMs) {
			return { kind: 'timeout' }
		}
	}
}

export const plainRepoGitHttpErrorBodyReadLimitBytes = 64 * 1024

/** Read up to `limitBytes` of an error response for busy-code sniffing. */
export async function readCappedResponseText(
	response: Response,
	limitBytes = plainRepoGitHttpErrorBodyReadLimitBytes,
): Promise<string> {
	if (!response.body) return ''
	const reader = response.body.getReader()
	const decoder = new TextDecoder()
	let result = ''
	let totalBytes = 0
	try {
		while (totalBytes < limitBytes) {
			let chunk: ReadableStreamReadResult<Uint8Array>
			try {
				chunk = await reader.read()
			} catch (error) {
				// Partial body is still useful when the upstream stream errors mid-read.
				console.info('read-capped-response-text-read', error)
				break
			}
			if (chunk.done) break
			totalBytes += chunk.value.byteLength
			result += decoder.decode(chunk.value, { stream: true })
		}
	} catch (error) {
		// Return whatever we sniffed before an unexpected failure.
		console.info('read-capped-response-text-decode', error)
	} finally {
		try {
			reader.releaseLock()
		} catch {
			try {
				await reader.cancel()
			} catch (error) {
				console.info('read-capped-response-text-cancel', error)
			}
		}
	}
	return result
}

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
export async function sniffInBandReceivePackBusy(
	response: Response,
	options: { limitBytes?: number; timeoutMs?: number } = {},
): Promise<{ busy: true } | { busy: false; response: Response }> {
	if (!response.body) return { busy: false, response }
	const limitBytes = options.limitBytes ?? receivePackInBandSniffLimitBytes
	const reader = response.body.getReader()
	const chunks: Array<Uint8Array> = []
	let total = 0
	let done = false
	let verdict: PktLineScan = { kind: 'need-more' }
	let timer: ReturnType<typeof setTimeout> | undefined
	const timedOut =
		options.timeoutMs === undefined
			? null
			: new Promise<'timeout'>((resolve) => {
					timer = setTimeout(
						() => resolve('timeout'),
						Math.max(0, options.timeoutMs ?? 0),
					)
				})
	let pendingRead: Promise<ReadableStreamReadResult<Uint8Array>> | null = null
	try {
		while (verdict.kind === 'need-more' && total < limitBytes) {
			const read = reader.read()
			const result = timedOut
				? await Promise.race([read, timedOut])
				: await read
			if (result === 'timeout') {
				pendingRead = read
				break
			}
			if (result.done) {
				done = true
				break
			}
			chunks.push(result.value)
			total += result.value.byteLength
			verdict = scanReceivePackResultForBusy(concatBytes(chunks, total))
		}
	} finally {
		if (timer !== undefined) clearTimeout(timer)
	}
	if (verdict.kind === 'busy') {
		try {
			await reader.cancel()
		} catch (error) {
			// busy body already consumed or upstream closed
			console.info('sniff-in-band-receive-pack-busy-cancel', error)
		}
		return { busy: true }
	}
	const prefix = concatBytes(chunks, total)
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			if (prefix.byteLength > 0) controller.enqueue(prefix)
			if (done) controller.close()
		},
		async pull(controller) {
			const read = pendingRead ?? reader.read()
			pendingRead = null
			const result = await read
			if (result.done) {
				controller.close()
				return
			}
			controller.enqueue(result.value)
		},
		async cancel(reason) {
			await reader.cancel(reason)
		},
	})
	return {
		busy: false,
		response: new Response(body, {
			status: response.status,
			statusText: response.statusText,
			headers: response.headers,
		}),
	}
}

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
