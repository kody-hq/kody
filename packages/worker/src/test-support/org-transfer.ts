import { expect } from 'vitest'
import { buildPackageJobId } from '@kody-internal/shared/jobs/package-job-id.ts'
import type { JobRow } from '@kody-internal/shared/jobs/repo.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import {
	encryptSecretValue,
	encryptUserOauthAccessToken,
	encryptUserOauthClientSecret,
	encryptUserOauthRefreshToken,
	encryptWebhookHmacSecret,
	encryptWebhookUrlSecret,
	userIntegrationCredentialContext,
	userOauthAppCredentialContext,
	userSecretContext,
	userWebhookHmacSecretContext,
	userWebhookUrlSecretContext,
} from '#worker/secrets/crypto.ts'
import {
	orgAuditOutboxInsertStatement,
	planOrgAuditOutbox,
} from '#worker/orgs/org-audit-outbox.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import type { OrgTransferEffects } from '#worker/org-transfer/apply.ts'
import { resealOrgTransferSecrets } from '#worker/org-transfer/reencrypt.ts'
import { loadOrgTransferSnapshot } from '#worker/org-transfer/snapshot.ts'

export const env = {
	SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
}
export const src = 'org-src' as OwnerId
export const dst = 'org-dst' as OwnerId
export const pkgA = '11111111-1111-4111-8111-111111111111'
export const pkgB = '22222222-2222-4222-8222-222222222222'
export const pkgC = '33333333-3333-4333-8333-333333333333'
export const goneOrphanPkg = '44444444-4444-4444-8444-444444444444'
export const now = '2026-10-11T00:00:00.000Z'

export const plaintexts = {
	userSecret: 'user-secret-plaintext-value',
	packageSecret: 'package-secret-plaintext-value',
	clientSecret: 'oauth-client-secret-plaintext',
	accessToken: 'integration-access-token-plaintext',
	refreshToken: 'integration-refresh-token-plaintext',
	webhookUrl: 'webhook-url-secret-plaintext',
	webhookHmac: 'webhook-hmac-secret-plaintext',
	webhookVerification: 'webhook-verification-snapshot-plaintext',
	webhookPreviousHmac: 'webhook-previous-hmac-plaintext',
}

export const connectionId = 'connection-id'
export const privateConnectionName = 'private-connection'

export async function insertPlatformConnection(sqlite: DatabaseSync) {
	sqlite.exec(`INSERT INTO platform_oauth_apps (slug, provider, client_id, token_url, authorize_url, flow)
	 VALUES ('example', 'example', 'client', 'https://example.com/token', 'https://example.com/authorize', 'pkce')`)
	const context = userIntegrationCredentialContext(src, privateConnectionName)
	sqlite
		.prepare(`INSERT INTO user_integrations (
		id, user_id, name, platform_app_slug, provider, account_label, scopes_json,
		granted_scopes_json, connected_at, access_token_encrypted, refresh_token_encrypted
	) VALUES (?, ?, ?, 'example', 'example', 'example account', '["read", "write"]', '["read"]', ?, ?, ?)`)
		.run(
			connectionId,
			src,
			privateConnectionName,
			now,
			await encryptUserOauthAccessToken(env, plaintexts.accessToken, context),
			await encryptUserOauthRefreshToken(env, plaintexts.refreshToken, context),
		)
}

export async function seed() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const run = (sql: string, ...params: Array<string | number | null>) =>
		sqlite.prepare(sql).run(...params)
	for (const [id, slug] of [
		[src, 'bradhave'],
		[dst, 'haveman'],
	]) {
		run(
			`INSERT INTO orgs (id, slug, created_at, updated_at) VALUES (?, ?, ?, ?)`,
			id!,
			slug!,
			now,
			now,
		)
	}
	run(
		`INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES (?, 'person-brad', 'owner', ?)`,
		dst,
		now,
	)
	for (const [id, kodyId] of [
		[pkgA, 'alpha'],
		[pkgB, 'beta'],
		[pkgC, 'gamma'],
	] as const) {
		run(
			`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id)
			 VALUES (?, ?, ?, ?, 'desc', ?)`,
			id,
			src,
			`@bradhave/${kodyId}`,
			kodyId,
			`src-${kodyId}`,
		)
		run(
			`INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id, published_commit, created_at, updated_at)
			 VALUES (?, ?, 'package', ?, ?, 'commit-1', ?, ?)`,
			`src-${kodyId}`,
			src,
			id,
			`repo-${kodyId}`,
			now,
			now,
		)
	}
	// Orphan source of a package that no longer exists.
	run(
		`INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id, created_at, updated_at)
		 VALUES ('src-orphan', ?, 'package', 'missing-package', 'repo-orphan', ?, ?)`,
		src,
		now,
		now,
	)

	run(
		`INSERT INTO secret_buckets (id, user_id, scope, binding_key) VALUES ('bucket-user', ?, 'user', '')`,
		src,
	)
	run(
		`INSERT INTO secret_buckets (id, user_id, scope, binding_key) VALUES ('bucket-pkg-a', ?, 'package', ?)`,
		src,
		pkgA,
	)
	run(
		`INSERT INTO secret_entries (bucket_id, name, encrypted_value) VALUES ('bucket-user', 'API_KEY', ?)`,
		await encryptSecretValue(
			env,
			plaintexts.userSecret,
			userSecretContext(src),
		),
	)
	run(
		`INSERT INTO secret_entries (bucket_id, name, encrypted_value) VALUES ('bucket-pkg-a', 'PKG_TOKEN', ?)`,
		await encryptSecretValue(
			env,
			plaintexts.packageSecret,
			userSecretContext(src),
		),
	)

	run(
		`INSERT INTO user_oauth_apps (user_id, slug, provider, client_id, token_url, flow, client_secret_encrypted, logo_key)
		 VALUES (?, 'myapp', 'github', 'client-1', 'https://example.com/token', 'confidential', ?, ?)`,
		src,
		await encryptUserOauthClientSecret(
			env,
			plaintexts.clientSecret,
			userOauthAppCredentialContext(src, 'myapp'),
		),
		`user-oauth-app-logos/${src}/myapp.png`,
	)
	run(
		`INSERT INTO user_integrations (user_id, name, app_slug, access_token_encrypted, refresh_token_encrypted)
		 VALUES (?, 'github', 'myapp', ?, ?)`,
		src,
		await encryptUserOauthAccessToken(
			env,
			plaintexts.accessToken,
			userIntegrationCredentialContext(src, 'github'),
		),
		await encryptUserOauthRefreshToken(
			env,
			plaintexts.refreshToken,
			userIntegrationCredentialContext(src, 'github'),
		),
	)

	run(
		`INSERT INTO webhook_endpoints (
			id, user_id, package_id, webhook_name, url_secret_hash, created_at, rotated_at,
			url_secret_encrypted, hmac_secret_encrypted,
			hmac_verification_secret_encrypted, previous_hmac_secret_encrypted
		) VALUES ('hook-1', ?, ?, 'ping', 'hash-1', ?, ?, ?, ?, ?, ?)`,
		src,
		pkgA,
		now,
		now,
		await encryptWebhookUrlSecret(
			env,
			plaintexts.webhookUrl,
			userWebhookUrlSecretContext(src, 'hook-1'),
		),
		await encryptWebhookHmacSecret(
			env,
			plaintexts.webhookHmac,
			userWebhookHmacSecretContext(src, 'hook-1'),
		),
		await encryptWebhookHmacSecret(
			env,
			plaintexts.webhookVerification,
			userWebhookHmacSecretContext(src, 'hook-1'),
		),
		await encryptWebhookHmacSecret(
			env,
			plaintexts.webhookPreviousHmac,
			userWebhookHmacSecretContext(src, 'hook-1'),
		),
	)
	// Webhook of a deleted package.
	run(
		`INSERT INTO webhook_endpoints (id, user_id, package_id, webhook_name, url_secret_hash, created_at, rotated_at)
		 VALUES ('hook-orphan', ?, ?, 'ping', 'hash-2', ?, ?)`,
		src,
		goneOrphanPkg,
		now,
		now,
	)

	run(
		`INSERT INTO mcp_memories (id, user_id, subject, summary) VALUES ('memory-1', ?, 'Brad', 'Prefers tea')`,
		src,
	)
	run(
		`INSERT INTO mcp_server_settings (id, user_id, name, url) VALUES ('server-1', ?, 'linear', 'https://mcp.example.com')`,
		src,
	)
	run(
		`INSERT INTO user_storage_buckets (user_id, storage_id, kind, created_at, last_seen_at)
		 VALUES (?, ?, 'package', ?, ?)`,
		src,
		`package:${pkgA}`,
		now,
		now,
	)
	run(
		`INSERT INTO user_storage_buckets (user_id, storage_id, kind, created_at, last_seen_at)
		 VALUES (?, ?, 'package', ?, ?)`,
		src,
		`package:${goneOrphanPkg}`,
		now,
		now,
	)
	return { sqlite, db }
}

export type Calls = Array<string>

export function packageJob(packageId: string, name: string, sourceId: string) {
	const id = buildPackageJobId(packageId, name)
	return {
		id,
		user_id: src,
		callerContextJson: '{"original":true}',
		record: {
			id,
			name,
			sourceId,
			storageId: `job:${id}`,
			schedule: { type: 'cron', expression: '0 3 * * *' },
			timezone: 'UTC',
		},
	} as unknown as JobRow
}

export function insertEnablement(
	sqlite: DatabaseSync,
	input: { id: string; enabler: string; state?: string },
) {
	sqlite
		.prepare(
			`INSERT INTO enablements (
				id, org_id, package_id, trigger_kind, trigger_name, instance_id,
				enabler_user_id, state, origin, enabled_at, updated_at
			) VALUES (?, ?, ?, 'webhook', 'ping', 'hook-1', ?, ?, 'enabled', ?, ?)`,
		)
		.run(input.id, src, pkgA, input.enabler, input.state ?? 'on', now, now)
}

export function createEffects(input: {
	db: D1Database
	calls: Calls
	backups: Array<string>
	overrides?: Partial<OrgTransferEffects>
}): OrgTransferEffects {
	const { db, calls } = input
	const writer = {
		appDb: db,
		db,
		actorUserId: 'person-admin',
		actorUsername: 'admin',
		credentialKind: null,
		credentialId: null,
	}
	return {
		withWriteLease: async (ownerId, write) => {
			calls.push(`lease:${ownerId}`)
			return await write()
		},
		loadSnapshot: ({ from, to }) =>
			loadOrgTransferSnapshot({
				env: { APP_DB: db } as Env,
				from,
				to,
			}),
		reseal: (plan) => resealOrgTransferSecrets({ env, plan }),
		writeBackup: async ({ key, backup }) => {
			calls.push(`backup:${key}`)
			input.backups.push(JSON.stringify(backup))
		},
		copyLogo: async (copy) => {
			calls.push(`copyLogo:${copy.toKey}`)
		},
		deleteLogo: async (key) => {
			calls.push(`deleteLogo:${key}`)
		},
		isStorageEmpty: async () => true,
		copyStorage: async ({ storageId }) => {
			calls.push(`copyStorage:${storageId}`)
			return { storageId, kvEntries: 2, sqlRows: { notes: 3 } }
		},
		clearStorage: async ({ userId, storageId }) => {
			calls.push(`clearStorage:${userId}:${storageId}`)
		},
		exportMcpServer: async ({ serverId }) => {
			calls.push(`exportMcp:${serverId}`)
			return {
				row: {
					id: serverId,
					name: 'linear',
					server_url: 'https://mcp.example.com',
					client_id: null,
					auth_url: null,
					callback_url: 'https://heykody.dev/callback',
					server_options: null,
				},
				entries: [],
			}
		},
		importMcpServer: async ({ userId, transfer }) => {
			calls.push(`importMcp:${userId}:${transfer.row.id}`)
			return { ok: true }
		},
		discardMcpServerImport: async ({ userId, serverId }) => {
			calls.push(`discardMcp:${userId}:${serverId}`)
		},
		planPinnedMemberWipes: async () => ({
			statements: [],
			afterCommit: async () => [],
		}),
		jobCallerContextJson: async ({ userId, packageId }) =>
			JSON.stringify({ userId, packageId }),
		transferJobs: async ({ fromUserId, toUserId, jobs }) => {
			calls.push(`transferJobs:${fromUserId}->${toUserId}:${jobs.length}`)
			return { transferred: jobs.length }
		},
		cleanupJobTransfer: async ({ abort }) => {
			calls.push(`cleanupJobTransfer:${abort ? 'abort' : 'commit'}`)
		},
		planAudit: (events) => {
			const plans = events.map((event) =>
				planOrgAuditOutbox(writer, {
					orgId: event.orgId,
					action: event.action,
					resourceType: event.credentialId ? 'credential' : 'org',
					resourceId: event.credentialId ?? event.orgId,
					details: event.details,
				}),
			)
			return {
				statements: plans.map((plan) =>
					orgAuditOutboxInsertStatement(db, plan),
				),
				deliver: async () => {
					calls.push('deliverAudit')
				},
			}
		},
		afterCommit: async ({ plan, cleanupOrphans }) => {
			calls.push(
				`afterCommit:${cleanupOrphans}:${plan.orphans
					.filter(
						(orphan) =>
							orphan.cleanup === 'entity-source' ||
							orphan.cleanup === 'storage-bucket',
					)
					.map((orphan) => orphan.key)
					.join(',')}`,
			)
			return { leftovers: {}, warnings: [], mcpConnections: [] }
		},
		...input.overrides,
	}
}

export function dumpOwnedRows(sqlite: DatabaseSync) {
	return [
		'saved_packages',
		'entity_sources',
		'secret_buckets',
		'secret_entries',
		'user_oauth_apps',
		'user_integrations',
		'webhook_endpoints',
		'mcp_memories',
		'mcp_server_settings',
		'user_storage_buckets',
		'orgs',
		'org_audit_outbox',
	].map((table) => sqlite.prepare(`SELECT * FROM ${table}`).all())
}

export function expectNoSecretMaterial(text: string, sqlite: DatabaseSync) {
	for (const value of Object.values(plaintexts)) {
		expect(text).not.toContain(value)
	}
	const ciphertexts = sqlite
		.prepare(
			`SELECT encrypted_value AS value FROM secret_entries
			 UNION ALL SELECT client_secret_encrypted FROM user_oauth_apps
			 UNION ALL SELECT access_token_encrypted FROM user_integrations
			 UNION ALL SELECT refresh_token_encrypted FROM user_integrations
			 UNION ALL SELECT url_secret_encrypted FROM webhook_endpoints
			 UNION ALL SELECT hmac_secret_encrypted FROM webhook_endpoints
			 UNION ALL SELECT hmac_verification_secret_encrypted FROM webhook_endpoints
			 UNION ALL SELECT previous_hmac_secret_encrypted FROM webhook_endpoints`,
		)
		.all() as Array<{ value: string | null }>
	for (const { value } of ciphertexts) {
		if (value) expect(text).not.toContain(value)
	}
}
