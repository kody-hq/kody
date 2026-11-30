// effect-edge: Web Stream pull and receive-pack library callbacks return Promises
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Deferred from 'effect/Deferred'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { outbound } from '@kody-internal/shared/effect/outbound.ts'
import {
	artifactsReceivePackBodyLimitBytes,
	artifactsReceivePackBusyBackoffMs,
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
	putChunk(
		entryId: string,
		index: number,
		bytes: Uint8Array,
	): Effect.Effect<void, unknown>
	getChunk(
		entryId: string,
		index: number,
	): Effect.Effect<Uint8Array | undefined, unknown>
	deleteEntry(entryId: string, chunkCount: number): Effect.Effect<void, unknown>
	/** Resolves once earlier writes are durable. */
	sync(): Effect.Effect<void, unknown>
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
	sleep?: (ms: number) => Effect.Effect<void, unknown>
	random?: () => number
	createId?: () => string
	limits?: Partial<RepoPushQueueLimits>
	log?: (event: RepoPushQueueEvent) => void
	/** Host (and subdomains) the caller's token may be sent to. */
	upstreamHostSuffix?: string
}

type QueueEntry = {
	id: string
	upstream: string
	headers: Headers
	bytes: number
	chunkCount: number
	landedAt: number
	deadlineMs: number
	position: number
	response: Deferred.Deferred<Response>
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
	readonly #now: RepoPushQueueDeps['now']
	readonly #sleep: RepoPushQueueDeps['sleep']
	readonly #random: () => number
	readonly #createId: () => string
	readonly #limits: RepoPushQueueLimits
	readonly #log: (event: RepoPushQueueEvent) => void
	readonly #upstreamHostSuffix: string | undefined

	readonly #waiting: Array<QueueEntry> = []
	#running: QueueEntry | null = null
	#landingCount = 0
	#reservedBytes = 0
	/**
	 * Tips this queue last landed (`ok <ref>` + command new-oid) plus the
	 * immediate previous tip. In-memory only: a DO reset clears it. Known-stale
	 * means old-oid === previous; unknown/historical old-oids fall through.
	 * Artifacts `ng` clears the entry.
	 */
	readonly #landedRefs = new Map<string, LandedRefState>()

	constructor(deps: RepoPushQueueDeps) {
		this.#store = deps.store
		this.#fetch = deps.fetch
		this.#now = deps.now
		this.#sleep = deps.sleep
		this.#random = deps.random ?? Math.random
		this.#createId = deps.createId ?? (() => crypto.randomUUID())
		this.#limits = { ...defaultRepoPushQueueLimits, ...deps.limits }
		this.#log = deps.log ?? (() => {})
		this.#upstreamHostSuffix = deps.upstreamHostSuffix
	}

	#readTime() {
		return this.#now ? Effect.sync(this.#now) : Clock.currentTimeMillis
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
	handle(request: Request) {
		return Effect.gen({ self: this }, function* () {
			const arrivedAt = yield* this.#readTime()
			const upstream = request.headers.get(repoPushQueueUpstreamHeader)
			if (
				!upstream ||
				!isRepoPushQueueUpstreamUrl(upstream, this.#upstreamHostSuffix)
			) {
				return textResponse(400, 'Invalid push queue upstream.')
			}
			const depthOnArrival = this.depth
			const response = yield* this.#handleAccepted(request, upstream, arrivedAt)
			response.headers.set(repoPushQueueDepthHeader, String(depthOnArrival))
			response.headers.set(
				repoPushQueueWallMsHeader,
				String(Math.max(0, (yield* this.#readTime()) - arrivedAt)),
			)
			return response
		})
	}

	#handleAccepted(request: Request, upstream: string, arrivedAt: number) {
		return Effect.gen({ self: this }, function* () {
			const deadlineMs = arrivedAt + this.#limits.budgetMs
			if (this.depth >= this.#limits.maxEntries) {
				return yield* this.#reject('full', { waitMs: 0 })
			}

			const id = this.#createId()
			this.#landingCount += 1
			const landing = yield* Effect.exit(
				this.#land(id, request.body, deadlineMs),
			).pipe(
				Effect.ensuring(
					Effect.sync(() => {
						this.#landingCount -= 1
					}),
				),
			)
			if (Exit.isFailure(landing)) {
				const error = Cause.squash(landing.cause)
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
					return yield* this.#reject('full', { waitMs: 0 })
				}
				return yield* this.#reject('unavailable', { waitMs: 0 })
			}
			const landed = landing.value

			const headers = new Headers()
			for (const name of forwardedRequestHeaders) {
				const value = request.headers.get(name)
				if (value) headers.set(name, value)
			}
			const position = this.#waiting.length + (this.#running ? 1 : 0)
			const landedAt = yield* this.#readTime()
			this.#log({ event: 'landed', entryId: id, bytes: landed.bytes, position })
			const response = yield* Deferred.make<Response>()
			this.#waiting.push({
				id,
				upstream,
				headers,
				bytes: landed.bytes,
				chunkCount: landed.chunkCount,
				landedAt,
				deadlineMs,
				position,
				response,
			})
			yield* this.#startDrain()
			return yield* Deferred.await(response)
		})
	}

	#land(
		id: string,
		body: ReadableStream<Uint8Array> | null,
		deadlineMs: number,
	) {
		return Effect.gen({ self: this }, function* () {
			const chunkBytes = this.#limits.chunkBytes
			let total = 0
			let reserved = 0
			let chunkCount = 0
			let pending = new Uint8Array(chunkBytes)
			let pendingLength = 0
			// A timed-out landing doesn't cancel a storage write. Wait for it
			// before deleting chunks so a late write cannot leave an orphan.
			let inFlight: Fiber.Fiber<void, unknown> | undefined
			const track = Effect.fn('repoPushQueue.trackLandingWrite')(function* (
				operation: Effect.Effect<void, unknown>,
			) {
				const fiber = yield* Effect.forkDetach(operation, {
					startImmediately: true,
				})
				inFlight = fiber
				yield* Fiber.join(fiber)
			})
			const flush = (bytes: Uint8Array) =>
				this.#store.putChunk(id, chunkCount, bytes).pipe(
					Effect.tap(() =>
						Effect.sync(() => {
							chunkCount += 1
						}),
					),
				)
			const reader = body?.getReader() ?? null
			const remaining = Math.max(0, deadlineMs - (yield* this.#readTime()))
			return yield* Effect.gen({ self: this }, function* () {
				while (reader) {
					const { done, value } = yield* outbound(
						'repoPushQueue.readUploadChunk',
						() => reader.read(),
						{
							timeout: Duration.infinity,
						},
					)
					if (done) break
					total += value.byteLength
					if (total > this.#limits.bodyLimitBytes)
						return yield* Effect.fail(new BodyLimitError())
					if (
						this.#reservedBytes + value.byteLength >
						this.#limits.maxQueuedBytes
					) {
						return yield* Effect.fail(new QueueFullError())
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
							yield* track(flush(pending))
							pending = new Uint8Array(chunkBytes)
							pendingLength = 0
						}
					}
				}
				if (pendingLength > 0) {
					yield* track(flush(pending.slice(0, pendingLength)))
				}
				yield* track(this.#store.sync())
				return { bytes: total, chunkCount }
			}).pipe(
				Effect.timeoutOrElse({
					duration: remaining,
					orElse: () => Effect.fail(new BodyTimeoutError()),
				}),
				Effect.onError(() =>
					Effect.gen({ self: this }, function* () {
						this.#reservedBytes -= Math.min(reserved, this.#reservedBytes)
						if (inFlight) yield* Fiber.await(inFlight).pipe(Effect.asVoid)
						if (reader) {
							yield* outbound(
								'repoPushQueue.cancelUpload',
								() => reader.cancel(),
								{
									timeout: Duration.infinity,
								},
							).pipe(Effect.ignore)
						}
						yield* this.#deleteQuietly(id, chunkCount + 1)
					}),
				),
			)
		})
	}

	#startDrain() {
		return Effect.gen({ self: this }, function* () {
			if (this.#running) return
			const first = this.#waiting.shift()
			if (!first) return
			this.#running = first
			yield* Effect.forkDetach(this.#drain(first), { startImmediately: true })
		})
	}

	#drain(first: QueueEntry) {
		return Effect.gen({ self: this }, function* () {
			let next: QueueEntry | undefined = first
			while (next) {
				const entry = next
				const response = yield* this.#process(entry).pipe(
					Effect.catchCause(() => this.#reject('unavailable', { entry })),
				)
				yield* Deferred.succeed(entry.response, response)
				yield* this.#deleteQuietly(entry.id, entry.chunkCount)
				this.#reservedBytes -= Math.min(entry.bytes, this.#reservedBytes)
				next = this.#waiting.shift()
				this.#running = next ?? null
			}
		})
	}

	#process(entry: QueueEntry) {
		return Effect.gen({ self: this }, function* () {
			if ((yield* this.#readTime()) >= entry.deadlineMs) {
				return yield* this.#reject('timeout', { entry })
			}
			let loaded: Array<Uint8Array> | null = null
			if (entry.bytes <= this.#limits.inMemorySendBytes) {
				const chunks = yield* Effect.exit(this.#loadChunks(entry))
				if (Exit.isFailure(chunks))
					return yield* this.#reject('unavailable', { entry })
				loaded = chunks.value
			}
			const parsed = yield* this.#peekCommands(entry, loaded)
			// Only synthesize report-status when the client asked for it; otherwise
			// fall through so a no-status client cannot mistake HTTP 200 for success.
			if (
				parsed?.reportStatus &&
				allReceivePackCommandsKnownStale(parsed.commands, this.#landedRefs)
			) {
				return yield* this.#rejectStale(entry, parsed.commands, parsed.sideband)
			}
			const stats: ExchangeStats = { attempts: 0, firstSendAt: null }
			const exchange = new AbortController()
			const remaining =
				Math.max(0, entry.deadlineMs - (yield* this.#readTime())) +
				this.#limits.responseGraceMs
			const timer = yield* Effect.forkChild(
				Effect.sleep(remaining).pipe(
					Effect.andThen(Effect.sync(() => exchange.abort())),
				),
				{ startImmediately: true },
			)
			const response = yield* Effect.exit(
				this.#exchange(
					entry,
					loaded,
					exchange.signal,
					stats,
					parsed?.commands ?? null,
				).pipe(Effect.ensuring(Fiber.interrupt(timer))),
			)
			if (Exit.isSuccess(response)) return response.value
			const failedAt = stats.firstSendAt ?? (yield* this.#readTime())
			return yield* this.#reject('unavailable', {
				entry,
				waitMs: failedAt - entry.landedAt,
				attempts: stats.attempts,
			})
		})
	}

	#peekCommands(entry: QueueEntry, loaded: Array<Uint8Array> | null) {
		return Effect.gen({ self: this }, function* () {
			const prefix = yield* this.#loadCommandPrefix(entry, loaded).pipe(
				Effect.catchCause(() => Effect.succeed(null)),
			)
			if (!prefix) return null
			return yield* Effect.try({
				try: () => parseReceivePackCommands(prefix),
				catch: () => undefined,
			}).pipe(Effect.catch(() => Effect.succeed(null)))
		})
	}

	#loadCommandPrefix(entry: QueueEntry, loaded: Array<Uint8Array> | null) {
		return Effect.gen({ self: this }, function* () {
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
			for (
				let index = 0;
				index < entry.chunkCount && total < limit;
				index += 1
			) {
				const chunk = yield* this.#store.getChunk(entry.id, index)
				if (!chunk)
					return yield* Effect.fail(
						new Error(`missing push queue chunk ${index}`),
					)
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
		})
	}

	#rejectStale(
		entry: QueueEntry,
		commands: Array<ReceivePackCommand>,
		sideband: boolean,
	) {
		return Effect.gen({ self: this }, function* () {
			const waitMs = (yield* this.#readTime()) - entry.landedAt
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
		})
	}

	#exchange(
		entry: QueueEntry,
		loaded: Array<Uint8Array> | null,
		signal: AbortSignal,
		stats: ExchangeStats,
		commands: Array<ReceivePackCommand> | null,
	) {
		return Effect.gen({ self: this }, function* () {
			const clock = yield* Clock.Clock
			const now = this.#now ?? (() => clock.currentTimeMillisUnsafe())
			const sleep = this.#sleep ?? ((ms) => Effect.sleep(Duration.millis(ms)))
			const waited = yield* waitOutReceivePackBusy({
				deadlineMs: entry.deadlineMs,
				backoffMs: this.#limits.busyBackoffMs,
				sleep,
				now,
				random: this.#random,
				send: (_attempt, attemptSignal) =>
					Effect.gen({ self: this }, function* () {
						stats.attempts += 1
						stats.firstSendAt ??= now()
						const sendSignal = AbortSignal.any([signal, attemptSignal])
						const response = yield* this.#send(entry, loaded, sendSignal)
						if (
							response.status >= 400 &&
							response.status < 500 &&
							response.status !== 408 &&
							response.status !== 429
						) {
							yield* readCappedResponseText(response)
							stats.attempts += 1
							return yield* this.#send(entry, loaded, sendSignal)
						}
						return response
					}),
				isBusy: (response, bodyText) =>
					isArtifactsGitReceivePackBusyResponse({
						status: response.status,
						bodyText,
					}),
				readBusyBody: readCappedResponseText,
			})
			const waitMs = (stats.firstSendAt ?? now()) - entry.landedAt
			const attempts = stats.attempts
			if (waited.kind === 'timeout') {
				return yield* this.#reject('timeout', { entry, waitMs, attempts })
			}
			const upstream = waited.response
			// Drain the report-status body before the next push is sent so the
			// Artifacts lock is released in queue order.
			const body = yield* outbound(
				'repoPushQueue.readUpstreamReportStatus',
				() => upstream.arrayBuffer(),
				{
					// The exchange's abort signal controls the body as well as the upload.
					timeout: Duration.infinity,
				},
			)
			if (commands && upstream.status >= 200 && upstream.status < 300) {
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
		})
	}

	#loadChunks(entry: QueueEntry) {
		return Effect.gen({ self: this }, function* () {
			const chunks: Array<Uint8Array> = []
			for (let index = 0; index < entry.chunkCount; index += 1) {
				const chunk = yield* this.#store.getChunk(entry.id, index)
				if (!chunk)
					return yield* Effect.fail(
						new Error(`missing push queue chunk ${index}`),
					)
				chunks.push(chunk)
			}
			return chunks
		})
	}

	#send(
		entry: QueueEntry,
		loaded: Array<Uint8Array> | null,
		signal: AbortSignal,
	) {
		return Effect.gen({ self: this }, function* () {
			const store = this.#store
			let index = 0
			const body = new ReadableStream<Uint8Array>({
				pull(controller) {
					return runEdge(
						Effect.gen(function* () {
							if (index >= entry.chunkCount) {
								controller.close()
								return
							}
							const chunk = loaded
								? loaded[index]
								: yield* store.getChunk(entry.id, index)
							if (!chunk) {
								controller.error(new Error(`missing push queue chunk ${index}`))
								return
							}
							index += 1
							controller.enqueue(chunk)
						}),
					)
				},
			})
			return yield* outbound(
				'repoPushQueue.sendUpstream',
				() =>
					this.#fetch(entry.upstream, {
						method: 'POST',
						headers: entry.headers,
						body,
						signal,
						// The validated upstream is the only host that may see the token.
						redirect: 'manual',
						duplex: 'half',
					} as RequestInit),
				{ timeout: Duration.infinity },
			)
		})
	}

	#deleteQuietly(id: string, chunkCount: number) {
		return this.#store.deleteEntry(id, chunkCount).pipe(
			Effect.catchCause(() =>
				Effect.sync(() => {
					// A fenced instance cannot delete. The replacement clears leftovers.
					this.#log({ event: 'abandoned-cleanup-failed', entryId: id })
				}),
			),
		)
	}

	#reject(
		outcome: RejectOutcome,
		input: { entry?: QueueEntry; waitMs?: number; attempts?: number },
	) {
		return Effect.gen({ self: this }, function* () {
			const waitMs =
				input.waitMs ??
				(input.entry ? (yield* this.#readTime()) - input.entry.landedAt : 0)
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
