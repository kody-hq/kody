import {
	applyD1Migrations,
	env as workerEnv,
	type D1Migration,
} from 'cloudflare:test'
import { expect, test } from 'vitest'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import { grantAtRiskCredentialUse } from '#app/handlers/org-subject-access.ts'
import { saveSecret } from '#mcp/secrets/service.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { buildCredentialStamp } from '#worker/credentials/credential-stamp.ts'
import { resolveCredential } from '#worker/credentials/resolve-credential.ts'
import { insertEnablement } from '#worker/enablements/repo.ts'
import { loadEnablementRunIdentity } from '#worker/enablements/run-gate.ts'
import {
	persistPublishedSourceManifestSnapshot,
	persistPublishedSourceSnapshot,
	writePublishedCredentialStamp,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { loadOrgBindingForSlug } from './repo.ts'
import {
	activateVerifiedUnifiedPermissionCoverage,
	readUnifiedPermissionCoverage,
	recordVerifiedUnifiedPermissionCoverage,
} from './unified-permission-coverage.ts'
import { preflightEnablementCredentials } from './unified-permission-credential-preflight.ts'
import { startOrResumeBackfill } from './unified-permission-backfill-ledger.ts'
import {
	applyNextUnifiedPermissionPage,
	pageUnifiedPermissionInventory,
	stageNextUnifiedPermissionInventory,
} from './unified-permissions-backfill.ts'

test('populated preflight gates activation until the Owner grants Use', async () => {
	const fixtures = workerEnv as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
		TEST_AUDIT_MIGRATIONS: Array<D1Migration>
	}
	const db = fixtures.APP_DB
	const audit = fixtures.AUDIT_DB!
	await Promise.all([
		applyD1Migrations(db, fixtures.TEST_MIGRATIONS),
		applyD1Migrations(audit, fixtures.TEST_AUDIT_MIGRATIONS),
	])
	const orgId = ownerIdFromStored('preflight-org')
	const userId = personIdFromStored('preflight-owner')
	const packageId = 'preflight-package'
	const sourceId = 'preflight-source'
	const commit = 'preflight-commit'
	const now = new Date().toISOString()
	const env = {
		...fixtures,
		SENTRY_ENVIRONMENT: 'test-with-audit',
		JOBS: {
			async sumJobsStorageBytesForUser() {
				return 0
			},
			async getJobById({ jobId }: { jobId: string }) {
				return {
					record: {
						schedule: {
							type: 'cron',
							expression: jobId === 'daily' ? '0 0 * * *' : '0 0 1 * *',
						},
						timezone: 'UTC',
					},
				}
			},
		},
	} as unknown as Env
	const run = (sql: string, ...params: Array<string>) =>
		db
			.prepare(sql)
			.bind(...params)
			.run()
	await run(
		'INSERT INTO users (username, email, password_hash, stable_user_id) VALUES (?, ?, ?, ?)',
		userId,
		'owner@example.invalid',
		'',
		userId,
	)
	await run(
		'INSERT INTO orgs (id, slug, created_at, updated_at) VALUES (?1, ?1, ?2, ?2)',
		orgId,
		now,
	)
	await run(
		"INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)",
		orgId,
		userId,
		now,
	)
	await run(
		"INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id, created_at) VALUES (?1, ?2, ?1, ?1, '', ?3, ?4)",
		packageId,
		orgId,
		sourceId,
		now,
	)
	await run(
		"INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id, published_commit, manifest_path, source_root, created_at, updated_at) VALUES (?1, ?2, 'package', ?3, ?1, ?4, 'package.json', '/', ?5, ?5)",
		sourceId,
		orgId,
		packageId,
		commit,
		now,
	)
	const source = await getEntitySourceById(db, sourceId)
	expect(source).not.toBeNull()
	const manifestContent = JSON.stringify({
		name: '@preflight-org/fixture',
		version: '1.0.0',
		exports: { '.': './index.ts' },
		kody: {
			description: 'Preflight fixture',
			credentials: {
				fixture: { kind: 'secret', description: 'Fixture' },
			},
		},
	})
	await persistPublishedSourceManifestSnapshot({
		env,
		userId: orgId,
		source: source!,
		snapshot: { manifestContent },
	})
	await persistPublishedSourceSnapshot({
		env,
		userId: orgId,
		source: source!,
		snapshot: {
			files: {
				'package.json': manifestContent,
				'index.ts': 'export default function run() {}',
			},
		},
	})
	await writePublishedCredentialStamp({
		env,
		sourceId,
		publishedCommit: commit,
		stamp: await buildCredentialStamp({ keys: ['fixture'] }),
	})

	const addKey = async (name: string) => {
		await saveSecret({
			env,
			userId: orgId,
			scope: 'user',
			name,
			value: 'fixture',
			audit: null,
		})
		return (await db
			.prepare('SELECT id FROM secret_entries WHERE name = ?')
			.bind(name)
			.first<{ id: string }>())!.id
	}
	const prepare = async (label: string) => {
		const id = await addKey(label)
		const enablement = await insertEnablement({
			db,
			enablement: {
				orgId,
				packageId,
				triggerKind: 'cron',
				instanceId: label,
				triggerName: label,
				enablerUserId: userId,
				origin: 'migrated',
			},
		})
		await run(
			`INSERT INTO credential_mappings (id, org_id, package_id, need_key, target, person_user_id, enablement_id, credential_ids_json, created_at, updated_at)
			VALUES (?1, ?2, ?3, 'fixture', 'enablement', ?4, ?5, ?6, ?7, ?7)`,
			label,
			orgId,
			packageId,
			userId,
			enablement.id,
			JSON.stringify([id]),
			now,
		)
		return { id, enablement }
	}
	const daily = await prepare('daily')
	const monthly = await prepare('monthly')
	await addKey('ungranted')
	const resolve = async (name: string) =>
		resolveCredential({
			env,
			orgId,
			actor: (await loadEnablementRunIdentity(db, daily.enablement))!.request,
			baseUrl: 'https://example.invalid',
			credential: {
				use: 'secret',
				name,
				storageContext: { sessionId: null, appId: null, packageId: null },
			},
		})
	await expect(resolve('daily')).resolves.toMatchObject({ found: true })
	const events = async (action: string) =>
		(
			await audit
				.prepare(
					'SELECT actor_username, resource_id, details_json FROM org_audit_events WHERE org_id = ? AND action = ? AND result = ?',
				)
				.bind(orgId, action, 'success')
				.all<{
					actor_username: string
					resource_id: string
					details_json: string
				}>()
		).results
	expect(await events('credential.resolve')).toEqual([
		expect.objectContaining({ resource_id: daily.id }),
	])
	const epoch = async () =>
		(await db
			.prepare('SELECT access_epoch FROM orgs WHERE id = ?')
			.bind(orgId)
			.first<{ access_epoch: number }>())!.access_epoch
	const verify = async () => {
		for (const { enablement } of [daily, monthly]) {
			const result = await preflightEnablementCredentials(
				env,
				enablement,
				await epoch(),
			)
			expect(result.verified).toBe(true)
			if (result.applied) {
				expect(
					await preflightEnablementCredentials(env, enablement, await epoch()),
				).toMatchObject({ verified: true, applied: 0 })
			}
		}
		expect(
			await recordVerifiedUnifiedPermissionCoverage({
				db,
				orgId,
				epoch: await epoch(),
				verifiedAt: now,
			}),
		).toBe(true)
	}
	const activate = () =>
		activateVerifiedUnifiedPermissionCoverage({ db, orgId })
	await verify()
	expect(await readUnifiedPermissionCoverage({ db, orgId })).toMatchObject({
		legacy: 1,
		activated: 0,
		preflight: { observedGranted: 1, configuredUnobserved: 1, unresolved: 1 },
	})
	expect(await activate()).toEqual({ activated: 0 })
	const migration = [
		...(await events('grant.created')),
		...(await events('grant.updated')),
	].filter((event) => event.actor_username === 'migration')
	expect(migration).toEqual([
		expect.objectContaining({
			actor_username: 'migration',
			resource_id: daily.id,
		}),
	])
	const migrationGrantCount = (permission: string) =>
		migration.filter((event) =>
			JSON.parse(event.details_json).permissions.includes(permission),
		).length
	expect(migrationGrantCount('secret:view')).toBe(0)
	expect(migrationGrantCount('secret:use')).toBe(1)

	const orgBinding = await loadOrgBindingForSlug(db, userId, orgId)
	const mcpUser = {
		userId,
		username: userId,
		email: 'owner@example.invalid',
		displayName: 'Owner',
	}
	const user: AuthenticatedAppUser = {
		sessionUserId: String(1),
		userId: 1,
		username: mcpUser.username,
		email: mcpUser.email,
		emailVerified: true,
		emailVerificationDelivery: null,
		displayName: mcpUser.displayName,
		roles: [],
		permissions: [],
		mcpUser,
		artifactOwnerIds: [orgId],
		request: deriveRequestContext({
			user: mcpUser,
			source: { kind: 'session' },
			orgBinding: orgBinding!,
		}),
	}
	expect(
		(
			await grantAtRiskCredentialUse({
				env,
				user,
				orgSlug: orgId,
				userId,
				enablementId: monthly.enablement.id,
				credentialId: monthly.id,
				request: new Request('https://example.invalid/@preflight-org/-/grants'),
			})
		).data,
	).toEqual({ ok: true })
	const grants = await events('grant.created')
	const manualGrant = grants.find((event) => event.resource_id === monthly.id)
	expect(grants).toHaveLength(2)
	expect(manualGrant?.actor_username).toBe(userId)
	expect(JSON.parse(manualGrant!.details_json).permissions).toEqual([
		'secret:use',
	])
	expect(await activate()).toEqual({ activated: 0 })
	await verify()
	expect(await activate()).toEqual({ activated: 1 })
	expect(await readUnifiedPermissionCoverage({ db, orgId })).toMatchObject({
		legacy: 0,
		activated: 1,
		preflight: { unresolved: 0 },
	})
	await expect(resolve('daily')).resolves.toMatchObject({ found: true })
	await expect(resolve('monthly')).resolves.toMatchObject({ found: true })
	await expect(resolve('ungranted')).rejects.toMatchObject({
		code: 'missing_permission',
		message: expect.stringMatching(
			/ungranted.+An org Owner can grant Use.+https:\/\/example\.invalid\/@preflight-org\/-\/grants/,
		),
	})
})

test('large-org inventory and grant application stay within per-page bounds', async () => {
	const fixtures = workerEnv as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
		TEST_AUDIT_MIGRATIONS: Array<D1Migration>
	}
	const db = fixtures.APP_DB
	await Promise.all([
		applyD1Migrations(db, fixtures.TEST_MIGRATIONS),
		applyD1Migrations(fixtures.AUDIT_DB!, fixtures.TEST_AUDIT_MIGRATIONS),
	])
	const orgId = 'synthetic-large-org'
	const now = '2025-01-01T00:00:00.000Z'
	const series =
		'WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i < ?)'
	await db.batch([
		db
			.prepare(
				'INSERT INTO orgs (id, slug, created_at, updated_at) VALUES (?1, ?1, ?2, ?2)',
			)
			.bind(orgId, now),
		db
			.prepare(`${series}
			INSERT INTO users (username, email, password_hash, stable_user_id)
			SELECT 'member-' || i, 'member-' || i || '@example.invalid', '', 'member-' || i FROM ids`)
			.bind(1000),
		db
			.prepare(`${series}
			INSERT INTO org_memberships (org_id, user_id, role, created_at)
			SELECT ?, 'member-' || i, CASE WHEN i = 1 THEN 'owner' WHEN i <= 15 THEN 'admin' ELSE 'member' END, ? FROM ids`)
			.bind(1000, orgId, now),
		db
			.prepare(`INSERT INTO unified_permission_cutover_members (org_id, user_id, role)
			SELECT org_id, user_id, role FROM org_memberships WHERE org_id = ? AND role IN ('owner', 'admin')`)
			.bind(orgId),
		db
			.prepare(`${series}
			INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id, created_at)
			SELECT 'package-' || i, ?, 'package-' || i, 'package-' || i, '', 'source-' || i, ? FROM ids`)
			.bind(1000, orgId, now),
		db
			.prepare(`${series}
			INSERT INTO mcp_server_settings (id, user_id, name, url, created_at)
			SELECT 'connection-' || i, ?, 'connection-' || i, 'https://example.invalid', ? FROM ids`)
			.bind(1000, orgId, now),
		db
			.prepare(`${series}
			INSERT INTO mcp_memories (id, user_id, subject, summary, created_at)
			SELECT 'memory-' || i, ?, 'subject', 'summary', ? FROM ids`)
			.bind(1000, orgId, now),
		db
			.prepare(`${series}
			INSERT INTO execution_contexts (id, org_id, operator_user_id, name, public_key_jwk, thumbprint, created_at)
			SELECT 'context-' || i, ?, 'member-1000', 'context-' || i, '{}', 'thumbprint-' || i, ? FROM ids`)
			.bind(1000, orgId, now),
		db
			.prepare(`${series}
			INSERT INTO enablements (id, org_id, package_id, trigger_kind, trigger_name, instance_id, enabler_user_id, origin, enabled_at, updated_at)
			SELECT 'enablement-' || i, ?2, 'package-' || ((i - 1) % 1000 + 1), 'cron', 'trigger-' || i, 'job-' || i, 'member-1', 'migrated', ?3, ?3 FROM ids`)
			.bind(1250, orgId, now),
	])

	const files = Array.from({ length: 1000 }, (_, i) => ({
		id: `file-${i + 1}`,
		creator: 'member-1',
		createdAt: now,
	}))
	const jobs = Array.from({ length: 1250 }, (_, i) => ({
		id: `job-${i + 1}`,
		creator: 'member-1',
		createdAt: now,
	}))
	let triggerQueries = 0
	const snapshotBatches: Array<number> = []
	let nextBatchStagesSnapshots = false
	const testEnv = {
		AUDIT_DB: fixtures.AUDIT_DB,
		APP_DB: {
			prepare(sql: string) {
				if (sql.includes('FROM credential_mappings')) triggerQueries += 1
				if (sql.includes('INSERT INTO unified_permission_backfill_inventory')) {
					nextBatchStagesSnapshots = true
				}
				return db.prepare(sql)
			},
			batch(statements: Array<D1PreparedStatement>) {
				if (nextBatchStagesSnapshots) {
					snapshotBatches.push(statements.length)
					nextBatchStagesSnapshots = false
				}
				return db.batch(statements)
			},
		},
		FILE_STORE: {
			idFromName: (name: string) => name,
			get: () => ({
				async permissionBackfillInventoryPage(
					_orgId: string,
					after: string | null,
					limit: number,
				) {
					const remaining = files
						.toSorted((a, b) => (a.id < b.id ? -1 : 1))
						.filter((f) => f.id > (after ?? ''))
					const resources = remaining.slice(0, limit)
					return {
						resources,
						nextCursor: remaining.length > limit ? resources.at(-1)!.id : null,
					}
				},
			}),
		},
		JOBS: {
			async listJobPermissionInventory({
				afterId,
				limit,
			}: {
				afterId: string | null
				limit: number
			}) {
				return jobs
					.toSorted((a, b) => (a.id < b.id ? -1 : 1))
					.filter((j) => j.id > (afterId ?? ''))
					.slice(0, limit)
			},
		},
	} as unknown as Env
	const inventoryFirst = await pageUnifiedPermissionInventory(testEnv, orgId)
	expect(inventoryFirst.resources).toHaveLength(25)
	expect(inventoryFirst.next).toEqual({
		source: 0,
		after: inventoryFirst.resources.at(-1)!.id,
	})
	const inventoryNext = await pageUnifiedPermissionInventory(
		testEnv,
		orgId,
		inventoryFirst.next!,
	)
	expect(inventoryNext.resources).toHaveLength(25)
	expect(inventoryNext.resources[0]!.id > inventoryFirst.next!.after!).toBe(
		true,
	)
	const progress = await startOrResumeBackfill({
		db,
		orgId,
		workflowId: 'inventory-fixture',
	})
	expect(progress).not.toBeNull()
	const staged = await stageNextUnifiedPermissionInventory(testEnv, progress!)
	expect(staged).toMatchObject({
		phase: 'inventory',
		sequence: 1,
		cursor_json: JSON.stringify(inventoryFirst.next),
	})
	let current = staged!
	while (current.phase === 'inventory')
		current = (await stageNextUnifiedPermissionInventory(testEnv, current))!
	expect(snapshotBatches.length).toBeGreaterThan(200)
	expect(Math.max(...snapshotBatches)).toBe(26)
	expect(triggerQueries).toBe(0)
	for (let i = 0; i < 1000; i++) {
		current = (await applyNextUnifiedPermissionPage(testEnv, current))!
		expect(current).toMatchObject({ planned: 0, applied: 0, phase: 'apply' })
		expect(JSON.parse(current.cursor_json!)).toMatchObject({
			type: 'credential',
			afterMember: null,
		})
	}
	const firstApply = (await applyNextUnifiedPermissionPage(testEnv, current))!
	expect(firstApply).toMatchObject({ planned: 8, applied: 8, phase: 'apply' })
	expect(JSON.parse(firstApply.cursor_json!)).toMatchObject({
		type: 'execution_context',
	})
	const secondApply = (await applyNextUnifiedPermissionPage(
		testEnv,
		firstApply,
	))!
	expect(secondApply).toMatchObject({
		planned: 15,
		applied: 15,
		phase: 'apply',
	})
})
