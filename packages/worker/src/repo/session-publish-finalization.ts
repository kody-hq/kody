import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	isDeadlineExceededError,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { isUserCodeError } from '#worker/user-code-error.ts'
import { getEntitySourceByIdForUser } from './entity-sources.ts'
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
	leaseUntil: number
	attempts: number
	finishedAt: string | null
	error: string | null
}

export class SessionPublishFinalization {
	private readonly storage: DurableObjectStorage
	private readonly env: Env
	private activeWave?: Promise<{
		record: Finalization
		progressed: boolean
	} | null>

	constructor(storage: DurableObjectStorage, env: Env) {
		this.storage = storage
		this.env = env
	}

	async schedule(
		input: Omit<
			Finalization,
			'leaseUntil' | 'attempts' | 'finishedAt' | 'error'
		>,
	) {
		await this.storage.transaction(async (tx) => {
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
		return publishStatus(current)
	}

	async alarm() {
		await this.runWave()
	}

	private async runWave() {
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
		if (current.finishedAt) return { record: current, progressed: false }
		if (current.leaseUntil > Date.now()) {
			await this.storage.setAlarm(current.leaseUntil)
			return { record: current, progressed: false }
		}
		const claimed = {
			...current,
			leaseUntil: Date.now() + waveLeaseMs,
			attempts: current.attempts + 1,
		}
		await this.write(claimed, claimed.leaseUntil)
		const baseUrl = getAppBaseUrl({ env: this.env })
		let error: string | null = null
		try {
			const source = await getEntitySourceByIdForUser(this.env.APP_DB, {
				id: claimed.sourceId,
				userId: claimed.userId,
			})
			if (source?.published_commit !== claimed.commit) {
				error =
					'A newer publish or ownership change superseded this finalization.'
			} else if (current.attempts >= maxWaveAttempts) {
				error = await this.fail(
					claimed,
					baseUrl,
					'The artifact rebuild wave stopped making progress after three attempts.',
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
							signal,
						}),
				)
				if ((result.remainingTargetCount ?? 0) > 0) {
					const next = { ...claimed, leaseUntil: 0, attempts: 0 }
					await this.write(next, Date.now())
					return { record: next, progressed: true }
				}
				const settled = await getEntitySourceByIdForUser(this.env.APP_DB, {
					id: claimed.sourceId,
					userId: claimed.userId,
				})
				if (
					settled?.published_commit !== claimed.commit ||
					(settled.serving_commit !== claimed.commit &&
						settled.held_commit !== claimed.commit)
				) {
					error = 'This commit did not become the serving or held revision.'
				}
			}
		} catch (cause) {
			if (
				isDeadlineExceededError(cause) &&
				claimed.attempts < maxWaveAttempts
			) {
				return { record: claimed, progressed: false }
			}
			reportHandledError('repo-session-finalization', cause)
			error = await this.fail(
				claimed,
				baseUrl,
				isDeadlineExceededError(cause)
					? 'The artifact rebuild wave timed out after three attempts.'
					: isUserCodeError(cause)
						? getErrorMessage(cause).slice(0, 1600)
						: 'The bundle artifact rebuild failed.',
			)
		}
		const finished = { ...claimed, finishedAt: new Date().toISOString(), error }
		await this.write(finished, null)
		return { record: finished, progressed: true }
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
		await this.storage.transaction(async (tx) => {
			await tx.put(storageKey, record)
			if (wakeAt === null) await tx.deleteAlarm()
			else await tx.setAlarm(wakeAt)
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
