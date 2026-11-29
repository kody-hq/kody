import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import {
	deferRepoSessionDueOwner,
	listDueRepoSessionOwners,
	repoSessionDueOwnerBatchSize,
} from './repo-session-due-owners.ts'
import { repoSessionIndexRpc } from './repo-session-index-client.ts'

/** One wedged index must not hold the lane; its owner is deferred instead. */
export const repoSessionOwnerCleanupTimeoutMs = 30_000

export type RepoSessionBranchCleanupResult = {
	checked: number
	deleted: number
	errors: number
}

export const cleanupRepoSessionBranches = Effect.fn(
	'repo-session-cleanup.cleanupRepoSessionBranches',
)(function* (input: {
	env: Env
	now?: Date
	batchSize?: number
}): Effect.fn.Return<RepoSessionBranchCleanupResult, unknown> {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const owners = yield* listDueRepoSessionOwners({
		db: input.env.APP_DB,
		now,
		limit: input.batchSize ?? repoSessionDueOwnerBatchSize,
	})
	let checked = 0
	let deleted = 0
	let errors = 0
	for (const owner of owners) {
		const result = yield* outbound(
			'RepoSessionIndex.runDueCleanup',
			() =>
				repoSessionIndexRpc({
					env: input.env,
					userId: owner.userId,
				}).runDueCleanup({
					ownerId: owner.userId,
					now: now.toISOString(),
				}),
			{ timeout: repoSessionOwnerCleanupTimeoutMs },
		).pipe(Effect.result)
		if (Result.isSuccess(result)) {
			checked += result.success.checked
			deleted += result.success.deleted
			errors += result.success.errors
		} else {
			errors += 1
			const error =
				result.failure.reason === 'timeout'
					? new Error('repo_session_owner_cleanup_timeout')
					: outboundCause(result.failure)
			yield* deferRepoSessionDueOwner({
				db: input.env.APP_DB,
				userId: owner.userId,
				error,
				now,
			}).pipe(
				Effect.catch((deferError) =>
					Effect.sync(() => {
						console.warn(
							JSON.stringify({
								message: 'repo session due-owner defer failed',
								error: getErrorMessage(deferError),
							}),
						)
					}),
				),
			)
		}
	}
	return {
		checked,
		deleted,
		errors,
	}
})
