import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { resolveSecret, saveSecret } from '#mcp/secrets/service.ts'
import { mintCliToken } from '#worker/api-tokens/cli-token.ts'
import { upsertGrant } from '#worker/orgs/access-writes.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import {
	createAuditTestDb,
	createTestOrgAuditWriter,
} from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { runCredentialCopy } from './credential-copy.ts'

vi.mock(
	'#worker/test-support/apply-all-migrations.ts',
	async (importOriginal) =>
		(
			await import('../credentials/cached-migrations.test-support.ts')
		).withCachedMigrations(await importOriginal()),
)

async function setup() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const auditDb = createAuditTestDb()
	const env = {
		APP_DB: db,
		AUDIT_DB: auditDb,
		SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
		...createInMemoryUserMeterEnv().env,
	} as unknown as Env
	const copier = testStableUserIdFromEmail('copier@example.com')
	const other = testStableUserIdFromEmail('owner@example.com')
	const source = ownerIdFromStored(crypto.randomUUID())
	const target = ownerIdFromStored(crypto.randomUUID())
	for (const [userId, username] of [
		[copier, 'copier'],
		[other, 'owner'],
	] as const) {
		await provisionPersonalOrg(db, { stableUserId: userId, username })
		sqlite
			.prepare(`INSERT INTO users (username, email, password_hash, stable_user_id, personal_org_id)
			VALUES (?, ?, 'unused', ?, ?)`)
			.run(username, `${username}@example.com`, userId, userId)
	}
	await provisionPersonalOrg(db, {
		stableUserId: other,
		orgId: source,
		username: 'source-team',
	})
	await provisionPersonalOrg(db, {
		stableUserId: other,
		orgId: target,
		username: 'target-team',
	})
	for (const [org, role] of [
		[source, 'admin'],
		[target, 'member'],
		[other, 'admin'],
	] as const) {
		sqlite
			.prepare(`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			VALUES (?, ?, ?, ?)`)
			.run(org, copier, role, new Date().toISOString())
	}
	sqlite
		.prepare(`INSERT INTO user_roles (user_id, role_id)
		SELECT u.id, r.id FROM users u CROSS JOIN roles r WHERE u.stable_user_id = ? AND r.name = 'admin'`)
		.run(copier)
	const request = deriveRequestContext({
		source: { kind: 'session' },
		user: { userId: personIdFromStored(copier), username: 'copier' },
	})
	const fakeValue = 'example-secret-value'
	const name = 'test-key'
	const write = (orgId = source, value = fakeValue) =>
		saveSecret({ env, userId: orgId, name, value, scope: 'user', audit: null })
	await write()
	const getRow = (orgId = source) =>
		sqlite
			.prepare(
				`SELECT e.* FROM secret_entries e JOIN secret_buckets b ON b.id = e.bucket_id
		 WHERE b.user_id = ? AND e.name = ?`,
			)
			.get(orgId, name)
	const sourceId = String(getRow()!['id'])
	const grant = (
		permissions: Array<'secret:use'>,
		orgId = source,
		id = sourceId,
	) =>
		upsertGrant({
			db,
			orgId,
			resourceType: 'credential',
			resourceId: id,
			family: 'secret',
			subject: { type: 'user', id: copier },
			permissions,
			preset: null,
			createdByUserId: other,
			audit: createTestOrgAuditWriter({
				appDb: db,
				db: auditDb,
				actorUserId: other,
			}),
		})
	const args = {
		env,
		request,
		fromOrgId: source,
		toOrgId: target,
		credentialIds: [sourceId],
	}
	const plan = (overrides?: Partial<typeof args>) =>
		runCredentialCopy({ ...args, ...overrides, mode: 'dry-run' })
	const apply = (expectedFingerprint: string) =>
		runCredentialCopy({ ...args, mode: 'apply', expectedFingerprint })
	return {
		sqlite,
		auditDb,
		env,
		copier,
		other: ownerIdFromStored(other),
		source,
		target,
		write,
		getRow,
		sourceId,
		name,
		fakeValue,
		grant,
		plan,
		apply,
	}
}

test('a site admin with Use but no source admin role cannot copy or disclose the credential name', async () => {
	const t = await setup()
	t.sqlite
		.prepare(
			'UPDATE org_memberships SET role = ? WHERE org_id = ? AND user_id = ?',
		)
		.run('member', t.source, t.copier)
	await t.grant(['secret:use'])
	const plan = await t.plan()
	expect(plan.creates).toEqual([])
	expect(plan.findings).toEqual([
		expect.objectContaining({ code: 'reveal_required' }),
	])
	expect(JSON.stringify(plan)).not.toContain(t.name)
	expect((await t.apply(plan.fingerprint)).outcome).toBe('refused')
	expect(t.getRow(t.target)).toBeUndefined()
})

test('a source org admin without the site-admin role cannot copy', async () => {
	const t = await setup()
	t.sqlite
		.prepare(
			'DELETE FROM user_roles WHERE user_id = (SELECT id FROM users WHERE stable_user_id = ?)',
		)
		.run(t.copier)
	const plan = await t.plan()
	expect(plan.creates).toEqual([])
	expect(plan.findings).toEqual([
		expect.objectContaining({ code: 'reveal_required' }),
	])
	expect(JSON.stringify(plan)).not.toContain(t.name)
	expect((await t.apply(plan.fingerprint)).outcome).toBe('refused')
})

test.each(['mcp-oauth', 'cli'] as const)(
	'%s OAuth grants cannot copy across organizations',
	async (kind) => {
		const t = await setup()
		const reviewed = await t.plan()
		expect(reviewed.findings).toEqual([])
		expect(reviewed.creates).toHaveLength(1)
		for (const orgId of [t.source, t.target]) {
			const request = deriveRequestContext({
				source: { kind },
				oauthClientId: 'test-client',
				user: { userId: personIdFromStored(t.copier), username: 'copier' },
				orgBinding: { org: { id: orgId, slug: null }, role: 'member' },
			})
			await expect(t.plan({ request })).rejects.toThrow(
				'Organization-bound OAuth',
			)
			await expect(
				runCredentialCopy({
					env: t.env,
					request,
					fromOrgId: t.source,
					toOrgId: t.target,
					credentialIds: [t.sourceId],
					mode: 'apply',
					expectedFingerprint: reviewed.fingerprint,
				}),
			).rejects.toThrow('Organization-bound OAuth')
		}
		expect(t.getRow(t.target)).toBeUndefined()
	},
)

test('only user-owned device API tokens can authorize a cross-org copy', async () => {
	const t = await setup()
	for (const createdVia of ['cli-bootstrap', 'cli-login'] as const) {
		const token = await mintCliToken({
			db: t.env.APP_DB,
			userId: t.copier,
			orgBinding: 'user',
			name: createdVia,
			idleTtlSeconds: 3600,
			maxLifetimeSeconds: 86400,
			createdVia,
		})
		const request = deriveRequestContext({
			source: { kind: 'api-token', tokenId: token.id },
			user: { userId: personIdFromStored(t.copier), username: 'copier' },
			scopes: token.scopes,
		})
		if (createdVia === 'cli-login') {
			expect((await t.plan({ request })).creates).toHaveLength(1)
		} else {
			await expect(t.plan({ request })).rejects.toThrow('Tokens delegated')
		}
	}
})

test('a site admin cannot copy another member’s private vault credential even as an org admin', async () => {
	const t = await setup()
	await t.write(t.other)
	const id = String(t.getRow(t.other)!['id'])
	const plan = await t.plan({ fromOrgId: t.other, credentialIds: [id] })
	expect(plan.creates).toEqual([])
	expect(plan.findings.map(({ code }) => code)).toEqual(['private_vault'])
})

test('missing target Create and target name collisions refuse apply', async () => {
	const t = await setup()
	t.sqlite
		.prepare(`UPDATE orgs SET members_can_create_credentials = 0 WHERE id = ?`)
		.run(t.target)
	const denied = await t.plan()
	expect(denied.findings.map(({ code }) => code)).toEqual([
		'target_create_denied',
	])
	expect((await t.apply(denied.fingerprint)).outcome).toBe('refused')
	expect(t.getRow(t.target)).toBeUndefined()
	t.sqlite
		.prepare(`UPDATE orgs SET members_can_create_credentials = 1 WHERE id = ?`)
		.run(t.target)
	await t.write(t.target, 'target-before')
	const before = t.getRow(t.target)
	const collision = await t.plan()
	expect(collision.findings.map(({ code }) => code)).toEqual(['name_collision'])
	expect((await t.apply(collision.fingerprint)).outcome).toBe('refused')
	expect(t.getRow(t.target)).toEqual(before)
})

test('the fingerprint changes when the source value rotates', async () => {
	const t = await setup()
	const plan = await t.plan()
	await t.write(t.source, 'rotated-example-value')
	const result = await t.apply(plan.fingerprint)
	expect(result.outcome).toBe('refused')
	expect(result.findings.map(({ code }) => code)).toEqual(['plan_drifted'])
	expect(t.getRow(t.target)).toBeUndefined()
})

test('copy cannot remove a package lock when no allowed packages exist in the target', async () => {
	const t = await setup()
	t.sqlite
		.prepare('UPDATE secret_entries SET allowed_packages = ? WHERE id = ?')
		.run('["missing-a","missing-b"]', t.sourceId)
	const plan = await t.plan()
	expect(plan.creates).toEqual([])
	expect(plan.findings).toMatchObject([
		{
			code: 'allowed_packages_unavailable',
			source_id: t.sourceId,
			skipped_allowed_package_ids: ['missing-a', 'missing-b'],
		},
	])
	const result = await t.apply(plan.fingerprint)
	expect(result.outcome).toBe('refused')
	expect(result.created).toEqual([])
	expect(t.getRow(t.target)).toBeUndefined()
})

test('copy commits creator access before its creation event enters the outbox', async () => {
	const t = await setup()
	t.sqlite.exec(`
		CREATE TRIGGER check_copy_event_access BEFORE INSERT ON org_audit_outbox
		WHEN json_extract(NEW.payload_json, '$.action') = 'credential.copied_in'
			AND NOT EXISTS (
				SELECT 1 FROM grants g JOIN grant_permissions p ON p.grant_id = g.id
				WHERE g.org_id = NEW.org_id AND g.resource_type = 'credential'
					AND g.resource_id = json_extract(NEW.payload_json, '$.resourceId')
					AND g.subject_type = 'user'
					AND g.subject_id = json_extract(NEW.payload_json, '$.actorUserId')
					AND g.origin = 'created' AND g.deleted_at IS NULL
					AND p.permission = 'secret:use'
			)
		BEGIN
			SELECT RAISE(ABORT, 'copy event queued before creator access');
		END;
	`)
	const plan = await t.plan()
	expect((await t.apply(plan.fingerprint)).outcome).toBe('applied')
})

test('copy is independent, preserves credential settings, grants creator access, and audits both orgs', async () => {
	const t = await setup()
	await t.grant(['secret:use'])
	const loginValue = JSON.stringify({ password: t.fakeValue })
	await t.write(t.source, loginValue)
	for (const [id, owner, deleted] of [
		['target-live', t.target, null],
		['target-deleted', t.target, '2026-12-01'],
		['source-only', t.source, null],
	] as const) {
		t.sqlite
			.prepare(`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id, deleted_at)
		 VALUES (?, ?, ?, ?, '', ?, ?)`)
			.run(id, owner, id, id, id, deleted)
	}
	t.sqlite
		.prepare(`UPDATE secret_entries SET allowed_hosts = '["example.com"]',
		allowed_packages = '["target-live","target-deleted","source-only","missing"]',
		kind = 'login', provider = 'example', placement_json = '{"query":true}'
		WHERE id = ?`)
		.run(t.sourceId)
	const plan = await t.plan()
	expect(plan.findings).toEqual([])
	expect(plan.creates).toEqual([
		{
			source_id: t.sourceId,
			name: t.name,
			kind: 'login',
			expires_at: null,
			allowed_package_ids: ['target-live'],
			skipped_allowed_package_ids: ['missing', 'source-only', 'target-deleted'],
		},
	])
	const result = await t.apply(plan.fingerprint)
	expect(result.outcome).toBe('applied')
	expect(result.warnings).toEqual([])
	const targetId = result.created[0]!.target_id
	expect(targetId).not.toBe(t.sourceId)
	expect(t.getRow(t.target)).toMatchObject({
		id: targetId,
		kind: 'login',
		provider: 'example',
		allowed_hosts: '["example.com"]',
		allowed_packages: '["target-live"]',
		placement_json: '{"query":true}',
	})
	expect(t.getRow(t.target)!['encrypted_value']).not.toBe(
		t.getRow()!['encrypted_value'],
	)
	await t.write(t.source, JSON.stringify({ password: 'rotated-example-value' }))
	const copy = await resolveSecret({
		env: t.env,
		userId: t.target,
		name: t.name,
		scope: 'user',
	})
	expect(copy).toMatchObject({ value: loginValue })
	const grants = t.sqlite
		.prepare(`SELECT subject_id, origin FROM grants WHERE resource_id = ?`)
		.all(targetId)
	expect(grants).toEqual([{ subject_id: t.copier, origin: 'created' }])
	const events = (
		await t.auditDb
			.prepare(
				`SELECT org_id, actor_user_id, resource_id, action, details_json, created_at
		 FROM org_audit_events WHERE action IN ('credential.copied_in', 'credential.copied_out')
		 ORDER BY action`,
			)
			.all()
	).results
	expect(events).toEqual([
		expect.objectContaining({
			org_id: t.target,
			actor_user_id: t.copier,
			resource_id: targetId,
			action: 'credential.copied_in',
			created_at: expect.any(String),
		}),
		expect.objectContaining({
			org_id: t.source,
			actor_user_id: t.copier,
			resource_id: t.sourceId,
			action: 'credential.copied_out',
			created_at: expect.any(String),
		}),
	])
	expect(JSON.parse(String(events[0]!['details_json']))).toEqual({
		fromOrgId: t.source,
		toOrgId: t.target,
		sourceCredentialId: t.sourceId,
		targetCredentialId: targetId,
	})
	expect(JSON.stringify([plan, result, events])).not.toContain(t.fakeValue)
})

test('connections are listed for reconnect and not copied', async () => {
	const t = await setup()
	const id = crypto.randomUUID()
	t.sqlite
		.prepare(`INSERT INTO mcp_server_settings (user_id, id, name, url)
		VALUES (?, ?, 'example-connection', 'https://example.com/mcp')`)
		.run(t.source, id)
	const plan = await t.plan({ credentialIds: [id] })
	expect(plan.creates).toEqual([])
	expect(plan.findings).toEqual([])
	expect(plan.reconnect).toEqual([
		expect.objectContaining({
			source_id: id,
			code: 'mcp_server',
			message: expect.stringContaining('reconnect'),
		}),
	])
	expect(t.getRow(t.target)).toBeUndefined()
})

test('platform, bring-your-own, and external OAuth connections have distinct reconnect reasons', async () => {
	const t = await setup()
	const tokenUrl = 'https://example.com/token'
	t.sqlite
		.prepare(`INSERT INTO platform_oauth_apps (slug, provider, client_id, token_url, authorize_url, flow)
		VALUES ('platform', 'example', 'example', ?, ?, 'pkce')`)
		.run(tokenUrl, tokenUrl)
	for (const owner of [t.source, t.other]) {
		t.sqlite
			.prepare(`INSERT INTO user_oauth_apps (user_id, slug, provider, client_id, token_url, flow)
			VALUES (?, 'custom', 'example', 'example', ?, 'pkce')`)
			.run(owner, tokenUrl)
	}
	const connections = [
		['platform_oauth', null, 'platform', null],
		['byo_oauth', 'custom', null, t.source],
		['external_oauth', 'custom', null, t.other],
	] as const
	for (const [code, appSlug, platformAppSlug, owner] of connections) {
		t.sqlite
			.prepare(`INSERT INTO user_integrations (user_id, id, name, app_slug, platform_app_slug, app_owner_id)
			VALUES (?, ?, ?, ?, ?, ?)`)
			.run(t.source, code, code, appSlug, platformAppSlug, owner)
	}
	const plan = await t.plan({
		credentialIds: connections.map(([code]) => code),
	})
	expect(plan.creates).toEqual([])
	expect(plan.findings).toEqual([])
	expect(plan.reconnect).toEqual(
		expect.arrayContaining(
			connections.map(([code]) =>
				expect.objectContaining({
					source_id: code,
					code,
					message: expect.stringMatching(/reconnect/i),
				}),
			),
		),
	)
	expect(plan.reconnect).toHaveLength(connections.length)
})

test('a vault-backed credential and a package-scoped key are reported with distinct reasons', async () => {
	const t = await setup()
	t.sqlite
		.prepare('UPDATE secret_entries SET config_json = ? WHERE id = ?')
		.run(
			JSON.stringify({
				kind: 'vault-item',
				bindingId: 'binding',
				providerId: 'provider',
				encryptedRef: 'fixture-ref',
			}),
			t.sourceId,
		)
	await saveSecret({
		env: t.env,
		userId: t.source,
		name: 'package-key',
		value: t.fakeValue,
		scope: 'package',
		storageContext: {
			packageId: 'fixture-package',
			sessionId: null,
			appId: null,
		},
		audit: null,
	})
	const packageKeyId = String(
		t.sqlite
			.prepare('SELECT id FROM secret_entries WHERE name = ?')
			.get('package-key')?.['id'],
	)
	const plan = await t.plan({ credentialIds: [t.sourceId, packageKeyId] })
	expect(plan.creates).toEqual([])
	expect(plan.findings).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				source_id: t.sourceId,
				code: 'vault_backed',
				message: expect.stringContaining('Connect the vault'),
			}),
			expect.objectContaining({
				source_id: packageKeyId,
				code: 'package_scoped',
				message: expect.stringContaining('Create the key for its package'),
			}),
		]),
	)
	expect(plan.findings).toHaveLength(2)
	expect(JSON.stringify(plan)).not.toContain('fixture-ref')
})

test('a login with a rotating refresh token is listed for reconnect and not copied', async () => {
	const t = await setup()
	t.sqlite
		.prepare('UPDATE secret_entries SET kind = ?, config_json = ? WHERE id = ?')
		.run(
			'login',
			JSON.stringify({
				url: 'https://example.com/token',
				bodyFormat: 'form',
				body: { refresh_token: '{refresh}' },
				tokenPath: 'access_token',
				refreshToken: { path: 'refresh_token', field: 'refresh' },
			}),
			t.sourceId,
		)
	const before = t.getRow()
	const plan = await t.plan()
	expect(plan.findings).toEqual([])
	expect(plan.creates).toEqual([])
	expect(plan.reconnect).toEqual([
		expect.objectContaining({
			source_id: t.sourceId,
			code: 'rotating_login',
			message: expect.stringContaining('rotating refresh tokens'),
		}),
	])
	const applied = await t.apply(plan.fingerprint)
	expect(applied.outcome).toBe('applied')
	expect(applied.reconnect).toEqual(plan.reconnect)
	expect(applied.created).toEqual([])
	expect(t.getRow(t.target)).toBeUndefined()
	expect(t.getRow()).toEqual(before)
})

test('a composition key cannot be copied with source package and credential bindings', async () => {
	const t = await setup()
	t.sqlite
		.prepare('UPDATE secret_entries SET inject_json = ? WHERE id = ?')
		.run(
			JSON.stringify({
				kind: 'composition',
				packageId: crypto.randomUUID(),
				endpoint: 'https://example.com/api',
				method: 'GET',
				entryCredentialId: t.sourceId,
				sites: [
					{ kind: 'query', param: 'a', credentialId: t.sourceId },
					{ kind: 'query', param: 'b', credentialId: crypto.randomUUID() },
				],
			}),
			t.sourceId,
		)
	const plan = await t.plan()
	expect(plan.creates).toEqual([])
	expect(plan.findings).toEqual([
		expect.objectContaining({
			source_id: t.sourceId,
			code: 'composition_requires_reconfiguration',
		}),
	])
	expect((await t.apply(plan.fingerprint)).outcome).toBe('refused')
	expect(t.getRow(t.target)).toBeUndefined()
})
