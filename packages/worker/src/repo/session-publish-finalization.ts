import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	isDeadlineExceededError,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { CommunityActionError } from '#worker/community/errors.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	publishChecksVersion,
	readPublishedPublishChecksVersion,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { isUserCodeError } from '#worker/user-code-error.ts'
import { getEntitySourceByIdForUser } from './entity-sources.ts'
import { readPublishGitNoteFromArtifactsRepo } from './publish-git-notes.ts'
import { listPublishedBundleArtifactProvenance } from './published-bundle-artifacts-repo.ts'
import type { RepoSessionLastPublish } from './types.ts'

const storageKey = 'repo-session:package-finalization'
const waveTimeoutMs = 120_000
const waveLeaseMs = 150_000
const maxWaveAttempts = 3
const maxTargetsPerWave = 8

type Finalization = {
	sessionId: string
	userId: OwnerId
	sourceId: string
	packageId: string
	commit: string
	startedAt: string
	absorbedUpstreamCommit?: string
	expectedPriorServingCommit?: string
	readyToPromote?: boolean
	rollback?: { reason: string; publishedAttempt: number }
	builtTargets?: number
	lastAttemptTimedOut?: boolean
	notice?: string
	leaseUntil: number
	attempts: number
	finishedAt: string | null
	error: string | null
}

export type AdoptPackageFinalizationInput = {
	userId: OwnerId
	sourceId: string
	packageId: string
	expectedSealedCommit: string
	expectedPriorServingCommit: string
	dryRun: boolean
}

export class SessionPublishFinalization {
	private readonly storage: DurableObjectStorage
	private readonly env: Env
	private readonly close: (record: Finalization) => Promise<void>
	private readonly bindOwner?: (userId: OwnerId) => void
	private closing?: Promise<void>
	private purged = false
	private activeWave?: Promise<{
		record: Finalization
		progressed: boolean
	} | null>

	constructor(
		storage: DurableObjectStorage,
		env: Env,
		close: (record: Finalization) => Promise<void>,
		bindOwner?: (userId: OwnerId) => void,
	) {
		this.storage = storage
		this.env = env
		this.close = close
		this.bindOwner = bindOwner
	}

	async schedule(
		input: Omit<
			Finalization,
			'leaseUntil' | 'attempts' | 'finishedAt' | 'error'
		>,
	) {
		this.bindOwner?.(input.userId)
		await this.storage.transaction(async (tx) => {
			if (this.purged) throw new Error('This session has been purged.')
			if (await tx.get(storageKey))
				throw new Error(
					'This session already has package finalization recorded.',
				)
			await tx.put(storageKey, {
				...input,
				leaseUntil: 0,
				attempts: 0,
				finishedAt: null,
				error: null,
			} satisfies Finalization)
			await tx.setAlarm(Date.now())
		})
	}

	async status(): Promise<RepoSessionLastPublish | null> {
		const record = await this.storage.get<Finalization>(storageKey)
		return record ? publishStatus(record) : null
	}

	async adopt(input: AdoptPackageFinalizationInput) {
		const { sourceId, packageId, userId, expectedPriorServingCommit } = input
		const commit = input.expectedSealedCommit
		const refusal = (reason: string) => ({
			outcome: 'refused' as const,
			reason,
		})
		const source = await getEntitySourceByIdForUser(this.env.APP_DB, {
			id: sourceId,
			userId,
		})
		if (source?.entity_kind !== 'package' || source.entity_id !== packageId)
			return refusal('Package source not found.')
		const existing = await this.storage.get<Finalization>(storageKey)
		if (existing) {
			if (
				existing.commit !== commit ||
				existing.expectedPriorServingCommit !== expectedPriorServingCommit
			)
				return refusal('A different finalization handoff is already recorded.')
			return { outcome: 'tracked' as const, status: publishStatus(existing) }
		}
		if (source.published_commit !== commit)
			return refusal(
				'The published commit does not match the expected sealed commit.',
			)
		if (
			commit === expectedPriorServingCommit ||
			source.serving_commit !== expectedPriorServingCommit
		)
			return refusal(
				'The serving commit does not match a distinct expected prior commit.',
			)
		const seal = await readPublishedPublishChecksVersion({
			env: this.env,
			sourceId,
			publishedCommit: commit,
			publishedAttempt: source.published_attempt ?? 0,
		})
		if (seal !== publishChecksVersion)
			return refusal(
				'The expected published commit has no current publish seal.',
			)
		const note = await readPublishGitNoteFromArtifactsRepo({
			env: this.env,
			repoId: source.repo_id,
			commitOid: commit,
		})
		if (!note.found)
			return refusal('The expected published commit has no publish note.')
		if (input.dryRun) return { outcome: 'would_schedule' as const }
		await this.schedule({
			sessionId: `admin-adopt-publish-${sourceId}-${commit}`,
			sourceId,
			packageId,
			userId,
			commit,
			expectedPriorServingCommit,
			startedAt: new Date().toISOString(),
		})
		return { outcome: 'scheduled' as const }
	}

	async closeSession(record?: Finalization) {
		if (!this.closing) {
			this.closing = (async () => {
				const tracked =
					record ?? (await this.storage.get<Finalization>(storageKey))
				if (tracked && tracked.expectedPriorServingCommit === undefined)
					await this.close(tracked)
			})()
		}
		const closing = this.closing
		try {
			await closing
		} catch (error) {
			if (this.closing === closing) this.closing = undefined
			throw error
		}
	}

	async finish(input: {
		sessionId: string
		userId: OwnerId
		publishedCommit: string
	}) {
		let current = await this.storage.get<Finalization>(storageKey)
		if (
			!current ||
			current.sessionId !== input.sessionId ||
			current.userId !== input.userId ||
			current.commit !== input.publishedCommit
		) {
			throw new Error(
				'Package finalization was not recorded for this session and commit.',
			)
		}
		while (!current.finishedAt) {
			const next = await this.runWave()
			if (!next) throw new Error('Package finalization record was removed.')
			current = next.record
			if (!next.progressed) break
		}
		return {
			...publishStatus(current),
			...(current.notice ? { notice: current.notice } : {}),
		}
	}

	async alarm() {
		await this.runWave()
	}

	stopForPurge() {
		this.purged = true
	}

	private async runWave() {
		if (this.purged) return null
		if (this.activeWave) return await this.activeWave
		this.activeWave = this.attemptWave()
		try {
			return await this.activeWave
		} finally {
			this.activeWave = undefined
		}
	}

	private async attemptWave(): Promise<{
		record: Finalization
		progressed: boolean
	} | null> {
		const current = await this.storage.get<Finalization>(storageKey)
		if (!current) return null
		this.bindOwner?.(current.userId)
		if (current.finishedAt) return { record: current, progressed: false }
		if (current.leaseUntil > Date.now()) {
			await this.write(current, current.leaseUntil)
			return { record: current, progressed: false }
		}
		if (current.rollback) {
			const claimed = { ...current, leaseUntil: Date.now() + waveLeaseMs }
			if (!(await this.write(claimed, claimed.leaseUntil))) return null
			const error = await this.fail(
				claimed,
				getAppBaseUrl({ env: this.env }),
				current.rollback.reason,
			)
			const finished = {
				...claimed,
				finishedAt: new Date().toISOString(),
				error,
			}
			await this.write(finished, null)
			return { record: finished, progressed: true }
		}
		const sourceKey = { id: current.sourceId, userId: current.userId }
		const revision = {
			env: this.env,
			userId: current.userId,
			sourceId: current.sourceId,
			commit: current.commit,
		}
		let builtTargets: number
		try {
			builtTargets = (
				await listPublishedBundleArtifactProvenance(this.env.APP_DB, {
					...revision,
					publishedCommit: current.commit,
				})
			).length
		} catch (cause) {
			reportHandledError('repo-session-finalization-provenance', cause)
			const retry = { ...current, leaseUntil: Date.now() + waveLeaseMs }
			await this.write(retry, retry.leaseUntil)
			return { record: retry, progressed: false }
		}
		const madeProgress =
			current.builtTargets !== undefined && builtTargets > current.builtTargets
		const priorAttempts = madeProgress ? 0 : current.attempts
		const claimed = {
			...current,
			leaseUntil: Date.now() + waveLeaseMs,
			attempts: priorAttempts + 1,
			builtTargets,
		}
		if (!(await this.write(claimed, claimed.leaseUntil))) return null
		const baseUrl = getAppBaseUrl({ env: this.env })
		let error: string | null = null
		let notice: string | undefined
		const source = await getEntitySourceByIdForUser(this.env.APP_DB, sourceKey)
		const alreadyPromoted =
			source?.published_commit === claimed.commit &&
			(source.serving_commit === claimed.commit ||
				source.held_commit === claimed.commit)
		const adopted = claimed.expectedPriorServingCommit !== undefined
		const reconcile = adopted ? claimed.readyToPromote : alreadyPromoted
		const fail = async (reason: string) => {
			if (!adopted || !source) return await this.fail(claimed, baseUrl, reason)
			const rollback = {
				...claimed,
				rollback: { reason, publishedAttempt: source.published_attempt ?? 0 },
			}
			if (!(await this.write(rollback, rollback.leaseUntil))) return reason
			return await this.fail(rollback, baseUrl, reason)
		}
		try {
			await this.closeSession(claimed)
		} catch (cause) {
			reportHandledError('repo-session-finalization-close', cause)
			if (priorAttempts < maxWaveAttempts)
				return { record: claimed, progressed: false }
			const failed = {
				...claimed,
				finishedAt: new Date().toISOString(),
				error: 'The tracked publish could not close its editing session.',
			}
			await this.write(failed, null)
			return { record: failed, progressed: true }
		}
		try {
			if (source?.published_commit !== claimed.commit) {
				error =
					'A newer publish or ownership change superseded this finalization.'
			} else if (
				claimed.expectedPriorServingCommit !== undefined &&
				source.serving_commit !== claimed.expectedPriorServingCommit &&
				source.serving_commit !== claimed.commit
			) {
				error =
					'The serving commit changed after adoption; no revision was promoted.'
			} else if (
				reconcile &&
				priorAttempts < maxWaveAttempts + (adopted ? 0 : 1)
			) {
				const { advanceServingCommit } =
					await import('#worker/package-capabilities/serving-commit-advance.ts')
				await withDeadline(
					{ label: 'session.finalization_promotion', timeoutMs: waveTimeoutMs },
					() => advanceServingCommit(revision),
				)
			} else if (priorAttempts >= maxWaveAttempts) {
				error = reconcile
					? adopted
						? alreadyPromoted
							? 'Serving or job reconciliation failed after three attempts. Inspect the serving revision and job bindings.'
							: await fail('Serving promotion failed after three attempts.')
						: 'The revision was promoted, but post-build finalization did not complete.'
					: await fail(
							current.lastAttemptTimedOut
								? 'The artifact rebuild wave timed out after three attempts without progress.'
								: 'The artifact rebuild wave stopped making progress after three attempts.',
						)
			} else {
				const { rebuildPublishedPackageArtifactsViaRepoSession } =
					await import('#mcp/capabilities/repo/package-artifact-rebuild.ts')
				const result = await withDeadline(
					{ label: 'session.finalization_wave', timeoutMs: waveTimeoutMs },
					(signal) =>
						rebuildPublishedPackageArtifactsViaRepoSession({
							env: this.env,
							rpcSessionId: `session-finalization-${claimed.sourceId}`,
							sourceId: claimed.sourceId,
							userId: claimed.userId,
							publishedCommit: claimed.commit,
							baseUrl,
							maxTargets: maxTargetsPerWave,
							...(adopted ? { deferServingAdvance: true } : {}),
							signal,
						}),
				)
				if ((result.remainingTargetCount ?? 0) > 0) {
					const next = {
						...claimed,
						// Repairs can finish without adding an artifact row.
						attempts: result.rebuiltTargetCount > 0 ? 0 : claimed.attempts,
						leaseUntil: 0,
						lastAttemptTimedOut: false,
					}
					await this.write(next, Date.now())
					return { record: next, progressed: true }
				}
				if (adopted) {
					const ready = {
						...claimed,
						readyToPromote: true,
						attempts: 0,
						leaseUntil: 0,
						lastAttemptTimedOut: false,
					}
					await this.write(ready, Date.now())
					return { record: ready, progressed: true }
				}
			}
			if (!error) {
				const settled = await getEntitySourceByIdForUser(
					this.env.APP_DB,
					sourceKey,
				)
				if (
					settled?.published_commit !== claimed.commit ||
					(settled.serving_commit !== claimed.commit &&
						settled.held_commit !== claimed.commit)
				) {
					error = 'This commit did not become the serving or held revision.'
				} else if (claimed.absorbedUpstreamCommit) {
					notice = await this.absorb(claimed, claimed.absorbedUpstreamCommit)
				}
			}
		} catch (cause) {
			const timedOut = isDeadlineExceededError(cause)
			const needsReconciliation =
				reconcile ||
				alreadyPromoted ||
				(!timedOut && (await this.isPromoted(claimed)))
			if (timedOut || needsReconciliation) {
				reportHandledError(
					needsReconciliation
						? 'repo-session-finalization-serving-or-job-reconciliation-incomplete'
						: 'repo-session-finalization-wave-incomplete',
					cause,
				)
				const retry = { ...claimed, lastAttemptTimedOut: timedOut }
				await this.write(retry, retry.leaseUntil)
				return { record: retry, progressed: false }
			}
			reportHandledError('repo-session-finalization', cause)
			error = await fail(
				isUserCodeError(cause)
					? getErrorMessage(cause).slice(0, 1600)
					: 'The bundle artifact rebuild failed.',
			)
		}
		const finished = {
			...claimed,
			finishedAt: new Date().toISOString(),
			error,
			notice,
		}
		await this.write(finished, null)
		return { record: finished, progressed: true }
	}

	private async isPromoted(record: Finalization) {
		const source = await getEntitySourceByIdForUser(this.env.APP_DB, {
			id: record.sourceId,
			userId: record.userId,
		})
		return (
			source?.published_commit === record.commit &&
			(source.serving_commit === record.commit ||
				source.held_commit === record.commit)
		)
	}

	private async absorb(record: Finalization, originCommit: string) {
		try {
			const { absorbCommunityForkUpstream } =
				await import('#worker/community/service.ts')
			await absorbCommunityForkUpstream({
				env: this.env,
				userId: record.userId,
				packageId: record.packageId,
				originCommit,
				publishedRevision: { sourceId: record.sourceId, commit: record.commit },
			})
		} catch (error) {
			if (
				error instanceof CommunityActionError &&
				error.message.includes('self-authored')
			)
				return
			reportHandledError('absorb-fork-upstream-after-publish', error)
			return 'Published, but the behind-upstream banner did not clear. Absorb the upstream commit separately if this revision is still current.'
		}
	}

	private async fail(record: Finalization, baseUrl: string, reason: string) {
		try {
			const { settleFailedPublishRebuild } =
				await import('#mcp/capabilities/repo/settle-failed-publish-rebuild.ts')
			const result = await settleFailedPublishRebuild({
				env: this.env,
				baseUrl,
				ownerUserId: record.userId,
				packageId: record.packageId,
				sourceId: record.sourceId,
				failedCommit: record.commit,
				clearSealOnlyAfterRestore: true,
				...(record.expectedPriorServingCommit !== undefined && {
					expectedServingCommit: record.expectedPriorServingCommit,
					expectedPublishedAttempt: record.rollback?.publishedAttempt,
				}),
				sentryScope: 'repoPublishSession.restore-after-rebuild-failure',
			})
			if (result.status === 'restored') {
				return `${reason} published_commit points to the built commit "${result.commit}". Commit "${record.commit}" stays on the source branch. Publish it again with packagePublishExternalPush.`
			}
			if (result.status === 'superseded')
				return `${reason} A newer publish owns published_commit.`
		} catch (error) {
			reportHandledError('settle-failed-session-rebuild', error)
			return `${reason} Restoring the previous publish also failed. Inspect package publish status before retrying.`
		}
		return `${reason} No previous built commit was restored. Inspect package publish status before retrying.`
	}

	private async write(record: Finalization, wakeAt: number | null) {
		return await this.storage.transaction(async (tx) => {
			if (this.purged || !(await tx.get(storageKey))) return false
			await tx.put(storageKey, record)
			if (wakeAt === null) await tx.deleteAlarm()
			else await tx.setAlarm(wakeAt)
			return true
		})
	}
}

function publishStatus(record: Finalization): RepoSessionLastPublish {
	return {
		state: !record.finishedAt
			? 'finalizing'
			: record.error
				? 'finalization_failed'
				: 'published',
		started_at: record.startedAt,
		finished_at: record.finishedAt,
		published_commit: record.commit,
		result_status: !record.finishedAt
			? null
			: record.error
				? 'finalization_failed'
				: 'ok',
		error_name: record.error ? 'PackagePublishFinalizationError' : null,
		error_message: record.error,
	}
}
