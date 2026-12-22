import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import {
	planServingLegacyMigrationApprovals,
	servingLegacyMigrationPublishFields,
} from '#worker/credentials/legacy-migration-approvals.ts'
import {
	deliverOrgAuditOutboxPayload,
	orgAuditOutboxInsertStatement,
	planOrgAuditOutbox,
} from '#worker/orgs/org-audit-outbox.ts'
import { writePublishedSourceSnapshot } from '#worker/package-runtime/published-runtime-artifacts.ts'
import {
	advanceEntitySourceServingCommit,
	readEntitySourceById,
} from '#worker/repo/entity-sources.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createTestOrgAuditWriter } from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { adminLegacyCredentialMigrationPreviewCapability as preview } from './admin-legacy-credential-migration-preview.ts'

test.each([
	{
		age: '2020-01-01T00:00:00Z',
		result: 'eligible',
		served: 'bound',
		reason: null,
		platform: false,
	},
	{
		age: '2999-01-01T00:00:00Z',
		result: 'approval_required',
		served: 'approval_required',
		reason: 'credential_newer_than_baseline',
		platform: false,
	},
	{
		age: '2020-01-01T00:00:00Z',
		result: 'eligible',
		served: 'bound',
		reason: null,
		platform: true,
	},
] as const)(
	'operator preview and serving audit distinguish OAuth proof outcomes ($result, platform=$platform)',
	async ({ age, result, served, reason, platform }) => {
		using auditSqlite = new DatabaseSync(':memory:')
		applyAllMigrations(
			auditSqlite,
			new URL('../../../../audit-migrations/', import.meta.url),
		)
		const queries: Array<string> = []
		const audit = createD1FromSqlite(auditSqlite, { queries })
		const { appDb: db } = createTestOrgAuditWriter({ db: audit })
		const env = {
			APP_DB: db,
			AUDIT_DB: audit,
			BUNDLE_ARTIFACTS_KV: createMemoryKvNamespace().kv,
		} as Env
		const actorId = personIdFromStored('actor-1')
		const orgId = ownerIdFromStored('org-1')
		const sourceId = 'source-1'
		const packageId = 'package-1'
		const now = '2020-01-01T00:00:00Z'
		await db.batch([
			db
				.prepare(`INSERT INTO users (username,email,password_hash,stable_user_id)
			VALUES ('admin','admin@example.test','test',?)`)
				.bind(actorId),
			db
				.prepare(`INSERT INTO entity_sources
			(id,user_id,entity_kind,entity_id,repo_id,published_commit,serving_commit,manifest_path,source_root,created_at,updated_at)
			VALUES (?,?,'package',?,'repo-1','before','before','package.json','/',?,?)`)
				.bind(sourceId, orgId, packageId, now, now),
			db
				.prepare(`INSERT INTO saved_packages (id,user_id,name,kody_id,description,source_id,created_at,updated_at)
			VALUES (?,?,'@org/package','package','Package',?,?,?)`)
				.bind(packageId, orgId, sourceId, now, now),
			db
				.prepare(`INSERT INTO user_oauth_apps (user_id,slug,provider,client_id,token_url,api_base_url,flow)
			VALUES (?,'mail-app','mail','test','https://mail.example/token','https://mail.example','pkce')`)
				.bind(orgId),
			db.prepare(`INSERT INTO platform_oauth_apps
			(slug,provider,client_id,token_url,authorize_url,flow,required_hosts_json)
			VALUES ('mail-platform','mail','test','https://mail.example/token','https://mail.example/authorize','confidential','["mail.example"]')`),
			db
				.prepare(`INSERT INTO user_integrations
			(id,user_id,name,app_slug,platform_app_slug,provider,required_hosts_json,access_token_encrypted,usage_mode,connected_at,created_at,updated_at)
			VALUES ('private-credential-id',?,'mail',?,?,'mail',?,'test','any',?,?,'2999-01-01T00:00:00Z')`)
				.bind(
					orgId,
					platform ? null : 'mail-app',
					platform ? 'mail-platform' : null,
					platform ? '[]' : '["mail.example"]',
					now,
					age,
				),
		])
		const source = (await readEntitySourceById(db, sourceId))!
		const manifest = JSON.stringify({
			name: '@org/package',
			kody: {
				description: 'Package',
				credentials: {
					mail: { kind: 'oauth', description: 'Mail' },
				},
			},
		})
		await writePublishedSourceSnapshot({
			env,
			source,
			files: {
				'package.json': manifest,
				'index.ts':
					'import { createAuthenticatedFetch } from "kody:runtime"; export const run = async () => (await createAuthenticatedFetch("mail"))("https://mail.example")',
			},
		})
		const files = {
			'package.json': manifest,
			'index.ts':
				'import { credential } from "kody:runtime"; export const run = async () => (await credential("mail")).fetch("https://mail.example")',
		}
		expect(preview.requiredRole).toBe('admin')
		expect(preview.readOnly).toBe(true)
		const counts = () =>
			db
				.prepare(`SELECT
		(SELECT count(*) FROM credential_mappings) AS mappings,
		(SELECT count(*) FROM legacy_credential_migration_approvals) AS approvals,
		(SELECT count(*) FROM org_audit_outbox) AS audits,
		(SELECT required_hosts_json FROM user_integrations WHERE name = 'mail') AS hosts`)
				.first()
		const before = await counts()
		const runPreview = (candidateFiles: typeof files) =>
			preview.handler(
				{ packageId, candidate: { kind: 'source', files: candidateFiles } },
				{
					env,
					callerContext: createMcpCallerContext({
						source: { kind: 'mcp-oauth' },
						baseUrl: 'https://example.test',
						user: {
							userId: actorId,
							username: 'admin',
							email: 'admin@example.test',
							displayName: 'Admin',
							roles: ['admin'],
						},
					}),
				},
			)
		const report = await runPreview(files)
		expect(report).toEqual({
			baseline_commit: 'before',
			outcomes: [{ needKey: 'mail', outcome: result, reason }],
		})
		if (result === 'eligible' && !platform) {
			const policyQuery = queries.find((sql) =>
				sql.includes('julianday(created_at)'),
			)!
			const mappingQuery = queries.find((sql) =>
				sql.includes("action = 'credential.mapping.update'"),
			)!
			expect(
				auditSqlite
					.prepare('EXPLAIN QUERY PLAN ' + policyQuery)
					.all({ '?1': orgId, '?2': 'private-credential-id', '?3': now })
					.map(({ detail }) => detail)
					.join(),
			).toContain('USING INDEX idx_org_audit_credential_policy_history')
			expect(
				auditSqlite
					.prepare('EXPLAIN QUERY PLAN ' + mappingQuery)
					.all(orgId, packageId)
					.map(({ detail }) => detail)
					.join(),
			).toContain('USING INDEX idx_org_audit_credential_mapping_history')
			const prepare = audit.prepare.bind(audit)
			using auditPrepare = vi.spyOn(audit, 'prepare')
			auditPrepare.mockImplementation((sql) => {
				if (sql.includes("action = 'credential.mapping.update'")) {
					throw new Error('Audit database unavailable')
				}
				return prepare(sql)
			})
			await expect(runPreview(files)).resolves.toEqual({
				baseline_commit: 'before',
				outcomes: [
					{
						needKey: 'mail',
						outcome: 'approval_required',
						reason: 'audit_unavailable',
					},
				],
			})
		}
		await expect(
			runPreview({ ...files, 'package.json': '{"name":' }),
		).rejects.toThrow('Candidate package manifest is invalid.')
		expect(await counts()).toEqual(before)
		await writePublishedSourceSnapshot({
			env,
			source: { ...source, published_commit: 'after' },
			files,
		})
		await db
			.prepare(
				"UPDATE entity_sources SET published_commit = 'after' WHERE id = ?",
			)
			.bind(sourceId)
			.run()
		const statements = await planServingLegacyMigrationApprovals({
			env,
			source: { ...source, published_commit: 'after' },
			commit: 'after',
		})
		await expect(
			advanceEntitySourceServingCommit(
				db,
				{
					id: sourceId,
					userId: orgId,
					commit: 'after',
					expectedServingCommit: 'before',
				},
				[],
				statements,
			),
		).resolves.toBe(true)
		await expect(
			servingLegacyMigrationPublishFields({
				env,
				orgId,
				packageId,
				commit: 'after',
			}),
		).resolves.toEqual({
			legacy_credential_migration: [
				{ needKey: 'mail', outcome: served, reason },
			],
		})
	},
)

test('publish diagnostics use the newest audit event for each need across both stores', async () => {
	const writer = createTestOrgAuditWriter()
	const env = { APP_DB: writer.appDb, AUDIT_DB: writer.db } as Env
	const orgId = ownerIdFromStored('org-1')
	const packageId = 'package-1'
	const commit = 'after'
	for (const [needKey, delivery, day] of [
		['delivered-newest', 'pending', '01'],
		['delivered-newest', 'delivered', '02'],
		['pending-newest', 'delivered', '01'],
		['pending-newest', 'pending', '02'],
	] as const) {
		const newest = day === '02'
		const plan = planOrgAuditOutbox(writer, {
			orgId,
			action: 'package.serving.legacy_credential_migration',
			resourceType: 'package',
			resourceId: packageId,
			details: {
				servingCommit: commit,
				needKey,
				outcome: newest ? 'bound' : 'approval_required',
				reason: newest ? null : 'write_guard_refused',
			},
		})
		plan.payload.createdAt = `2020-01-${day}T00:00:00.000Z`
		if (delivery === 'pending') {
			await orgAuditOutboxInsertStatement(writer.appDb, plan).run()
		} else {
			await deliverOrgAuditOutboxPayload(writer.db, plan.payload)
		}
	}
	const fields = await servingLegacyMigrationPublishFields({
		env,
		orgId,
		packageId,
		commit,
	})
	expect(fields.legacy_credential_migration).toHaveLength(2)
	expect(fields.legacy_credential_migration).toEqual(
		expect.arrayContaining([
			{ needKey: 'delivered-newest', outcome: 'bound', reason: null },
			{ needKey: 'pending-newest', outcome: 'bound', reason: null },
		]),
	)
})
