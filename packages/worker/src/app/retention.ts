/**
 * soft-delete-read-filter: opt-out
 *
 * Published-bundle retention must treat soft-deleted entity_sources as still
 * present so restore-window artifacts are not pruned before hard purge.
 */
import { pruneExpiredMcpTasks } from '#mcp/tasks/store.ts'
import { pruneExpiredMcpTaskArtifacts } from '#mcp/tasks/artifact.ts'
import { sweepExpiredMcpTaskWorkflows } from '#mcp/tasks/workflow.ts'
import { purgeProfiles } from '#worker/profiles/store.ts'
import { purgeExpiredJtis } from '#worker/ci-oidc/store.ts'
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
import { attributionLogReportDaysMax } from '#worker/credentials/attribution-log-report.ts'
import { agentPackagePopularityMaxAgeDays } from '#worker/usage/agent-package-conversation-uses.ts'
import {
	deletePublishedPayload,
	pruneOrphanedPublishedPayloadChunks,
} from '#worker/package-runtime/published-payload-kv.ts'
import {
	buildPublishedSourceManifestSnapshotKvKey,
	buildPublishedCredentialNeedsKvKey,
	buildPublishedCredentialStampKvKey,
	buildPackageAppClientPointerKvKey,
	buildPackageAppWorkerTemplateKvKey,
	buildPublishedSourceSnapshotKvKey,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import {
	deleteLinkedArtifactGroups,
	linkedArtifactCommitKvPrefix,
} from '#worker/package-runtime/linked-artifact-store.ts'
import { transferArtifactKey } from '#worker/package-runtime/transfer-artifact-keys.ts'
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

const usageDailyTables = [
	'usage_attribution_daily',
	'durable_object_duration_daily',
	'durable_object_duration_coverage_daily',
	'package_app_visitor_attribution_daily',
] as const
type UsageDailyTable = (typeof usageDailyTables)[number]

export { shouldRunRetentionCron } from '@kody-internal/shared/jobs/scheduled-lanes.ts'
const retentionDefaultBatchSize = 250
const retentionDeleteIdsMaxParameters = 100
const publishedBundleArtifactRetentionBatchSize = 100
/**
 * Total wall-clock budget for one retention cron run. Each hourly run keeps
 * deleting batches (round-robin across tables) until every table is drained
 * or this budget is exhausted, so backlogs shrink instead of only losing one
 * batch per table per hour.
 */
const retentionRunTimeBudgetMs = 20_000

export const memorySuppressionRetentionDays = 90
const cliExecuteNudgeClaimRetentionDays = 30
export const platformFeedbackRetentionDays = 365
export const publishedBundleArtifactRetentionDays = 30
const usageRollupRetentionMonths = 24
export const featureFlagExposureRetentionDays = 90
const clientInstallRetentionDays = 180
export const auditEventRetentionDays = 180
export const stripeWebhookEventRetentionDays = 30
export const agentPackageConversationUseRetentionDays =
	agentPackagePopularityMaxAgeDays
/** Matches the longest window `adminCredentialAttributionLogReport` reads. */
export const credentialAttributionLogRetentionDays = attributionLogReportDaysMax
/** Daily usage keeps the current UTC month and the 24 before it, like `usage_rollups`. */
export const usageDailyRetentionMonths = usageRollupRetentionMonths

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
const retentionPolicies: ReadonlyArray<RetentionPolicy> = [
	{
		table: 'mcp_cli_execute_nudge_claims',
		scope: 'per-user',
		retentionDays: cliExecuteNudgeClaimRetentionDays,
		batchSize: retentionDefaultBatchSize,
		description: 'MCP CLI hint delivery markers are pruned after 30 days.',
	},
	{
		table: 'mcp_tasks',
		scope: 'per-user',
		batchSize: retentionDefaultBatchSize,
		description:
			'Expired MCP task results are pruned by the hourly retention lane.',
	},
	{
		table: 'mcp_tasks_revoked_grants',
		scope: 'per-user',
		batchSize: retentionDefaultBatchSize,
		description:
			'Expired fences against task issuance under revoked grants are pruned hourly.',
	},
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
			'Resolved and dismissed platform feedback is pruned 365 days after its last update; active feedback remains until resolved, dismissed, or submitter deletion.',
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
		table: 'client_installs',
		scope: 'per-user',
		retentionDays: clientInstallRetentionDays,
		batchSize: retentionDefaultBatchSize,
		description:
			'Client version telemetry is deleted after 180 days without an observation.',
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
	{
		table: 'credential_attribution_log',
		scope: 'global',
		retentionDays: credentialAttributionLogRetentionDays,
		batchSize: retentionDefaultBatchSize,
		description:
			'Credential attribution refusal and changed-intrinsics rows keep 31 UTC days, the longest window the admin attribution report reads. Billing never reads this table.',
	},
	...usageDailyTables.map((table) => ({
		table,
		scope: 'per-user' as const,
		batchSize: retentionDefaultBatchSize,
		description:
			'Daily usage history keeps the current UTC month and the 24 calendar months before it, by day, like usage_rollups. Budget gates, package app spend, credit attribution and admin usage reads use the current month or shorter windows.',
	})),
] as const

const retentionPolicyExemptions: ReadonlyArray<RetentionPolicyExemption> =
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
	cliExecuteNudgeClaims: number
	platformFeedback: number
	publishedBundleArtifacts: {
		deletedRows: number
		deletedKvKeys: number
		deletedSnapshotKvKeys: number
		kvDeleteErrors: number
	}
	usageRollups: number
	featureFlagExposureRollups: number
	clientInstalls: number
	credentialLocalReadEvents: number
	credentialRawSigningEvents: number
	auditEvents: number
	stripeWebhookEvents: number
	agentPackageConversationUses: number
	credentialAttributionLog: number
	usageDaily: Record<UsageDailyTable, number>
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

async function selectIds(input: {
	db: D1Database
	sql: string
	bindings: ReadonlyArray<string | number>
	column?: string
}): Promise<Array<IdValue>> {
	const column = input.column ?? 'id'
	const { results } = await runD1WithRetry(() =>
		input.db
			.prepare(input.sql)
			.bind(...input.bindings)
			.all<Record<string, unknown>>(),
	)
	return (results ?? []).map((row) => row[column] as IdValue)
}

/**
 * Runs a batched select-then-delete and reports both counts. `selected` (not
 * `deleted`) is what callers should feed into hasMore decisions: a full batch
 * that deletes fewer rows (racing writers) must not mark a table drained.
 */
async function selectAndDeleteByIds(input: {
	db: D1Database
	sql: string
	bindings: ReadonlyArray<string | number>
	column?: string
	table: string
	idColumn: string
	/** Re-checked on delete so a reused rowid cannot remove a newer row. */
	deleteGuard?: { sql: string; bindings: ReadonlyArray<string | number> }
}): Promise<{ selected: number; deleted: number }> {
	const ids = await selectIds(input)
	const deleted = await deleteByIds({
		db: input.db,
		table: input.table,
		idColumn: input.idColumn,
		ids,
		guard: input.deleteGuard,
	})
	return { selected: ids.length, deleted }
}

async function deleteByIds(input: {
	db: D1Database
	table: string
	idColumn: string
	ids: ReadonlyArray<IdValue>
	guard?: { sql: string; bindings: ReadonlyArray<string | number> }
}) {
	if (input.ids.length === 0) return 0
	const guardBindings = input.guard?.bindings ?? []
	const idsPerDelete = retentionDeleteIdsMaxParameters - guardBindings.length
	const guardSql = input.guard ? ` AND (${input.guard.sql})` : ''
	let deleted = 0
	for (let index = 0; index < input.ids.length; index += idsPerDelete) {
		const ids = input.ids.slice(index, index + idsPerDelete)
		const result = await runD1WithRetry(() =>
			input.db
				.prepare(
					`DELETE FROM ${input.table}
				WHERE ${input.idColumn} IN (${placeholders(ids)})${guardSql}`,
				)
				.bind(...ids, ...guardBindings)
				.run(),
		)
		deleted += result.meta.changes ?? 0
	}
	return deleted
}

async function deletePublishedBundleArtifactRowIfStillStale(input: {
	env: Pick<Env, 'APP_DB'> & RepoSessionIndexEnv
	id: string
	kvKey: string
	cutoff: string
	userId: OwnerId
	sourceId: string
}) {
	if (
		await hasActiveRepoSessionForSource(input.env, {
			userId: input.userId,
			sourceId: input.sourceId,
		})
	) {
		return 0
	}
	const result = await runD1WithRetry(() =>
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
	)
	return result.meta.changes ?? 0
}

export async function pruneMemorySuppressionsForRetention(input: {
	db: D1Database
	now?: Date
	batchSize?: number
}) {
	const now = input.now ?? new Date()
	const cutoff = cutoffIso(now, memorySuppressionRetentionDays)
	return selectAndDeleteByIds({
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
		deleteGuard: {
			sql: 'expires_at <= ? AND last_seen_at < ?',
			bindings: [now.toISOString(), cutoff],
		},
	})
}

export async function prunePlatformFeedbackForRetention(input: {
	db: D1Database
	now?: Date
	batchSize?: number
}) {
	const cutoff = cutoffIso(
		input.now ?? new Date(),
		platformFeedbackRetentionDays,
	)
	const ids = await selectIds({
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
		const result = await runD1WithRetry(() =>
			input.db
				.prepare(
					`DELETE FROM platform_feedback
					WHERE id IN (${placeholders(chunk)})
						AND status IN ('resolved', 'dismissed')
						AND updated_at < ?`,
				)
				.bind(...chunk, cutoff)
				.run(),
		)
		deleted += result.meta.changes ?? 0
	}
	return { selected: ids.length, deleted }
}

export async function prunePublishedBundleArtifactsForRetention(input: {
	env: Pick<Env, 'APP_DB' | 'BUNDLE_ARTIFACTS_KV'> & RepoSessionIndexEnv
	now?: Date
	batchSize?: number
	after?: { createdAt: string; id: string }
}) {
	const cutoff = cutoffIso(
		input.now ?? new Date(),
		publishedBundleArtifactRetentionDays,
	)
	const batchSize = input.batchSize ?? publishedBundleArtifactRetentionBatchSize
	const after = input.after
	const { results } = await runD1WithRetry(() =>
		input.env.APP_DB.prepare(
			`SELECT artifact.id, artifact.kv_key, artifact.source_id, artifact.user_id, artifact.published_commit, artifact.created_at,
				(SELECT p.transfer_id FROM committed_org_transfer_artifact_publications p
				 WHERE p.source_id = artifact.source_id AND p.published_commit = artifact.published_commit) AS transfer_id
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
				transfer_id: string | null
			}>(),
	)
	const rows = results ?? []
	let deletedRows = 0
	let deletedKvKeys = 0
	let deletedSnapshotKvKeys = 0
	let kvDeleteErrors = 0
	const prunedSnapshotPairs = new Map<
		string,
		{ sourceId: string; publishedCommit: string; transferId: string | null }
	>()
	for (const row of rows) {
		const rowDeleted = await deletePublishedBundleArtifactRowIfStillStale({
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
			transferId: row.transfer_id,
		})
		try {
			await deletePublishedPayload(input.env.BUNDLE_ARTIFACTS_KV, row.kv_key)
			deletedKvKeys += 1
		} catch (error) {
			kvDeleteErrors += 1
			console.warn('retention-published-bundle-kv-delete-failed', {
				id: row.id,
				kvKey: row.kv_key,
				error,
			})
		}
	}
	// A pruned row already satisfied the safety conditions (commit neither
	// published nor serving for any entity_sources row, not pinned by an active community listing, no
	// active repo session), so the source snapshot KV keys for that commit are
	// stale too.
	for (const pair of prunedSnapshotPairs.values()) {
		const { transferId } = pair
		try {
			// A newer artifact of this commit may remain and still reads its
			// linked modules, so they go only with the commit's last artifact.
			const remaining = await runD1WithRetry(() =>
				input.env.APP_DB.prepare(
					`SELECT 1 FROM published_bundle_artifacts
					WHERE source_id = ? AND published_commit = ? LIMIT 1`,
				)
					.bind(pair.sourceId, pair.publishedCommit)
					.first(),
			)
			if (!remaining) {
				deletedSnapshotKvKeys += await deleteLinkedArtifactGroups({
					kv: input.env.BUNDLE_ARTIFACTS_KV,
					prefix: linkedArtifactCommitKvPrefix(pair, transferId),
				})
				if (transferId) {
					for (const key of [
						buildPackageAppWorkerTemplateKvKey(pair),
						buildPackageAppClientPointerKvKey(pair),
					]) {
						await deletePublishedPayload(
							input.env.BUNDLE_ARTIFACTS_KV,
							transferArtifactKey(key, transferId),
						)
						deletedSnapshotKvKeys += 1
					}
				}
			}
		} catch (error) {
			kvDeleteErrors += 1
			console.warn('retention-linked-artifact-kv-delete-failed', {
				sourceId: pair.sourceId,
				publishedCommit: pair.publishedCommit,
				error,
			})
		}
		for (const kvKey of [
			transferArtifactKey(buildPublishedSourceSnapshotKvKey(pair), transferId),
			transferArtifactKey(
				buildPublishedSourceManifestSnapshotKvKey(pair),
				transferId,
			),
			buildPublishedCredentialNeedsKvKey(pair),
			buildPublishedCredentialStampKvKey(pair),
		]) {
			try {
				await deletePublishedPayload(input.env.BUNDLE_ARTIFACTS_KV, kvKey)
				deletedSnapshotKvKeys += 1
			} catch (error) {
				kvDeleteErrors += 1
				console.warn('retention-source-snapshot-kv-delete-failed', {
					sourceId: pair.sourceId,
					publishedCommit: pair.publishedCommit,
					kvKey,
					error,
				})
			}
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
}

export async function pruneUsageRollupsForRetention(input: {
	db: D1Database
	now?: Date
	batchSize?: number
}) {
	const oldestKeptMonth = cutoffMonth(
		input.now ?? new Date(),
		usageRollupRetentionMonths,
	)
	return selectAndDeleteByIds({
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
		deleteGuard: { sql: 'month < ?', bindings: [oldestKeptMonth] },
	})
}

export async function pruneFeatureFlagExposuresForRetention(input: {
	db: D1Database
	now?: Date
	batchSize?: number
}) {
	const cutoffDay = cutoffIso(
		input.now ?? new Date(),
		featureFlagExposureRetentionDays,
	).slice(0, 'YYYY-MM-DD'.length)
	return selectAndDeleteByIds({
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
		deleteGuard: { sql: 'day < ?', bindings: [cutoffDay] },
	})
}

export async function pruneClientInstallsForRetention(input: {
	db: D1Database
	now: Date
}) {
	const cutoff = cutoffIso(input.now, clientInstallRetentionDays)
	return selectAndDeleteByIds({
		db: input.db,
		bindings: [cutoff, retentionDefaultBatchSize],
		sql: 'SELECT id FROM client_installs WHERE last_seen_at < ? ORDER BY last_seen_at, id LIMIT ?',
		table: 'client_installs',
		idColumn: 'id',
		deleteGuard: { sql: 'last_seen_at < ?', bindings: [cutoff] },
	})
}

export async function pruneAuditEventsForRetention(input: {
	db: D1Database
	now?: Date
	batchSize?: number
}) {
	const cutoff = cutoffIso(input.now ?? new Date(), auditEventRetentionDays)
	return selectAndDeleteByIds({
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
}

export async function pruneStripeWebhookEventsForRetention(input: {
	db: D1Database
	now?: Date
	batchSize?: number
}) {
	const cutoff = cutoffIso(
		input.now ?? new Date(),
		stripeWebhookEventRetentionDays,
	)
	return selectAndDeleteByIds({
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
}

export async function pruneAgentPackageConversationUsesForRetention(input: {
	db: D1Database
	now?: Date
	batchSize?: number
}) {
	const cutoff = cutoffIso(
		input.now ?? new Date(),
		agentPackageConversationUseRetentionDays,
	)
	return selectAndDeleteByIds({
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
		deleteGuard: { sql: 'last_used_at < ?', bindings: [cutoff] },
	})
}

export async function pruneCredentialAttributionLogForRetention(input: {
	db: D1Database
	now?: Date
	batchSize?: number
}) {
	const oldestKeptDay = cutoffIso(
		input.now ?? new Date(),
		credentialAttributionLogRetentionDays - 1,
	).slice(0, 'YYYY-MM-DD'.length)
	return selectAndDeleteByIds({
		db: input.db,
		column: 'rowid',
		bindings: [oldestKeptDay, input.batchSize ?? retentionDefaultBatchSize],
		sql: `SELECT rowid
			FROM credential_attribution_log
			WHERE day < ?
			ORDER BY day ASC, rowid ASC
			LIMIT ?`,
		table: 'credential_attribution_log',
		idColumn: 'rowid',
		deleteGuard: { sql: 'day < ?', bindings: [oldestKeptDay] },
	})
}

export async function pruneUsageDailyForRetention(input: {
	db: D1Database
	table: UsageDailyTable
	now?: Date
	batchSize?: number
}) {
	const oldestKeptDay = `${cutoffMonth(
		input.now ?? new Date(),
		usageDailyRetentionMonths,
	)}-01`
	return selectAndDeleteByIds({
		db: input.db,
		column: 'rowid',
		bindings: [oldestKeptDay, input.batchSize ?? retentionDefaultBatchSize],
		sql: `SELECT rowid
			FROM ${input.table}
			WHERE day < ?
			ORDER BY day ASC, rowid ASC
			LIMIT ?`,
		table: input.table,
		idColumn: 'rowid',
		deleteGuard: { sql: 'day < ?', bindings: [oldestKeptDay] },
	})
}

export async function pruneRetention(input: {
	env: Pick<Env, 'APP_DB' | 'AUDIT_DB' | 'BUNDLE_ARTIFACTS_KV'> &
		Partial<
			Pick<Env, 'RUN_LOG' | 'REPO_SESSION_BLOBS' | 'DYNAMIC_CALLABLE_WORKFLOWS'>
		>
	now?: Date
	timeBudgetMs?: number
}): Promise<RetentionPruneResult> {
	const now = input.now ?? new Date()
	const timeBudgetMs = input.timeBudgetMs ?? retentionRunTimeBudgetMs
	const startedAtMs = Date.now()
	const db = input.env.APP_DB
	const auditDb = input.env.AUDIT_DB
	const result: RetentionPruneResult = {
		memorySuppressions: 0,
		cliExecuteNudgeClaims: 0,
		platformFeedback: 0,
		publishedBundleArtifacts: {
			deletedRows: 0,
			deletedKvKeys: 0,
			deletedSnapshotKvKeys: 0,
			kvDeleteErrors: 0,
		},
		usageRollups: 0,
		featureFlagExposureRollups: 0,
		clientInstalls: 0,
		credentialLocalReadEvents: 0,
		credentialRawSigningEvents: 0,
		auditEvents: 0,
		stripeWebhookEvents: 0,
		agentPackageConversationUses: 0,
		credentialAttributionLog: 0,
		usageDaily: {
			usage_attribution_daily: 0,
			durable_object_duration_daily: 0,
			durable_object_duration_coverage_daily: 0,
			package_app_visitor_attribution_daily: 0,
		},
		profiles: 0,
		batchesPerTable: {},
		timeBudgetExhausted: false,
	}
	const countTask = (
		table: string,
		prune: () => Promise<{ selected: number; deleted: number }>,
		assign: (deleted: number) => void,
	) => ({
		table,
		done: false,
		run: async () => {
			const batch = await prune()
			assign(batch.deleted)
			// hasMore keys off the selected count so a full batch that deleted
			// fewer rows (racing writers) does not mark the table drained early.
			return batch.selected >= retentionDefaultBatchSize
		},
	})
	let publishedBundleArtifactCursor:
		| { createdAt: string; id: string }
		| undefined
	const tasks: Array<{
		table: string
		done: boolean
		run: () => Promise<boolean>
	}> = [
		{
			table: 'mcp_task_artifacts',
			done: false,
			run: async () =>
				input.env.REPO_SESSION_BLOBS
					? (await pruneExpiredMcpTaskArtifacts(
							input.env.REPO_SESSION_BLOBS,
							now,
							retentionDefaultBatchSize,
						)) >= retentionDefaultBatchSize
					: false,
		},
		{
			table: 'mcp_task_workflows',
			done: false,
			run: async () => {
				const { RUN_LOG, REPO_SESSION_BLOBS, DYNAMIC_CALLABLE_WORKFLOWS } =
					input.env
				if (!RUN_LOG || !REPO_SESSION_BLOBS || !DYNAMIC_CALLABLE_WORKFLOWS)
					return false
				return (
					(await sweepExpiredMcpTaskWorkflows(
						{
							APP_DB: db,
							RUN_LOG,
							REPO_SESSION_BLOBS,
							DYNAMIC_CALLABLE_WORKFLOWS,
						},
						now,
						retentionDefaultBatchSize,
					)) >= retentionDefaultBatchSize
				)
			},
		},
		...(['mcp_tasks', 'mcp_tasks_revoked_grants'] as const).map((table) => ({
			table,
			done: false,
			run: async () =>
				(await pruneExpiredMcpTasks(
					db,
					table,
					now,
					retentionDefaultBatchSize,
				)) >= retentionDefaultBatchSize,
		})),
		{
			table: 'mcp_cli_execute_nudge_claims',
			done: false,
			run: async () => {
				const batch = await runD1WithRetry(() =>
					db
						.prepare(
							`DELETE FROM mcp_cli_execute_nudge_claims
							 WHERE (person_id, conversation_id) IN (
							   SELECT person_id, conversation_id
							   FROM mcp_cli_execute_nudge_claims
							   WHERE created_at < ?
							   ORDER BY created_at
							   LIMIT ?
							 )`,
						)
						.bind(
							cutoffIso(now, cliExecuteNudgeClaimRetentionDays),
							retentionDefaultBatchSize,
						)
						.run(),
				)
				result.cliExecuteNudgeClaims += batch.meta.changes
				return batch.meta.changes >= retentionDefaultBatchSize
			},
		},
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
			run: async () => {
				const batch = await prunePublishedBundleArtifactsForRetention({
					env: input.env,
					now,
					after: publishedBundleArtifactCursor,
				})
				publishedBundleArtifactCursor = batch.cursor
				result.publishedBundleArtifacts.deletedRows += batch.deletedRows
				result.publishedBundleArtifacts.deletedKvKeys += batch.deletedKvKeys
				result.publishedBundleArtifacts.deletedSnapshotKvKeys +=
					batch.deletedSnapshotKvKeys
				result.publishedBundleArtifacts.kvDeleteErrors += batch.kvDeleteErrors
				return batch.hasMore
			},
		},
		{
			table: 'published_payload_orphan_chunks',
			done: false,
			run: async () => {
				// Use real execution time (default clock) rather than cron scheduled
				// `now` so delayed messages cannot shorten the orphan grace window.
				const batch = await pruneOrphanedPublishedPayloadChunks({
					kv: input.env.BUNDLE_ARTIFACTS_KV,
					persistCursor: true,
				})
				result.publishedBundleArtifacts.deletedKvKeys += batch.deletedChunkKeys
				result.publishedBundleArtifacts.kvDeleteErrors += batch.kvDeleteErrors
				return batch.hasMore
			},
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
			async () => {
				const deleted = await pruneLocalReadEvents({
					db,
					now,
					batchSize: retentionDefaultBatchSize,
				})
				return { selected: deleted, deleted }
			},
			(count) => {
				result.credentialLocalReadEvents += count
			},
		),
		countTask(
			'credential_raw_signing_events',
			async () => {
				const deleted = await pruneRawSigningEvents({
					db,
					now,
					batchSize: retentionDefaultBatchSize,
				})
				return { selected: deleted, deleted }
			},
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
			'client_installs',
			() => pruneClientInstallsForRetention({ db, now }),
			(count) => {
				result.clientInstalls += count
			},
		),
		countTask(
			'agent_package_conversation_uses',
			() => pruneAgentPackageConversationUsesForRetention({ db, now }),
			(count) => {
				result.agentPackageConversationUses += count
			},
		),
		countTask(
			'credential_attribution_log',
			() => pruneCredentialAttributionLogForRetention({ db, now }),
			(count) => {
				result.credentialAttributionLog += count
			},
		),
		...usageDailyTables.map((table) =>
			countTask(
				table,
				() => pruneUsageDailyForRetention({ db, table, now }),
				(count) => {
					result.usageDaily[table] += count
				},
			),
		),
		{
			table: 'profiles',
			done: false,
			run: async () => {
				const purged = await purgeProfiles(db, { now })
				result.profiles += purged.profiles
				return false
			},
		},
		{
			table: 'oidc_exchange_jtis',
			done: false,
			run: async () => {
				await purgeExpiredJtis(db, { now })
				return false
			},
		},
	]
	// Round-robin passes: every pending table gets one batch before any table
	// gets a second one, so a hot table cannot starve the others. The first
	// pass always completes so each table makes progress every run; later
	// passes stop once the time budget is exhausted.
	const taskErrors: Array<unknown> = []
	let pass = 0
	while (tasks.some((task) => !task.done)) {
		if (pass > 0 && Date.now() - startedAtMs >= timeBudgetMs) {
			result.timeBudgetExhausted = true
			break
		}
		for (const task of tasks) {
			if (task.done) continue
			if (pass > 0 && Date.now() - startedAtMs >= timeBudgetMs) break
			result.batchesPerTable[task.table] =
				(result.batchesPerTable[task.table] ?? 0) + 1
			try {
				if (!(await task.run())) task.done = true
			} catch (error) {
				// One failing table must not stop the others; the run still
				// fails below once every table had its turn.
				task.done = true
				taskErrors.push(error)
				console.error('retention-prune-table-failed', {
					table: task.table,
					error,
				})
			}
		}
		pass += 1
	}
	console.info('retention-prune', JSON.stringify(result))
	if (taskErrors.length === 1) throw taskErrors[0]
	if (taskErrors.length > 1) {
		throw new AggregateError(taskErrors, 'retention prune tables failed')
	}
	return result
}
