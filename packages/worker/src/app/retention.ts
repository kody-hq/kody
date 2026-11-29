// effect-edge: Promise callbacks for request infrastructure
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, kv, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
/**
 * soft-delete-read-filter: opt-out
 *
 * Published-bundle retention must treat soft-deleted entity_sources as still
 * present so restore-window artifacts are not pruned before hard purge.
 */
import { purgeProfiles } from '#worker/profiles/store.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { accountRetentionDispositions } from '#app/account-retention-dispositions.ts'
import { runD1WithRetry } from '#worker/d1-retry.ts'
import {
	localReadEventRetentionDays,
	pruneLocalReadEvents,
} from '#worker/credentials/local-read-store.ts'
import {
	pruneRawSigningEvents,
	rawSigningEventRetentionDays,
} from '#worker/credentials/raw-signing-store.ts'
import { agentPackagePopularityMaxAgeDays } from '#worker/usage/agent-package-conversation-uses.ts'
import {
	buildPublishedSourceManifestSnapshotKvKey,
	buildPublishedCredentialNeedsKvKey,
	buildPublishedCredentialStampKvKey,
	buildPublishedSourceSnapshotKvKey,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import {
	deleteLinkedArtifactGroups,
	linkedArtifactCommitKvPrefix,
} from '#worker/package-runtime/linked-artifact-store.ts'
import { hasActiveRepoSessionForSource } from '#worker/repo/repo-sessions.ts'
import type { RepoSessionIndexEnv } from '#worker/repo/repo-session-index-client.ts'

type RetentionPolicy = {
	table: string
	scope: 'per-user' | 'global'
	retentionDays?: number
	maxRowsPerPartition?: number
	batchSize: number
	description: string
}

type RetentionPolicyExemption = {
	table: string
	reason: string
}

type IdValue = string | number

export {
	retentionCronGateMinutes,
	retentionCronIntervalMinutes,
	shouldRunRetentionCron,
} from '@kody-internal/shared/jobs/scheduled-lanes.ts'
export const retentionDefaultBatchSize = 250
export const retentionDeleteIdsMaxParameters = 100
export const publishedBundleArtifactRetentionBatchSize = 100
/**
 * Total wall-clock budget for one retention cron run. Each hourly run keeps
 * deleting batches (round-robin across tables) until every table is drained
 * or this budget is exhausted, so backlogs shrink instead of only losing one
 * batch per table per hour.
 */
export const retentionRunTimeBudgetMs = 20_000

export const memorySuppressionRetentionDays = 90
export const platformFeedbackRetentionDays = 365
export const publishedBundleArtifactRetentionDays = 30
export const usageRollupRetentionMonths = 24
export const featureFlagExposureRetentionDays = 90
export const auditEventRetentionDays = 180
export const stripeWebhookEventRetentionDays = 30
export const agentPackageConversationUseRetentionDays =
	agentPackagePopularityMaxAgeDays

const millisecondsPerDay = 24 * 60 * 60 * 1000

/**
 * Inventory of D1 growth-table retention policies. Keep this manifest in sync
 * with the scheduled prune implementation and the data-storage contracts so
 * future growth tables have an explicit retention story or a documented exemption.
 *
 * Explicit policy / alternate_cleanup / durable_forever dispositions also live
 * in `account-retention-dispositions.ts` and must cover the same table set
 * (`account-retention-dispositions.node.test.ts`). The schema-growth heuristic
 * in `retention.node.test.ts` remains a second net for discovering new tables.
 */
export const retentionPolicies: ReadonlyArray<RetentionPolicy> = [
	{
		table: 'mcp_memory_conversation_suppressions',
		scope: 'per-user',
		retentionDays: memorySuppressionRetentionDays,
		batchSize: retentionDefaultBatchSize,
		description:
			'Conversation suppression rows are kept while active and for up to 90 days since last seen.',
	},
	{
		table: 'platform_feedback',
		scope: 'per-user',
		retentionDays: platformFeedbackRetentionDays,
		batchSize: retentionDefaultBatchSize,
		description:
			'Resolved and dismissed platform feedback is pruned 365 days after its last update; open and triaged feedback remains until resolved, dismissed, or submitter deletion.',
	},
	{
		table: 'published_bundle_artifacts',
		scope: 'per-user',
		retentionDays: publishedBundleArtifactRetentionDays,
		batchSize: publishedBundleArtifactRetentionBatchSize,
		description:
			'Published bundle rows, KV blobs, and the matching source snapshot KV keys are deleted only when older than 30 days, not current for any source, and not tied to an active repo session.',
	},
	{
		table: 'usage_rollups',
		scope: 'per-user',
		batchSize: retentionDefaultBatchSize,
		description:
			'Per user/metric/month usage rollups keep 24 months; Analytics Engine retains the raw event stream separately.',
	},
	{
		table: 'feature_flag_exposure_rollups',
		scope: 'per-user',
		retentionDays: featureFlagExposureRetentionDays,
		batchSize: retentionDefaultBatchSize,
		description:
			'Local-dev/test flag exposure rollups keep 90 days, matching Analytics Engine retention for the production exposure stream; the metric readout window is the current month.',
	},
	{
		table: 'credential_local_read_events',
		scope: 'global',
		retentionDays: localReadEventRetentionDays,
		batchSize: retentionDefaultBatchSize,
		description:
			'Local reads of a secret by the Kody CLI (with the real IP) keep 90 days; the last local read time on the secret is kept for good.',
	},
	{
		table: 'credential_raw_signing_events',
		scope: 'global',
		retentionDays: rawSigningEventRetentionDays,
		batchSize: retentionDefaultBatchSize,
		description:
			'Raw RSA signatures made with a signing credential keep 90 days; the last raw signature time on the credential is kept for good.',
	},
	{
		table: 'stripe_webhook_events',
		scope: 'global',
		retentionDays: stripeWebhookEventRetentionDays,
		batchSize: retentionDefaultBatchSize,
		description:
			'Stripe platform webhook idempotency rows keep 30 days by processed_at and are independent of account deletion.',
	},
	{
		table: 'agent_package_conversation_uses',
		scope: 'per-user',
		retentionDays: agentPackageConversationUseRetentionDays,
		batchSize: retentionDefaultBatchSize,
		description:
			'Agent package conversation-use rows keep 180 days by last_used_at, matching the query-time popularity window.',
	},
] as const

export const retentionPolicyExemptions: ReadonlyArray<RetentionPolicyExemption> =
	accountRetentionDispositions
		.filter(
			(
				disposition,
			): disposition is Extract<
				(typeof accountRetentionDispositions)[number],
				{ kind: 'alternate_cleanup' | 'durable_forever' }
			> =>
				disposition.kind === 'alternate_cleanup' ||
				disposition.kind === 'durable_forever',
		)
		.map((disposition) => ({
			table: disposition.table,
			reason: disposition.reason,
		}))

export type RetentionPruneResult = {
	memorySuppressions: number
	platformFeedback: number
	publishedBundleArtifacts: {
		deletedRows: number
		deletedKvKeys: number
		deletedSnapshotKvKeys: number
		kvDeleteErrors: number
	}
	usageRollups: number
	featureFlagExposureRollups: number
	credentialLocalReadEvents: number
	credentialRawSigningEvents: number
	auditEvents: number
	stripeWebhookEvents: number
	agentPackageConversationUses: number
	/** Revoked or expired profiles past their purge window, plus their grants. */
	profiles: number
	batchesPerTable: Record<string, number>
	timeBudgetExhausted: boolean
}

export function getRetentionPolicyCoverage() {
	const covered = new Set<string>()
	for (const policy of retentionPolicies) {
		covered.add(policy.table)
	}
	for (const exemption of retentionPolicyExemptions) {
		covered.add(exemption.table)
	}
	return covered
}

function cutoffIso(now: Date, days: number) {
	return new Date(now.getTime() - days * millisecondsPerDay).toISOString()
}

function cutoffMonth(now: Date, months: number) {
	return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months, 1))
		.toISOString()
		.slice(0, 'YYYY-MM'.length)
}

function placeholders(values: ReadonlyArray<unknown>) {
	return values.map(() => '?').join(', ')
}

const selectIds = Effect.fn('retention.selectIds')(function* (input: {
	db: D1Database
	sql: string
	bindings: ReadonlyArray<string | number>
	column?: string
}): Effect.fn.Return<Array<IdValue>, unknown> {
	const column = input.column ?? 'id'
	const { results } = yield* legacy('d1-retry.runD1WithRetry', () =>
		runD1WithRetry(() =>
			runEdge(
				d1('retention.selectIds.all', () =>
					input.db
						.prepare(input.sql)
						.bind(...input.bindings)
						.all<Record<string, unknown>>(),
				).pipe(Effect.mapError(outboundCause)),
			),
		),
	)
	return (results ?? []).map((row) => row[column] as IdValue)
})

/**
 * Runs a batched select-then-delete and reports both counts. `selected` (not
 * `deleted`) is what callers should feed into hasMore decisions: a full batch
 * that deletes fewer rows (racing writers) must not mark a table drained.
 */
const selectAndDeleteByIds = Effect.fn('retention.selectAndDeleteByIds')(
	function* (input: {
		db: D1Database
		sql: string
		bindings: ReadonlyArray<string | number>
		column?: string
		table: string
		idColumn: string
	}): Effect.fn.Return<{ selected: number; deleted: number }, unknown> {
		const ids = yield* selectIds(input)
		const deleted = yield* deleteByIds({
			db: input.db,
			table: input.table,
			idColumn: input.idColumn,
			ids,
		})
		return { selected: ids.length, deleted }
	},
)

const deleteByIds = Effect.fn('retention.deleteByIds')(function* (input: {
	db: D1Database
	table: string
	idColumn: string
	ids: ReadonlyArray<IdValue>
}) {
	if (input.ids.length === 0) return 0
	let deleted = 0
	for (
		let index = 0;
		index < input.ids.length;
		index += retentionDeleteIdsMaxParameters
	) {
		const ids = input.ids.slice(index, index + retentionDeleteIdsMaxParameters)
		const result = yield* legacy('d1-retry.runD1WithRetry', () =>
			runD1WithRetry(() =>
				runEdge(
					d1('retention.deleteByIds.run', () =>
						input.db
							.prepare(
								`DELETE FROM ${input.table}
				WHERE ${input.idColumn} IN (${placeholders(ids)})`,
							)
							.bind(...ids)
							.run(),
					).pipe(Effect.mapError(outboundCause)),
				),
			),
		)
		deleted += result.meta.changes ?? 0
	}
	return deleted
})

const deletePublishedBundleArtifactRowIfStillStale = Effect.fn(
	'retention.deletePublishedBundleArtifactRowIfStillStale',
)(function* (input: {
	env: Pick<Env, 'APP_DB'> & RepoSessionIndexEnv
	id: string
	kvKey: string
	cutoff: string
	userId: OwnerId
	sourceId: string
}) {
	if (
		yield* legacy('repo-sessions.hasActiveRepoSessionForSource', () =>
			hasActiveRepoSessionForSource(input.env, {
				userId: input.userId,
				sourceId: input.sourceId,
			}),
		)
	) {
		return 0
	}
	const result = yield* legacy('d1-retry.runD1WithRetry', () =>
		runD1WithRetry(() =>
			runEdge(
				d1('retention.deletePublishedBundleArtifactRowIfStillStale.run', () =>
					input.env.APP_DB.prepare(
						`DELETE FROM published_bundle_artifacts
			WHERE id = ?
				AND kv_key = ?
				AND created_at < ?
				AND NOT EXISTS (
					SELECT 1
					FROM entity_sources AS source
					WHERE source.user_id = published_bundle_artifacts.user_id
						AND source.id = published_bundle_artifacts.source_id
						AND published_bundle_artifacts.published_commit IN (
							source.published_commit,
							source.serving_commit
						)
				)
				AND NOT EXISTS (
					SELECT 1
					FROM community_listings AS listing
					WHERE listing.source_id = published_bundle_artifacts.source_id
						AND listing.pinned_commit = published_bundle_artifacts.published_commit
						AND listing.status = 'active'
				)`,
					)
						.bind(input.id, input.kvKey, input.cutoff)
						.run(),
				).pipe(Effect.mapError(outboundCause)),
			),
		),
	)
	return result.meta.changes ?? 0
})

export const pruneMemorySuppressionsForRetention = Effect.fn(
	'retention.pruneMemorySuppressionsForRetention',
)(function* (input: { db: D1Database; now?: Date; batchSize?: number }) {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const cutoff = cutoffIso(now, memorySuppressionRetentionDays)
	return yield* selectAndDeleteByIds({
		db: input.db,
		column: 'rowid',
		bindings: [
			now.toISOString(),
			cutoff,
			input.batchSize ?? retentionDefaultBatchSize,
		],
		sql: `SELECT rowid
			FROM mcp_memory_conversation_suppressions
			WHERE expires_at <= ?
				AND last_seen_at < ?
			ORDER BY last_seen_at ASC, rowid ASC
			LIMIT ?`,
		table: 'mcp_memory_conversation_suppressions',
		idColumn: 'rowid',
	})
})

export const prunePlatformFeedbackForRetention = Effect.fn(
	'retention.prunePlatformFeedbackForRetention',
)(function* (input: { db: D1Database; now?: Date; batchSize?: number }) {
	const cutoff = cutoffIso(
		input.now ?? new Date(yield* Clock.currentTimeMillis),
		platformFeedbackRetentionDays,
	)
	const ids = yield* selectIds({
		db: input.db,
		bindings: [cutoff, input.batchSize ?? retentionDefaultBatchSize],
		sql: `SELECT id
			FROM platform_feedback
			WHERE status IN ('resolved', 'dismissed')
				AND updated_at < ?
			ORDER BY updated_at ASC, id ASC
			LIMIT ?`,
	})
	let deleted = 0
	const chunkSize = retentionDeleteIdsMaxParameters - 1
	for (let index = 0; index < ids.length; index += chunkSize) {
		const chunk = ids.slice(index, index + chunkSize)
		const result = yield* legacy('d1-retry.runD1WithRetry', () =>
			runD1WithRetry(() =>
				runEdge(
					d1('retention.prunePlatformFeedbackForRetention.run', () =>
						input.db
							.prepare(
								`DELETE FROM platform_feedback
					WHERE id IN (${placeholders(chunk)})
						AND status IN ('resolved', 'dismissed')
						AND updated_at < ?`,
							)
							.bind(...chunk, cutoff)
							.run(),
					).pipe(Effect.mapError(outboundCause)),
				),
			),
		)
		deleted += result.meta.changes ?? 0
	}
	return { selected: ids.length, deleted }
})

export const prunePublishedBundleArtifactsForRetention = Effect.fn(
	'retention.prunePublishedBundleArtifactsForRetention',
)(function* (input: {
	env: Pick<Env, 'APP_DB' | 'BUNDLE_ARTIFACTS_KV'> & RepoSessionIndexEnv
	now?: Date
	batchSize?: number
	after?: { createdAt: string; id: string }
}) {
	const cutoff = cutoffIso(
		input.now ?? new Date(yield* Clock.currentTimeMillis),
		publishedBundleArtifactRetentionDays,
	)
	const batchSize = input.batchSize ?? publishedBundleArtifactRetentionBatchSize
	const after = input.after
	const { results } = yield* legacy('d1-retry.runD1WithRetry', () =>
		runD1WithRetry(() =>
			runEdge(
				d1('retention.prunePublishedBundleArtifactsForRetention.all', () =>
					input.env.APP_DB.prepare(
						`SELECT artifact.id, artifact.kv_key, artifact.source_id, artifact.user_id, artifact.published_commit, artifact.created_at
		FROM published_bundle_artifacts AS artifact
		WHERE artifact.created_at < ?
			${after ? 'AND (artifact.created_at > ? OR (artifact.created_at = ? AND artifact.id > ?))' : ''}
			AND NOT EXISTS (
				SELECT 1
				FROM entity_sources AS source
				WHERE source.user_id = artifact.user_id
					AND source.id = artifact.source_id
					AND artifact.published_commit IN (
						source.published_commit,
						source.serving_commit
					)
			)
			AND NOT EXISTS (
				SELECT 1
				FROM community_listings AS listing
				WHERE listing.source_id = artifact.source_id
					AND listing.pinned_commit = artifact.published_commit
					AND listing.status = 'active'
			)
		ORDER BY artifact.created_at ASC, artifact.id ASC LIMIT ?`,
					)
						.bind(
							cutoff,
							...(after ? [after.createdAt, after.createdAt, after.id] : []),
							batchSize,
						)
						.all<{
							id: string
							kv_key: string
							source_id: string
							user_id: OwnerId
							published_commit: string
							created_at: string
						}>(),
				).pipe(Effect.mapError(outboundCause)),
			),
		),
	)
	const rows = results ?? []
	let deletedRows = 0
	let deletedKvKeys = 0
	let deletedSnapshotKvKeys = 0
	let kvDeleteErrors = 0
	const prunedSnapshotPairs = new Map<
		string,
		{ sourceId: string; publishedCommit: string }
	>()
	for (const row of rows) {
		const rowDeleted = yield* deletePublishedBundleArtifactRowIfStillStale({
			env: input.env,
			id: row.id,
			kvKey: row.kv_key,
			cutoff,
			userId: row.user_id,
			sourceId: row.source_id,
		})
		if (rowDeleted === 0) continue
		deletedRows += rowDeleted
		prunedSnapshotPairs.set(`${row.source_id}:${row.published_commit}`, {
			sourceId: row.source_id,
			publishedCommit: row.published_commit,
		})
		yield* Effect.gen(function* () {
			yield* kv(
				'retention.prunePublishedBundleArtifactsForRetention.delete',
				() => input.env.BUNDLE_ARTIFACTS_KV.delete(row.kv_key),
			).pipe(Effect.mapError(outboundCause))
			deletedKvKeys += 1
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
					const error = Cause.squash(cause)
					kvDeleteErrors += 1
					console.warn('retention-published-bundle-kv-delete-failed', {
						id: row.id,
						kvKey: row.kv_key,
						error,
					})
				}),
			),
		)
	}
	// A pruned row already satisfied the safety conditions (commit neither
	// published nor serving for any entity_sources row, not pinned by an active community listing, no
	// active repo session), so the source snapshot KV keys for that commit are
	// stale too.
	for (const pair of prunedSnapshotPairs.values()) {
		yield* Effect.gen(function* () {
			// A newer artifact of this commit may remain and still reads its
			// linked modules, so they go only with the commit's last artifact.
			const remaining = yield* legacy('d1-retry.runD1WithRetry', () =>
				runD1WithRetry(() =>
					runEdge(
						d1(
							'retention.prunePublishedBundleArtifactsForRetention.first',
							() =>
								input.env.APP_DB.prepare(
									`SELECT 1 FROM published_bundle_artifacts
					WHERE source_id = ? AND published_commit = ? LIMIT 1`,
								)
									.bind(pair.sourceId, pair.publishedCommit)
									.first(),
						).pipe(Effect.mapError(outboundCause)),
					),
				),
			)
			if (!remaining) {
				deletedSnapshotKvKeys += yield* legacy(
					'linked-artifact-store.deleteLinkedArtifactGroups',
					() =>
						deleteLinkedArtifactGroups({
							kv: input.env.BUNDLE_ARTIFACTS_KV,
							prefix: linkedArtifactCommitKvPrefix(pair),
						}),
				)
			}
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
					const error = Cause.squash(cause)
					kvDeleteErrors += 1
					console.warn('retention-linked-artifact-kv-delete-failed', {
						sourceId: pair.sourceId,
						publishedCommit: pair.publishedCommit,
						error,
					})
				}),
			),
		)
		for (const kvKey of [
			buildPublishedSourceSnapshotKvKey(pair),
			buildPublishedSourceManifestSnapshotKvKey(pair),
			buildPublishedCredentialNeedsKvKey(pair),
			buildPublishedCredentialStampKvKey(pair),
		]) {
			yield* Effect.gen(function* () {
				yield* kv(
					'retention.prunePublishedBundleArtifactsForRetention.delete',
					() => input.env.BUNDLE_ARTIFACTS_KV.delete(kvKey),
				).pipe(Effect.mapError(outboundCause))
				deletedSnapshotKvKeys += 1
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.gen(function* () {
						if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
						const error = Cause.squash(cause)
						kvDeleteErrors += 1
						console.warn('retention-source-snapshot-kv-delete-failed', {
							sourceId: pair.sourceId,
							publishedCommit: pair.publishedCommit,
							kvKey,
							error,
						})
					}),
				),
			)
		}
	}
	const lastRow = rows.at(-1)
	return {
		deletedRows,
		deletedKvKeys,
		deletedSnapshotKvKeys,
		kvDeleteErrors,
		hasMore: rows.length >= batchSize,
		// Rows skipped for an active repo session stay in the table, so the
		// next batch starts after this one instead of reselecting them.
		cursor: lastRow ? { createdAt: lastRow.created_at, id: lastRow.id } : after,
	}
})

export const pruneUsageRollupsForRetention = Effect.fn(
	'retention.pruneUsageRollupsForRetention',
)(function* (input: { db: D1Database; now?: Date; batchSize?: number }) {
	const oldestKeptMonth = cutoffMonth(
		input.now ?? new Date(yield* Clock.currentTimeMillis),
		usageRollupRetentionMonths,
	)
	return yield* selectAndDeleteByIds({
		db: input.db,
		column: 'rowid',
		bindings: [oldestKeptMonth, input.batchSize ?? retentionDefaultBatchSize],
		sql: `SELECT rowid
			FROM usage_rollups
			WHERE month < ?
			ORDER BY month ASC, rowid ASC
			LIMIT ?`,
		table: 'usage_rollups',
		idColumn: 'rowid',
	})
})

export const pruneFeatureFlagExposuresForRetention = Effect.fn(
	'retention.pruneFeatureFlagExposuresForRetention',
)(function* (input: { db: D1Database; now?: Date; batchSize?: number }) {
	const cutoffDay = cutoffIso(
		input.now ?? new Date(yield* Clock.currentTimeMillis),
		featureFlagExposureRetentionDays,
	).slice(0, 'YYYY-MM-DD'.length)
	return yield* selectAndDeleteByIds({
		db: input.db,
		column: 'rowid',
		bindings: [cutoffDay, input.batchSize ?? retentionDefaultBatchSize],
		sql: `SELECT rowid
			FROM feature_flag_exposure_rollups
			WHERE day < ?
			ORDER BY day ASC, rowid ASC
			LIMIT ?`,
		table: 'feature_flag_exposure_rollups',
		idColumn: 'rowid',
	})
})

export const pruneAuditEventsForRetention = Effect.fn(
	'retention.pruneAuditEventsForRetention',
)(function* (input: { db: D1Database; now?: Date; batchSize?: number }) {
	const cutoff = cutoffIso(
		input.now ?? new Date(yield* Clock.currentTimeMillis),
		auditEventRetentionDays,
	)
	return yield* selectAndDeleteByIds({
		db: input.db,
		bindings: [cutoff, input.batchSize ?? retentionDefaultBatchSize],
		sql: `SELECT id
			FROM audit_events
			WHERE timestamp < ?
			ORDER BY timestamp ASC, id ASC
			LIMIT ?`,
		table: 'audit_events',
		idColumn: 'id',
	})
})

export const pruneStripeWebhookEventsForRetention = Effect.fn(
	'retention.pruneStripeWebhookEventsForRetention',
)(function* (input: { db: D1Database; now?: Date; batchSize?: number }) {
	const cutoff = cutoffIso(
		input.now ?? new Date(yield* Clock.currentTimeMillis),
		stripeWebhookEventRetentionDays,
	)
	return yield* selectAndDeleteByIds({
		db: input.db,
		column: 'event_id',
		bindings: [cutoff, input.batchSize ?? retentionDefaultBatchSize],
		sql: `SELECT event_id
			FROM stripe_webhook_events
			WHERE processed_at < ?
			ORDER BY processed_at ASC, event_id ASC
			LIMIT ?`,
		table: 'stripe_webhook_events',
		idColumn: 'event_id',
	})
})

export const pruneAgentPackageConversationUsesForRetention = Effect.fn(
	'retention.pruneAgentPackageConversationUsesForRetention',
)(function* (input: { db: D1Database; now?: Date; batchSize?: number }) {
	const cutoff = cutoffIso(
		input.now ?? new Date(yield* Clock.currentTimeMillis),
		agentPackageConversationUseRetentionDays,
	)
	return yield* selectAndDeleteByIds({
		db: input.db,
		column: 'rowid',
		bindings: [cutoff, input.batchSize ?? retentionDefaultBatchSize],
		sql: `SELECT rowid
			FROM agent_package_conversation_uses
			WHERE last_used_at < ?
			ORDER BY last_used_at ASC, rowid ASC
			LIMIT ?`,
		table: 'agent_package_conversation_uses',
		idColumn: 'rowid',
	})
})

export const pruneRetention = Effect.fn('retention.pruneRetention')(
	function* (input: {
		env: Pick<Env, 'APP_DB' | 'AUDIT_DB' | 'BUNDLE_ARTIFACTS_KV'>
		now?: Date
		timeBudgetMs?: number
	}): Effect.fn.Return<RetentionPruneResult, unknown> {
		const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
		const timeBudgetMs = input.timeBudgetMs ?? retentionRunTimeBudgetMs
		const startedAtMs = yield* Clock.currentTimeMillis
		const db = input.env.APP_DB
		const auditDb = input.env.AUDIT_DB
		const result: RetentionPruneResult = {
			memorySuppressions: 0,
			platformFeedback: 0,
			publishedBundleArtifacts: {
				deletedRows: 0,
				deletedKvKeys: 0,
				deletedSnapshotKvKeys: 0,
				kvDeleteErrors: 0,
			},
			usageRollups: 0,
			featureFlagExposureRollups: 0,
			credentialLocalReadEvents: 0,
			credentialRawSigningEvents: 0,
			auditEvents: 0,
			stripeWebhookEvents: 0,
			agentPackageConversationUses: 0,
			profiles: 0,
			batchesPerTable: {},
			timeBudgetExhausted: false,
		}
		const countTask = (
			table: string,
			prune: () => Effect.Effect<
				{ selected: number; deleted: number },
				unknown
			>,
			assign: (deleted: number) => void,
		) => ({
			table,
			done: false,
			run: () =>
				Effect.gen(function* () {
					const batch = yield* prune()
					assign(batch.deleted)
					// hasMore keys off the selected count so a full batch that deleted
					// fewer rows (racing writers) does not mark the table drained early.
					return batch.selected >= retentionDefaultBatchSize
				}),
		})
		let publishedBundleArtifactCursor:
			| { createdAt: string; id: string }
			| undefined
		const tasks: Array<{
			table: string
			done: boolean
			run: () => Effect.Effect<boolean, unknown>
		}> = [
			countTask(
				'mcp_memory_conversation_suppressions',
				() => pruneMemorySuppressionsForRetention({ db, now }),
				(count) => {
					result.memorySuppressions += count
				},
			),
			countTask(
				'platform_feedback',
				() => prunePlatformFeedbackForRetention({ db, now }),
				(count) => {
					result.platformFeedback += count
				},
			),
			{
				table: 'published_bundle_artifacts',
				done: false,
				run: () =>
					Effect.gen(function* () {
						const batch = yield* prunePublishedBundleArtifactsForRetention({
							env: input.env,
							now,
							after: publishedBundleArtifactCursor,
						})
						publishedBundleArtifactCursor = batch.cursor
						result.publishedBundleArtifacts.deletedRows += batch.deletedRows
						result.publishedBundleArtifacts.deletedKvKeys += batch.deletedKvKeys
						result.publishedBundleArtifacts.deletedSnapshotKvKeys +=
							batch.deletedSnapshotKvKeys
						result.publishedBundleArtifacts.kvDeleteErrors +=
							batch.kvDeleteErrors
						return batch.hasMore
					}),
			},
			countTask(
				'usage_rollups',
				() => pruneUsageRollupsForRetention({ db, now }),
				(count) => {
					result.usageRollups += count
				},
			),
			countTask(
				'feature_flag_exposure_rollups',
				() => pruneFeatureFlagExposuresForRetention({ db, now }),
				(count) => {
					result.featureFlagExposureRollups += count
				},
			),
			countTask(
				'credential_local_read_events',
				() =>
					Effect.gen(function* () {
						const deleted = yield* legacy(
							'local-read-store.pruneLocalReadEvents',
							() =>
								pruneLocalReadEvents({
									db,
									now,
									batchSize: retentionDefaultBatchSize,
								}),
						)
						return { selected: deleted, deleted }
					}),
				(count) => {
					result.credentialLocalReadEvents += count
				},
			),
			countTask(
				'credential_raw_signing_events',
				() =>
					Effect.gen(function* () {
						const deleted = yield* legacy(
							'raw-signing-store.pruneRawSigningEvents',
							() =>
								pruneRawSigningEvents({
									db,
									now,
									batchSize: retentionDefaultBatchSize,
								}),
						)
						return { selected: deleted, deleted }
					}),
				(count) => {
					result.credentialRawSigningEvents += count
				},
			),
			countTask(
				'audit_events',
				() => pruneAuditEventsForRetention({ db: auditDb, now }),
				(count) => {
					result.auditEvents += count
				},
			),
			countTask(
				'stripe_webhook_events',
				() => pruneStripeWebhookEventsForRetention({ db, now }),
				(count) => {
					result.stripeWebhookEvents += count
				},
			),
			countTask(
				'agent_package_conversation_uses',
				() => pruneAgentPackageConversationUsesForRetention({ db, now }),
				(count) => {
					result.agentPackageConversationUses += count
				},
			),
			{
				table: 'profiles',
				done: false,
				run: () =>
					Effect.gen(function* () {
						const purged = yield* legacy('store.purgeProfiles', () =>
							purgeProfiles(db, { now }),
						)
						result.profiles += purged.profiles
						return false
					}),
			},
		]
		// Round-robin passes: every pending table gets one batch before any table
		// gets a second one, so a hot table cannot starve the others. The first
		// pass always completes so each table makes progress every run; later
		// passes stop once the time budget is exhausted.
		const taskErrors: Array<unknown> = []
		let pass = 0
		while (tasks.some((task) => !task.done)) {
			if (
				pass > 0 &&
				(yield* Clock.currentTimeMillis) - startedAtMs >= timeBudgetMs
			) {
				result.timeBudgetExhausted = true
				break
			}
			for (const task of tasks) {
				if (task.done) continue
				if (
					pass > 0 &&
					(yield* Clock.currentTimeMillis) - startedAtMs >= timeBudgetMs
				)
					break
				result.batchesPerTable[task.table] =
					(result.batchesPerTable[task.table] ?? 0) + 1
				yield* Effect.gen(function* () {
					if (!(yield* task.run())) task.done = true
				}).pipe(
					Effect.catchCause((cause) =>
						Effect.gen(function* () {
							if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
							const error = Cause.squash(cause)
							// One failing table must not stop the others; the run still
							// fails below once every table had its turn.
							task.done = true
							taskErrors.push(error)
							console.error('retention-prune-table-failed', {
								table: task.table,
								error,
							})
						}),
					),
				)
			}
			pass += 1
		}
		console.info('retention-prune', JSON.stringify(result))
		if (taskErrors.length === 1) return yield* Effect.fail(taskErrors[0])
		if (taskErrors.length > 1) {
			return yield* Effect.fail(
				new AggregateError(taskErrors, 'retention prune tables failed'),
			)
		}
		return result
	},
)
