import * as Fiber from 'effect/Fiber'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import * as Exit from 'effect/Exit'
import * as Clock from 'effect/Clock'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import {
	type ExternalReconcileCursor,
	type ExternalReconcileSourceRow,
	listEntitySourcesForExternalReconcile,
	updateEntitySource,
} from '#worker/repo/entity-sources.ts'
import { resolveArtifactSourceHead } from '#worker/repo/artifacts.ts'
import { revokeStaleArtifactsTokens } from '#worker/repo/artifacts-tokens.ts'
import { dispatchReconciledPushPublish } from './reconciled-push-publish.ts'
import { getSavedPackageLockedAt } from '#worker/package-registry/repo.ts'
import { isSavedPackageLocked } from '#worker/package-registry/package-publish-lock.ts'
import { getPendingPackageApprovalRequest } from '#worker/package-capabilities/approval-requests-repo.ts'
import {
	clearExpiredPackageGitWriteMinters,
	findPackageAppPusher,
} from '#worker/package-runtime/package-app-authority.ts'

export type ReconcileArtifactsPushesResult = {
	checked: number
	dispatched: number
	alreadyPublished: number
	missingHead: number
	lockedSkipped: number
	approvalRequiredSkipped: number
	failedHeadSkipped: number
	errors: number
	sourceTimeouts: number
	tokenCleanupErrors: number
	tokensRevoked: number
	batches: number
	budgetExhausted: boolean
}

const defaultBatchSize = 50
const defaultStaleAfterMinutes = 5
/**
 * Wall-clock budget for one cron tick. The reconcile loop keeps pulling
 * batches of stale sources until it either drains the backlog or exceeds
 * this budget, so throughput scales with available time instead of being
 * capped at one batch per five-minute tick.
 */
export const reconcileTimeBudgetMs = 60_000
/**
 * Most one source may hold a tick. A tick only reads HEAD and dispatches the
 * publish run, so a source past this is a slow read; a later tick re-selects
 * it.
 */
export const reconcileSourceTimeoutMs = 45_000
/** How long a HEAD whose checks failed is skipped before checks run again. */
export const failedHeadRetryWindowMinutes = 6 * 60

type SourceOutcome =
	| 'missingHead'
	| 'lockedSkipped'
	| 'alreadyPublished'
	| 'approvalRequiredSkipped'
	| 'failedHeadSkipped'
	| 'dispatched'

class ReconcileSourceTimeoutError extends Error {
	constructor(timeoutMs: number) {
		super(`Reconcile source exceeded its ${timeoutMs}ms deadline.`)
		this.name = 'ReconcileSourceTimeoutError'
	}
}

function withSourceDeadline<T, E>(
	work: Effect.Effect<T, E>,
	timeoutMs: number,
) {
	return Effect.gen(function* () {
		// A source already in flight can finish even if the tick stops waiting.
		const fiber = yield* Effect.forkDetach(work, { startImmediately: true })
		return yield* Fiber.join(fiber).pipe(
			Effect.timeoutOrElse({
				duration: timeoutMs,
				orElse: () => Effect.fail(new ReconcileSourceTimeoutError(timeoutMs)),
			}),
		)
	})
}

function minutesAgoIso(now: Date, minutes: number) {
	return new Date(now.getTime() - minutes * 60_000).toISOString()
}

function shouldRunDailyTokenCleanup(now: Date) {
	return now.getUTCHours() === 3 && now.getUTCMinutes() < 5
}

export const reconcileArtifactsPushes = Effect.fn(
	'reconcile-artifacts-pushes.reconcileArtifactsPushes',
)(function* (input: {
	env: Env
	baseUrl: string
	batchSize?: number
	staleAfterMinutes?: number
	timeBudgetMs?: number
	sourceTimeoutMs?: number
	now?: Date
}): Effect.fn.Return<ReconcileArtifactsPushesResult, unknown> {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const batchSize = input.batchSize ?? defaultBatchSize
	const before = minutesAgoIso(
		now,
		input.staleAfterMinutes ?? defaultStaleAfterMinutes,
	)
	const deadlineMs =
		(yield* Clock.currentTimeMillis) +
		(input.timeBudgetMs ?? reconcileTimeBudgetMs)
	const result: ReconcileArtifactsPushesResult = {
		checked: 0,
		dispatched: 0,
		alreadyPublished: 0,
		missingHead: 0,
		lockedSkipped: 0,
		approvalRequiredSkipped: 0,
		failedHeadSkipped: 0,
		errors: 0,
		sourceTimeouts: 0,
		tokenCleanupErrors: 0,
		tokensRevoked: 0,
		batches: 0,
		budgetExhausted: false,
	}
	const shouldCleanupTokens = shouldRunDailyTokenCleanup(now)
	const includeAllSources = shouldCleanupTokens
	// Sources whose cursor write failed stay stale and would be re-selected by
	// the next batch query; tracking seen ids prevents re-processing them in a
	// tight loop within a single tick.
	const seenSourceIds = new Set<string>()
	let after: ExternalReconcileCursor | undefined
	while (!result.budgetExhausted) {
		const batch = yield* legacy(
			'reconcile-artifacts-pushes.reconcileArtifactsPushes.listEntitySourcesForExternalReconcile',
			() =>
				listEntitySourcesForExternalReconcile(input.env.APP_DB, {
					before,
					limit: batchSize,
					after,
					...(includeAllSources ? { includeAll: true } : {}),
				}),
		)
		const lastRow = batch.at(-1)
		if (lastRow) {
			// Advance the keyset past every fetched row so a head row whose
			// `last_external_check_at` write keeps failing cannot pin the front
			// of the stale ordering and starve the sources behind it.
			after = {
				staleOrderedAt: lastRow.last_external_check_at ?? lastRow.created_at,
				id: lastRow.id,
			}
		}
		const sources = batch.filter((source) => !seenSourceIds.has(source.id))
		if (sources.length === 0) break
		result.batches += 1
		for (const source of sources) {
			seenSourceIds.add(source.id)
			yield* reconcileSource({
				env: input.env,
				baseUrl: input.baseUrl,
				source,
				now,
				shouldCleanupTokens,
				sourceTimeoutMs: input.sourceTimeoutMs ?? reconcileSourceTimeoutMs,
				result,
			})
			if ((yield* Clock.currentTimeMillis) >= deadlineMs) {
				result.budgetExhausted = true
				break
			}
		}
		if (batch.length < batchSize) break
	}
	console.info('reconcile_artifacts_pushes', result)
	return result
})

const reconcileSource = Effect.fn('reconcile-artifacts-pushes.reconcileSource')(
	function* (input: {
		env: Env
		baseUrl: string
		source: ExternalReconcileSourceRow
		now: Date
		shouldCleanupTokens: boolean
		sourceTimeoutMs: number
		result: ReconcileArtifactsPushesResult
	}) {
		const { env, source, now, result } = input
		if (source.entity_kind === 'repo') {
			return
		}
		result.checked += 1
		{
			const attempt2 = yield* Effect.exit(
				Effect.gen(function* () {
					const outcome = yield* withSourceDeadline(
						checkSource(input),
						input.sourceTimeoutMs,
					)
					result[outcome] += 1
				}),
			)
			if (Exit.isFailure(attempt2)) {
				const error = Cause.squash(attempt2.cause)

				const message = getErrorMessage(error)
				if (error instanceof ReconcileSourceTimeoutError) {
					result.sourceTimeouts += 1
					console.warn('reconcile_artifacts_pushes source failed', {
						sourceId: source.id,
						repoId: source.repo_id,
						error: message,
					})
				} else {
					result.errors += 1
					console.warn('reconcile_artifacts_pushes source failed', {
						sourceId: source.id,
						repoId: source.repo_id,
						error: message,
					})
				}
				{
					const attempt3 = yield* Effect.exit(
						Effect.gen(function* () {
							yield* legacy(
								'reconcile-artifacts-pushes.reconcileSource.updateEntitySource',
								() =>
									updateEntitySource(env.APP_DB, {
										id: source.id,
										userId: source.user_id,
										lastExternalCheckAt: now.toISOString(),
									}),
							)
						}),
					)
					if (Exit.isFailure(attempt3)) {
						const updateError = Cause.squash(attempt3.cause)

						console.warn('reconcile_artifacts_pushes cursor update failed', {
							sourceId: source.id,
							repoId: source.repo_id,
							error: getErrorMessage(updateError),
						})
					}
				}
			}
		}
	},
)

const checkSource = Effect.fn('reconcile-artifacts-pushes.checkSource')(
	function* (input: {
		env: Env
		baseUrl: string
		source: ExternalReconcileSourceRow
		now: Date
		shouldCleanupTokens: boolean
		result: ReconcileArtifactsPushesResult
	}): Effect.fn.Return<SourceOutcome, unknown> {
		const { env, source, now, result } = input
		const advanceCursor = () =>
			updateEntitySource(env.APP_DB, {
				id: source.id,
				userId: source.user_id,
				lastExternalCheckAt: now.toISOString(),
			})
		// Once HEAD is published, an expired write token cannot push anything newer.
		const clearExpiredMinters = Effect.fn(
			'reconcile-artifacts-pushes.clearExpiredMinters',
		)(function* () {
			if (source.entity_kind !== 'package') return
			yield* Effect.catchCause(
				legacy(
					'reconcile-artifacts-pushes.clearExpiredMinters.clearExpiredPackageGitWriteMinters',
					() =>
						clearExpiredPackageGitWriteMinters({
							db: env.APP_DB,
							scope: { orgId: source.user_id, packageId: source.entity_id },
							now,
						}),
				),
				(cause) =>
					Effect.sync(() =>
						((error: unknown) => {
							console.warn(
								'reconcile_artifacts_pushes: could not clear expired git write minters, so a later push may publish as unknown',
								error,
							)
						})(Cause.squash(cause)),
					),
			)
		})
		const head = yield* legacy(
			'reconcile-artifacts-pushes.checkSource.resolveArtifactSourceHead',
			() => resolveArtifactSourceHead(env, source.repo_id),
		)
		if (input.shouldCleanupTokens) {
			{
				const attempt4 = yield* Effect.exit(
					Effect.gen(function* () {
						const cleanup = yield* legacy(
							'reconcile-artifacts-pushes.checkSource.revokeStaleArtifactsTokens',
							() =>
								revokeStaleArtifactsTokens(env, source.repo_id, {
									keepAfter: now,
								}),
						)
						result.tokensRevoked += cleanup.revoked
					}),
				)
				if (Exit.isFailure(attempt4)) {
					const cleanupError = Cause.squash(attempt4.cause)

					result.tokenCleanupErrors += 1
					console.warn('reconcile_artifacts_pushes token cleanup failed', {
						sourceId: source.id,
						repoId: source.repo_id,
						error: getErrorMessage(cleanupError),
					})
				}
			}
		}
		// Unchanged (or unresolvable) HEADs only advance the reconcile cursor;
		// the RepoSession Durable Object is spun up solely for changed HEADs.
		if (!head.commit) {
			yield* legacy(
				'reconcile-artifacts-pushes.checkSource.advanceCursor',
				() => advanceCursor(),
			)
			return 'missingHead'
		}
		if (
			source.entity_kind === 'package' &&
			isSavedPackageLocked(
				yield* legacy(
					'reconcile-artifacts-pushes.checkSource.getSavedPackageLockedAt',
					() =>
						getSavedPackageLockedAt(env.APP_DB, {
							userId: source.user_id,
							packageId: source.entity_id,
						}),
				),
			)
		) {
			yield* legacy(
				'reconcile-artifacts-pushes.checkSource.advanceCursor',
				() => advanceCursor(),
			)
			return 'lockedSkipped'
		}
		if (head.commit === source.published_commit) {
			const horizonPassed =
				source.external_check_until !== null &&
				source.external_check_until <= now.toISOString()
			yield* legacy(
				'reconcile-artifacts-pushes.checkSource.updateEntitySource',
				() =>
					updateEntitySource(env.APP_DB, {
						id: source.id,
						userId: source.user_id,
						lastExternalCheckAt: now.toISOString(),
						...(horizonPassed ? { externalCheckUntil: null } : {}),
					}),
			)
			yield* clearExpiredMinters()
			return 'alreadyPublished'
		}
		const pendingApproval =
			source.entity_kind === 'package'
				? yield* legacy(
						'reconcile-artifacts-pushes.checkSource.getPendingPackageApprovalRequest',
						() =>
							getPendingPackageApprovalRequest(env.APP_DB, {
								packageId: source.entity_id,
								ownerUserId: source.user_id,
								reason: 'credential_needs_changed',
							}),
					)
				: null
		// A request against an older published commit is stale; re-running the
		// gate supersedes it.
		if (
			pendingApproval?.pendingCommit === head.commit &&
			pendingApproval.baseCommit === source.published_commit
		) {
			yield* legacy(
				'reconcile-artifacts-pushes.checkSource.advanceCursor',
				() => advanceCursor(),
			)
			return 'approvalRequiredSkipped'
		}
		if (
			source.external_check_failed_commit === head.commit &&
			source.external_check_failed_at !== null &&
			source.external_check_failed_at >
				minutesAgoIso(now, failedHeadRetryWindowMinutes)
		) {
			console.info('reconcile_artifacts_pushes failed head skipped', {
				sourceId: source.id,
				commit: head.commit,
				failedAt: source.external_check_failed_at,
			})
			yield* legacy(
				'reconcile-artifacts-pushes.checkSource.advanceCursor',
				() => advanceCursor(),
			)
			return 'failedHeadSkipped'
		}
		// Publish as the person who pushed this HEAD; otherwise the publisher is
		// unknown.
		const packageSource = source.entity_kind === 'package' ? source : null
		const commit = head.commit
		const pusher = packageSource
			? yield* legacy(
					'reconcile-artifacts-pushes.checkSource.findPackageAppPusher',
					() =>
						findPackageAppPusher({
							db: env.APP_DB,
							scope: {
								orgId: packageSource.user_id,
								packageId: packageSource.entity_id,
							},
							commit,
						}),
				)
			: null
		return yield* dispatchReconciledPushPublish({
			env,
			baseUrl: input.baseUrl,
			source,
			commit,
			pusher,
		})
	},
)
