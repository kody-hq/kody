import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import type { PublishedSourceSnapshot } from '#worker/package-runtime/published-runtime-artifacts.ts'
import { readEntitySourceById } from '#worker/repo/entity-sources.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { backfillCredentialMappingHistory } from './credential-mapping-history-backfill.ts'
import { readLegacyMigrationEvidence } from './legacy-migration-sites.ts'
import { proveLegacyMigrationBindings } from './prove-legacy-migration-bindings.ts'

test('OAuth migration refuses post-snapshot policy audit events but not description edits', async () => {
	using sqlite = new DatabaseSync(':memory:')
	using audit = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	applyAllMigrations(audit, new URL('../../audit-migrations/', import.meta.url))
	const env = {
		APP_DB: createD1FromSqlite(sqlite),
		AUDIT_DB: createD1FromSqlite(audit),
	} as Env
	sqlite.exec(`
		INSERT INTO orgs (id, slug, created_at, updated_at)
		VALUES ('org', 'org', '2025-01-01', '2025-01-01');
		INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id, published_commit, serving_commit, manifest_path, source_root, created_at, updated_at)
		VALUES ('source', 'org', 'package', 'pkg', 'repo', 'commit-b', 'commit-a', 'package.json', '/', '2025-01-01', '2025-01-01');
		INSERT INTO user_oauth_apps (user_id, slug, provider, client_id, token_url, api_base_url, flow)
		VALUES ('org', 'mail-app', 'mail', 'test-client', 'https://mail.example/token', 'https://mail.example', 'pkce');
		INSERT INTO user_integrations (id, user_id, name, app_slug, provider, required_hosts_json, access_token_encrypted, usage_mode, connected_at, created_at, updated_at)
		VALUES ('oauth', 'org', 'mail', 'mail-app', 'mail', '["mail.example"]', 'ct', 'any', '2025-01-01', '2025-01-01', '2025-04-01');
	`)
	const source = await readEntitySourceById(env.APP_DB, 'source')
	if (!source) throw new Error('Missing fixture source')
	const manifest = JSON.stringify({
		name: '@org/pkg',
		kody: {
			description: 'Mail',
			credentials: { mail: { kind: 'oauth', description: 'Mail' } },
		},
	})
	const baseline: PublishedSourceSnapshot = {
		version: 1,
		sourceId: 'source',
		repoId: 'repo',
		entityKind: 'package',
		entityId: 'pkg',
		publishedCommit: 'commit-a',
		manifestPath: 'package.json',
		sourceRoot: '/',
		createdAt: '2025-03-01T00:00:00.000Z',
		files: {
			'package.json': manifest,
			'index.ts':
				'import { createAuthenticatedFetch } from "kody:runtime"; export const run = async (url: string) => (await createAuthenticatedFetch("mail"))(url)',
		},
	}
	const next = {
		...baseline,
		publishedCommit: 'commit-b',
		files: {
			'package.json': manifest,
			'index.ts':
				'import { credential } from "kody:runtime"; export const run = async (url: string) => (await credential("mail")).fetch(url)',
		},
	}
	const evidence = await readLegacyMigrationEvidence({
		env,
		source,
		baseline,
		nextCommit: next.publishedCommit,
		files: next.files,
	})
	if (evidence.status !== 'compared') throw new Error(evidence.status)
	expect(evidence.needKeys).toEqual(['mail'])
	expect(evidence.complete).toBe(true)
	const prove = () =>
		proveLegacyMigrationBindings({ env, source, baseline, next, evidence })
	const backfill = async () => {
		for (let page = 0; page < 20; page++) {
			sqlite.exec(
				"UPDATE credential_mapping_history_coverage SET next_batch_at = ''",
			)
			if ((await backfillCredentialMappingHistory(env, 'org')).complete) return
		}
		throw new Error('Backfill did not complete')
	}
	const delivered = audit.prepare(`INSERT INTO org_audit_events
		(id, org_id, action, resource_type, resource_id, result, details_json, created_at)
		VALUES (?, 'org', ?, 'credential', 'oauth', 'success', ?, ?)`)
	delivered.run(
		'description',
		'credential.details_updated',
		'{"fields":["description"]}',
		'2025-04-01T00:00:00Z',
	)
	delivered.run(
		'early-rename',
		'credential.renamed',
		'{}',
		'2025-02-01T00:00:00Z',
	)
	delivered.run(
		'exact-baseline',
		'credential.hosts_updated',
		'{}',
		'2025-03-01 00:00:00',
	)
	await backfill()
	await expect(prove()).resolves.toMatchObject([{ credentialId: 'oauth' }])

	delivered.run('rename', 'credential.renamed', '{}', '2025-04-01T00:00:00Z')
	sqlite.exec('DELETE FROM credential_mapping_history_coverage')
	await expect(prove()).resolves.toEqual([])
	await backfill()
	await expect(prove()).resolves.toEqual([])
	sqlite.exec('DELETE FROM credential_policy_history')
	sqlite
		.prepare(`INSERT INTO org_audit_outbox (id, org_id, payload_json, created_at)
		VALUES ('pending-host-edit', 'org', ?, '2025-04-01')`)
		.run(
			JSON.stringify({
				resourceType: 'credential',
				resourceId: 'oauth',
				action: 'credential.hosts_updated',
				result: 'success',
			}),
		)
	await expect(prove()).resolves.toEqual([])

	sqlite.exec("DELETE FROM org_audit_outbox WHERE id = 'pending-host-edit'")
	await expect(prove()).resolves.toEqual([])
	sqlite.exec('DELETE FROM credential_policy_history')
	audit.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 513)
		INSERT INTO org_audit_events (id, org_id, action, result, created_at)
		SELECT 'unrelated-' || i, 'org', 'credential.resolve', 'success', '2025-04-02' FROM n`)
	await expect(prove()).resolves.toMatchObject([{ credentialId: 'oauth' }])
	audit.exec('DROP TABLE org_audit_events')
	await expect(prove()).resolves.toMatchObject([{ credentialId: 'oauth' }])
})
