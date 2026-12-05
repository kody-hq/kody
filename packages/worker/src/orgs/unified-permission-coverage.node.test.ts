import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import {
	buildWriteCredentialMappingStatement,
	runCredentialMappingWrite,
} from '#worker/credentials/credential-mappings.ts'
import {
	advanceEntitySourceServingCommit,
	claimEntitySourcePublishAttempt,
	deleteEntitySource,
	moveEntitySourcePublishedCommit,
} from '#worker/repo/entity-sources.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { createD1JobsStore } from '@kody-internal/shared/jobs/store.ts'
import { jobsData, type JobsDataEnv } from '#worker/jobs/jobs-data.ts'
import {
	activateVerifiedUnifiedPermissionCoverage,
	readUnifiedPermissionCoverage,
	recordVerifiedUnifiedPermissionCoverage,
} from './unified-permission-coverage.ts'

test('activation only removes the floor for verified orgs whose access epoch still matches', async () => {
	using sqlite = new DatabaseSync(':memory:')
	sqlite.exec(`
		CREATE TABLE orgs (id TEXT PRIMARY KEY, access_epoch INT NOT NULL, deleted_at TEXT, suspended_at TEXT);
		CREATE TABLE enablements (id TEXT PRIMARY KEY, org_id TEXT, state TEXT);
		CREATE TABLE grants (org_id TEXT, resource_type TEXT, backfill_source TEXT, created_by_user_id TEXT, deleted_at TEXT);
		CREATE TABLE credential_mappings (org_id TEXT, credential_ids_json TEXT);
		CREATE TABLE entity_sources (user_id TEXT, entity_kind TEXT, published_commit TEXT, serving_commit TEXT, held_commit TEXT, deleted_at TEXT);
		INSERT INTO orgs VALUES ('verified', 0, NULL, NULL), ('stale', 0, NULL, NULL), ('unverified', 0, NULL, NULL);
		INSERT INTO enablements VALUES ('daily', 'verified', 'on');
	`)
	sqlite.exec(
		readFileSync(
			new URL(
				'../../migrations/0370-unified-permission-coverage.sql',
				import.meta.url,
			),
			'utf8',
		),
	)
	sqlite.exec(
		readFileSync(
			new URL(
				'../../migrations/0372-unified-permission-credential-preflight.sql',
				import.meta.url,
			),
			'utf8',
		),
	)
	const db = createD1FromSqlite(sqlite)
	const verifiedAt = '2026-12-01T00:00:00.000Z'
	for (const orgId of ['verified', 'stale']) {
		expect(
			await recordVerifiedUnifiedPermissionCoverage({
				db,
				orgId,
				epoch: 0,
				verifiedAt,
			}),
		).toBe(true)
	}
	sqlite.exec("UPDATE orgs SET access_epoch = 1 WHERE id = 'stale'")
	expect(await activateVerifiedUnifiedPermissionCoverage({ db })).toEqual({
		activated: 0,
	})
	sqlite.exec(
		"INSERT INTO unified_permission_credential_preflight VALUES ('verified', 'daily', 0, 0, 0, 1, 0, 1, '[]')",
	)
	expect(await readUnifiedPermissionCoverage({ db })).toMatchObject({
		verified: 0,
		preflight: {
			configuredUnobserved: 1,
			unverifiedAutomations: 1,
			unresolved: 1,
		},
	})
	expect(await activateVerifiedUnifiedPermissionCoverage({ db })).toEqual({
		activated: 0,
	})
	sqlite.exec(
		'UPDATE unified_permission_credential_preflight SET inventory_verified = 1, unresolved = 0',
	)
	expect(await readUnifiedPermissionCoverage({ db })).toMatchObject({
		total: 3,
		verified: 1,
		activated: 0,
		legacy: 3,
	})
	expect(
		await activateVerifiedUnifiedPermissionCoverage({ db, orgId: 'stale' }),
	).toEqual({ activated: 0 })
	expect(await activateVerifiedUnifiedPermissionCoverage({ db })).toEqual({
		activated: 1,
	})
	expect(await activateVerifiedUnifiedPermissionCoverage({ db })).toEqual({
		activated: 0,
	})
	expect(await readUnifiedPermissionCoverage({ db })).toMatchObject({
		total: 3,
		verified: 1,
		activated: 1,
		legacy: 2,
	})
	expect(
		sqlite.prepare("SELECT access_epoch FROM orgs WHERE id = 'verified'").get()
			?.access_epoch,
	).toBe(1)
})

test.each([
	'mapping insert',
	'mapping update',
	'mapping delete',
	'publish',
	'serve',
	'delete source',
] as const)(
	'%s invalidates verified coverage through the real write path',
	async (change) => {
		using sqlite = new DatabaseSync(':memory:')
		applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
		const orgId = ownerIdFromStored('org-fixture')
		const now = '2026-12-01T00:00:00.000Z'
		sqlite
			.prepare(
				'INSERT INTO orgs (id, slug, created_at, updated_at) VALUES (?, ?, ?, ?)',
			)
			.run(orgId, 'acme', now, now)
		sqlite
			.prepare(`INSERT INTO entity_sources
			(id, user_id, entity_kind, entity_id, repo_id, published_commit, serving_commit, created_at, updated_at)
			VALUES ('source-fixture', ?, 'package', 'package-fixture', 'repo-fixture', 'commit-one', 'commit-one', ?, ?)`)
			.run(orgId, now, now)
		const db = createD1FromSqlite(sqlite)
		const writeMapping = (credentialIds: Array<string> | null) =>
			runCredentialMappingWrite(
				db,
				buildWriteCredentialMappingStatement({
					db,
					orgId,
					packageId: 'package-fixture',
					needKey: 'chat',
					target: { target: 'org' },
					credentialIds,
					updatedByUserId: 'person-fixture',
					now,
				}),
			)
		if (change === 'mapping update' || change === 'mapping delete')
			await writeMapping(['credential-one'])
		const attempt = (await claimEntitySourcePublishAttempt(db, {
			id: 'source-fixture',
			userId: orgId,
		}))!
		const publish = () =>
			moveEntitySourcePublishedCommit(db, {
				id: 'source-fixture',
				userId: orgId,
				attempt,
				expectedCommit: 'commit-one',
				publishedCommit: 'commit-two',
				manifestPath: 'kody.json',
				sourceRoot: '/',
			})
		if (change === 'serve') expect(await publish()).toBe(true)
		const row = sqlite
			.prepare('SELECT access_epoch FROM orgs WHERE id = ?')
			.get(orgId)
		expect(
			await recordVerifiedUnifiedPermissionCoverage({
				db,
				orgId,
				epoch: Number(row?.access_epoch),
				verifiedAt: now,
			}),
		).toBe(true)
		expect(await readUnifiedPermissionCoverage({ db, orgId })).toMatchObject({
			verified: 1,
		})
		if (change === 'publish') expect(await publish()).toBe(true)
		else if (change === 'serve')
			expect(
				await advanceEntitySourceServingCommit(db, {
					id: 'source-fixture',
					userId: orgId,
					commit: 'commit-two',
				}),
			).toBe(true)
		else if (change === 'delete source')
			expect(
				await deleteEntitySource(
					{ APP_DB: db },
					{ id: 'source-fixture', userId: orgId },
				),
			).toBe(true)
		else
			await writeMapping(
				change === 'mapping delete' ? null : ['credential-two'],
			)
		expect(await readUnifiedPermissionCoverage({ db, orgId })).toMatchObject({
			verified: 0,
		})
		expect(
			await activateVerifiedUnifiedPermissionCoverage({ db, orgId }),
		).toEqual({ activated: 0 })
	},
)

test.each([true, false])(
	'a schedule write in JOBS_DB fences activation, with acknowledgment: %s',
	async (acknowledged) => {
		using app = new DatabaseSync(':memory:')
		using jobs = new DatabaseSync(':memory:')
		applyAllMigrations(app, new URL('../../migrations/', import.meta.url))
		applyAllMigrations(
			jobs,
			new URL('../../../jobs-worker/migrations/', import.meta.url),
		)
		const db = createD1FromSqlite(app)
		const store = createD1JobsStore(createD1FromSqlite(jobs))
		const orgId = 'org-fixture'
		const now = '2026-12-01T00:00:00.000Z'
		app
			.prepare(
				'INSERT INTO orgs (id, slug, created_at, updated_at) VALUES (?, ?, ?, ?)',
			)
			.run(orgId, 'acme', now, now)
		jobs
			.prepare(`INSERT INTO jobs (id, user_id, name, source_id, storage_id, schedule_json,
		timezone, caller_context_json, created_at, updated_at, next_run_at)
		VALUES ('job-fixture', ?, 'Nightly', 'source-fixture', 'storage-fixture',
			'{"type":"interval","every":"1d"}', 'UTC', '{}', ?, ?, ?)`)
			.run(orgId, now, now, now)
		const row = await store.getJobById({ userId: orgId, jobId: 'job-fixture' })
		expect(row).not.toBeNull()
		expect(
			await recordVerifiedUnifiedPermissionCoverage({
				db,
				orgId,
				epoch: 0,
				verifiedAt: now,
			}),
		).toBe(true)
		expect(await readUnifiedPermissionCoverage({ db, orgId })).toMatchObject({
			verified: 1,
		})
		const binding = {
			...store,
			async updateJob(input: Parameters<typeof store.updateJob>[0]) {
				expect(
					await activateVerifiedUnifiedPermissionCoverage({ db, orgId }),
				).toEqual({ activated: 0 })
				const changed = await store.updateJob(input)
				expect(
					await activateVerifiedUnifiedPermissionCoverage({ db, orgId }),
				).toEqual({ activated: 0 })
				if (!acknowledged) throw new Error('Jobs RPC disconnected')
				return changed
			},
		}
		const writer = jobsData({
			APP_DB: db,
			JOBS: binding,
		} as unknown as JobsDataEnv)
		const write = writer.updateJob({
			userId: orgId,
			job: { ...row!.record, schedule: { type: 'interval', every: '2d' } },
			callerContextJson: '{}',
		})
		if (acknowledged) await expect(write).resolves.toBe(true)
		else await expect(write).rejects.toThrow('Jobs RPC disconnected')
		expect(
			await store.getJobById({ userId: orgId, jobId: 'job-fixture' }),
		).toMatchObject({
			record: { schedule: { type: 'interval', every: '2d' } },
		})
		expect(await readUnifiedPermissionCoverage({ db, orgId })).toMatchObject({
			verified: 0,
		})
		expect(
			await activateVerifiedUnifiedPermissionCoverage({ db, orgId }),
		).toEqual({ activated: 0 })
		expect(
			app.prepare('SELECT * FROM unified_permission_schedule_writes').all(),
		).toHaveLength(acknowledged ? 0 : 1)
		if (!acknowledged) {
			expect(
				await recordVerifiedUnifiedPermissionCoverage({
					db,
					orgId,
					epoch: 0,
					verifiedAt: now,
				}),
			).toBe(true)
			expect(
				await activateVerifiedUnifiedPermissionCoverage({ db, orgId }),
			).toEqual({ activated: 0 })
		}
	},
)
