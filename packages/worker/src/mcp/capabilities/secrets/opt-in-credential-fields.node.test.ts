/**
 * secretSet's opt-in credential fields (kind, hosts, login_exchange,
 * provider, inject) and credentialUpdate, against a fully migrated APP_DB.
 */
import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'
import { expect, test } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createAuditTestDb } from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { resolveSecret } from '#worker/secrets/service.ts'
import { credentialUpdateCapability } from './credential-update.ts'
import { secretListCapability } from './secret-list.ts'
import { secretSetManyCapability } from './secret-set-many.ts'
import { secretSetCapability } from './secret-set.ts'

const now = '2026-10-12T00:00:00.000Z'
const hookUrl = 'https://hooks.example.com/services/T1/B1/hook-secret-part'

async function setup() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(
		sqlite,
		new URL('../../../../migrations/', import.meta.url),
	)
	const db = createD1FromSqlite(sqlite)
	const auditDb = createAuditTestDb()
	const ownerId = testStableUserIdFromEmail('owner@example.com')
	const memberId = testStableUserIdFromEmail('member@example.com')
	for (const [index, [stableUserId, username]] of [
		[ownerId, 'owneruser'],
		[memberId, 'memberuser'],
	].entries()) {
		await db
			.prepare(
				`INSERT INTO users (id, username, email, password_hash, created_at, updated_at, stable_user_id)
				 VALUES (?, ?, ?, 'h', ?, ?, ?)`,
			)
			.bind(
				index + 1,
				username,
				`${username}@example.com`,
				now,
				now,
				stableUserId,
			)
			.run()
		await provisionPersonalOrg(db, {
			stableUserId: stableUserId!,
			username: username!,
			createdAt: now,
		})
	}
	await db
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, 'member', ?)`,
		)
		.bind(ownerId, memberId, now)
		.run()
	const env = {
		APP_DB: db,
		AUDIT_DB: auditDb,
		...createInMemoryUserMeterEnv().env,
		SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
	} as unknown as Env
	const ctx = (
		userId: string,
		username: string,
		role: OrgRole | null,
		scopes?: Array<OrgPermission>,
	) => ({
		env,
		openApiPrincipal: { kind: 'mcp' } as const,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			scopes,
			baseUrl: 'https://heykody.dev',
			user: {
				userId: personIdFromStored(userId),
				email: `${username}@example.com`,
				displayName: username,
				username,
			},
			orgBinding: {
				org: { id: ownerIdFromStored(ownerId), slug: 'owneruser' },
				role,
			},
		}),
	})
	const owner = ctx(ownerId, 'owneruser', 'owner')
	const member = ctx(memberId, 'memberuser', 'member')
	const ownerReadOnlyToken = ctx(ownerId, 'owneruser', 'owner', [
		'secret:read',
		'secret:use',
	])
	const entry = async (name: string) =>
		await db
			.prepare(
				`SELECT e.id, e.kind, e.allowed_hosts, e.config_json, e.provider, e.inject_json,
					e.placement_json, e.encrypted_value, e.updated_at
				 FROM secret_entries e JOIN secret_buckets b ON b.id = e.bucket_id
				 WHERE b.user_id = ? AND b.scope = 'user' AND e.name = ? AND e.deleted_at IS NULL`,
			)
			.bind(ownerId, name)
			.first<{
				id: string
				kind: string
				allowed_hosts: string
				config_json: string | null
				provider: string | null
				inject_json: string
				placement_json: string | null
				encrypted_value: string
				updated_at: string
			}>()
	const audits = async (action: string) => {
		const { results } = await auditDb
			.prepare(
				`SELECT resource_id, details_json FROM org_audit_events WHERE action = ? ORDER BY rowid`,
			)
			.bind(action)
			.all<{ resource_id: string; details_json: string }>()
		return results.map((row) => ({
			resourceId: row.resource_id,
			details: JSON.parse(row.details_json) as Record<string, unknown>,
		}))
	}
	const set = (input: Record<string, unknown>, as = owner) =>
		secretSetCapability.handler({ scope: 'user', ...input } as never, as)
	return {
		sqlite,
		env,
		ownerId,
		owner,
		member,
		ownerReadOnlyToken,
		entry,
		audits,
		set,
	}
}

test('URL credentials do not offer host approval for a different destination', async () => {
	const t = await setup()
	const name = 'deploy-hook'
	const requested_hosts = ['other.example.com']
	const saved = await t.set({
		name,
		value: hookUrl,
		kind: 'url',
		hosts: ['hooks.example.com'],
		requested_hosts,
	})
	const updated = await t.set({
		name,
		description: 'Deploy webhook',
		requested_hosts,
	})
	const listed = await secretListCapability.handler(
		{ scope: 'user', requested_hosts },
		t.owner,
	)
	for (const result of [
		saved,
		updated,
		listed.secrets.find((secret) => secret.name === name),
	]) {
		expect(result).toMatchObject({
			allowed_hosts: ['hooks.example.com'],
			host_approval_hint: expect.stringContaining('stored URL'),
		})
		expect(result).not.toHaveProperty('host_approval_url')
		expect(JSON.stringify(result)).not.toContain('hook-secret-part')
	}
})

test('secretSet stores a url credential with its hosts, and audits the kind', async () => {
	const t = await setup()
	const saved = await t.set({
		name: 'deploy-hook',
		value: hookUrl,
		kind: 'url',
		hosts: ['Hooks.Example.com'],
	})
	expect(JSON.stringify(saved)).not.toContain('hook-secret-part')
	const row = await t.entry('deploy-hook')
	expect(row).toMatchObject({
		kind: 'url',
		allowed_hosts: '["hooks.example.com"]',
	})
	expect(await t.audits('credential.kind_set')).toEqual([
		{
			resourceId: row!.id,
			details: {
				kind: { before: null, after: 'url' },
				hosts: { before: null, after: ['hooks.example.com'] },
				loginExchangeHost: { before: null, after: null },
			},
		},
	])
})

test('a url value off its hosts is refused before anything is written, without echoing it', async () => {
	const t = await setup()
	const error = await t
		.set({
			name: 'deploy-hook',
			value: hookUrl,
			kind: 'url',
			hosts: ['other.example.com'],
		})
		.catch((caught: unknown) => caught)
	expect(String(error)).toContain("value's host must be one of its hosts")
	expect(String(error)).not.toContain('hook-secret-part')
	expect(await t.entry('deploy-hook')).toBeNull()
})

test('a login credential needs an exchange on its hosts and stores it', async () => {
	const t = await setup()
	const value = JSON.stringify({ username: 'kody', password: 'pw-123' })
	await expect(
		t.set({
			name: 'portal',
			value,
			kind: 'login',
			hosts: ['portal.example.com'],
		}),
	).rejects.toThrow('needs login_exchange')
	const exchange = {
		url: 'https://portal.example.com/api/login',
		bodyFormat: 'json',
		body: { user: '{username}', pass: '{password}' },
		tokenPath: 'token',
	}
	await t.set({
		name: 'portal',
		value,
		kind: 'login',
		hosts: ['portal.example.com'],
		login_exchange: exchange,
	})
	const row = await t.entry('portal')
	expect(row?.kind).toBe('login')
	expect(JSON.parse(row!.config_json!)).toMatchObject({
		url: exchange.url,
		tokenPath: exchange.tokenPath,
	})
})

test('Keys keep their approval flow: hosts and kinds need a value, and a plain update changes nothing', async () => {
	const t = await setup()
	await t.set({ name: 'apiKey', value: 'key-1' })
	await expect(
		t.set({ name: 'apiKey', value: 'key-2', hosts: ['api.example.com'] }),
	).rejects.toThrow('hosts apply only to the opt-in kinds')
	await expect(t.set({ name: 'apiKey', kind: 'url' })).rejects.toThrow(
		'together with a value',
	)
	const saved = await t.set({ name: 'apiKey', value: 'key-3' })
	expect(saved).not.toHaveProperty('kind')
	expect(await t.entry('apiKey')).toMatchObject({
		kind: 'secret',
		allowed_hosts: '[]',
	})
	expect(await t.audits('credential.kind_set')).toEqual([])
})

test('a new value for an existing url credential is checked against its stored hosts', async () => {
	const t = await setup()
	await t.set({
		name: 'deploy-hook',
		value: hookUrl,
		kind: 'url',
		hosts: ['hooks.example.com'],
	})
	await expect(
		t.set({ name: 'deploy-hook', value: 'https://evil.example.net/x' }),
	).rejects.toThrow("value's host must be one of its hosts")
	await t.set({
		name: 'deploy-hook',
		value: 'https://hooks.example.com/services/T1/B2/next',
	})
	expect(await t.entry('deploy-hook')).toMatchObject({
		kind: 'url',
		allowed_hosts: '["hooks.example.com"]',
	})
})

test('switching back to a Key clears the opt-in hosts and exchange', async () => {
	const t = await setup()
	await t.set({
		name: 'deploy-hook',
		value: hookUrl,
		kind: 'url',
		hosts: ['hooks.example.com'],
	})
	const saved = await t.set({
		name: 'deploy-hook',
		value: 'plain-key',
		kind: 'secret',
	})
	expect(saved).toMatchObject({ kind: 'secret', allowed_hosts: [] })
	expect(await t.entry('deploy-hook')).toMatchObject({
		kind: 'secret',
		allowed_hosts: '[]',
		config_json: null,
	})
})

test('provider and inject update an existing Key without a value, audited', async () => {
	const t = await setup()
	await t.set({ name: 'githubPat', value: 'ghp_value' })
	const beforeEdit = await t.entry('githubPat')
	const saved = await t.set({
		name: 'githubPat',
		provider: 'github',
		inject: { kind: 'header', name: 'Authorization', format: 'token {value}' },
	})
	expect(saved).toMatchObject({
		kind: 'secret',
		provider: 'github',
		inject: { kind: 'header', name: 'Authorization', format: 'token {value}' },
	})
	const row = await t.entry('githubPat')
	expect(row?.provider).toBe('github')
	expect(row?.updated_at).toBe(beforeEdit!.updated_at)
	expect(row?.encrypted_value).toBe(beforeEdit!.encrypted_value)
	await expect(
		t.set({ name: 'githubPat', provider: 'gh', description: 'PAT' }),
	).rejects.toThrow('in a call of their own')
	const [audit] = await t.audits('credential.fields_updated')
	expect(audit).toMatchObject({
		resourceId: row!.id,
		details: { provider: { before: null, after: 'github' } },
	})
	await expect(t.set({ name: 'missing', provider: 'github' })).rejects.toThrow(
		'No user-scope secret named "missing"',
	)
	await expect(
		t.set({
			name: 'githubPat',
			inject: { kind: 'header', name: 'Authorization', format: 'no value' },
		}),
	).rejects.toThrow()
})

test('credentialUpdate sets provider and inject by credential id for a writer only', async () => {
	const t = await setup()
	await t.set({ name: 'resendKey', value: 're_value' })
	const listed = await secretListCapability.handler({ scope: 'user' }, t.owner)
	const credentialId = listed.secrets.find(
		(secret) => secret.name === 'resendKey',
	)!.credential_id
	await expect(
		credentialUpdateCapability.handler(
			{ credential_id: credentialId, provider: 'resend' },
			t.member,
		),
	).rejects.toThrow()
	const updated = await credentialUpdateCapability.handler(
		{
			credential_id: credentialId,
			provider: 'resend',
			inject: { kind: 'query', param: 'api_key' },
		},
		t.owner,
	)
	expect(updated).toEqual({
		credential_id: credentialId,
		credential_kind: 'secret',
		name: 'resendKey',
		provider: 'resend',
		inject: { kind: 'query', param: 'api_key' },
		placement: { headers: true },
	})
	await expect(
		credentialUpdateCapability.handler(
			{ credential_id: 'cred_missing', provider: 'x' },
			t.owner,
		),
	).rejects.toThrow('No credential with that id')
})

test.each([
	JSON.stringify({
		kind: 'body',
		packageId: 'demo',
		endpoint: 'https://api.example.com/token',
		method: 'POST',
		mediaType: 'application/json',
		fields: [['token']],
	}),
	JSON.stringify({ kind: 'body', version: 999 }),
])(
	'credentialUpdate preserves the stored inject on provider edits (%s)',
	async (injectJson) => {
		const t = await setup()
		await t.set({ name: 'apiKey', value: 'key-value' })
		const row = (await t.entry('apiKey'))!
		t.sqlite
			.prepare('UPDATE secret_entries SET inject_json = ? WHERE id = ?')
			.run(injectJson, row.id)

		await credentialUpdateCapability.handler(
			{ credential_id: row.id, provider: 'example' },
			t.owner,
		)

		expect(await t.entry('apiKey')).toMatchObject({
			provider: 'example',
			inject_json: injectJson,
		})
	},
)

test('secretSet refuses to replace an unreadable inject during a value and provider update', async () => {
	const t = await setup()
	await t.set({ name: 'apiKey', value: 'key-value' })
	const row = (await t.entry('apiKey'))!
	const injectJson = JSON.stringify({ kind: 'body', version: 999 })
	t.sqlite
		.prepare('UPDATE secret_entries SET inject_json = ? WHERE id = ?')
		.run(injectJson, row.id)

	await expect(
		t.set({ name: 'apiKey', value: 'new-value', provider: 'example' }),
	).rejects.toThrow('unsupported inject profile')
	expect(await t.entry('apiKey')).toMatchObject({
		provider: row.provider,
		encrypted_value: row.encrypted_value,
		inject_json: injectJson,
	})
})

test('a padded name saves the opt-in credential under the trimmed name', async () => {
	const t = await setup()
	await t.set({
		name: '  deploy-hook  ',
		value: hookUrl,
		kind: 'url',
		hosts: ['hooks.example.com'],
	})
	expect(await t.entry('deploy-hook')).toMatchObject({
		kind: 'url',
		allowed_hosts: '["hooks.example.com"]',
	})
	await expect(
		t.set({ name: ' deploy-hook ', value: 'https://evil.example.net/x' }),
	).rejects.toThrow("value's host must be one of its hosts")
})

test('hosts are bare hosts: URLs, ports, paths, and userinfo are refused, not narrowed', async () => {
	const t = await setup()
	for (const host of [
		'https://hooks.example.com',
		'hooks.example.com:8443',
		'hooks.example.com/services',
		'user@hooks.example.com',
		'*.*.example.com',
		'localhost',
		'*.github.io',
		'*.co.uk',
		'*.com',
	]) {
		await expect(
			t.set({
				name: 'deploy-hook',
				value: hookUrl,
				kind: 'url',
				hosts: [host],
			}),
		).rejects.toThrow('not a bare host')
	}
	expect(await t.entry('deploy-hook')).toBeNull()
	await t.set({
		name: 'deploy-hook',
		value: hookUrl,
		kind: 'url',
		hosts: ['*.Example.com', '*.example.co.uk'],
	})
	expect((await t.entry('deploy-hook'))?.allowed_hosts).toBe(
		'["*.example.com","*.example.co.uk"]',
	)
})

test('login credentials refuse basic placement and exchange urls with userinfo', async () => {
	const t = await setup()
	const value = JSON.stringify({ username: 'kody', password: 'pw-123' })
	const exchange = {
		url: 'https://portal.example.com/api/login',
		bodyFormat: 'json',
		body: { user: '{username}' },
		tokenPath: 'token',
	}
	const login = {
		name: 'portal',
		value,
		kind: 'login',
		hosts: ['portal.example.com'],
	}
	await expect(
		t.set({
			...login,
			login_exchange: { ...exchange, url: 'https://a:b@portal.example.com/x' },
		}),
	).rejects.toThrow('cannot carry a username or password')
	await expect(
		t.set({
			...login,
			login_exchange: exchange,
			inject: { kind: 'basic', valueAs: 'password', other: 'alice' },
		}),
	).rejects.toThrow('not basic auth')
	expect(await t.entry('portal')).toBeNull()
	await t.set({ ...login, login_exchange: exchange })
	await expect(
		t.set({
			name: 'portal',
			inject: { kind: 'basic', valueAs: 'password', other: 'alice' },
		}),
	).rejects.toThrow('not basic auth')
	const { id } = (await t.entry('portal'))!
	await expect(
		credentialUpdateCapability.handler(
			{
				credential_id: id,
				inject: { kind: 'basic', valueAs: 'password', other: 'alice' },
			},
			t.owner,
		),
	).rejects.toThrow('not basic auth')
	await t.set({
		name: 'basicKey',
		value: 'k',
		inject: { kind: 'basic', valueAs: 'password', other: 'alice' },
	})
	await expect(
		t.set({ ...login, name: 'basicKey', login_exchange: exchange }),
	).rejects.toThrow('not basic auth')
})

test('the value, its kind and hosts, and the audit commit together or not at all', async () => {
	const t = await setup()
	await t.set({ name: 'apiKey', value: 'key-1' })
	const before = await t.entry('apiKey')
	t.sqlite.exec(
		`CREATE TRIGGER fail_outbox BEFORE INSERT ON org_audit_outbox
		BEGIN SELECT RAISE(ABORT, 'outbox down'); END`,
	)
	await expect(
		t.set({
			name: 'apiKey',
			value: hookUrl,
			kind: 'url',
			hosts: ['hooks.example.com'],
		}),
	).rejects.toThrow('outbox down')
	expect(await t.entry('apiKey')).toEqual(before)
	t.sqlite.exec('DROP TRIGGER fail_outbox')
	await t.set({
		name: 'apiKey',
		value: hookUrl,
		kind: 'url',
		hosts: ['hooks.example.com'],
	})
	const after = await t.entry('apiKey')
	expect(after).toMatchObject({ id: before!.id, kind: 'url' })
	expect(after!.encrypted_value).not.toBe(before!.encrypted_value)
	expect(await t.audits('credential.kind_set')).toEqual([
		{
			resourceId: before!.id,
			details: {
				kind: { before: 'secret', after: 'url' },
				hosts: { before: [], after: ['hooks.example.com'] },
				loginExchangeHost: { before: null, after: null },
			},
		},
	])
})

test('credentialUpdate refuses an API token not scoped for write, even for an owner', async () => {
	const t = await setup()
	await t.set({ name: 'resendKey', value: 're_value' })
	const { id } = (await t.entry('resendKey'))!
	await expect(
		credentialUpdateCapability.handler(
			{ credential_id: id, provider: 'resend' },
			t.ownerReadOnlyToken,
		),
	).rejects.toThrow('not scoped for secret:write')
	expect((await t.entry('resendKey'))?.provider).toBeNull()
})

test('every value write path checks an opt-in credential against its stored kind and hosts', async () => {
	const t = await setup()
	await t.set({
		name: 'deploy-hook',
		value: hookUrl,
		kind: 'url',
		hosts: ['hooks.example.com'],
	})
	const before = await t.entry('deploy-hook')
	const error = await secretSetManyCapability
		.handler(
			{
				secrets: [
					{
						name: 'deploy-hook',
						value: 'https://evil.example.net/hook-secret-part',
						scope: 'user',
					},
				],
			} as never,
			t.owner,
		)
		.catch((caught: unknown) => caught)
	expect(String(error)).toContain("value's host must be one of its hosts")
	expect(String(error)).not.toContain('hook-secret-part')
	expect(await t.entry('deploy-hook')).toEqual(before)
	await secretSetManyCapability.handler(
		{
			secrets: [
				{
					name: 'deploy-hook',
					value: 'https://hooks.example.com/services/T1/B3/next',
					scope: 'user',
				},
				{ name: 'plainKey', value: 'anything', scope: 'user' },
			],
		} as never,
		t.owner,
	)
	expect((await t.entry('deploy-hook'))?.kind).toBe('url')
})

test('new Keys default to headers-only; placement updates audit and can clear to anywhere', async () => {
	const t = await setup()
	await t.set({ name: 'apiKey', value: 'sk_value' })
	expect(JSON.parse((await t.entry('apiKey'))!.placement_json!)).toEqual({
		headers: true,
	})
	await t.set({
		name: 'apiKey',
		placement: { headers: true, body: true },
	})
	expect(JSON.parse((await t.entry('apiKey'))!.placement_json!)).toEqual({
		headers: true,
		body: true,
	})
	const audits = await t.audits('credential.fields_updated')
	expect(audits[0]?.details).toMatchObject({
		placement: {
			before: { headers: true },
			after: { headers: true, body: true },
		},
	})
	await t.set({ name: 'apiKey', placement: null })
	expect((await t.entry('apiKey'))?.placement_json).toBeNull()
})

test('typed request profiles can only be set or replaced from the credential page', async () => {
	const t = await setup()
	await t.set({ name: 'apiKey', value: 'sk_value' })
	const row = (await t.entry('apiKey'))!
	const profile = {
		kind: 'body' as const,
		packageId: 'package-1',
		endpoint: 'https://example.com/update',
		method: 'POST' as const,
		mediaType: 'application/json' as const,
		fields: [['token']],
		selectors: [],
		output: { format: 'plaintext' as const },
	}
	const update = (inject: typeof profile | { kind: 'query'; param: string }) =>
		credentialUpdateCapability.handler(
			{ credential_id: row.id, inject },
			t.owner,
		)
	await expect(update(profile)).rejects.toThrow("on the credential's page")
	await expect(t.set({ name: 'apiKey', inject: profile })).rejects.toThrow(
		"on the credential's page",
	)
	await t.env.APP_DB.prepare(
		'UPDATE secret_entries SET inject_json = ? WHERE id = ?',
	)
		.bind(JSON.stringify(profile), row.id)
		.run()
	await expect(update({ kind: 'query', param: 'token' })).rejects.toThrow(
		"on the credential's page",
	)
	expect(JSON.parse((await t.entry('apiKey'))!.inject_json)).toEqual(profile)
})

test('execute code cannot widen placement or change inject; narrowing and provider still work', async () => {
	const t = await setup()
	await t.set({ name: 'apiKey', value: 'sk_value' })
	const listed = await secretListCapability.handler({ scope: 'user' }, t.owner)
	const credentialId = listed.secrets.find(
		(secret) => secret.name === 'apiKey',
	)!.credential_id
	const { openApiPrincipal: _mcp, ...hostedExecute } = t.owner
	const localExecute = { ...t.owner, localExecuteHop: true as const }
	const appCode = {
		...t.owner,
		callerContext: {
			...t.owner.callerContext,
			storageContext: {
				sessionId: null,
				appId: 'app-1',
				packageId: null,
				storageId: null,
			},
		},
	}
	for (const caller of [hostedExecute, localExecute, appCode]) {
		await expect(
			credentialUpdateCapability.handler(
				{
					credential_id: credentialId,
					placement: { headers: true, body: true },
				},
				caller as never,
			),
		).rejects.toThrow(
			/cannot widen its placement for credential "apiKey"[\s\S]*credential's page on the website: https:\/\/heykody\.dev\//,
		)
		await expect(
			credentialUpdateCapability.handler(
				{ credential_id: credentialId, placement: null },
				caller as never,
			),
		).rejects.toThrow('cannot widen its placement')
		await expect(
			credentialUpdateCapability.handler(
				{
					credential_id: credentialId,
					inject: { kind: 'query', param: 'api_key' },
				},
				caller as never,
			),
		).rejects.toThrow('cannot change its inject')
		await expect(
			secretSetCapability.handler(
				{
					scope: 'user',
					name: 'apiKey',
					inject: { kind: 'header', name: 'x-api-key', format: '{value}' },
				} as never,
				caller as never,
			),
		).rejects.toThrow('cannot change its inject')
		await expect(
			secretSetCapability.handler(
				{ scope: 'user', name: 'apiKey', placement: { query: true } } as never,
				caller as never,
			),
		).rejects.toThrow('cannot widen its placement')
	}
	const stored = await t.entry('apiKey')
	expect(JSON.parse(stored!.placement_json!)).toEqual({ headers: true })
	expect(JSON.parse(stored!.inject_json)).toEqual({
		kind: 'header',
		name: 'Authorization',
		format: 'Bearer {value}',
	})

	const narrowed = await credentialUpdateCapability.handler(
		{
			credential_id: credentialId,
			provider: 'example',
			placement: { headers: ['Authorization'] },
		},
		hostedExecute as never,
	)
	expect(narrowed).toMatchObject({
		provider: 'example',
		placement: { headers: ['Authorization'] },
	})
	await secretSetCapability.handler(
		{
			scope: 'user',
			name: 'apiKey',
			placement: { headers: ['authorization'] },
		} as never,
		localExecute as never,
	)
	await secretSetCapability.handler(
		{
			scope: 'user',
			name: 'freshKey',
			value: 'sk_fresh',
			placement: { headers: true },
		} as never,
		hostedExecute as never,
	)
	expect(JSON.parse((await t.entry('freshKey'))!.placement_json!)).toEqual({
		headers: true,
	})
	await expect(
		secretSetCapability.handler(
			{
				scope: 'user',
				name: 'otherKey',
				value: 'sk_other',
				placement: { headers: true, path: true },
			} as never,
			hostedExecute as never,
		),
	).rejects.toThrow('cannot widen its placement')
	expect(await t.entry('otherKey')).toBeNull()
})

test('credentialUpdate renames a secret in place: same id, value, mappings, and audited history', async () => {
	const { sqlite, env, ownerId, owner, entry, audits, set } = await setup()
	await set({ name: 'factoryToken', value: 'cf-token-value' })
	const before = await entry('factoryToken')
	sqlite.exec(
		`INSERT INTO credential_mappings
		 (id, org_id, package_id, need_key, target, credential_ids_json, created_at, updated_at)
		 VALUES ('map-1', '${ownerId}', 'pkg-1', 'cloudflare', 'org', '["${before!.id}"]', 'now', 'now');`,
	)
	const result = await credentialUpdateCapability.handler(
		{ credential_id: before!.id, name: 'workersAiToken' },
		owner,
	)
	expect(result).toMatchObject({
		credential_id: before!.id,
		credential_kind: 'secret',
		name: 'workersAiToken',
		rename: { previous_name: 'factoryToken', known_references: [] },
	})
	expect(result.rename?.note).toMatch(/must be updated/)
	const after = await entry('workersAiToken')
	expect(after?.id).toBe(before!.id)
	expect(after?.encrypted_value).toBe(before!.encrypted_value)
	expect(await entry('factoryToken')).toBeNull()
	const userId = ownerIdFromStored(ownerId)
	await expect(
		resolveSecret({ env, userId, name: 'workersAiToken', scope: 'user' }),
	).resolves.toMatchObject({ found: true, value: 'cf-token-value' })
	const mapping = sqlite
		.prepare(
			`SELECT credential_ids_json FROM credential_mappings WHERE id = 'map-1'`,
		)
		.get() as { credential_ids_json: string }
	expect(JSON.parse(mapping.credential_ids_json)).toEqual([before!.id])
	expect(await audits('credential.renamed')).toEqual([
		{
			resourceId: before!.id,
			details: expect.objectContaining({
				previousName: 'factoryToken',
				fields: ['name'],
			}),
		},
	])
})

test('credentialUpdate rename refuses a taken or malformed name and leaves the secret alone', async () => {
	const { owner, entry, set } = await setup()
	await set({ name: 'alpha', value: 'one' })
	await set({ name: 'beta', value: 'two' })
	const alpha = await entry('alpha')
	await expect(
		credentialUpdateCapability.handler(
			{ credential_id: alpha!.id, name: 'beta' },
			owner,
		),
	).rejects.toThrow('A secret named "beta" already exists in user scope.')
	await expect(
		credentialUpdateCapability.handler(
			{ credential_id: alpha!.id, name: 'has space' },
			owner,
		),
	).rejects.toThrow(/not a valid secret name/)
	expect((await entry('alpha'))?.id).toBe(alpha!.id)
	expect((await entry('beta'))?.encrypted_value).not.toBe(
		alpha!.encrypted_value,
	)
})

test('credentialUpdate rename only renames the account secret it was given, not a same-named one in another scope', async () => {
	const { sqlite, ownerId, owner, entry, set } = await setup()
	await set({ name: 'shared', value: 'account' })
	const account = await entry('shared')
	sqlite.exec(
		`INSERT INTO secret_buckets (id, user_id, scope, binding_key)
		 VALUES ('pkg-bucket', '${ownerId}', 'package', 'pkg-1');
		 INSERT INTO secret_entries (id, bucket_id, name, encrypted_value, allowed_hosts, kind)
		 VALUES ('pkg-shared', 'pkg-bucket', 'shared', 'ct', '[]', 'secret');`,
	)
	await expect(
		credentialUpdateCapability.handler(
			{ credential_id: 'pkg-shared', name: 'renamed' },
			owner,
		),
	).rejects.toThrow(/Only account secrets can be renamed/)
	expect((await entry('shared'))?.id).toBe(account!.id)
	expect(await entry('renamed')).toBeNull()
})

test('credentialUpdate rename needs Write: read-only tokens and members are refused', async () => {
	const { owner, member, ownerReadOnlyToken, entry, set } = await setup()
	await set({ name: 'alpha', value: 'one' })
	const alpha = await entry('alpha')
	for (const ctx of [ownerReadOnlyToken, member]) {
		await expect(
			credentialUpdateCapability.handler(
				{ credential_id: alpha!.id, name: 'renamed' },
				ctx,
			),
		).rejects.toThrow()
	}
	expect(await entry('renamed')).toBeNull()
	expect((await entry('alpha'))?.id).toBe(alpha!.id)
	await expect(
		credentialUpdateCapability.handler(
			{ credential_id: alpha!.id, name: 'renamed' },
			owner,
		),
	).resolves.toMatchObject({ name: 'renamed' })
})

test('name-based references keep the old name: the rename lists stored ones and the old name stops resolving', async () => {
	const { sqlite, env, ownerId, owner, entry, set } = await setup()
	await set({ name: 'signing', value: 'whsec' })
	const signing = await entry('signing')
	sqlite.exec(
		`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id)
		 VALUES ('pkg-1', '${ownerId}', 'Example', 'example', '', 'source-example');
		 INSERT INTO webhook_endpoints
		 (id, user_id, package_id, webhook_name, url_secret_hash, created_at, rotated_at, hmac_secret_name)
		 VALUES ('wh-1', '${ownerId}', 'pkg-1', 'stripe', 'hash', 'now', 'now', 'signing');
		 INSERT INTO secret_provider_bindings (user_id, provider_id, package_id, door_secret_name)
		 VALUES ('${ownerId}', 'vault', 'pkg-1', 'signing');`,
	)
	const result = await credentialUpdateCapability.handler(
		{ credential_id: signing!.id, name: 'stripeSigning' },
		owner,
	)
	expect(result.rename?.known_references).toEqual([
		{
			kind: 'secret-provider-door',
			id: 'vault',
			package_id: 'pkg-1',
			label: 'Secret provider vault door key',
		},
	])
	const userId = ownerIdFromStored(ownerId)
	await expect(
		resolveSecret({ env, userId, name: 'signing', scope: 'user' }),
	).resolves.toMatchObject({ found: false })
	const webhook = sqlite
		.prepare(`SELECT hmac_secret_name FROM webhook_endpoints WHERE id = 'wh-1'`)
		.get() as { hmac_secret_name: string }
	expect(webhook.hmac_secret_name).toBe('signing')
})
