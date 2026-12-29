import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { ServingAdvanceActor } from '#worker/package-capabilities/serving-commit-advance.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { restoreUserCodeError } from '#worker/user-code-error.ts'
import { repoSessionRpc } from './repo-session-rpc.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

export const pendingServingJobSyncStorageKey = 'pending_serving_job_sync'
export const servingJobSyncRetryDelaysMs = [
	5_000, 15_000, 60_000, 300_000, 900_000,
] as const

export type PackageServingJobSyncStorage = {
	get: <T>(key: string) => Promise<T | undefined>
	put: (key: string, value: unknown) => Promise<void>
	delete: (key: string) => Promise<boolean | void>
	setAlarm: (scheduledTime: number) => Promise<void>
}

type PendingServingJobSync = {
	sourceId: string
	userId: OwnerId
	commit: string
	actor?: ServingAdvanceActor
	attempts: number
	scheduledAt: number
}

export type PackageServingUpdate = {
	sourceId: string
	userId: OwnerId
} & (
	| {
			kind: 'advance'
			commit: string
			actor?: ServingAdvanceActor
			reviewedFingerprint?: string
	  }
	| {
			kind: 'refresh-jobs'
			packageId: string
			baseUrl: string
			actor?: ServingAdvanceActor
			expectedServingCommit?: string
	  }
)

export function updatePackageServing(env: Env, update: PackageServingUpdate) {
	return withDeadline(
		{
			label: 'repo_session.update_package_serving',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() =>
			repoSessionRpc(
				env,
				`package-serving-${update.sourceId}`,
			).updatePackageServing(update),
	).catch((error: unknown) => {
		throw restoreUserCodeError(error)
	})
}

/** One queue per source-named RepoSession, independent of any build session. */
export class PackageServingUpdateQueue {
	private tail = Promise.resolve()
	private activeRecoveryPackageId: string | null = null
	private readonly storage?: PackageServingJobSyncStorage
	private readonly now: () => number
	private readonly bindOwner?: (userId: OwnerId, actorUserId?: string) => void

	constructor(
		storage?: PackageServingJobSyncStorage,
		now: () => number = () => Date.now(),
		bindOwner?: (userId: OwnerId, actorUserId?: string) => void,
	) {
		this.storage = storage
		this.now = now
		this.bindOwner = bindOwner
	}

	private async schedulePendingJobSync(
		update: Extract<PackageServingUpdate, { kind: 'advance' }>,
		servingCommit: string,
	) {
		if (!this.storage) return
		try {
			const existing = await this.storage.get<PendingServingJobSync>(
				pendingServingJobSyncStorageKey,
			)
			const actor =
				existing && existing.commit === servingCommit
					? existing.actor
					: update.actor
			const scheduledAt = this.now() + servingJobSyncRetryDelaysMs[0]
			const pending: PendingServingJobSync = {
				sourceId: update.sourceId,
				userId: update.userId,
				commit: servingCommit,
				...(actor ? { actor } : {}),
				attempts: 0,
				scheduledAt,
			}
			await this.storage.put(pendingServingJobSyncStorageKey, pending)
			await this.storage.setAlarm(scheduledAt)
		} catch (error) {
			reportHandledError('serving-job-sync-recovery-schedule-failed', error)
		}
	}

	private async clearPendingJobSync() {
		if (!this.storage) return
		try {
			await this.storage.delete(pendingServingJobSyncStorageKey)
		} catch (error) {
			reportHandledError('serving-job-sync-recovery-clear-failed', error)
		}
	}

	async run(env: Env, update: PackageServingUpdate) {
		const next = this.tail.then(async () => {
			this.bindOwner?.(update.userId, update.actor?.userId)
			if (update.kind === 'advance') {
				const { advancePackageServingCommit, ServingJobSyncFailedError } =
					await import('#worker/package-capabilities/serving-commit-advance.ts')
				try {
					const result = await advancePackageServingCommit({ env, ...update })
					await this.clearPendingJobSync()
					return result
				} catch (error) {
					if (error instanceof ServingJobSyncFailedError) {
						await this.schedulePendingJobSync(update, error.servingCommit)
					}
					throw error
				}
			}
			if (update.expectedServingCommit) {
				const { readEntitySourceById } = await import('./entity-sources.ts')
				const source = await readEntitySourceById(env.APP_DB, update.sourceId)
				if (
					!source ||
					source.user_id !== update.userId ||
					source.serving_commit !== update.expectedServingCommit
				) {
					return { advanced: false }
				}
			}
			const { syncPublishedPackageJobs } =
				await import('#worker/jobs/service.ts')
			await syncPublishedPackageJobs({
				env,
				...update,
				actorUserId: update.actor?.userId,
				actorCredential: update.actor?.credential ?? null,
			})
			if (this.activeRecoveryPackageId !== update.packageId) {
				await this.clearPendingJobSync()
			}
			return { advanced: false }
		})
		this.tail = next.then(
			() => {},
			// The caller awaits `next` below and sees its rejection.
			() => {},
		)
		return await next
	}

	private async rescheduleOrExhaust(
		storage: PackageServingJobSyncStorage,
		pending: PendingServingJobSync,
		error: unknown,
	) {
		const nextAttempt = pending.attempts + 1
		if (nextAttempt < servingJobSyncRetryDelaysMs.length) {
			const delay = servingJobSyncRetryDelaysMs[nextAttempt]!
			const scheduledAt = this.now() + delay
			await storage.put(pendingServingJobSyncStorageKey, {
				...pending,
				attempts: nextAttempt,
				scheduledAt,
			})
			await storage.setAlarm(scheduledAt)
		} else {
			await storage.delete(pendingServingJobSyncStorageKey)
			reportHandledError('serving-job-sync-recovery-exhausted', error)
		}
	}

	/**
	 * Finish a post-advance job sync that failed after the serving pointer moved,
	 * scheduled via Durable Object alarm so recovery does not depend on any UI
	 * re-approve action.
	 */
	async retryPendingJobSync(env: Env): Promise<boolean> {
		if (!this.storage) return false
		const storage = this.storage
		const next = this.tail.then(async () => {
			const pending = await storage.get<PendingServingJobSync>(
				pendingServingJobSyncStorageKey,
			)
			if (!pending) return null
			this.bindOwner?.(pending.userId, pending.actor?.userId)
			const { recoverServingCommitJobSync } =
				await import('#worker/package-capabilities/serving-commit-advance.ts')
			try {
				const recovered = await recoverServingCommitJobSync({
					env,
					sourceId: pending.sourceId,
					userId: pending.userId,
					commit: pending.commit,
					actor: pending.actor,
				})
				if (!recovered) {
					await storage.delete(pendingServingJobSyncStorageKey)
					return null
				}
				return { pending, recovered }
			} catch (error) {
				console.warn('serving-job-sync-recovery-retry', {
					sourceId: pending.sourceId,
					commit: pending.commit,
					attempt: pending.attempts + 1,
					userImpact:
						'package jobs remain on the prior serving commit until the next alarm retry succeeds',
					error,
				})
				await this.rescheduleOrExhaust(storage, pending, error)
				return null
			}
		})
		this.tail = next.then(
			() => {},
			// The caller awaits `next` below; any retry error is already handled inside.
			() => {},
		)
		const outcome = await next
		if (!outcome) return false
		const { pending, recovered } = outcome
		// Settlement can re-enter the queue. Restore the pending actor inside
		// each continuation after checking that the record is still current.
		this.activeRecoveryPackageId = recovered.packageId
		try {
			const { settleServingCommitProjection } =
				await import('#worker/package-capabilities/serving-commit-advance.ts')
			await settleServingCommitProjection(
				{
					env,
					sourceId: recovered.sourceId,
					userId: recovered.userId,
					actor: pending.actor,
					expectedServingCommit: recovered.servingCommit,
				},
				recovered.packageId,
			)
		} catch (error) {
			console.warn('serving-job-sync-projection-settle-retry', {
				sourceId: recovered.sourceId,
				packageId: recovered.packageId,
				commit: pending.commit,
				attempt: pending.attempts + 1,
				userImpact:
					'saved package metadata and subscriptions remain stale until the next alarm retry succeeds',
				error,
			})
			const reschedule = this.tail.then(async () => {
				const current = await storage.get<PendingServingJobSync>(
					pendingServingJobSyncStorageKey,
				)
				if (
					current &&
					current.commit === pending.commit &&
					current.scheduledAt === pending.scheduledAt
				) {
					this.bindOwner?.(current.userId, current.actor?.userId)
					await this.rescheduleOrExhaust(storage, current, error)
				}
			})
			this.tail = reschedule.then(
				() => {},
				// The caller awaits `reschedule` below.
				() => {},
			)
			await reschedule
			return false
		} finally {
			if (this.activeRecoveryPackageId === recovered.packageId) {
				this.activeRecoveryPackageId = null
			}
		}
		const finalize = this.tail.then(async () => {
			const current = await storage.get<PendingServingJobSync>(
				pendingServingJobSyncStorageKey,
			)
			if (
				current &&
				current.commit === pending.commit &&
				current.scheduledAt === pending.scheduledAt
			) {
				this.bindOwner?.(current.userId, current.actor?.userId)
				await storage.delete(pendingServingJobSyncStorageKey)
			}
		})
		this.tail = finalize.then(
			() => {},
			// The caller awaits `finalize` below.
			() => {},
		)
		await finalize
		return true
	}
}
