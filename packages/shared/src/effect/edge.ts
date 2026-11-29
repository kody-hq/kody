// effect-edge: sole Effect runtime boundary
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import type * as Layer from 'effect/Layer'
import * as Logger from 'effect/Logger'
import { NonErrorEffectFailure } from './failure.ts'
import { OutboundCallError, outboundCause } from './outbound.ts'

let loggerLayer: Layer.Layer<never> | undefined

function getLoggerLayer() {
	if (loggerLayer) return loggerLayer
	const consumerLogger = Logger.make(({ logLevel, message }) => {
		const [event, ...details] = Array.isArray(message) ? message : [message]
		if (logLevel === 'Fatal' || logLevel === 'Error') {
			console.error(event, ...details)
		} else if (logLevel === 'Warn') {
			console.warn(event, ...details)
		} else {
			console.info(event, ...details)
		}
	})
	loggerLayer = Logger.layer([consumerLogger])
	return loggerLayer
}

export async function runEdge<A, E>(
	effect: Effect.Effect<A, E, never>,
): Promise<A> {
	const exit = await Effect.runPromiseExit(
		effect.pipe(Effect.provide(getLoggerLayer())),
	)
	if (Exit.isSuccess(exit)) return exit.value
	if (Cause.hasInterrupts(exit.cause)) {
		const error = new Error('Effect interrupted', {
			cause: Cause.squash(exit.cause),
		})
		error.name = 'EffectInterrupted'
		throw error
	}
	const failure = Cause.squash(exit.cause)
	if (failure instanceof NonErrorEffectFailure) throw failure.cause
	throw failure instanceof OutboundCallError ? outboundCause(failure) : failure
}
