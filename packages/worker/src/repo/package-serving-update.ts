import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { ServingAdvanceActor } from '#worker/package-capabilities/serving-commit-advance.ts'
import * as Effect from 'effect/Effect'
import * as Semaphore from 'effect/Semaphore'
import { repoSessionRpc } from './repo-session-rpc.ts'

export type PackageServingUpdate = {
	sourceId: string
	userId: OwnerId
} & (
	| { kind: 'advance'; commit: string; actor?: ServingAdvanceActor }
	| {
			kind: 'refresh-jobs'
			packageId: string
			baseUrl: string
			actor?: ServingAdvanceActor
	  }
)

export function updatePackageServing(env: Env, update: PackageServingUpdate) {
	return outbound(
		'RepoSession.updatePackageServing',
		() =>
			repoSessionRpc(
				env,
				`package-serving-${update.sourceId}`,
			).updatePackageServing(update),
		{ timeout: Number.POSITIVE_INFINITY },
	).pipe(Effect.mapError(outboundCause))
}

/** One queue per source-named RepoSession, independent of any build session. */
export class PackageServingUpdateQueue {
	private readonly semaphore = Semaphore.makeUnsafe(1)

	run(env: Env, update: PackageServingUpdate) {
		return this.semaphore.withPermit(
			Effect.gen(function* () {
				if (update.kind === 'advance') {
					const { advancePackageServingCommit } = yield* outbound(
						'loadServingCommitAdvance',
						() =>
							import('#worker/package-capabilities/serving-commit-advance.ts'),
						{ timeout: Number.POSITIVE_INFINITY },
					).pipe(Effect.mapError(outboundCause))
					return yield* advancePackageServingCommit({ env, ...update })
				}
				const { syncPublishedPackageJobs } = yield* outbound(
					'loadJobsService',
					() => import('#worker/jobs/service.ts'),
					{ timeout: Number.POSITIVE_INFINITY },
				).pipe(Effect.mapError(outboundCause))
				yield* syncPublishedPackageJobs({
					env,
					...update,
					actorUserId: update.actor?.userId,
					actorCredential: update.actor?.credential ?? null,
				})
				return { advanced: false }
			}),
		)
	}
}
