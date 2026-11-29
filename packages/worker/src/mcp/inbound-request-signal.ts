import { AsyncLocalStorage } from 'node:async_hooks'
import * as Effect from 'effect/Effect'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'

const inboundRequestSignalStorage = new AsyncLocalStorage<AbortSignal>()

/** The inbound HTTP request's abort signal, when this turn is serving one. */
export function getInboundRequestSignal() {
	return inboundRequestSignalStorage.getStore()
}

export function waitForAbort<A, E>(
	signal: AbortSignal,
	onAbort: () => Effect.Effect<A, E>,
) {
	return Effect.suspend(() => {
		if (signal.aborted) return onAbort()
		let listener: () => void
		return Effect.callback<A, E>((resume) => {
			listener = () => resume(onAbort())
			signal.addEventListener('abort', listener, { once: true })
			if (signal.aborted) listener()
		}).pipe(
			Effect.ensuring(
				Effect.sync(() => signal.removeEventListener('abort', listener)),
			),
		)
	})
}

/**
 * Bind `request.signal` for MCP tool handlers. Durable Object RPC does not
 * carry AsyncLocalStorage, so each lane sets this inside the isolate that
 * actually runs the tool.
 */
export function runWithInboundRequestSignal<T>(
	signal: AbortSignal | undefined,
	callback: () => Promise<T>,
) {
	return outbound(
		'mcp.inboundRequestDispatch',
		() =>
			signal ? inboundRequestSignalStorage.run(signal, callback) : callback(),
		{ timeout: 'Infinity' },
	).pipe(Effect.mapError(outboundCause))
}
