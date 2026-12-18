import {
	artifactsReceivePackBodyLimitBytes,
	artifactsReceivePackBusyBackoffMs,
	defaultReceivePackSleep,
	isArtifactsGitReceivePackBusyResponse,
	readCappedResponseText,
	waitOutReceivePackBusy,
} from '@kody-internal/shared/artifacts-receive-pack-wait.ts'
import {
	isRepoPushQueueUpstreamUrl,
	repoPushQueueAttemptsHeader,
	repoPushQueueBudgetMs,
	repoPushQueueChunkBytes,
	repoPushQueueDepthHeader,
	repoPushQueueInMemorySendBytes,
	repoPushQueueMaxEntries,
	repoPushQueueMaxQueuedBytes,
	repoPushQueueOutcomeHeader,
	repoPushQueuePathHeader,
	repoPushQueuePathQueued,
	repoPushQueuePositionHeader,
	repoPushQueueRetryAfterSeconds,
	repoPushQueueUpstreamHeader,
	repoPushQueueWaitMsHeader,
	repoPushQueueWallMsHeader,
} from '@kody-internal/shared/repo-push-queue-protocol.ts'
import {
	allReceivePackCommandsKnownStale,
	applyReportStatusToLandedRefs,
	buildStaleFetchFirstReportStatus,
	parseReceivePackCommands,
	receivePackCommandPrefixLimitBytes,
	type LandedRefState,
	type ReceivePackCommand,
} from './repo-push-queue-commands.ts'

/**
 * Pack bytes for queued pushes. Backed by Durable Object storage in
 * production. Only pack chunks are persisted: the caller's Artifacts token
 * stays in memory, so a reset instance cannot resume a stored push and
 * clears leftovers on start instead.
 */
export type RepoPushQueueStore = {
	putChunk(entryId: string, index: number, bytes: Uint8Array): Promise<void>
	getChunk(entryId: string, index: number): Promise<Uint8Array | undefined>
	deleteEntry(entryId: string, chunkCount: number): Promise<void>
	/** Resolves once earlier writes are durable. */
	sync(): Promise<void>
}

export type RepoPushQueueLimits = {
	budgetMs: number
	bodyLimitBytes: number
	chunkBytes: number
	maxEntries: number
	maxQueuedBytes: number
	inMemorySendBytes: number
	/**
	 * Grace past the push deadline for the in-flight Artifacts exchange
	 * (upload, response headers, and report-status body). A stalled upstream
	 * is aborted so the queue keeps moving.
	 */
	responseGraceMs: number
	busyBackoffMs: ReadonlyArray<number>
}

const defaultRepoPushQueueLimits: RepoPushQueueLimits = {
	budgetMs: repoPushQueueBudgetMs,
	bodyLimitBytes: artifactsReceivePackBodyLimitBytes,
	chunkBytes: repoPushQueueChunkBytes,
	maxEntries: repoPushQueueMaxEntries,
	maxQueuedBytes: repoPushQueueMaxQueuedBytes,
	inMemorySendBytes: repoPushQueueInMemorySendBytes,
	responseGraceMs: 120_000,
	busyBackoffMs: artifactsReceivePackBusyBackoffMs,
}

export type RepoPushQueueEvent = {
	event:
		| 'landed'
		| 'sent'
		| 'rejected'
		| 'stale'
		| 'timeout'
		| 'unavailable'
		| 'abandoned-cleanup-failed'
	entryId?: string
	bytes?: number
	position?: number
	waitMs?: number
	attempts?: number
	status?: number
	outcome?: string
}

export type RepoPushQueueDeps = {
	store: RepoPushQueueStore
	fetch: (url: string, init: RequestInit) => Promise<Response>
	now?: () => number
	sleep?: (ms: number) => Promise<void>
	random?: () => number
	createId?: () => string
	limits?: Partial<RepoPushQueueLimits>
	log?: (event: RepoPushQueueEvent) => void
	/** Host (and subdomains) the caller's token may be sent to. */
	upstreamHostSuffix?: string
}

type QueueEntry = {
	arrival: number
	id: string
	upstream: string
	headers: Headers
	bytes: number
	chunkCount: number
	landedAt: number
	deadlineMs: number
	position: number
	settle: (response: Response) => void
}

type ExchangeStats = { attempts: number; firstSendAt: number | null }

type RejectOutcome = 'timeout' | 'full' | 'unavailable'

const forwardedRequestHeaders = [
	'Authorization',
	'Content-Type',
	'Accept',
	'Git-Protocol',
] as const

const droppedResponseHeaders = new Set([
	'connection',
	'keep-alive',
	'proxy-authenticate',
	'proxy-authorization',
	'te',
	'trailers',
	'transfer-encoding',
	'upgrade',
	'content-length',
	'content-encoding',
])

class BodyLimitError extends Error {}
class QueueFullError extends Error {}
class BodyTimeoutError extends Error {}

/**
 * Per-repo FIFO write queue for Artifacts receive-pack. One instance lives
 * in one Durable Object (one per repo source id), so every Worker isolate
 * pushing to that repo shares this order.
 *
 * A push is enqueued only after its full pack has landed in storage. FIFO
 * order is landing order, so a slow upload never blocks pushes that already
 * landed. One push at a time is sent to Artifacts; Artifacts busy responses
 * (writers outside this queue) are retried with jittered backoff. Before each
 * send, command old-oids are checked against tips this queue last landed; when
 * the client asked for report-status and every command is already known-stale
 * the queue answers `ng <ref> fetch first` without an Artifacts exchange.
 * Clients that did not request report-status still send. Every push has a 90s
 * budget from arrival; the deadline is checked before each send. An attempt
 * already in flight is not aborted at that 90s mark (cutting a pack off
 * mid-upload is worse than finishing it), but a stalled exchange is aborted
 * after {@link RepoPushQueueLimits.responseGraceMs}, including during upload.
 *
 * Shutdown: Cloudflare stops an outgoing instance's storage access when a
 * new version takes over, and lets requests that do not touch storage
 * finish. Small packs are read into memory before the send, so the in-flight
 * push completes; landings and queued pushes on the old instance fail their
 * storage access and get a 503 the client retries against the new instance.
 */
export class RepoPushQueue {
	readonly #store: RepoPushQueueStore
	readonly #fetch: RepoPushQueueDeps['fetch']
	readonly #now: () => number
	readonly #sleep: (ms: number) => Promise<void>
	readonly #random: () => number
	readonly #createId: () => string
	readonly #limits: RepoPushQueueLimits
	readonly #log: (event: RepoPushQueueEvent) => void
	readonly #upstreamHostSuffix: string | undefined

	readonly #waiting: Array<QueueEntry> = []
	#running: QueueEntry | null = null
	#landingCount = 0
	#reservedBytes = 0
	// Only the most recent exchange can reject pushes that already arrived
	// while it was running. A later caller may have fetched an outside rewind,
	// even in the same millisecond. Never retain a growing history of refs.
	#arrivals = 0
	#confirmedThrough = 0
	readonly #landedRefs = new Map<string, LandedRefState>()

	constructor(deps: RepoPushQueueDeps) {
		this.#store = deps.store
		this.#fetch = deps.fetch
		this.#now = deps.now ?? Date.now
		this.#sleep = deps.sleep ?? defaultReceivePackSleep
		this.#random = deps.random ?? Math.random
		this.#createId = deps.createId ?? (() => crypto.randomUUID())
		this.#limits = { ...defaultRepoPushQueueLimits, ...deps.limits }
		this.#log = deps.log ?? (() => {})
		this.#upstreamHostSuffix = deps.upstreamHostSuffix
	}

	/** Pushes landing, waiting, or running. */
	get depth() {
		return this.#landingCount + this.#waiting.length + (this.#running ? 1 : 0)
	}

	/**
	 * Every response from an accepted request carries the queue depth this
	 * push saw on arrival and its Durable Object wall time, so origin can
	 * record per-push queue cost without a second round trip.
	 */
	async handle(request: Request): Promise<Response> {
		const arrivedAt = this.#now()
		const upstream = request.headers.get(repoPushQueueUpstreamHeader)
		if (
			!upstream ||
			!isRepoPushQueueUpstreamUrl(upstream, this.#upstreamHostSuffix)
		) {
			return textResponse(400, 'Invalid push queue upstream.')
		}
		const depthOnArrival = this.depth
		const response = await this.#handleAccepted(request, upstream, arrivedAt)
		response.headers.set(repoPushQueueDepthHeader, String(depthOnArrival))
		response.headers.set(
			repoPushQueueWallMsHeader,
			String(Math.max(0, this.#now() - arrivedAt)),
		)
		return response
	}

	async #handleAccepted(
		request: Request,
		upstream: string,
		arrivedAt: number,
	): Promise<Response> {
		const deadlineMs = arrivedAt + this.#limits.budgetMs
		if (this.depth >= this.#limits.maxEntries) {
			return this.#reject('full', { waitMs: 0 })
		}

		const arrival = ++this.#arrivals
		const id = this.#createId()
		this.#landingCount += 1
		let landed: { bytes: number; chunkCount: number }
		try {
			landed = await this.#land(id, request.body, deadlineMs)
		} catch (error) {
			if (error instanceof BodyLimitError) {
				this.#log({ event: 'rejected', entryId: id, outcome: 'too_large' })
				return textResponse(
					413,
					`receive-pack body exceeds ${this.#limits.bodyLimitBytes} byte limit`,
				)
			}
			if (error instanceof BodyTimeoutError) {
				this.#log({ event: 'rejected', entryId: id, outcome: 'body_timeout' })
				return textResponse(408, 'receive-pack body read timed out')
			}
			if (error instanceof QueueFullError) {
				return this.#reject('full', { waitMs: 0 })
			}
			console.info('repo-push-queue-enqueue-land', error)
			return this.#reject('unavailable', { waitMs: 0 })
		} finally {
			this.#landingCount -= 1
		}

		const headers = new Headers()
		for (const name of forwardedRequestHeaders) {
			const value = request.headers.get(name)
			if (value) headers.set(name, value)
		}
		const position = this.#waiting.length + (this.#running ? 1 : 0)
		const landedAt = this.#now()
		this.#log({ event: 'landed', entryId: id, bytes: landed.bytes, position })
		return new Promise<Response>((resolve) => {
			this.#waiting.push({
				arrival,
				id,
				upstream,
				headers,
				bytes: landed.bytes,
				chunkCount: landed.chunkCount,
				landedAt,
				deadlineMs,
				position,
				settle: resolve,
			})
			this.#pump()
		})
	}

	async #land(
		id: string,
		body: ReadableStream<Uint8Array> | null,
		deadlineMs: number,
	): Promise<{ bytes: number; chunkCount: number }> {
		const chunkBytes = this.#limits.chunkBytes
		let total = 0
		let reserved = 0
		let chunkCount = 0
		let pending = new Uint8Array(chunkBytes)
		let pendingLength = 0
		// A timed-out race does not cancel the storage write; cleanup waits for
		// it so a late write cannot leave an orphaned chunk.
		let inFlight: Promise<unknown> | null = null
		const track = <T>(operation: Promise<T>) => {
			inFlight = operation
			return Promise.race([operation, timedOut])
		}
		const flush = async (bytes: Uint8Array) => {
			await this.#store.putChunk(id, chunkCount, bytes)
			chunkCount += 1
		}
		const reader = body?.getReader() ?? null
		let timer: ReturnType<typeof setTimeout> | undefined
		const timedOut = new Promise<never>((_, reject) => {
			timer = setTimeout(
				() => reject(new BodyTimeoutError()),
				Math.max(0, deadlineMs - this.#now()),
			)
		})
		try {
			while (reader) {
				const { done, value } = await Promise.race([reader.read(), timedOut])
				if (done) break
				total += value.byteLength
				if (total > this.#limits.bodyLimitBytes) throw new BodyLimitError()
				if (
					this.#reservedBytes + value.byteLength >
					this.#limits.maxQueuedBytes
				) {
					throw new QueueFullError()
				}
				this.#reservedBytes += value.byteLength
				reserved += value.byteLength
				let offset = 0
				while (offset < value.byteLength) {
					const take = Math.min(
						chunkBytes - pendingLength,
						value.byteLength - offset,
					)
					pending.set(value.subarray(offset, offset + take), pendingLength)
					pendingLength += take
					offset += take
					if (pendingLength === chunkBytes) {
						await track(flush(pending))
						pending = new Uint8Array(chunkBytes)
						pendingLength = 0
					}
				}
			}
			if (pendingLength > 0) {
				await track(flush(pending.slice(0, pendingLength)))
			}
			await track(this.#store.sync())
			return { bytes: total, chunkCount }
		} catch (error) {
			this.#reservedBytes -= Math.min(reserved, this.#reservedBytes)
			if (inFlight) {
				// Only waits for the flush to settle; the land error is rethrown below.
				await (inFlight as Promise<unknown>).catch(() => {})
			}
			if (reader) {
				try {
					await reader.cancel()
				} catch (cancelError) {
					// already errored or closed
					console.info('repo-push-queue-land-cancel-reader', cancelError)
				}
			}
			await this.#deleteQuietly(id, chunkCount + 1)
			throw error
		} finally {
			clearTimeout(timer)
		}
	}

	#pump() {
		if (this.#running) return
		const next = this.#waiting.shift()
		if (!next) return
		this.#running = next
		// oxlint-disable-next-line kody-custom/no-floating-promise -- The active request awaits next.settle while this chain drains and advances the queue.
		void this.#process(next)
			.catch((error: unknown) => {
				console.info('repo-push-queue-pump-process', error)
				return this.#reject('unavailable', { entry: next })
			})
			.then(async (response) => {
				next.settle(response)
				await this.#deleteQuietly(next.id, next.chunkCount)
				this.#reservedBytes -= Math.min(next.bytes, this.#reservedBytes)
				this.#running = null
				this.#pump()
			})
	}

	async #process(entry: QueueEntry): Promise<Response> {
		if (this.#now() >= entry.deadlineMs) {
			return this.#reject('timeout', { entry })
		}
		let loaded: Array<Uint8Array> | null = null
		if (entry.bytes <= this.#limits.inMemorySendBytes) {
			try {
				loaded = await this.#loadChunks(entry)
			} catch (error) {
				console.info('repo-push-queue-process-load-chunks', error)
				return this.#reject('unavailable', { entry })
			}
		}
		const parsed = await this.#peekCommands(entry, loaded)
		// Only synthesize report-status when the client asked for it; otherwise
		// fall through so a no-status client cannot mistake HTTP 200 for success.
		if (
			entry.arrival <= this.#confirmedThrough &&
			parsed?.reportStatus &&
			allReceivePackCommandsKnownStale(parsed.commands, this.#landedRefs)
		) {
			return this.#rejectStale(entry, parsed.commands, parsed.sideband)
		}
		// Once we attempt another exchange, even a missing or partial response
		// can mean the upstream tip changed. Drop all previous hints before I/O.
		this.#landedRefs.clear()
		const stats: ExchangeStats = { attempts: 0, firstSendAt: null }
		const exchange = new AbortController()
		const exchangeTimer = setTimeout(
			() => exchange.abort(),
			Math.max(0, entry.deadlineMs - this.#now()) +
				this.#limits.responseGraceMs,
		)
		try {
			return await this.#exchange(
				entry,
				loaded,
				exchange.signal,
				stats,
				parsed?.reportStatus ? parsed.commands : null,
			)
		} catch (error) {
			console.info('repo-push-queue-process-exchange', error)
			return this.#reject('unavailable', {
				entry,
				waitMs: (stats.firstSendAt ?? this.#now()) - entry.landedAt,
				attempts: stats.attempts,
			})
		} finally {
			clearTimeout(exchangeTimer)
		}
	}

	async #peekCommands(
		entry: QueueEntry,
		loaded: Array<Uint8Array> | null,
	): Promise<{
		commands: Array<ReceivePackCommand>
		sideband: boolean
		reportStatus: boolean
	} | null> {
		try {
			const prefix = await this.#loadCommandPrefix(entry, loaded)
			if (!prefix) return null
			return parseReceivePackCommands(prefix)
		} catch (error) {
			console.info('repo-push-queue-peek-commands', error)
			return null
		}
	}

	async #loadCommandPrefix(
		entry: QueueEntry,
		loaded: Array<Uint8Array> | null,
	): Promise<Uint8Array | null> {
		const limit = Math.min(entry.bytes, receivePackCommandPrefixLimitBytes)
		if (limit === 0) return null
		if (loaded) {
			const prefix = new Uint8Array(limit)
			let offset = 0
			for (const chunk of loaded) {
				if (offset >= limit) break
				const take = Math.min(chunk.byteLength, limit - offset)
				prefix.set(chunk.subarray(0, take), offset)
				offset += take
			}
			return offset === 0 ? null : prefix.subarray(0, offset)
		}
		const chunks: Array<Uint8Array> = []
		let total = 0
		for (let index = 0; index < entry.chunkCount && total < limit; index += 1) {
			const chunk = await this.#store.getChunk(entry.id, index)
			if (!chunk) throw new Error(`missing push queue chunk ${index}`)
			const take = Math.min(chunk.byteLength, limit - total)
			chunks.push(take === chunk.byteLength ? chunk : chunk.subarray(0, take))
			total += take
		}
		if (total === 0) return null
		if (chunks.length === 1) return chunks[0]!
		const prefix = new Uint8Array(total)
		let offset = 0
		for (const chunk of chunks) {
			prefix.set(chunk, offset)
			offset += chunk.byteLength
		}
		return prefix
	}

	#rejectStale(
		entry: QueueEntry,
		commands: Array<ReceivePackCommand>,
		sideband: boolean,
	): Response {
		const waitMs = this.#now() - entry.landedAt
		this.#log({
			event: 'stale',
			entryId: entry.id,
			bytes: entry.bytes,
			position: entry.position,
			waitMs,
			attempts: 0,
			outcome: 'fetch_first',
			status: 200,
		})
		const headers = new Headers({
			'Content-Type': 'application/x-git-receive-pack-result',
		})
		setQueueHeaders(headers, {
			position: entry.position,
			waitMs,
			attempts: 0,
		})
		const body = buildStaleFetchFirstReportStatus(commands, { sideband })
		return new Response(Uint8Array.from(body), { status: 200, headers })
	}

	async #exchange(
		entry: QueueEntry,
		loaded: Array<Uint8Array> | null,
		signal: AbortSignal,
		stats: ExchangeStats,
		commands: Array<ReceivePackCommand> | null,
	): Promise<Response> {
		const waited = await waitOutReceivePackBusy({
			deadlineMs: entry.deadlineMs,
			backoffMs: this.#limits.busyBackoffMs,
			sleep: this.#sleep,
			now: this.#now,
			random: this.#random,
			send: async (_attempt, attemptSignal) => {
				stats.attempts += 1
				stats.firstSendAt ??= this.#now()
				return this.#send(
					entry,
					loaded,
					AbortSignal.any([signal, attemptSignal]),
				)
			},
			isBusy: (response, bodyText) =>
				isArtifactsGitReceivePackBusyResponse({
					status: response.status,
					bodyText,
				}),
			readBusyBody: readCappedResponseText,
		})
		const waitMs = (stats.firstSendAt ?? this.#now()) - entry.landedAt
		const attempts = stats.attempts
		if (waited.kind === 'timeout') {
			return this.#reject('timeout', { entry, waitMs, attempts })
		}
		const upstream = waited.response
		// Drain the report-status body before the next push is sent so the
		// Artifacts lock is released in queue order.
		const body = await upstream.arrayBuffer()
		if (commands && upstream.status >= 200 && upstream.status < 300) {
			this.#confirmedThrough = this.#arrivals
			applyReportStatusToLandedRefs(
				this.#landedRefs,
				commands,
				new Uint8Array(body),
			)
		}
		this.#log({
			event: 'sent',
			entryId: entry.id,
			bytes: entry.bytes,
			position: entry.position,
			waitMs,
			attempts,
			status: upstream.status,
		})
		const headers = new Headers()
		upstream.headers.forEach((value, key) => {
			if (droppedResponseHeaders.has(key.toLowerCase())) return
			headers.set(key, value)
		})
		setQueueHeaders(headers, { position: entry.position, waitMs, attempts })
		return new Response(body, {
			status: upstream.status,
			statusText: upstream.statusText,
			headers,
		})
	}

	async #loadChunks(entry: QueueEntry) {
		const chunks: Array<Uint8Array> = []
		for (let index = 0; index < entry.chunkCount; index += 1) {
			const chunk = await this.#store.getChunk(entry.id, index)
			if (!chunk) throw new Error(`missing push queue chunk ${index}`)
			chunks.push(chunk)
		}
		return chunks
	}

	async #send(
		entry: QueueEntry,
		loaded: Array<Uint8Array> | null,
		signal: AbortSignal,
	): Promise<Response> {
		const store = this.#store
		let index = 0
		const body = new ReadableStream<Uint8Array>({
			async pull(controller) {
				if (index >= entry.chunkCount) {
					controller.close()
					return
				}
				const chunk = loaded
					? loaded[index]
					: await store.getChunk(entry.id, index)
				if (!chunk) {
					controller.error(new Error(`missing push queue chunk ${index}`))
					return
				}
				index += 1
				controller.enqueue(chunk)
			},
		})
		return this.#fetch(entry.upstream, {
			method: 'POST',
			headers: entry.headers,
			body,
			signal,
			// The validated upstream is the only host that may see the token.
			redirect: 'manual',
			duplex: 'half',
		} as RequestInit)
	}

	async #deleteQuietly(id: string, chunkCount: number) {
		try {
			await this.#store.deleteEntry(id, chunkCount)
		} catch (error) {
			// A fenced (replaced) instance cannot delete; the new instance
			// clears leftovers when it starts.
			this.#log({ event: 'abandoned-cleanup-failed', entryId: id })
			console.info('repo-push-queue-delete-entry', error)
		}
	}

	#reject(
		outcome: RejectOutcome,
		input: { entry?: QueueEntry; waitMs?: number; attempts?: number },
	): Response {
		const waitMs =
			input.waitMs ?? (input.entry ? this.#now() - input.entry.landedAt : 0)
		const event =
			outcome === 'timeout'
				? 'timeout'
				: outcome === 'unavailable'
					? 'unavailable'
					: 'rejected'
		this.#log({
			event,
			entryId: input.entry?.id,
			waitMs,
			attempts: input.attempts ?? 0,
			outcome,
		})
		return repoPushQueueRetryResponse(outcome, {
			position: input.entry?.position ?? null,
			waitMs,
			attempts: input.attempts ?? 0,
		})
	}
}

function setQueueHeaders(
	headers: Headers,
	input: { position: number | null; waitMs: number; attempts: number },
) {
	headers.set('Cache-Control', 'no-store')
	headers.set(repoPushQueuePathHeader, repoPushQueuePathQueued)
	if (input.position !== null) {
		headers.set(repoPushQueuePositionHeader, String(input.position))
	}
	headers.set(repoPushQueueWaitMsHeader, String(Math.max(0, input.waitMs)))
	headers.set(repoPushQueueAttemptsHeader, String(input.attempts))
}

const retryMessages: Record<RejectOutcome, string> = {
	timeout: 'repository busy, retry',
	full: 'repository push queue full, retry',
	unavailable: 'repository push queue unavailable, retry',
}

export function repoPushQueueRetryResponse(
	outcome: RejectOutcome,
	input: { position: number | null; waitMs: number; attempts: number } = {
		position: null,
		waitMs: 0,
		attempts: 0,
	},
) {
	const headers = new Headers({
		'Content-Type': 'text/plain; charset=utf-8',
		'Retry-After': String(repoPushQueueRetryAfterSeconds),
	})
	setQueueHeaders(headers, input)
	headers.set(repoPushQueueOutcomeHeader, outcome)
	return new Response(retryMessages[outcome], { status: 503, headers })
}

function textResponse(status: number, message: string) {
	return new Response(message, {
		status,
		headers: {
			'Cache-Control': 'no-store',
			'Content-Type': 'text/plain; charset=utf-8',
			[repoPushQueuePathHeader]: repoPushQueuePathQueued,
		},
	})
}
