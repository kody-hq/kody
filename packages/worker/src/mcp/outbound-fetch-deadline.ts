// effect-edge: Web Streams and abort event callbacks
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { withLanding } from '#mcp/secrets/echo-redaction.ts'

/**
 * Longest gap the gateway waits on upstream for the next response body
 * chunk. Each chunk resets it, so a stream that keeps sending bytes only
 * stops at the overall deadline. Time the consumer spends not reading does
 * not count.
 */
export const outboundFetchIdleTimeoutMs = 60_000

export type OutboundFetchDeadline = {
	/** Aborts the outbound request on the overall or idle deadline. */
	signal: AbortSignal
	/**
	 * Wraps the upstream body so idle gaps and the overall deadline bound
	 * it while it streams. Resolves {@link done} when the body ends.
	 */
	track(response: Response): Response
	/** Settles the deadline for a fetch that failed before a response. */
	fail(): void
	/**
	 * Resolves once the body ended, errored, was cancelled, or timed out. A
	 * bodyless or upgrade response resolves at headers.
	 */
	done: Effect.Effect<void>
}

/**
 * One deadline for one gateway fetch: `totalMs` from start until the body
 * ends (headers included) plus an `idleMs` gap between body chunks.
 */
export const createOutboundFetchDeadline = Effect.fn(
	'mcp.createOutboundFetchDeadline',
)(function* (input: {
	totalMs: number
	idleMs: number
	callerSignal: AbortSignal | null
}): Effect.fn.Return<OutboundFetchDeadline> {
	const controller = new AbortController()
	const { signal } = controller
	const completed = yield* Deferred.make<void>()
	const done = Deferred.await(completed)
	let settled = false
	const abortWithTimeout = (message: string) => {
		controller.abort(new DOMException(message, 'TimeoutError'))
	}
	const forwardCallerAbort = () => controller.abort(input.callerSignal?.reason)
	const finish = () => {
		if (settled) return
		settled = true
		Deferred.doneUnsafe(completed, Effect.void)
	}

	// Stays attached after `done`: an untracked upgrade response still uses
	// `signal`.
	if (input.callerSignal?.aborted) {
		forwardCallerAbort()
	} else {
		input.callerSignal?.addEventListener('abort', forwardCallerAbort, {
			once: true,
		})
	}
	const { totalMs } = input
	yield* Effect.forkDetach(
		Effect.raceFirst(
			done,
			Effect.sleep(Math.max(1, totalMs)).pipe(
				Effect.andThen(
					Effect.sync(() =>
						abortWithTimeout(
							`Outbound fetch exceeded its ${formatSeconds(totalMs)} overall deadline.`,
						),
					),
				),
			),
		),
		{ startImmediately: true },
	)

	return {
		signal,
		done,
		fail: finish,
		track(response) {
			const upstream = response.body
			if (!upstream || response.webSocket || settled) {
				finish()
				return response
			}
			const reader = upstream.getReader()
			let bodyController: ReadableStreamDefaultController<Uint8Array> | null =
				null
			const onAbort = () => {
				Result.try(() => bodyController?.error(signal.reason))
				void runEdge(
					outbound(
						'mcp.outboundFetch.abortBody',
						() => reader.cancel(signal.reason),
						{ timeout: 'Infinity' },
					).pipe(Effect.ignore),
				)
				finish()
			}
			const body = new ReadableStream<Uint8Array>({
				start(streamController) {
					bodyController = streamController
					if (signal.aborted) onAbort()
					else signal.addEventListener('abort', onAbort, { once: true })
				},
				pull(streamController) {
					return runEdge(
						outbound('mcp.outboundFetch.readBody', () => reader.read(), {
							timeout: 'Infinity',
						}).pipe(
							Effect.mapError(outboundCause),
							Effect.timeoutOrElse({
								duration: Math.max(1, input.idleMs),
								orElse: () =>
									Effect.sync(() => {
										abortWithTimeout(
											`Outbound fetch response stalled: no bytes for ${formatSeconds(input.idleMs)}.`,
										)
										return null
									}),
							}),
							Effect.matchEffect({
								onFailure: (error) =>
									Effect.sync(() => {
										if (!signal.aborted) {
											streamController.error(error)
											finish()
										}
									}),
								onSuccess: (chunk) =>
									Effect.sync(() => {
										if (!chunk || signal.aborted) return
										if (chunk.done) {
											streamController.close()
											signal.removeEventListener('abort', onAbort)
											finish()
											return
										}
										streamController.enqueue(chunk.value)
									}),
							}),
						),
					)
				},
				cancel(reason) {
					signal.removeEventListener('abort', onAbort)
					finish()
					return runEdge(
						outbound(
							'mcp.outboundFetch.cancelBody',
							() => reader.cancel(reason),
							{ timeout: 'Infinity' },
						),
					)
				},
			})
			return withLanding(
				new Response(body, {
					status: response.status,
					statusText: response.statusText,
					headers: response.headers,
					cf: response.cf,
				}),
				{ url: response.url, redirected: response.redirected },
			)
		},
	}
})

function formatSeconds(ms: number) {
	return ms % 1000 === 0 ? `${ms / 1000}s` : `${ms}ms`
}
