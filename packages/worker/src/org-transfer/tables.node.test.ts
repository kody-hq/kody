import { expect, test } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { accountUserDataTargets } from '#worker/account/data-targets.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import {
	orgTransferRepointedTables,
	orgTransferRewrittenTables,
} from './batch.ts'
import { orgTransferSealedColumns } from './reencrypt.ts'
import {
	orgTransferBucketEntryTables,
	orgTransferOwnerTables,
} from './snapshot.ts'
import { orgTransferTables } from './tables.ts'

// These tables need no transfer and remain only until the contract drop.
const tablesPendingContractDrop = new Set([
	'unified_permission_backfill_progress',
	'unified_permission_backfill_snapshots',
	'unified_permission_cutover_members',
])

test('every owner-keyed account table has an org transfer decision', () => {
	const accountTables = new Set(
		accountUserDataTargets.map((target) =>
			'table' in target ? target.table : 'mcp_memory_conversation_suppressions',
		),
	)
	const missing = [...accountTables].filter(
		(table) =>
			!(table in orgTransferTables) && !tablesPendingContractDrop.has(table),
	)
	expect(
		missing,
		'Classify new owner-keyed tables in org-transfer/tables.ts',
	).toEqual([])
})

test('every org-scoped table in the migrated app schema has a transfer decision', () => {
	const db = new DatabaseSync(':memory:')
	try {
		applyAllMigrations(db, new URL('../../migrations/', import.meta.url))
		const tables = db
			.prepare(
				`SELECT DISTINCT t.name FROM sqlite_schema t JOIN pragma_table_info(t.name) c
			 WHERE t.type = 'table' AND c.name IN ('org_id', 'owner_id', 'owner_user_id', 'user_id')
			 ORDER BY t.name`,
			)
			.all() as Array<{ name: string }>
		expect(
			tables
				.map(({ name }) => name)
				.filter(
					(name) =>
						!Object.hasOwn(orgTransferTables, name) &&
						!tablesPendingContractDrop.has(name),
				),
			'Classify new org-scoped tables in org-transfer/tables.ts',
		).toEqual([])
	} finally {
		db.close()
	}
})

test('every moved table is read, written, and re-sealed where it holds ciphertext', () => {
	const read = new Set([
		...Object.keys(orgTransferOwnerTables),
		...Object.keys(orgTransferBucketEntryTables),
	])
	const written = new Set<string>([
		...orgTransferRepointedTables,
		...orgTransferRewrittenTables,
		'saved_package_search_index_debt',
		'vector_embed_fingerprints',
	])
	const moved = Object.entries(orgTransferTables)
		.filter(([, decision]) => decision.disposition === 'move')
		.map(([table]) => table)
	expect(moved.filter((table) => !read.has(table))).toEqual([])
	expect(moved.filter((table) => !written.has(table))).toEqual([])
	for (const table of Object.keys(orgTransferSealedColumns)) {
		expect(orgTransferTables[table]?.disposition).toBe('move')
		expect(orgTransferRewrittenTables).toContain(table)
	}
})

test('email, usage, and meter data stay with the source org', () => {
	for (const table of [
		'email_inboxes',
		'email_inbox_addresses',
		'email_sender_identities',
		'usage_rollups',
		'credit_ledger_entries',
		'org_memberships',
	]) {
		expect(orgTransferTables[table]?.disposition).toBe('keep')
	}
})

test('memories stay with their owning user', () => {
	for (const table of [
		'mcp_memories',
		'mcp_memory_conversation_suppressions',
	]) {
		expect(orgTransferTables[table]?.disposition).toBe('keep')
	}
	expect(orgTransferRepointedTables).not.toContain('mcp_memories')
	expect(orgTransferRepointedTables).not.toContain(
		'mcp_memory_conversation_suppressions',
	)
})

test('site-wide incident email state does not transfer with org resources', () => {
	for (const table of [
		'incident_email_audience_recipients',
		'incident_email_audiences',
		'incident_email_deliveries',
	]) {
		expect(orgTransferTables[table]?.disposition).toBe('keep')
		expect(orgTransferRepointedTables).not.toContain(table)
	}
})
