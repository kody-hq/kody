import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import {
	planServingLegacyMigrationApprovals,
	servingLegacyMigrationPublishFields,
} from '#worker/credentials/legacy-migration-approvals.ts'
import { writePublishedSourceSnapshot } from '#worker/package-runtime/published-runtime-artifacts.ts'
import {
	advanceEntitySourceServingCommit,
	readEntitySourceById,
} from '#worker/repo/entity-sources.ts'
import { createTestOrgAuditWriter } from '#worker/test-support/create-audit-db.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { adminLegacyCredentialMigrationPreviewCapability as preview } from './admin-legacy-credential-migration-preview.ts'

test.each([
	{
		age: '2020-01-01T00:00:00Z',
		result: 'eligible',
		served: 'bound',
		reason: null,
	},
	{
		age: '2999-01-01T00:00:00Z',
		result: 'approval_required',
		served: 'approval_required',
		reason: 'credential_newer_than_baseline',
	},
] as const)(
	'operator preview and serving audit distinguish OAuth proof outcomes ($result)',
	async ({ age, result, served, reason }) => {
		const { appDb: db, db: audit } = createTestOrgAuditWriter()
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
			db
				.prepare(`INSERT INTO user_integrations
			(id,user_id,name,app_slug,provider,required_hosts_json,access_token_encrypted,usage_mode,connected_at,created_at,updated_at)
			VALUES ('private-credential-id',?,'mail','mail-app','mail','["mail.example"]','test','any',?,?,'2999-01-01T00:00:00Z')`)
				.bind(orgId, now, age),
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
		(SELECT count(*) FROM org_audit_outbox) AS audits`)
				.first()
		const before = await counts()
		const report = await preview.handler(
			{ packageId, candidate: { kind: 'source', files } },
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
		expect(report).toEqual({
			baseline_commit: 'before',
			outcomes: [{ needKey: 'mail', outcome: result, reason }],
		})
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
