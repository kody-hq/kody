import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import * as Cause from 'effect/Cause'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import { listArtifactServerRefs } from './artifacts.ts'
import { RemoteRefNotConfirmedError } from './remote-ref-not-confirmed-error.ts'

export { RemoteRefNotConfirmedError }

export function toFullBranchRef(ref: string) {
	return ref.startsWith('refs/') ? ref : `refs/heads/${ref}`
}

const defaultConfirmDelaysMs = [250, 1_000]

/**
 * Read the remote ref advertisement after a push and require `ref` to point
 * at `commit`. A push that reports success is not enough: publish moves
 * `published_commit` and releases the session workspace (the only other copy
 * of the commit), so the new tip must be durably reachable from a ref first.
 * Retries briefly to absorb read-after-write lag.
 */
export const confirmRemoteRefAtCommit = Effect.fn(
	'repo.confirmRemoteRefAtCommit',
)(function* (input: {
	remote: string
	token: string
	ref: string
	commit: string
	delaysMs?: ReadonlyArray<number>
	sleep?: (ms: number) => Effect.Effect<void, unknown>
	listRefs?: typeof listArtifactServerRefs
}) {
	const fullRef = toFullBranchRef(input.ref)
	const listRefs = input.listRefs ?? listArtifactServerRefs
	const sleep =
		input.sleep ?? ((ms: number) => Effect.sleep(Duration.millis(ms)))
	const delays = input.delaysMs ?? defaultConfirmDelaysMs
	let observed: string | null = null
	let lastError: unknown
	for (let attempt = 0; attempt <= delays.length; attempt += 1) {
		if (attempt > 0) yield* sleep(delays[attempt - 1]!)
		const exit = yield* Effect.exit(
			listRefs({
				remote: input.remote,
				token: input.token,
				prefix: fullRef,
			}),
		)
		if (Exit.isSuccess(exit)) {
			observed = exit.value.find((entry) => entry.ref === fullRef)?.oid ?? null
			lastError = undefined
			if (observed === input.commit) return
		} else {
			lastError = Cause.squash(exit.cause)
		}
	}
	if (lastError !== undefined && observed === null) {
		return yield* Effect.fail(
			new RemoteRefNotConfirmedError({
				ref: fullRef,
				expectedCommit: input.commit,
				observedCommit: null,
				cause: new Error(
					`Listing remote refs failed: ${getErrorMessage(lastError)}`,
					{ cause: lastError },
				),
			}),
		)
	}
	return yield* Effect.fail(
		new RemoteRefNotConfirmedError({
			ref: fullRef,
			expectedCommit: input.commit,
			observedCommit: observed,
		}),
	)
})
