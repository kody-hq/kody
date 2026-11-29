import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
export const disconnectSelectedCredentials = Effect.fn(
	'package-app-credential-disconnect.disconnectSelectedCredentials',
)(function* (input: {
	selectedCredentialIds: ReadonlyArray<string>
	mappedCredentialIds: ReadonlySet<string>
	isReferenced: (credentialId: string) => Effect.Effect<boolean, unknown>
	deleteCredential: (credentialId: string) => Effect.Effect<boolean, unknown>
}) {
	for (const credentialId of new Set(input.selectedCredentialIds)) {
		if (
			!input.mappedCredentialIds.has(credentialId) ||
			(yield* input.isReferenced(credentialId))
		) {
			continue
		}
		yield* input.deleteCredential(credentialId)
	}
})

export const disconnectCredentialAfterRevoke = Effect.fn(
	'package-app-credential-disconnect.disconnectCredentialAfterRevoke',
)(function* (disconnect: () => Effect.Effect<unknown, unknown>) {
	yield* Effect.gen(function* () {
		yield* disconnect()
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
