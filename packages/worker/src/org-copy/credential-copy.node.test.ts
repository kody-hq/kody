import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import {
	decryptUserOauthClientSecret,
	encryptUserOauthClientSecret,
	userOauthAppCredentialContext,
} from '#worker/secrets/crypto.ts'
import { resolveSecret, saveSecret } from '#worker/secrets/service.ts'
import { mintCliToken } from '#worker/api-tokens/cli-token.ts'
import {
	persistIntegrationTokens,
	resolveIntegrationAccessToken,
	resolveIntegrationRefreshToken,
} from '#worker/integrations/credentials.ts'
import { deleteIntegrationConnection } from '#worker/integrations/repo.ts'
import { refreshIntegrationTokens } from '#worker/integrations/token-refresh.ts'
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
		args,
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
		.prepare(
			`SELECT subject_type, subject_id, origin FROM grants
			WHERE resource_id = ? ORDER BY subject_type DESC`,
		)
		.all(targetId)
	expect(grants).toEqual([
		{ subject_type: 'user', subject_id: t.copier, origin: 'created' },
		// The copy keeps its package list, mirrored as a package grant.
		{ subject_type: 'package', subject_id: 'target-live', origin: 'manual' },
	])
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

test('unconnected platform and bring-your-own OAuth and external OAuth report distinct reconnect reasons', async () => {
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
	expect(
		plan.reconnect.find(({ code }) => code === 'external_oauth')?.message,
	).toContain('delegation decision')
})

async function seedOAuthCopy(
	t: Awaited<ReturnType<typeof setup>>,
	kind: 'platform' | 'byo',
) {
	const name = `test-${kind}`
	const id = crypto.randomUUID()
	const slug = `app-${kind}`
	const clientSecret = 'synthetic-client-secret'
	const tokenUrl = 'https://example.com/token'
	const authorizeUrl = 'https://example.com/authorize'
	const apiUrl = 'https://example.com/api'
	if (kind === 'platform') {
		t.sqlite
			.prepare(`INSERT INTO platform_oauth_apps (slug, provider, client_id, token_url, authorize_url, api_base_url, flow)
			VALUES (?, 'example', 'test-client', ?, ?, ?, 'pkce')`)
			.run(slug, tokenUrl, authorizeUrl, apiUrl)
	} else {
		t.sqlite
			.prepare(`INSERT INTO user_oauth_apps (user_id, slug, provider, client_id, client_secret_encrypted, token_url, authorize_url, api_base_url, flow, scope_separator, token_exchange_style)
			VALUES (?, ?, 'example', 'test-client', ?, ?, ?, ?, 'confidential', ',', 'basic-form')`)
			.run(
				t.source,
				slug,
				await encryptUserOauthClientSecret(
					t.env,
					clientSecret,
					userOauthAppCredentialContext(t.source, slug),
				),
				tokenUrl,
				authorizeUrl,
				apiUrl,
			)
	}
	t.sqlite
		.prepare(`INSERT INTO user_integrations (user_id, id, name, app_slug, platform_app_slug, provider,
		account_label, scopes_json, required_hosts_json)
		VALUES (?, ?, ?, ?, ?, 'example', 'Provider user', '["read","write"]', '["example.com"]')`)
		.run(
			t.source,
			id,
			name,
			kind === 'byo' ? slug : null,
			kind === 'platform' ? slug : null,
		)
	const accessToken = 'synthetic-access-token'
	const refreshToken = 'synthetic-refresh-token'
	const persist = (
		userId: typeof t.source,
		access = accessToken,
		refresh = refreshToken,
	) =>
		persistIntegrationTokens({
			env: t.env,
			userId,
			name,
			accessToken: access,
			refreshToken: refresh,
			grantedScopes: {
				scopes: ['read'],
				source: 'token-response',
				checkedAt: '2026-01-01T00:00:00.000Z',
			},
			refreshPolicy: 'required',
			audit: null,
		})
	await persist(t.source)
	const args = { ...t.args, credentialIds: [id] }
	const dryRun = (mode: 'dry-run' | 'finalize-dry-run' = 'dry-run') =>
		runCredentialCopy({ ...args, mode })
	const apply = (
		expectedFingerprint: string,
		mode: 'apply' | 'finalize-apply' = 'apply',
	) => runCredentialCopy({ ...args, mode, expectedFingerprint })
	const row = (owner = t.source) =>
		t.sqlite
			.prepare('SELECT * FROM user_integrations WHERE user_id = ? AND name = ?')
			.get(owner, name)
	const tokenArgs = (userId = t.source) => ({ env: t.env, userId, name })
	return {
		name,
		id,
		slug,
		tokenUrl,
		authorizeUrl,
		apiUrl,
		clientSecret,
		accessToken,
		refreshToken,
		persist,
		dryRun,
		apply,
		row,
		tokenArgs,
		args,
	}
}

test('an OAuth copy leaves temporary sites and packages out', async () => {
	const t = await setup()
	const oauth = await seedOAuthCopy(t, 'platform')
	t.sqlite
		.prepare(`UPDATE user_integrations SET usage_mode = 'packages',
		required_hosts_json = '["example.com","temp.example.com"]',
		allowed_packages_json = '["pkg-temp"]' WHERE id = ?`)
		.run(oauth.id)
	for (const [dimension, value, mode] of [
		['host', 'temp.example.com', null],
		['package', 'pkg-temp', 'any'],
	] as const) {
		t.sqlite
			.prepare(`INSERT INTO credential_temporary_grants
			(id, credential_id, dimension, value, expires_at, created_at, previous_usage_mode)
			VALUES (?, ?, ?, ?, '2999-01-01T00:00:00.000Z', '2026-12-01', ?)`)
			.run(`grant-${dimension}`, oauth.id, dimension, value, mode)
	}
	const plan = await oauth.dryRun()
	expect(plan.findings).toEqual([])
	expect((await oauth.apply(plan.fingerprint)).outcome).toBe('applied')
	expect(oauth.row(t.target)).toMatchObject({
		required_hosts_json: '["example.com"]',
		usage_mode: 'any',
		allowed_packages_json: '[]',
	})
})

test.each(['platform', 'byo'] as const)(
	'%s OAuth copy preserves grant metadata and app configuration without exposing values',
	async (kind) => {
		const t = await setup()
		const oauth = await seedOAuthCopy(t, kind)
		const plan = await oauth.dryRun()
		expect(plan.findings).toEqual([])
		expect(plan.oauth).toEqual([
			expect.objectContaining({
				source_id: oauth.id,
				kind: kind === 'platform' ? 'platform_oauth' : 'byo_oauth',
				account_label: 'Provider user',
				requested_scopes: ['read', 'write'],
				granted_scopes: ['read'],
				refresh_policy: 'required',
				app: expect.objectContaining({
					slug: oauth.slug,
					configuration:
						kind === 'platform' ? 'shared_platform_app' : 'target_owned_clone',
					has_client_secret: kind === 'byo',
				}),
			}),
		])
		await oauth.persist(t.source)
		const refused = await oauth.apply(plan.fingerprint)
		expect(refused.findings).toContainEqual(
			expect.objectContaining({ code: 'plan_drifted' }),
		)
		expect(oauth.row(t.target)).toBeUndefined()
		const result = await oauth.apply((await oauth.dryRun()).fingerprint)
		expect(result.outcome).toBe('applied')
		const copy = oauth.row(t.target)!
		expect(copy).toMatchObject({
			pending_source_id: oauth.id,
			refresh_token_encrypted: null,
		})
		expect(copy['access_token_encrypted']).not.toEqual(
			oauth.row()!['access_token_encrypted'],
		)
		expect(copy['id']).not.toBe(oauth.id)
		for (const owner of [t.source, t.target]) {
			expect(
				await resolveIntegrationAccessToken(oauth.tokenArgs(owner)),
			).toMatchObject({ accessToken: oauth.accessToken })
		}
		if (kind === 'byo') {
			const app = t.sqlite
				.prepare('SELECT * FROM user_oauth_apps WHERE user_id = ? AND slug = ?')
				.get(t.target, oauth.slug)!
			expect(app).toMatchObject({
				client_id: 'test-client',
				token_url: oauth.tokenUrl,
				authorize_url: oauth.authorizeUrl,
				api_base_url: oauth.apiUrl,
				token_exchange_style: 'basic-form',
				scope_separator: ',',
			})
			expect(copy['app_owner_id']).toBe(t.target)
			expect(
				await decryptUserOauthClientSecret(
					t.env,
					String(app['client_secret_encrypted']),
					userOauthAppCredentialContext(t.target, oauth.slug),
				),
			).toBe(oauth.clientSecret)
		} else {
			expect(copy).toMatchObject({
				platform_app_slug: oauth.slug,
				app_owner_id: null,
			})
		}
		const output = JSON.stringify([plan, result, refused])
		for (const value of [
			oauth.clientSecret,
			oauth.accessToken,
			oauth.refreshToken,
			String(copy['access_token_encrypted']),
		]) {
			expect(output).not.toContain(value)
		}

		await oauth.persist(t.target, 'replacement-access', 'replacement-refresh')
		expect(oauth.row(t.target)?.['pending_source_id']).toBeNull()
		expect(
			await deleteIntegrationConnection({
				db: t.env.APP_DB,
				userId: t.target,
				name: oauth.name,
			}),
		).toBe(true)
		expect(
			await resolveIntegrationAccessToken(oauth.tokenArgs()),
		).toMatchObject({ accessToken: oauth.accessToken })
		expect(await resolveIntegrationRefreshToken(oauth.tokenArgs())).toBe(
			oauth.refreshToken,
		)
	},
)

test('finalize refuses a source mapping saved after dependency review', async () => {
	const t = await setup()
	const oauth = await seedOAuthCopy(t, 'platform')
	expect((await oauth.apply((await oauth.dryRun()).fingerprint)).outcome).toBe(
		'applied',
	)
	const plan = await oauth.dryRun('finalize-dry-run')
	expect(plan.findings).toEqual([])
	const db = t.env.APP_DB
	const batch = db.batch.bind(db)
	const spy = vi.spyOn(db, 'batch').mockImplementationOnce((statements) => {
		const now = new Date().toISOString()
		t.sqlite
			.prepare(`INSERT INTO credential_mappings (
			id, org_id, package_id, need_key, target, credential_ids_json, created_at, updated_at
		) VALUES ('new-mapping', ?, 'source-package', 'account', 'org', ?, ?, ?)`)
			.run(t.source, JSON.stringify([oauth.id]), now, now)
		return batch(statements)
	})
	try {
		const result = await oauth.apply(plan.fingerprint, 'finalize-apply')
		expect(spy).toHaveBeenCalled()
		expect(result.findings).toContainEqual(
			expect.objectContaining({ code: 'plan_drifted' }),
		)
		expect(result.outcome).toBe('refused')
		expect(oauth.row()?.['deleted_at']).toBeNull()
		expect(oauth.row(t.target)?.['pending_source_id']).toBe(oauth.id)
	} finally {
		spy.mockRestore()
	}
})

test('finalize carries forward a rotation warning recorded on the source after copy', async () => {
	const t = await setup()
	const oauth = await seedOAuthCopy(t, 'platform')
	expect((await oauth.apply((await oauth.dryRun()).fingerprint)).outcome).toBe(
		'applied',
	)
	t.sqlite
		.prepare(
			'UPDATE user_integrations SET refresh_rotation_uncertain = 1 WHERE id = ?',
		)
		.run(oauth.id)
	const ready = await oauth.dryRun('finalize-dry-run')
	expect((await oauth.apply(ready.fingerprint, 'finalize-apply')).outcome).toBe(
		'applied',
	)
	expect(oauth.row()).toBeUndefined()
	expect(oauth.row(t.target)).toMatchObject({
		refresh_rotation_uncertain: 1,
		pending_source_id: null,
	})
})

test('a rotating grant uses only the original until explicit finalize and does not revoke upstream', async () => {
	const t = await setup()
	const oauth = await seedOAuthCopy(t, 'platform')
	await upsertGrant({
		db: t.env.APP_DB,
		orgId: t.source,
		resourceType: 'credential',
		resourceId: oauth.id,
		family: 'integration',
		subject: { type: 'user', id: t.copier },
		permissions: ['integration:use'],
		preset: null,
		createdByUserId: t.other,
		audit: createTestOrgAuditWriter({
			appDb: t.env.APP_DB,
			db: t.auditDb,
			actorUserId: t.other,
		}),
	})
	const plan = await oauth.dryRun()
	expect(plan.source_dependents).toContainEqual(
		expect.objectContaining({ credential: oauth.name, kind: 'grant' }),
	)
	expect(plan.findings).toEqual([])
	expect((await oauth.apply(plan.fingerprint)).outcome).toBe('applied')
	const blocked = await oauth.dryRun('finalize-dry-run')
	expect(blocked.findings).toContainEqual(
		expect.objectContaining({ code: 'credential_used_in_source' }),
	)
	expect(
		(await oauth.apply(blocked.fingerprint, 'finalize-apply')).outcome,
	).toBe('refused')
	expect(oauth.row()).toBeDefined()
	t.sqlite
		.prepare(
			'UPDATE grants SET deleted_at = ? WHERE org_id = ? AND resource_id = ?',
		)
		.run(new Date().toISOString(), t.source, oauth.id)

	let expected = oauth.refreshToken
	let serial = 0
	const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
		const token = new URLSearchParams(String(init.body)).get('refresh_token')
		if (token !== expected)
			return Response.json({ error: 'invalid_grant' }, { status: 400 })
		expected = `rotated-refresh-${++serial}`
		return Response.json({
			access_token: `rotated-access-${serial}`,
			refresh_token: expected,
			scope: serial === 1 ? 'read write' : 'write',
		})
	})
	vi.stubGlobal('fetch', fetchMock)
	try {
		expect(
			await refreshIntegrationTokens(oauth.tokenArgs(t.target)),
		).toMatchObject({ refreshed: true })
		expect(fetchMock).toHaveBeenCalledTimes(1)
		expect(
			await resolveIntegrationAccessToken(oauth.tokenArgs(t.target)),
		).toMatchObject({ accessToken: 'rotated-access-1' })
		expect(oauth.row(t.target)).toMatchObject({
			granted_scopes_json: '["read","write"]',
			granted_scopes_source: 'token-response',
			granted_scopes_checked_at: oauth.row()?.['granted_scopes_checked_at'],
		})
		expect(await resolveIntegrationRefreshToken(oauth.tokenArgs())).toBe(
			'rotated-refresh-1',
		)
		expect(
			await resolveIntegrationRefreshToken(oauth.tokenArgs(t.target)),
		).toBeNull()
		const ready = await oauth.dryRun('finalize-dry-run')
		expect(ready.findings).toEqual([])
		expect(await refreshIntegrationTokens(oauth.tokenArgs())).toMatchObject({
			refreshed: true,
		})
		expect(
			(await oauth.apply(ready.fingerprint, 'finalize-apply')).findings,
		).toContainEqual(expect.objectContaining({ code: 'plan_drifted' }))
		const final = await oauth.apply(
			(await oauth.dryRun('finalize-dry-run')).fingerprint,
			'finalize-apply',
		)
		expect(final.outcome).toBe('applied')
		expect(fetchMock).toHaveBeenCalledTimes(2)
		expect(oauth.row()).toBeUndefined()
		expect(oauth.row(t.target)?.['pending_source_id']).toBeNull()
		expect(
			await resolveIntegrationRefreshToken(oauth.tokenArgs(t.target)),
		).toBe('rotated-refresh-2')
		expect(oauth.row(t.target)?.['granted_scopes_json']).toBe('["write"]')
		expect(
			await refreshIntegrationTokens(oauth.tokenArgs(t.target)),
		).toMatchObject({ refreshed: true })
		expect(
			await resolveIntegrationRefreshToken(oauth.tokenArgs(t.target)),
		).toBe('rotated-refresh-3')
		expect(JSON.stringify(final)).not.toContain('rotated-refresh')
	} finally {
		vi.unstubAllGlobals()
	}
	const events = (
		await t.auditDb
			.prepare(
				`SELECT org_id, action FROM org_audit_events WHERE action IN (
			'credential.copied_out', 'credential.copied_in', 'credential.transfer_finalized'
		)`,
			)
			.all()
	).results
	expect(events).toHaveLength(4)
	expect(events).toEqual(
		expect.arrayContaining([
			{ org_id: t.source, action: 'credential.copied_out' },
			{ org_id: t.target, action: 'credential.copied_in' },
			{ org_id: t.source, action: 'credential.transfer_finalized' },
			{ org_id: t.target, action: 'credential.transfer_finalized' },
		]),
	)
})

test('finalize accepts an explicit exchange style that matches the provider default', async () => {
	const t = await setup()
	const oauth = await seedOAuthCopy(t, 'byo')
	const updateStyle = t.sqlite.prepare(
		'UPDATE user_oauth_apps SET token_exchange_style = ? WHERE user_id = ? AND slug = ?',
	)
	t.sqlite
		.prepare(
			'UPDATE user_oauth_apps SET token_url = ? WHERE user_id = ? AND slug = ?',
		)
		.run('https://api.notion.com/v1/oauth/token', t.source, oauth.slug)
	updateStyle.run(null, t.source, oauth.slug)
	expect((await oauth.apply((await oauth.dryRun()).fingerprint)).outcome).toBe(
		'applied',
	)
	updateStyle.run('basic-form', t.target, oauth.slug)
	expect((await oauth.dryRun('finalize-dry-run')).findings).toContainEqual(
		expect.objectContaining({ code: 'oauth_grant_changed' }),
	)
	updateStyle.run('basic-json', t.target, oauth.slug)
	const plan = await oauth.dryRun('finalize-dry-run')
	expect(plan.findings).toEqual([])
	expect((await oauth.apply(plan.fingerprint, 'finalize-apply')).outcome).toBe(
		'applied',
	)
})

test('finalize refuses a cloned app with an obsolete client secret', async () => {
	const t = await setup()
	const oauth = await seedOAuthCopy(t, 'byo')
	expect((await oauth.apply((await oauth.dryRun()).fingerprint)).outcome).toBe(
		'applied',
	)
	expect((await oauth.dryRun('finalize-dry-run')).findings).toEqual([])
	const replacement = await encryptUserOauthClientSecret(
		t.env,
		'replacement-client-secret',
		userOauthAppCredentialContext(t.source, oauth.slug),
	)
	t.sqlite
		.prepare(
			'UPDATE user_oauth_apps SET client_secret_encrypted = ? WHERE user_id = ? AND slug = ?',
		)
		.run(replacement, t.source, oauth.slug)
	const plan = await oauth.dryRun('finalize-dry-run')
	expect(plan.findings).toContainEqual(
		expect.objectContaining({ code: 'oauth_grant_changed' }),
	)
	expect((await oauth.apply(plan.fingerprint, 'finalize-apply')).outcome).toBe(
		'refused',
	)
	expect(oauth.row()).toBeDefined()
})

test('a pending copy cannot refresh a replacement grant or a deleted original', async () => {
	const t = await setup()
	const oauth = await seedOAuthCopy(t, 'platform')
	expect((await oauth.apply((await oauth.dryRun()).fingerprint)).outcome).toBe(
		'applied',
	)
	await oauth.persist(t.source, 'replacement-access', 'replacement-refresh')
	const unexpectedFetch = vi.fn()
	vi.stubGlobal('fetch', unexpectedFetch)
	try {
		await expect(
			refreshIntegrationTokens(oauth.tokenArgs(t.target)),
		).rejects.toThrow('original OAuth grant is unavailable or has changed')
		expect(
			await resolveIntegrationAccessToken(oauth.tokenArgs(t.target)),
		).toMatchObject({ accessToken: oauth.accessToken })
		await deleteIntegrationConnection({
			db: t.env.APP_DB,
			userId: t.source,
			name: oauth.name,
		})
		await expect(
			refreshIntegrationTokens(oauth.tokenArgs(t.target)),
		).rejects.toThrow('original OAuth grant is unavailable or has changed')
		expect(unexpectedFetch).not.toHaveBeenCalled()
	} finally {
		vi.unstubAllGlobals()
	}
})

test('finalize refuses when a staying package cannot be checked', async () => {
	const t = await setup()
	const oauth = await seedOAuthCopy(t, 'byo')
	t.sqlite
		.prepare(`INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id, published_commit, created_at, updated_at)
		VALUES ('staying-source', ?, 'package', 'staying-package', 'example-repo', 'test-commit', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`)
		.run(t.source)
	t.sqlite
		.prepare(`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id)
		VALUES ('staying-package', ?, 'staying-package', 'staying-package', '', 'staying-source')`)
		.run(t.source)
	const plan = await oauth.dryRun()
	expect(plan.source_usage_findings).toContainEqual(
		expect.objectContaining({ code: 'credential_use_unknown' }),
	)
	expect((await oauth.apply(plan.fingerprint)).outcome).toBe('applied')
	const finalPlan = await oauth.dryRun('finalize-dry-run')
	expect(finalPlan.findings).toContainEqual(
		expect.objectContaining({ code: 'credential_use_unknown' }),
	)
	expect(
		(await oauth.apply(finalPlan.fingerprint, 'finalize-apply')).outcome,
	).toBe('refused')
	expect(oauth.row()).toBeDefined()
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
