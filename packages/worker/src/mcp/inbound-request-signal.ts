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
