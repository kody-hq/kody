import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { quoteSqlIdentifier } from '@kody-internal/shared/sql-literals.ts'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import {
	agentPackageConversationUseRetentionDays,
	auditEventRetentionDays,
	featureFlagExposureRetentionDays,
	getRetentionPolicyCoverage,
	memorySuppressionRetentionDays,
	platformFeedbackRetentionDays,
	pruneAgentPackageConversationUsesForRetention,
	pruneAuditEventsForRetention,
	pruneFeatureFlagExposuresForRetention,
	pruneMemorySuppressionsForRetention,
	prunePlatformFeedbackForRetention,
	prunePublishedBundleArtifactsForRetention,
	pruneRetention,
	pruneStripeWebhookEventsForRetention,
	pruneUsageRollupsForRetention,
	publishedBundleArtifactRetentionDays,
	shouldRunRetentionCron,
	stripeWebhookEventRetentionDays,
} from './retention.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createInMemoryRepoSessionIndexEnv } from '#worker/test-support/repo-session-index.ts'
import { publishedPayloadOrphanChunkCursorKey } from '#worker/package-runtime/published-payload-kv.ts'
import type { RepoSessionRow } from '#worker/repo/types.ts'

function createRetentionDb() {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec('PRAGMA foreign_keys = ON')
	for (const file of [
		'0457-org-transfer-staging.sql',
		'0458-org-transfer-artifacts.sql',
	]) {
		sqlite.exec(
			readFileSync(
				new URL(`../../migrations/${file}`, import.meta.url),
				'utf8',
			),
		)
	}
	sqlite.exec(
		readFileSync(
			new URL('../../migrations/0381-mcp-tasks.sql', import.meta.url),
			'utf8',
		),
	)
	sqlite.exec(
		readFileSync(
			new URL('../../migrations/0354-client-installs.sql', import.meta.url),
			'utf8',
		),
	)
	sqlite.exec(`
		CREATE TABLE mcp_memory_conversation_suppressions (
			user_id TEXT NOT NULL,
			conversation_id TEXT NOT NULL,
			memory_id TEXT NOT NULL,
			created_at TEXT NOT NULL,
			last_seen_at TEXT NOT NULL,
			expires_at TEXT NOT NULL,
			PRIMARY KEY (user_id, conversation_id, memory_id)
		);
		CREATE TABLE entity_sources (
			id TEXT PRIMARY KEY,
			user_id TEXT NOT NULL,
			entity_kind TEXT NOT NULL,
			entity_id TEXT NOT NULL,
			repo_id TEXT NOT NULL,
			published_commit TEXT,
			serving_commit TEXT,
			previous_serving_commit TEXT,
			deleted_at TEXT,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL
		);
		CREATE TABLE published_bundle_artifacts (
			id TEXT PRIMARY KEY,
			user_id TEXT NOT NULL,
			source_id TEXT NOT NULL,
			published_commit TEXT NOT NULL,
			artifact_kind TEXT NOT NULL,
			artifact_name TEXT,
			entry_point TEXT NOT NULL,
			kv_key TEXT NOT NULL,
			dependencies_json TEXT NOT NULL DEFAULT '[]',
			built_in TEXT,
			built_context_name TEXT,
			bundle_sha256 TEXT,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL
		);
		CREATE TABLE community_listings (
			id TEXT PRIMARY KEY,
			source_id TEXT NOT NULL,
			pinned_commit TEXT NOT NULL,
			status TEXT NOT NULL DEFAULT 'active'
		);
		CREATE TABLE usage_rollups (
			user_id TEXT NOT NULL,
			metric TEXT NOT NULL,
			month TEXT NOT NULL,
			event_count INTEGER NOT NULL DEFAULT 0,
			error_count INTEGER NOT NULL DEFAULT 0,
			total_duration_ms INTEGER NOT NULL DEFAULT 0,
			total_cpu_ms INTEGER NOT NULL DEFAULT 0,
			total_bytes INTEGER NOT NULL DEFAULT 0,
			updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
			PRIMARY KEY (user_id, metric, month)
		);
		CREATE TABLE feature_flag_exposure_rollups (
			flag_key TEXT NOT NULL,
			user_id TEXT NOT NULL,
			day TEXT NOT NULL,
			enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
			source TEXT NOT NULL,
			exposure_count INTEGER NOT NULL DEFAULT 0,
			updated_at TEXT NOT NULL,
			PRIMARY KEY (flag_key, user_id, day, enabled, source)
		);
		CREATE TABLE audit_events (
			id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
			category TEXT NOT NULL,
			action TEXT NOT NULL,
			result TEXT NOT NULL,
			email_hash TEXT,
			ip_hash TEXT,
			client_id TEXT,
			path TEXT,
			reason TEXT,
			timestamp TEXT NOT NULL
		);
		CREATE TABLE stripe_webhook_events (
			event_id TEXT PRIMARY KEY NOT NULL,
			event_type TEXT NOT NULL,
			processed_at TEXT NOT NULL
		);
		CREATE TABLE credential_local_read_events (
			id TEXT PRIMARY KEY NOT NULL,
			credential_id TEXT NOT NULL,
			created_at TEXT NOT NULL
		);
		CREATE TABLE credential_raw_signing_events (
			id TEXT PRIMARY KEY NOT NULL,
			credential_id TEXT NOT NULL,
			created_at TEXT NOT NULL
		);
		CREATE TABLE credential_attribution_log (day TEXT NOT NULL);
		CREATE TABLE usage_attribution_daily (day TEXT NOT NULL);
		CREATE TABLE durable_object_duration_daily (day TEXT NOT NULL);
		CREATE TABLE durable_object_duration_coverage_daily (day TEXT NOT NULL);
		CREATE TABLE package_app_visitor_attribution_daily (day TEXT NOT NULL);
		CREATE TABLE platform_feedback (
			id TEXT PRIMARY KEY NOT NULL,
			submitter_user_id TEXT NOT NULL,
			status TEXT NOT NULL,
			updated_at TEXT NOT NULL
		);
		CREATE TABLE agent_package_conversation_uses (
			user_id TEXT NOT NULL,
			package_id TEXT NOT NULL,
			conversation_id TEXT NOT NULL,
			first_used_at TEXT NOT NULL,
			last_used_at TEXT NOT NULL,
			PRIMARY KEY (user_id, package_id, conversation_id)
		);
		CREATE TABLE IF NOT EXISTS profiles (
			id TEXT PRIMARY KEY NOT NULL,
			org_id TEXT NOT NULL,
			owner_kind TEXT NOT NULL DEFAULT 'person' CHECK (owner_kind IN ('person')),
			acting_user_id TEXT,
			parent_profile_id TEXT REFERENCES profiles (id),
			name TEXT NOT NULL,
			depth INTEGER NOT NULL CHECK (depth BETWEEN 1 AND 5),
			expires_at TEXT,
			revoked_at TEXT,
			revoked_by_user_id TEXT,
			created_by_user_id TEXT NOT NULL,
			created_by_profile_id TEXT,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL,
			CHECK (owner_kind <> 'person' OR acting_user_id IS NOT NULL),
			CHECK ((parent_profile_id IS NULL) = (depth = 1))
		);
		CREATE TABLE IF NOT EXISTS oidc_exchange_jtis (
			issuer_url TEXT NOT NULL,
			jti TEXT NOT NULL,
			org_id TEXT NOT NULL,
			expires_at TEXT NOT NULL,
			PRIMARY KEY (issuer_url, jti)
		);
		CREATE TABLE grants (
			id TEXT PRIMARY KEY NOT NULL,
			org_id TEXT NOT NULL,
			subject_type TEXT NOT NULL,
			subject_id TEXT NOT NULL
		);
		CREATE TABLE chat_grants AS SELECT * FROM grants WHERE 0;
		CREATE VIEW all_grants AS SELECT * FROM grants UNION ALL SELECT * FROM chat_grants;
		CREATE TABLE grant_permissions (
			grant_id TEXT NOT NULL,
			permission TEXT NOT NULL
		);
	`)
	return { sqlite, db: createD1FromSqlite(sqlite) }
}

const now = new Date('2026-07-07T00:00:00.000Z')

function daysAgo(days: number) {
	return new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString()
}

function insertRows(
	db: DatabaseSync,
	table: string,
	columns: Array<string>,
	rows: Array<Array<SQLInputValue>>,
) {
	const statement = db.prepare(
		`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
	)
	for (const values of rows) statement.run(...values)
}

function selectColumn(db: DatabaseSync, table: string, column: string) {
	return (
		db
			.prepare(`SELECT ${column} FROM ${table} ORDER BY ${column}`)
			.all() as Array<Record<string, unknown>>
	).map((row) => row[column])
}

function insertResolvedFeedback(db: DatabaseSync, ids: Array<string>) {
	const updatedAt = daysAgo(platformFeedbackRetentionDays + 1)
	insertRows(
		db,
		'platform_feedback',
		['id', 'submitter_user_id', 'status', 'updated_at'],
		ids.map((id) => [id, 'user-1', 'resolved', updatedAt]),
	)
}

function feedbackIds(count: number) {
	return Array.from(
		{ length: count },
		(_, index) => `feedback-${String(index).padStart(3, '0')}`,
	)
}

function insertAuditEvents(db: DatabaseSync, timestamps: Array<string>) {
	insertRows(
		db,
		'audit_events',
		['category', 'action', 'result', 'timestamp'],
		timestamps.map((timestamp) => ['auth', 'login', 'success', timestamp]),
	)
}

function retentionEnv(appDb: D1Database, auditDb = appDb) {
	return {
		APP_DB: appDb,
		AUDIT_DB: auditDb,
		BUNDLE_ARTIFACTS_KV: { delete: vi.fn(async () => undefined) },
		EMAIL_BLOBS: { delete: vi.fn(async () => undefined) },
	} as unknown as Pick<
		Env,
		'APP_DB' | 'AUDIT_DB' | 'BUNDLE_ARTIFACTS_KV' | 'EMAIL_BLOBS'
	>
}

// Wraps a D1 facade so `run()` on the first statement matching `match`
// executes `beforeRun` first, simulating a racing writer.
function withRaceBeforeRun(
	base: D1Database,
	match: (query: string) => boolean,
	beforeRun: () => void,
) {
	return {
		prepare(query: string) {
			const prepared = base.prepare(query)
			if (!match(query)) return prepared
			return {
				bind(...params: Array<unknown>) {
					const bound = prepared.bind(...params)
					return {
						async run() {
							beforeRun()
							return bound.run()
						},
						all: bound.all,
						first: bound.first,
					}
				},
			}
		},
	} as unknown as D1Database
}

test('retention cron runs only on the hourly gate', () => {
	expect(shouldRunRetentionCron(new Date('2026-07-07T03:00:00.000Z'))).toBe(
		true,
	)
	expect(shouldRunRetentionCron(new Date('2026-07-07T03:05:00.000Z'))).toBe(
		false,
	)
})

test('platform feedback retention prunes terminal rows in bounded batches and runs round-robin', async () => {
	const { sqlite, db } = createRetentionDb()
	const days = platformFeedbackRetentionDays
	insertRows(
		sqlite,
		'platform_feedback',
		['id', 'submitter_user_id', 'status', 'updated_at'],
		[
			['terminal-old-resolved', 'user-1', 'resolved', daysAgo(days + 2)],
			['terminal-old-dismissed', 'user-1', 'dismissed', daysAgo(days + 1)],
			['terminal-boundary', 'user-1', 'resolved', daysAgo(days)],
			['active-old-open', 'user-1', 'open', daysAgo(days + 10)],
			['active-old-triaged', 'user-1', 'triaged', daysAgo(days + 10)],
		],
	)

	for (const expected of [1, 1, 0]) {
		expect(
			await prunePlatformFeedbackForRetention({ db, now, batchSize: 1 }),
		).toEqual({ selected: expected, deleted: expected })
	}
	const survivors = [
		'active-old-open',
		'active-old-triaged',
		'terminal-boundary',
	]
	expect(selectColumn(sqlite, 'platform_feedback', 'id')).toEqual(survivors)

	insertResolvedFeedback(sqlite, ['runner-delete'])
	const result = await pruneRetention({ env: retentionEnv(db), now })
	expect(result.platformFeedback).toBe(1)
	expect(result.agentPackageConversationUses).toBe(0)
	expect(result.batchesPerTable['platform_feedback']).toBe(1)
	expect(result.batchesPerTable['agent_package_conversation_uses']).toBe(1)
	expect(selectColumn(sqlite, 'platform_feedback', 'id')).toEqual(survivors)
})

test('memory suppression, audit, stripe webhook, and agent package use retention respect boundaries', async () => {
	const { sqlite, db } = createRetentionDb()
	const suppression = (
		id: string,
		lastSeenDays: number,
		expiresDays: number,
	) => {
		const lastSeenAt = daysAgo(lastSeenDays)
		return [
			'user-1',
			'conversation',
			id,
			lastSeenAt,
			lastSeenAt,
			daysAgo(expiresDays),
		]
	}
	const packageUse = (packageId: string, lastUsedDays: number) => {
		const lastUsedAt = daysAgo(lastUsedDays)
		return ['user-1', packageId, 'conversation', lastUsedAt, lastUsedAt]
	}
	insertRows(
		sqlite,
		'mcp_memory_conversation_suppressions',
		[
			'user_id',
			'conversation_id',
			'memory_id',
			'created_at',
			'last_seen_at',
			'expires_at',
		],
		[
			suppression('memory-old-expired', memorySuppressionRetentionDays + 1, 1),
			suppression('memory-boundary', memorySuppressionRetentionDays, 1),
			suppression('memory-active', memorySuppressionRetentionDays + 1, -1),
		],
	)
	insertAuditEvents(sqlite, [
		daysAgo(auditEventRetentionDays + 1),
		daysAgo(auditEventRetentionDays),
	])
	insertRows(
		sqlite,
		'stripe_webhook_events',
		['event_id', 'event_type', 'processed_at'],
		[
			[
				'evt_old',
				'checkout.session.completed',
				daysAgo(stripeWebhookEventRetentionDays + 1),
			],
			[
				'evt_boundary',
				'checkout.session.completed',
				daysAgo(stripeWebhookEventRetentionDays),
			],
		],
	)
	insertRows(
		sqlite,
		'agent_package_conversation_uses',
		[
			'user_id',
			'package_id',
			'conversation_id',
			'first_used_at',
			'last_used_at',
		],
		[
			packageUse('pkg-old', agentPackageConversationUseRetentionDays + 1),
			packageUse('pkg-boundary', agentPackageConversationUseRetentionDays),
			packageUse('pkg-recent', 1),
		],
	)

	for (const prune of [
		pruneMemorySuppressionsForRetention,
		pruneAuditEventsForRetention,
		pruneStripeWebhookEventsForRetention,
		pruneAgentPackageConversationUsesForRetention,
	]) {
		expect(await prune({ db, now })).toEqual({ selected: 1, deleted: 1 })
	}
	expect(
		selectColumn(sqlite, 'mcp_memory_conversation_suppressions', 'memory_id'),
	).toEqual(['memory-active', 'memory-boundary'])
	expect(selectColumn(sqlite, 'audit_events', 'timestamp')).toEqual([
		daysAgo(auditEventRetentionDays),
	])
	expect(selectColumn(sqlite, 'stripe_webhook_events', 'event_id')).toEqual([
		'evt_boundary',
	])
	expect(
		selectColumn(sqlite, 'agent_package_conversation_uses', 'package_id'),
	).toEqual(['pkg-boundary', 'pkg-recent'])
})

test('a refresh between retention selection and deletion preserves the active row', async () => {
	const { sqlite, db } = createRetentionDb()
	const stale = daysAgo(365)
	const recent = now.toISOString()
	sqlite
		.prepare(`INSERT INTO mcp_memory_conversation_suppressions
		VALUES ('user', 'conv', 'memory', ?, ?, ?)`)
		.run(stale, stale, stale)
	sqlite
		.prepare(`INSERT INTO agent_package_conversation_uses
		VALUES ('user', 'pkg', 'conv', ?, ?)`)
		.run(stale, stale)
	const concurrent = withRaceBeforeRun(
		db,
		(query) => query.includes('DELETE FROM'),
		() => {
			sqlite
				.prepare(`UPDATE mcp_memory_conversation_suppressions
			SET last_seen_at = ?, expires_at = ?`)
				.run(recent, daysAgo(-1))
		},
	)
	expect(
		await pruneMemorySuppressionsForRetention({ db: concurrent, now }),
	).toEqual({ selected: 1, deleted: 0 })
	const inUse = withRaceBeforeRun(
		db,
		(query) => query.includes('DELETE FROM'),
		() => {
			sqlite
				.prepare('UPDATE agent_package_conversation_uses SET last_used_at = ?')
				.run(recent)
		},
	)
	expect(
		await pruneAgentPackageConversationUsesForRetention({ db: inUse, now }),
	).toEqual({ selected: 1, deleted: 0 })
})

test('reusing a selected SQLite rowid cannot prune a new rollup', async () => {
	const { sqlite, db } = createRetentionDb()
	const putMonth =
		sqlite.prepare(`INSERT INTO usage_rollups (user_id, metric, month)
		VALUES ('user', 'calls', ?)`)
	const putDay = sqlite.prepare(`INSERT INTO feature_flag_exposure_rollups
		(flag_key, user_id, day, enabled, source, updated_at)
		VALUES ('flag', 'user', ?, 1, 'test', ?)`)
	const month = putMonth.run('2020-01')
	const day = putDay.run('2020-01-01', daysAgo(365))
	const concurrent = withRaceBeforeRun(
		db,
		(query) => query.includes('DELETE FROM usage_rollups'),
		() => {
			sqlite.exec('DELETE FROM usage_rollups')
			expect(putMonth.run('2026-07').lastInsertRowid).toBe(
				month.lastInsertRowid,
			)
		},
	)
	expect(await pruneUsageRollupsForRetention({ db: concurrent, now })).toEqual({
		selected: 1,
		deleted: 0,
	})
	const exposures = withRaceBeforeRun(
		db,
		(query) => query.includes('DELETE FROM feature_flag_exposure_rollups'),
		() => {
			sqlite.exec('DELETE FROM feature_flag_exposure_rollups')
			expect(putDay.run('2026-07-01', now.toISOString()).lastInsertRowid).toBe(
				day.lastInsertRowid,
			)
		},
	)
	expect(
		await pruneFeatureFlagExposuresForRetention({ db: exposures, now }),
	).toEqual({ selected: 1, deleted: 0 })
})

test('retention prune reports selected separately from deleted when rows vanish mid-batch', async () => {
	const { sqlite, db } = createRetentionDb()
	// Simulate a racing writer deleting one selected row before the batch
	// DELETE runs: selected stays at the full batch size so hasMore-style
	// decisions keep looping instead of marking the table drained.
	const dbWithVanishingRow = withRaceBeforeRun(
		db,
		(query) => query.includes('DELETE FROM platform_feedback'),
		() => {
			sqlite
				.prepare(`DELETE FROM platform_feedback WHERE id = 'feedback-000'`)
				.run()
		},
	)
	insertResolvedFeedback(sqlite, feedbackIds(2))

	expect(
		await prunePlatformFeedbackForRetention({
			db: dbWithVanishingRow,
			now,
			batchSize: 2,
		}),
	).toEqual({ selected: 2, deleted: 1 })
})

test('usage rollup and feature flag exposure retention respect month and day boundaries', async () => {
	const { sqlite, db } = createRetentionDb()
	// 24 months before 2026-07 keeps 2024-07 and later.
	insertRows(
		sqlite,
		'usage_rollups',
		['user_id', 'metric', 'month', 'event_count', 'updated_at'],
		['2024-06', '2024-07', '2026-06'].map((month) => [
			'user-1',
			'mcp_tool_call',
			month,
			1,
			now.toISOString(),
		]),
	)
	expect(await pruneUsageRollupsForRetention({ db, now })).toEqual({
		selected: 1,
		deleted: 1,
	})
	expect(selectColumn(sqlite, 'usage_rollups', 'month')).toEqual([
		'2024-07',
		'2026-06',
	])

	const day = (days: number) => daysAgo(days).slice(0, 10)
	insertRows(
		sqlite,
		'feature_flag_exposure_rollups',
		[
			'flag_key',
			'user_id',
			'day',
			'enabled',
			'source',
			'exposure_count',
			'updated_at',
		],
		[
			day(featureFlagExposureRetentionDays + 1),
			day(featureFlagExposureRetentionDays),
			day(1),
		].map((value) => [
			'retired-flag',
			'user-1',
			value,
			1,
			'rollout',
			1,
			now.toISOString(),
		]),
	)
	expect(await pruneFeatureFlagExposuresForRetention({ db, now })).toEqual({
		selected: 1,
		deleted: 1,
	})
	expect(selectColumn(sqlite, 'feature_flag_exposure_rollups', 'day')).toEqual([
		day(featureFlagExposureRetentionDays),
		day(1),
	])
})

const entitySourceColumns = [
	'id',
	'user_id',
	'entity_kind',
	'entity_id',
	'repo_id',
	'published_commit',
	'created_at',
	'updated_at',
]
const artifactColumns = [
	'id',
	'user_id',
	'source_id',
	'published_commit',
	'artifact_kind',
	'entry_point',
	'kv_key',
	'created_at',
	'updated_at',
]

function entitySourceRow(sourceId: string, publishedCommit: string) {
	return [
		sourceId,
		'user-1',
		'package',
		`pkg-${sourceId}`,
		`repo-${sourceId}`,
		publishedCommit,
		daysAgo(60),
		daysAgo(60),
	]
}

function artifactRow(
	id: string,
	sourceId: string,
	commit: string,
	days: number,
) {
	const createdAt = daysAgo(days)
	return [
		id,
		'user-1',
		sourceId,
		commit,
		'module',
		'src/index.ts',
		`kv:${id}`,
		createdAt,
		createdAt,
	]
}

test('published bundle artifact retention deletes stale rows, KV blobs, and source snapshots', async () => {
	const { sqlite, db } = createRetentionDb()
	const kvDelete = vi.fn(async () => undefined)
	const indexEnv = createInMemoryRepoSessionIndexEnv(db)
	await indexEnv.REPO_SESSION_INDEX.get(
		indexEnv.REPO_SESSION_INDEX.idFromName('user-1'),
	).insertSession({
		ownerId: ownerIdFromStored('user-1'),
		row: {
			id: 'session-1',
			user_id: ownerIdFromStored('user-1'),
			source_id: 'source-session',
			source_repo_id: 'repo-1',
			session_branch: 'sessions/session-1',
			source_branch: 'main',
			base_commit: 'commit',
			source_root: '/',
			conversation_id: null,
			status: 'active',
			expires_at: null,
			last_checkpoint_at: null,
			last_checkpoint_commit: null,
			last_check_run_id: null,
			last_check_tree_hash: null,
			created_at: daysAgo(1),
			updated_at: daysAgo(1),
		} satisfies RepoSessionRow,
	})
	const env = {
		APP_DB: db,
		BUNDLE_ARTIFACTS_KV: { delete: kvDelete },
		REPO_SESSION_INDEX: indexEnv.REPO_SESSION_INDEX,
	} as unknown as Pick<Env, 'APP_DB' | 'BUNDLE_ARTIFACTS_KV'> & typeof indexEnv
	insertRows(
		sqlite,
		'entity_sources',
		entitySourceColumns,
		['source-current', 'source-stale', 'source-session'].map((id) =>
			entitySourceRow(id, 'commit-current'),
		),
	)
	const stale = publishedBundleArtifactRetentionDays + 1
	// Only an old artifact whose commit is no longer published and whose
	// source has no active repo session is stale.
	insertRows(sqlite, 'published_bundle_artifacts', artifactColumns, [
		artifactRow('artifact-delete', 'source-stale', 'commit-old', stale),
		artifactRow('artifact-current', 'source-current', 'commit-current', stale),
		artifactRow('artifact-fresh', 'source-stale', 'commit-old', stale - 1),
		artifactRow('artifact-session', 'source-session', 'commit-old', stale),
	])

	expect(
		await prunePublishedBundleArtifactsForRetention({
			env,
			now,
			batchSize: 10,
		}),
	).toEqual({
		deletedRows: 1,
		deletedKvKeys: 1,
		deletedSnapshotKvKeys: 4,
		kvDeleteErrors: 0,
		hasMore: false,
		cursor: { createdAt: '2026-06-06T00:00:00.000Z', id: 'artifact-session' },
	})
	expect(kvDelete).toHaveBeenCalledWith('kv:artifact-delete')
	expect(kvDelete).toHaveBeenCalledWith(
		'source-snapshot:v1:source-stale:commit-old',
	)
	expect(kvDelete).toHaveBeenCalledWith(
		'source-manifest-snapshot:v1:source-stale:commit-old',
	)
	expect(kvDelete).toHaveBeenCalledWith(
		'credential-needs:v1:source-stale:commit-old',
	)
	expect(kvDelete).toHaveBeenCalledWith(
		'credential-stamp:v1:source-stale:commit-old',
	)
	expect(selectColumn(sqlite, 'published_bundle_artifacts', 'id')).toEqual([
		'artifact-current',
		'artifact-fresh',
		'artifact-session',
	])
})

test("published bundle retention deletes a commit's linked dependency modules with its last artifact", async () => {
	const { sqlite, db } = createRetentionDb()
	sqlite.exec(`
		INSERT INTO org_transfer_staging
			(transfer_id, source_owner_id, target_owner_id, fingerprint, storage_ids_json, expires_at_ms, state)
			VALUES ('transfer-1', 'owner-from', 'owner-to', 'fingerprint', '[]', 1000, 'committed');
		INSERT INTO org_transfer_artifact_publications VALUES ('source-gone', 'commit-old', 'transfer-1');
	`)
	const stored = new Set([
		'linked-artifact:v1:source-gone:commit-old:hash-a',
		'org-transfer-artifacts:transfer-1:linked-artifact:v1:source-gone:commit-old:hash-a',
		'org-transfer-artifacts:transfer-1:source-snapshot:v1:source-gone:commit-old',
		'linked-artifact:v1:source-kept:commit-old:hash-b',
	])
	const env = {
		APP_DB: db,
		BUNDLE_ARTIFACTS_KV: {
			delete: async (key: string) => void stored.delete(key),
			list: async ({ prefix }: { prefix: string }) => ({
				keys: [...stored]
					.filter((name) => name.startsWith(prefix))
					.map((name) => ({ name })),
				list_complete: true,
			}),
		},
		REPO_SESSION_INDEX:
			createInMemoryRepoSessionIndexEnv(db).REPO_SESSION_INDEX,
	} as unknown as Pick<Env, 'APP_DB' | 'BUNDLE_ARTIFACTS_KV'>
	const stale = publishedBundleArtifactRetentionDays + 1
	insertRows(sqlite, 'published_bundle_artifacts', artifactColumns, [
		artifactRow('gone', 'source-gone', 'commit-old', stale),
		artifactRow('kept-old', 'source-kept', 'commit-old', stale),
		artifactRow('kept-new', 'source-kept', 'commit-old', stale - 1),
	])

	await prunePublishedBundleArtifactsForRetention({ env, now, batchSize: 10 })

	expect(selectColumn(sqlite, 'published_bundle_artifacts', 'id')).toEqual([
		'kept-new',
	])
	expect([...stored]).toEqual([
		'linked-artifact:v1:source-gone:commit-old:hash-a',
		'linked-artifact:v1:source-kept:commit-old:hash-b',
	])
})

test('published bundle retention keeps artifacts while entity_sources are soft-deleted', async () => {
	const { sqlite, db } = createRetentionDb()
	const kvDelete = vi.fn(async () => undefined)
	const env = {
		APP_DB: db,
		BUNDLE_ARTIFACTS_KV: { delete: kvDelete },
		REPO_SESSION_INDEX:
			createInMemoryRepoSessionIndexEnv(db).REPO_SESSION_INDEX,
	} as unknown as Pick<Env, 'APP_DB' | 'BUNDLE_ARTIFACTS_KV'>
	insertRows(sqlite, 'entity_sources', entitySourceColumns, [
		entitySourceRow('source-tombstone', 'commit-old'),
	])
	sqlite
		.prepare(
			`UPDATE entity_sources SET deleted_at = ? WHERE id = 'source-tombstone'`,
		)
		.run(daysAgo(1))
	insertRows(sqlite, 'published_bundle_artifacts', artifactColumns, [
		artifactRow(
			'artifact-restore-window',
			'source-tombstone',
			'commit-old',
			publishedBundleArtifactRetentionDays + 1,
		),
	])

	expect(
		await prunePublishedBundleArtifactsForRetention({
			env,
			now,
			batchSize: 10,
		}),
	).toEqual({
		deletedRows: 0,
		deletedKvKeys: 0,
		deletedSnapshotKvKeys: 0,
		kvDeleteErrors: 0,
		hasMore: false,
	})
	expect(kvDelete).not.toHaveBeenCalled()
	expect(selectColumn(sqlite, 'published_bundle_artifacts', 'id')).toEqual([
		'artifact-restore-window',
	])
})

test('published bundle retention keeps the serving commit and the one before it while a newer publish is unfinished', async () => {
	const { sqlite, db } = createRetentionDb()
	const kvDelete = vi.fn(async () => undefined)
	const env = {
		APP_DB: db,
		BUNDLE_ARTIFACTS_KV: { delete: kvDelete },
		REPO_SESSION_INDEX:
			createInMemoryRepoSessionIndexEnv(db).REPO_SESSION_INDEX,
	} as unknown as Pick<Env, 'APP_DB' | 'BUNDLE_ARTIFACTS_KV'>
	// published_commit moved to commit-new, its finalize died before any
	// target was built, and everyone still runs commit-serving.
	insertRows(sqlite, 'entity_sources', entitySourceColumns, [
		entitySourceRow('source-unfinished', 'commit-new'),
	])
	sqlite
		.prepare(
			`UPDATE entity_sources SET serving_commit = 'commit-serving', previous_serving_commit = 'commit-previous' WHERE id = 'source-unfinished'`,
		)
		.run()
	const stale = publishedBundleArtifactRetentionDays + 1
	insertRows(sqlite, 'published_bundle_artifacts', artifactColumns, [
		artifactRow(
			'artifact-serving',
			'source-unfinished',
			'commit-serving',
			stale,
		),
		artifactRow(
			'artifact-previous',
			'source-unfinished',
			'commit-previous',
			stale,
		),
		artifactRow('artifact-old', 'source-unfinished', 'commit-old', stale),
	])

	expect(
		await prunePublishedBundleArtifactsForRetention({
			env,
			now,
			batchSize: 10,
		}),
	).toEqual({
		deletedRows: 1,
		deletedKvKeys: 1,
		deletedSnapshotKvKeys: 4,
		kvDeleteErrors: 0,
		hasMore: false,
		cursor: { createdAt: '2026-06-06T00:00:00.000Z', id: 'artifact-old' },
	})
	expect(kvDelete).toHaveBeenCalledWith('kv:artifact-old')
	expect(kvDelete).not.toHaveBeenCalledWith('kv:artifact-serving')
	expect(kvDelete).not.toHaveBeenCalledWith(
		'source-snapshot:v1:source-unfinished:commit-serving',
	)
	// Restoring the previous version is recognized by comparing its snapshot.
	expect(kvDelete).not.toHaveBeenCalledWith(
		'source-snapshot:v1:source-unfinished:commit-previous',
	)
	expect(selectColumn(sqlite, 'published_bundle_artifacts', 'id')).toEqual([
		'artifact-previous',
		'artifact-serving',
	])
})

test('published bundle retention keeps the commit an active community listing pins', async () => {
	const { sqlite, db } = createRetentionDb()
	const kvDelete = vi.fn(async () => undefined)
	const env = {
		APP_DB: db,
		BUNDLE_ARTIFACTS_KV: { delete: kvDelete },
		REPO_SESSION_INDEX:
			createInMemoryRepoSessionIndexEnv(db).REPO_SESSION_INDEX,
	} as unknown as Pick<Env, 'APP_DB' | 'BUNDLE_ARTIFACTS_KV'>
	insertRows(sqlite, 'entity_sources', entitySourceColumns, [
		entitySourceRow('source-listed', 'commit-current'),
		entitySourceRow('source-delisted', 'commit-current'),
	])
	insertRows(
		sqlite,
		'community_listings',
		['id', 'source_id', 'pinned_commit', 'status'],
		[
			['listing-active', 'source-listed', 'commit-pinned', 'active'],
			['listing-delisted', 'source-delisted', 'commit-pinned', 'delisted'],
		],
	)
	const stale = publishedBundleArtifactRetentionDays + 1
	insertRows(sqlite, 'published_bundle_artifacts', artifactColumns, [
		artifactRow('artifact-pinned', 'source-listed', 'commit-pinned', stale),
		artifactRow('artifact-unpinned', 'source-listed', 'commit-old', stale),
		artifactRow('artifact-delisted', 'source-delisted', 'commit-pinned', stale),
	])

	expect(
		await prunePublishedBundleArtifactsForRetention({
			env,
			now,
			batchSize: 10,
		}),
	).toEqual({
		deletedRows: 2,
		deletedKvKeys: 2,
		deletedSnapshotKvKeys: 8,
		kvDeleteErrors: 0,
		hasMore: false,
		cursor: { createdAt: '2026-06-06T00:00:00.000Z', id: 'artifact-unpinned' },
	})
	expect(kvDelete).not.toHaveBeenCalledWith('kv:artifact-pinned')
	expect(kvDelete).not.toHaveBeenCalledWith(
		'source-snapshot:v1:source-listed:commit-pinned',
	)
	expect(kvDelete).not.toHaveBeenCalledWith(
		'source-manifest-snapshot:v1:source-listed:commit-pinned',
	)
	expect(kvDelete).toHaveBeenCalledWith(
		'source-snapshot:v1:source-delisted:commit-pinned',
	)
	expect(selectColumn(sqlite, 'published_bundle_artifacts', 'id')).toEqual([
		'artifact-pinned',
	])
})

test('published bundle artifact retention rechecks staleness before deleting selected rows', async () => {
	const { sqlite, db } = createRetentionDb()
	const kvDelete = vi.fn(async () => undefined)
	let refreshedBeforeDelete = false
	const dbWithRefreshRace = withRaceBeforeRun(
		db,
		(query) =>
			query.includes('DELETE FROM published_bundle_artifacts') &&
			query.includes('AND kv_key = ?'),
		() => {
			refreshedBeforeDelete = true
			sqlite
				.prepare(
					`UPDATE entity_sources SET published_commit = 'commit-old' WHERE id = 'source-race'`,
				)
				.run()
		},
	)
	const env = {
		APP_DB: dbWithRefreshRace,
		BUNDLE_ARTIFACTS_KV: { delete: kvDelete },
		REPO_SESSION_INDEX:
			createInMemoryRepoSessionIndexEnv(dbWithRefreshRace).REPO_SESSION_INDEX,
	} as unknown as Pick<Env, 'APP_DB' | 'BUNDLE_ARTIFACTS_KV'>
	insertRows(sqlite, 'entity_sources', entitySourceColumns, [
		entitySourceRow('source-race', 'commit-current'),
	])
	insertRows(sqlite, 'published_bundle_artifacts', artifactColumns, [
		artifactRow(
			'artifact-race',
			'source-race',
			'commit-old',
			publishedBundleArtifactRetentionDays + 1,
		),
	])

	expect(
		await prunePublishedBundleArtifactsForRetention({
			env,
			now,
			batchSize: 10,
		}),
	).toEqual({
		deletedRows: 0,
		deletedKvKeys: 0,
		deletedSnapshotKvKeys: 0,
		kvDeleteErrors: 0,
		hasMore: false,
		cursor: { createdAt: '2026-06-06T00:00:00.000Z', id: 'artifact-race' },
	})
	expect(refreshedBeforeDelete).toBe(true)
	expect(kvDelete).not.toHaveBeenCalled()
	expect(selectColumn(sqlite, 'published_bundle_artifacts', 'id')).toEqual([
		'artifact-race',
	])
})

test('retention pruning deletes one configured batch per table invocation and chunks ids under the D1 binding limit', async () => {
	const { sqlite } = createRetentionDb()
	const db = createD1FromSqlite(sqlite, { maxBindings: 100 })
	const old = (offset = 0) => daysAgo(auditEventRetentionDays + 1 + offset)
	insertAuditEvents(sqlite, [old(0), old(1), old(2)])
	expect(await pruneAuditEventsForRetention({ db, now, batchSize: 2 })).toEqual(
		{ selected: 2, deleted: 2 },
	)
	expect(selectColumn(sqlite, 'audit_events', 'timestamp')).toHaveLength(1)
	expect(await pruneAuditEventsForRetention({ db, now, batchSize: 2 })).toEqual(
		{ selected: 1, deleted: 1 },
	)
	expect(selectColumn(sqlite, 'audit_events', 'timestamp')).toEqual([])

	insertAuditEvents(
		sqlite,
		Array.from({ length: 101 }, () => old()),
	)
	expect(
		await pruneAuditEventsForRetention({ db, now, batchSize: 101 }),
	).toEqual({ selected: 101, deleted: 101 })
	expect(selectColumn(sqlite, 'audit_events', 'timestamp')).toEqual([])
})

test('retention run loops batches per table until backlogs are drained', async () => {
	const app = createRetentionDb()
	const audit = createRetentionDb()
	insertResolvedFeedback(app.sqlite, feedbackIds(501))
	insertAuditEvents(
		audit.sqlite,
		Array.from({ length: 300 }, () => daysAgo(auditEventRetentionDays + 1)),
	)

	const result = await pruneRetention({
		env: retentionEnv(app.db, audit.db),
		now,
	})

	expect(result.platformFeedback).toBe(501)
	expect(result.auditEvents).toBe(300)
	expect(result.batchesPerTable['platform_feedback']).toBe(3)
	expect(result.batchesPerTable['audit_events']).toBe(2)
	expect(result.timeBudgetExhausted).toBe(false)
	expect(selectColumn(app.sqlite, 'platform_feedback', 'id')).toEqual([])
	expect(selectColumn(audit.sqlite, 'audit_events', 'id')).toEqual([])
})

test('retention run gives every table one batch and stops when the budget is exhausted', async () => {
	const { sqlite, db } = createRetentionDb()
	insertResolvedFeedback(sqlite, feedbackIds(300))
	insertAuditEvents(sqlite, [daysAgo(auditEventRetentionDays + 1)])

	const result = await pruneRetention({
		env: retentionEnv(db),
		now,
		timeBudgetMs: 0,
	})

	// The first round-robin pass always completes so a hot table cannot starve
	// the others, then the exhausted budget stops further passes.
	expect(result.platformFeedback).toBe(250)
	expect(result.auditEvents).toBe(1)
	expect(result.batchesPerTable['platform_feedback']).toBe(1)
	expect(result.timeBudgetExhausted).toBe(true)
	expect(selectColumn(sqlite, 'platform_feedback', 'id')).toHaveLength(50)
})

test('retention coverage includes every live growth-pattern table or documented exemption', () => {
	const db = new DatabaseSync(':memory:')
	applyAllMigrations(db, new URL('../../migrations/', import.meta.url))
	const tables = db
		.prepare(
			`SELECT name
			FROM sqlite_schema
			WHERE type = 'table'
				AND name NOT LIKE 'sqlite_%'
			ORDER BY name`,
		)
		.all() as Array<{ name: string }>
	const candidateTables = new Set<string>()
	const growthPattern =
		/(?:_runs|_logs|_events|_invocations|_suppressions|_artifacts|_messages|_threads|_attachments|_rollups|_counters|_memories)$/u
	const growthTimeColumns = ['created_at', 'day', 'month']
	for (const table of tables) {
		const columns = db
			.prepare(`PRAGMA table_info(${quoteSqlIdentifier(table.name)})`)
			.all() as Array<{ name: string }>
		const columnNames = new Set(columns.map((column) => column.name))
		const hasUserCreatedGrowthShape =
			columnNames.has('user_id') &&
			growthTimeColumns.some((column) => columnNames.has(column)) &&
			growthPattern.test(table.name)
		const hasGlobalStripeWebhookShape =
			table.name === 'stripe_webhook_events' && columnNames.has('processed_at')
		const hasPlatformFeedbackGrowthShape =
			table.name === 'platform_feedback' &&
			columnNames.has('submitter_user_id') &&
			columnNames.has('updated_at')
		const hasAgentPackageConversationUsesGrowthShape =
			table.name === 'agent_package_conversation_uses' &&
			columnNames.has('user_id') &&
			columnNames.has('last_used_at')
		if (
			hasUserCreatedGrowthShape ||
			hasGlobalStripeWebhookShape ||
			hasPlatformFeedbackGrowthShape ||
			hasAgentPackageConversationUsesGrowthShape
		) {
			candidateTables.add(table.name)
		}
	}
	const covered = getRetentionPolicyCoverage()
	const missing = [...candidateTables].filter((table) => !covered.has(table))
	const stale = [...covered].filter(
		(table) =>
			!candidateTables.has(table) && !tables.some((row) => row.name === table),
	)

	expect(missing).toEqual([])
	expect(stale).toEqual([])
})

/**
 * KV as Cloudflare documents it: one write per second per key, and reads
 * cached for 60 seconds. Every operation takes `opMs` on the faked clock.
 */
function createRateLimitedKv(opMs: number) {
	type Stored = { value: string; metadata: unknown }
	const store = new Map<string, Stored>()
	const cache = new Map<string, { until: number; entry: Stored | undefined }>()
	const lastWrite = new Map<string, number>()
	const listed: Array<string> = []
	const cursorWrites = { ok: 0, rejected: 0 }
	const ops = { read: 0, write: 0, delete: 0, list: 0 }
	const tick = () => vi.setSystemTime(Date.now() + opMs)
	const read = (key: string) => {
		tick()
		ops.read += 1
		const cached = cache.get(key)
		if (cached && cached.until > Date.now()) return cached.entry
		const entry = store.get(key)
		cache.set(key, { until: Date.now() + 60_000, entry })
		return entry
	}
	const write = (key: string) => {
		tick()
		const limited = Date.now() - (lastWrite.get(key) ?? 0) < 1_000
		if (key === publishedPayloadOrphanChunkCursorKey)
			cursorWrites[limited ? 'rejected' : 'ok'] += 1
		if (limited) throw new Error('KV PUT failed: 429 Too Many Requests')
		lastWrite.set(key, Date.now())
	}
	const kv = {
		async get(key: string, type?: string) {
			const value = read(key)?.value ?? null
			return value !== null && type === 'json' ? JSON.parse(value) : value
		},
		async getWithMetadata(key: string) {
			const entry = read(key)
			return {
				value: entry ? new Response(entry.value).body : null,
				metadata: entry?.metadata ?? null,
			}
		},
		async put(
			key: string,
			value: string,
			options?: { metadata?: unknown } | undefined,
		) {
			ops.write += 1
			write(key)
			store.set(key, { value, metadata: options?.metadata })
		},
		async delete(key: string) {
			ops.delete += 1
			write(key)
			store.delete(key)
		},
		async list(options: { prefix?: string; cursor?: string; limit?: number }) {
			tick()
			ops.list += 1
			const names = [...store.keys()]
				.filter((name) => name.startsWith(options.prefix ?? ''))
				.filter((name) => name > (options.cursor ?? ''))
				.sort()
			const page = names.slice(0, options.limit)
			if (options.prefix === undefined) listed.push(...page)
			return {
				keys: page.map((name) => ({
					name,
					metadata: store.get(name)?.metadata,
				})),
				list_complete: page.length === names.length,
				cursor: page.length === names.length ? undefined : page.at(-1),
			}
		},
	}
	const seedGeneration = (key: string, hash: string, chunks: number) => {
		const names = Array.from(
			{ length: chunks },
			(_, index) =>
				`${key.split(':', 4).join(':')}:chunk:${createHash('sha256').update(key).digest('hex')}:${hash}:${index}`,
		)
		for (const name of names)
			store.set(name, {
				value: 'chunk',
				metadata: {
					publishedPayloadChunk: 1,
					key,
					hash,
					writtenAt: Date.now() - 2 * 60 * 60 * 1000,
				},
			})
		return names
	}
	const pointAt = (key: string, hash: string) => {
		const manifest = {
			publishedPayloadChunks: 1,
			hash,
			byteLength: 30 * 1024 * 1024,
		}
		store.set(key, { value: JSON.stringify(manifest), metadata: manifest })
	}
	return {
		kv: kv as unknown as KVNamespace,
		store,
		listed,
		cursorWrites,
		ops,
		seedGeneration,
		pointAt,
	}
}

function orphanChunkRetention(kv: KVNamespace, timeBudgetMs?: number) {
	return pruneRetention({
		env: { ...retentionEnv(createRetentionDb().db), BUNDLE_ARTIFACTS_KV: kv },
		now,
		timeBudgetMs,
	})
}

const oldHash = 'a'.repeat(64)
const newHash = 'b'.repeat(64)

test('the orphan chunk sweep covers every KV page once across retention runs and deletes only unreferenced generations', async () => {
	vi.useFakeTimers({ toFake: ['Date'], now })
	try {
		const fake = createRateLimitedKv(20)
		for (let index = 0; index < 2_500; index += 1)
			fake.store.set(`other:${String(index).padStart(5, '0')}`, {
				value: '',
				metadata: null,
			})
		const key = 'published-bundle:v1:source:commit:module'
		const superseded = fake.seedGeneration(key, oldHash, 2)
		const live = fake.seedGeneration(key, newHash, 2)
		fake.pointAt(key, newHash)
		const seeded = [...fake.store.keys()].sort()

		// A budget of a few pages, so one sweep spans several hourly runs.
		let completed = false
		let runs = 0
		while (!completed && runs < 20) {
			runs += 1
			const before = { ...fake.cursorWrites }
			const result = await orphanChunkRetention(fake.kv, 100)
			completed = result.publishedPayloadOrphanChunks.sweepCompleted
			expect(fake.cursorWrites.ok - before.ok).toBe(1)
			expect(fake.cursorWrites.rejected).toBe(0)
			vi.setSystemTime(Date.now() + 60 * 60 * 1000)
		}
		expect(runs).toBeGreaterThan(1)
		expect(new Set(fake.listed).size).toBe(fake.listed.length)
		expect(fake.listed).toEqual(expect.arrayContaining(seeded))
		for (const name of [...superseded, ...live])
			expect(fake.store.has(name)).toBe(true)

		const second = await orphanChunkRetention(fake.kv)
		expect(second.publishedPayloadOrphanChunks).toEqual({
			deletedChunkKeys: 2,
			markedGenerations: 0,
			kvDeleteErrors: 0,
			deleteLimitReached: false,
			sweepCompleted: true,
		})
		for (const name of superseded) expect(fake.store.has(name)).toBe(false)
		for (const name of live) expect(fake.store.has(name)).toBe(true)
	} finally {
		vi.useRealTimers()
	}
})

test('a chunk generation marked as orphaned is kept when its manifest points at it again', async () => {
	vi.useFakeTimers({ toFake: ['Date'], now })
	try {
		const fake = createRateLimitedKv(20)
		const key = 'published-bundle:v1:source:commit:module'
		const chunks = fake.seedGeneration(key, oldHash, 2)
		fake.pointAt(key, newHash)
		const marked = await orphanChunkRetention(fake.kv)
		expect(marked.publishedPayloadOrphanChunks.markedGenerations).toBe(1)

		fake.pointAt(key, oldHash)
		for (let run = 0; run < 3; run += 1) {
			vi.setSystemTime(Date.now() + 2 * 60 * 60 * 1000)
			const result = await orphanChunkRetention(fake.kv)
			expect(result.publishedPayloadOrphanChunks.deletedChunkKeys).toBe(0)
		}
		for (const name of chunks) expect(fake.store.has(name)).toBe(true)
	} finally {
		vi.useRealTimers()
	}
})

test('one retention run deletes at most 100 orphan chunks and the next run continues', async () => {
	vi.useFakeTimers({ toFake: ['Date'], now })
	try {
		const fake = createRateLimitedKv(5)
		const chunks = Array.from({ length: 65 }, (_, index) =>
			fake.seedGeneration(
				`published-bundle:v1:source-${String(index).padStart(3, '0')}:commit:module`,
				oldHash,
				4,
			),
		).flat()
		const remaining = () => chunks.filter((name) => fake.store.has(name)).length
		await orphanChunkRetention(fake.kv)
		expect(remaining()).toBe(260)
		for (const expected of [160, 60, 0]) {
			vi.setSystemTime(Date.now() + 61 * 60 * 1000)
			const result = await orphanChunkRetention(fake.kv)
			expect(remaining()).toBe(expected)
			expect(result.publishedPayloadOrphanChunks.deleteLimitReached).toBe(
				expected > 0,
			)
		}
	} finally {
		vi.useRealTimers()
	}
})
