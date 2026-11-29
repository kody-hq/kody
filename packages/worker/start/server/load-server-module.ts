import * as Effect from 'effect/Effect'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'

export function loadServerModule<Module>(
	specifier: string,
	load: () => Promise<Module>,
) {
	// Module loading has no application-level deadline.
	return outbound(`import:${specifier}`, load, { timeout: 'Infinity' }).pipe(
		Effect.mapError(outboundCause),
	)
}
