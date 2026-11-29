import { outboundTimeoutMs } from '@kody-internal/shared/with-deadline.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Effect from 'effect/Effect'

export const desktopAuthHash = Effect.fn(
	'desktop-auth-request.desktopAuthHash',
)(function* (value: string) {
	const digest = yield* outbound(
		'desktop-auth-request.digest',
		() => crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)),
		{ timeout: outboundTimeoutMs.http },
	).pipe(Effect.mapError(outboundCause))
	return btoa(String.fromCharCode(...new Uint8Array(digest)))
		.replaceAll('+', '-')
		.replaceAll('/', '_')
		.replaceAll('=', '')
})

export function desktopAuthSecret() {
	return btoa(
		String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))),
	)
		.replaceAll('+', '-')
		.replaceAll('/', '_')
		.replaceAll('=', '')
}
