import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	backfillCredentialMappingHistory,
	maxCredentialHistoryPageSize,
} from './credential-mapping-history-backfill.ts'

test('backfill resumes inside a busy timestamp group and projects oversized details', async () => {
	using app = new DatabaseSync(':memory:')
	using audit = new DatabaseSync(':memory:')
	applyAllMigrations(app, new URL('../../migrations/', import.meta.url))
	applyAllMigrations(audit, new URL('../../audit-migrations/', import.meta.url))
	app.exec(`INSERT INTO orgs (id, slug, created_at, updated_at)
		VALUES ('org', 'org', '2025-01-01', '2025-01-01')`)
	const queries: Array<string> = []
	const env = {
		APP_DB: createD1FromSqlite(app),
		AUDIT_DB: createD1FromSqlite(audit, { queries }),
	} as Env
	const add = audit.prepare(`INSERT INTO org_audit_events
		(id, org_id, action, resource_type, resource_id, result, details_json, created_at)
		VALUES (?, 'org', ?, 'package', 'pkg', 'success', ?, ?)`)
	const tied = '2025-01-01T00:00:00Z'
	for (let i = 0; i < 130; i++) {
		add.run(
			String(i),
			'credential.mapping.update',
			JSON.stringify({
				needKey: 'need-' + i,
				afterCredentialIds: ['ref'],
				description: i === 0 ? 'x'.repeat(17000) : undefined,
			}),
			tied,
		)
	}
	add.run(
		'outcome',
		'package.serving.legacy_credential_migration',
		JSON.stringify({
			servingCommit: 'commit',
			needKey: 'need-0',
			outcome: 'bound',
			reason: null,
			description: 'x'.repeat(17000),
		}),
		'2025-01-01T00:00:01Z',
	)
	const batches = []
	let complete = false
	for (let i = 0; i < 5; i++) {
		app.exec(
			"UPDATE credential_mapping_history_coverage SET next_batch_at = ''",
		)
		const page = await backfillCredentialMappingHistory(env, 'org')
		batches.push(page.scanned)
		complete = page.complete
	}
	expect(batches).toEqual([65, 65, 2, 1, 0])
	expect(complete).toBe(true)
	expect(
		app
			.prepare('SELECT COUNT(*) AS count FROM credential_mapping_decisions')
			.get(),
	).toEqual({ count: 130 })
	expect(
		app
			.prepare(
				"SELECT credential_refs_json FROM credential_mapping_decisions WHERE need_key = 'need-0'",
			)
			.get(),
	).toEqual({ credential_refs_json: '["ref"]' })
	expect(
		app
			.prepare('SELECT commit_sha FROM legacy_credential_migration_outcomes')
			.get(),
	).toEqual({ commit_sha: 'commit' })
	const continuation = queries.find((sql) => sql.includes('rowid < ?3'))!
	expect(
		audit
			.prepare('EXPLAIN QUERY PLAN ' + continuation)
			.all({ '?1': 'org', '?2': tied, '?3': 130, '?4': 65, '?5': 2_000_000 })
			.map((row) => row.detail)
			.join(),
	).toContain('idx_org_audit_org_time (org_id=? AND created_at=? AND rowid<?)')
})

test.each([
	{ rows: 2_030, payload: '', firstScan: 2_001 },
	{ rows: 160, payload: 'x'.repeat(16_000), firstScan: 125 },
])(
	'larger pages resume from the row or byte limit ($rows rows)',
	async ({ rows, payload, firstScan }) => {
		using app = new DatabaseSync(':memory:')
		using audit = new DatabaseSync(':memory:')
		applyAllMigrations(app, new URL('../../migrations/', import.meta.url))
		applyAllMigrations(
			audit,
			new URL('../../audit-migrations/', import.meta.url),
		)
		app.exec(`INSERT INTO orgs (id, slug, created_at, updated_at)
		VALUES ('org', 'org', '2025-01-01', '2025-01-01')`)
		const env = {
			APP_DB: createD1FromSqlite(app),
			AUDIT_DB: createD1FromSqlite(audit),
		} as Env
		const add = audit.prepare(`INSERT INTO org_audit_events
		(id, org_id, action, resource_type, resource_id, result, details_json, created_at)
		VALUES (?, 'org', 'credential.mapping.update', 'package', 'pkg', 'success', ?, '2025-01-01T00:00:00Z')`)
		for (let i = 0; i < rows; i++) {
			add.run(
				String(i),
				JSON.stringify({
					needKey: `need-${i}`,
					afterCredentialIds: ['ref'],
					payload,
				}),
			)
		}
		const run = () =>
			backfillCredentialMappingHistory(env, 'org', maxCredentialHistoryPageSize)
		const page = await run()
		expect(page).toMatchObject({ complete: false, scanned: firstScan })
		expect(await run()).toMatchObject({
			complete: false,
			cursor: page.cursor,
			retryAt: page.retryAt,
			scanned: 0,
		})
		for (let i = 0; i < 2; i++) {
			app.exec(
				"UPDATE credential_mapping_history_coverage SET next_batch_at = ''",
			)
			const next = await run()
			expect(next.complete).toBe(i === 1)
		}
		expect(
			app
				.prepare('SELECT count(*) AS count FROM credential_mapping_decisions')
				.get(),
		).toEqual({ count: rows })
		await expect(
			backfillCredentialMappingHistory(
				env,
				'org',
				maxCredentialHistoryPageSize + 1,
			),
		).rejects.toThrow('out of range')
	},
)

test('purging an org clears migration history and prevents recreating its coverage', async () => {
	using app = new DatabaseSync(':memory:')
	applyAllMigrations(app, new URL('../../migrations/', import.meta.url))
	app.exec(`
		INSERT INTO orgs (id, slug, created_at, updated_at) VALUES ('org', 'org', '2025-01-01', '2025-01-01');
		INSERT INTO credential_mapping_history_coverage (org_id, cutoff_at, lease_id) VALUES ('org', '2025-01-01', 'lease');
		INSERT INTO credential_mapping_decisions VALUES ('org', 'pkg', 'need', 'removed', NULL, '2025-01-01');
		INSERT INTO credential_policy_history VALUES ('org', 'credential', julianday('2025-01-01'));
		INSERT INTO legacy_credential_migration_outcomes VALUES ('org', 'pkg', 'sha', 'need', '{}', '2025-01-01');
		DELETE FROM orgs WHERE id = 'org';
	`)
	const env = { APP_DB: createD1FromSqlite(app) } as Env
	await expect(backfillCredentialMappingHistory(env, 'org')).rejects.toThrow(
		'requires a live org',
	)
	for (const table of [
		'credential_mapping_history_coverage',
		'credential_mapping_decisions',
		'credential_policy_history',
		'legacy_credential_migration_outcomes',
	])
		expect(app.prepare(`SELECT org_id FROM ${table}`).all()).toEqual([])
})

test('only finalized historical proposal denials are summarized when the migration runs', () => {
	using app = new DatabaseSync(':memory:')
	const dir = new URL('../../migrations/', import.meta.url)
	const migration = '0498-credential-mapping-decision-history.sql'
	applyAllMigrations(app, dir, { before: migration })
	app.exec(`
		INSERT INTO approval_bundles (id, org_id, person_user_id, items_json, created_at)
		VALUES ('bundle', 'org', 'person', '[]', '2025-01-01');
		INSERT INTO credential_mapping_proposals
		(id, org_id, package_id, person_user_id, agent_credential_kind, agent_credential_id, proposal_json, created_at)
		VALUES ('pending', 'org', 'pkg-pending', 'person', 'cli', 'agent', '{}', '2025-01-01'),
			('final', 'org', 'pkg-final', 'person', 'cli', 'agent', '{}', '2025-01-01');
		INSERT INTO approval_bundle_decisions
		(bundle_id, item_key, decision, decided_by_user_id, decided_at, finalized_at)
		VALUES ('bundle', 'credential-picks:pending', 'denied', 'person', '2025-01-01', NULL),
			('bundle', 'credential-picks:final', 'denied', 'person', '2025-01-01', '2025-01-01');
	`)
	app.exec(readFileSync(new URL(migration, dir), 'utf8'))
	expect(
		app
			.prepare('SELECT package_id, kind FROM credential_mapping_decisions')
			.all(),
	).toEqual([{ package_id: 'pkg-final', kind: 'declined' }])
})

test('backfill walks a bounded org/time range and persists mapping decisions', async () => {
	using app = new DatabaseSync(':memory:')
	using audit = new DatabaseSync(':memory:')
	applyAllMigrations(app, new URL('../../migrations/', import.meta.url))
	applyAllMigrations(audit, new URL('../../audit-migrations/', import.meta.url))
	const queries: Array<string> = []
	const env = {
		APP_DB: createD1FromSqlite(app),
		AUDIT_DB: createD1FromSqlite(audit, { queries }),
	} as Env
	app.exec(`INSERT INTO orgs (id, slug, created_at, updated_at)
		VALUES ('org', 'org', '2025-01-01', '2025-01-01')`)
	const insert = audit.prepare(`INSERT INTO org_audit_events
		(id, org_id, action, resource_type, resource_id, result, details_json, created_at)
		VALUES (?, ?, ?, ?, 'pkg', 'success', ?, ?)`)
	const day = '2025-01-01T00:00:'
	insert.run(
		'remove',
		'org',
		'credential.mapping.update',
		'package',
		'{"needKey":"mail","beforeCredentialIds":["old"],"afterCredentialIds":null}',
		day + '01Z',
	)
	insert.run(
		'change',
		'org',
		'credential.mapping.update',
		'package',
		'{"needKey":"mail","afterCredentialIds":["new"]}',
		day + '02Z',
	)
	insert.run(
		'decline',
		'org',
		'approval.bundle.deny',
		'approval_bundle',
		'{"type":"credential-picks","packageId":"pkg"}',
		day + '03Z',
	)
	insert.run(
		'other',
		'other-org',
		'credential.mapping.update',
		'package',
		'{"needKey":"other"}',
		day + '01Z',
	)
	insert.run(
		'auto-bind',
		'org',
		'credential.mapping.update',
		'package',
		JSON.stringify({
			needKey: 'system',
			reason: 'legacy_migration_grandfathered',
			padding: 'x'.repeat(17_000),
		}),
		day + '04Z',
	)
	for (let i = 0; i < 100; i++) {
		insert.run(
			'noise-' + i,
			'org',
			'credential.resolve',
			'credential',
			'{}',
			`2025-01-01T01:00:00.${String(i).padStart(3, '0')}Z`,
		)
	}
	vi.useFakeTimers({ toFake: ['Date'] })
	try {
		vi.setSystemTime(new Date('2025-01-03T00:00:00Z'))
		expect(await backfillCredentialMappingHistory(env, 'org')).toMatchObject({
			complete: false,
			scanned: 65,
			cursor: '2025-01-01T01:00:00.060Z',
		})
		expect(await backfillCredentialMappingHistory(env, 'org')).toMatchObject({
			complete: false,
			scanned: 0,
			retryAt: '2025-01-03T00:00:02.000Z',
		})
		for (const sql of queries) {
			const plan = audit.prepare('EXPLAIN QUERY PLAN ' + sql)
			const params = {
				'?1': 'org',
				'?2': '',
				'?3': '2025-01-03',
				...(sql.includes('?4') ? { '?4': 65, '?5': 2_000_000 } : {}),
			}
			expect(
				plan
					.all(params)
					.map((row) => row.detail)
					.join(),
			).toContain(
				'idx_org_audit_org_time (org_id=? AND created_at>? AND created_at<?)',
			)
		}
		vi.setSystemTime(new Date('2025-01-03T00:00:03Z'))
		expect(await backfillCredentialMappingHistory(env, 'org')).toMatchObject({
			complete: false,
			scanned: 40,
		})
		app
			.prepare(`INSERT INTO org_audit_outbox (id,org_id,payload_json,created_at)
			VALUES ('late','org',?,?)`)
			.run(
				JSON.stringify({
					action: 'credential.mapping.update',
					resourceType: 'package',
					resourceId: 'pkg',
					detailsJson: JSON.stringify({
						needKey: 'late',
						afterCredentialIds: ['last'],
					}),
				}),
				day + '05Z',
			)
		app.exec("DELETE FROM credential_mapping_decisions WHERE need_key = 'late'")
		vi.setSystemTime(new Date('2025-01-03T00:00:06Z'))
		expect(await backfillCredentialMappingHistory(env, 'org')).toMatchObject({
			complete: false,
			scanned: 0,
		})
		app.exec("DELETE FROM org_audit_outbox WHERE id = 'late'")
		vi.setSystemTime(new Date('2025-01-03T00:00:09Z'))
		expect(await backfillCredentialMappingHistory(env, 'org')).toMatchObject({
			complete: true,
		})
		expect(
			app
				.prepare(`SELECT need_key, kind, credential_refs_json FROM credential_mapping_decisions
			ORDER BY need_key, kind`)
				.all(),
		).toEqual([
			{ need_key: '', kind: 'declined', credential_refs_json: null },
			{ need_key: 'late', kind: 'changed', credential_refs_json: '["last"]' },
			{ need_key: 'mail', kind: 'changed', credential_refs_json: '["new"]' },
			{ need_key: 'mail', kind: 'removed', credential_refs_json: '["old"]' },
		])
	} finally {
		vi.useRealTimers()
	}
})
