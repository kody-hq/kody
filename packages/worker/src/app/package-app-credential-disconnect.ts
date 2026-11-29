import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
export const disconnectSelectedCredentials = Effect.fn(
	'package-app-credential-disconnect.disconnectSelectedCredentials',
)(function* (input: {
	selectedCredentialIds: ReadonlyArray<string>
	mappedCredentialIds: ReadonlySet<string>
	isReferenced: (credentialId: string) => Promise<boolean>
	deleteCredential: (credentialId: string) => Promise<boolean>
}) {
	for (const credentialId of new Set(input.selectedCredentialIds)) {
		if (
			!input.mappedCredentialIds.has(credentialId) ||
			(yield* legacy('package-app-credential-disconnect.isReferenced', () =>
				input.isReferenced(credentialId),
			))
		) {
			continue
		}
		yield* legacy('package-app-credential-disconnect.deleteCredential', () =>
			input.deleteCredential(credentialId),
		)
	}
})

export const disconnectCredentialAfterRevoke = Effect.fn(
	'package-app-credential-disconnect.disconnectCredentialAfterRevoke',
)(function* (disconnect: () => Promise<unknown>) {
	yield* Effect.gen(function* () {
		yield* legacy('package-app-credential-disconnect.disconnect', () =>
			disconnect(),
		)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
				const error = Cause.squash(cause)
				console.warn(
					'package-app-credential-disconnect-failed',
					error instanceof Error ? error.name : 'unknown',
				)
			}),
		),
	)
})
