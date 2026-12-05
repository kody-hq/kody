/**
 * Local reads (ADR 0097) against a migrated APP_DB: the switch, Reveal, the
 * token's local read scope, all-or-nothing reads, and the Local reads list.
 * The fixture value is synthetic; assertions check it never lands in a row.
 */
import { DatabaseSync } from 'node:sqlite'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'
import { expect, test, vi } from 'vitest'
import type { ApiTokenRecord } from '#worker/api-tokens/service.ts'
import {
	loadLocalReadsApproval,
	setCredentialLocalReads,
} from '#app/credential-local-reads.ts'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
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
import { saveSecret } from '#mcp/secrets/service.ts'
import { secretLocalReadDefinition } from '#worker/open-api/secret-local-read-operation.ts'
import { readSecretsLocally } from './local-read.ts'
import {
	listLocalReadEvents,
	listLocalReadSettings,
	readLocalReadSetting,
	setLocalReadEnabled,
} from './local-read-store.ts'

vi.mock(
	'#worker/test-support/apply-all-migrations.ts',
	async (importOriginal) =>
		(await import('./cached-migrations.test-support.ts')).withCachedMigrations(
			await importOriginal(),
		),
)

const fixtureValue = 'synthetic-fixture-value-not-a-secret'
const now = '2026-11-02T00:00:00.000Z'

function token(
	createdVia: string,
	scopes: Array<OrgPermission> = ['secret:read'],
): ApiTokenRecord {
	return {
		id: `tok_${createdVia}`,
		name: createdVia === 'cli-login' ? 'kody-cli on laptop' : 'agent token',
		created_via: createdVia,
		scopes,
	} as unknown as ApiTokenRecord
}

async function setup() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const ownerStableId = testStableUserIdFromEmail('owner@example.com')
	const memberId = testStableUserIdFromEmail('member@example.com')
	const orgId = ownerIdFromStored(ownerStableId)
	for (const [stableUserId, username] of [
		[ownerStableId, 'owner'],
		[memberId, 'member'],
	] as const) {
		await provisionPersonalOrg(db, { stableUserId, username, createdAt: now })
	}
	await db
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, 'member', ?)`,
		)
		.bind(orgId, memberId, now)
		.run()
	const env = {
		APP_DB: db,
		AUDIT_DB: createAuditTestDb(),
		...createInMemoryUserMeterEnv().env,
		SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
	} as unknown as Env
	for (const name of ['databaseUrl', 'apiKey']) {
		await saveSecret({
			env,
			userId: orgId,
			scope: 'user',
			name,
			value: fixtureValue,
			audit: null,
		})
	}
	const idOf = async (name: string) => {
		const row = await db
			.prepare(`SELECT id FROM secret_entries WHERE name = ?`)
			.bind(name)
			.first<{ id: string }>()
		if (!row) throw new Error(`No secret named ${name}.`)
		return row.id
	}
	const grant = (
		userId: string,
		credentialId: string,
		permissions: Array<OrgPermission>,
		expiresAt?: string,
	) =>
		upsertGrant({
			db,
			orgId,
			resourceType: 'credential',
			resourceId: credentialId,
			family: 'secret',
			subject: { type: 'user', id: userId },
			preset: null,
			permissions,
			expiresAt,
			createdByUserId: ownerStableId,
			audit: createTestOrgAuditWriter(),
		})
	for (const name of ['databaseUrl', 'apiKey']) {
		await grant(ownerStableId, await idOf(name), ['secret:read'])
	}
	const request = (
		stableUserId: string,
		username: string,
		role: OrgRole | null,
		kind: 'api-token' | 'session' = 'api-token',
	) =>
		deriveRequestContext({
			user: { userId: personIdFromStored(stableUserId), username },
			source:
				kind === 'session'
					? { kind: 'session' }
					: { kind: 'api-token', tokenId: 'tok' },
			orgBinding: { org: { id: orgId, slug: 'owner' }, role },
		})
	const read = (input: {
		request: ReturnType<typeof request>
		token: ApiTokenRecord
		names: Array<string>
	}) =>
		readSecretsLocally({
			env,
			baseUrl: 'https://kody.example',
			request: {
				...input.request,
				credential: { ...input.request.credential, scopes: input.token.scopes },
			},
			token: input.token,
			names: input.names,
			command: 'get',
			ip: '203.0.113.7',
		})
	const turnOn = async (name: string) =>
		setLocalReadEnabled({
			db,
			credentialId: await idOf(name),
			orgId,
			enabled: true,
			userId: ownerStableId,
		})
	const allEventRows = async () =>
		JSON.stringify(
			(await db.prepare(`SELECT * FROM credential_local_read_events`).all())
				.results,
		)
	return {
		env,
		db,
		sqlite,
		orgId,
		ownerStableId,
		memberId,
		idOf,
		grant,
		request,
		read,
		turnOn,
		allEventRows,
	}
}

test('a secret with local reads off is refused with a link to turn them on, and the refusal is listed', async () => {
	const t = await setup()
	const owner = t.request(t.ownerStableId, 'owner', 'owner')
	const result = await t.read({
		request: owner,
		token: token('cli-login'),
		names: ['databaseUrl'],
	})
	const credentialId = await t.idOf('databaseUrl')
	expect(result).toEqual({
		ok: false,
		refusals: [
			expect.objectContaining({
				name: 'databaseUrl',
				reason: 'local_reads_off',
				approveUrl: `https://kody.example/@owner/-/credentials/${credentialId}/local-reads`,
			}),
		],
	})
	const events = await listLocalReadEvents({ db: t.db, credentialId })
	expect(events).toEqual([
		expect.objectContaining({
			outcome: 'refused',
			refusalReason: 'local_reads_off',
			command: 'get',
			ip: '203.0.113.7',
			actorUsername: 'owner',
			tokenName: 'kody-cli on laptop',
		}),
	])
	expect(await t.allEventRows()).not.toContain(fixtureValue)
})

test('a kody login token reads a secret with local reads on; the read is listed without the value', async () => {
	const t = await setup()
	await t.turnOn('databaseUrl')
	const result = await t.read({
		request: t.request(t.ownerStableId, 'owner', 'owner'),
		token: token('cli-login'),
		names: ['databaseUrl'],
	})
	expect(result.ok).toBe(true)
	if (!result.ok) return
	expect(result.values.map((entry) => entry.name)).toEqual(['databaseUrl'])
	expect(result.values[0]?.value === fixtureValue).toBe(true)
	const credentialId = await t.idOf('databaseUrl')
	const events = await listLocalReadEvents({ db: t.db, credentialId })
	expect(events).toEqual([expect.objectContaining({ outcome: 'allowed' })])
	expect(await t.allEventRows()).not.toContain(fixtureValue)
	expect(
		(await readLocalReadSetting(t.db, credentialId))?.lastReadAt,
	).toBeTruthy()
})

test.each(['cli-bootstrap', 'cli-login'])(
	'a %s token needs secret:read',
	async (kind) => {
		const t = await setup()
		await t.turnOn('databaseUrl')
		const owner = t.request(t.ownerStableId, 'owner', 'owner')
		const refused = await t.read({
			request: owner,
			token: token(kind, ['secret:use']),
			names: ['databaseUrl'],
		})
		expect(refused).toMatchObject({
			ok: false,
			refusals: [{ reason: 'token_scope', approveUrl: null }],
		})
		const allowed = await t.read({
			request: owner,
			token: token(kind, ['secret:read']),
			names: ['databaseUrl'],
		})
		expect(allowed.ok).toBe(true)
	},
)

test('a member with Use or Modify but not Reveal cannot read the secret locally', async () => {
	const t = await setup()
	await t.turnOn('databaseUrl')
	const member = t.request(t.memberId, 'member', 'member')
	const credentialId = await t.idOf('databaseUrl')
	await t.grant(t.memberId, credentialId, [
		'secret:use',
		'secret:manage_access',
	])
	const refused = await t.read({
		request: member,
		token: token('cli-login'),
		names: ['databaseUrl'],
	})
	expect(refused).toMatchObject({
		ok: false,
		refusals: [{ reason: 'no_access', approveUrl: null }],
	})
	await t.grant(t.memberId, credentialId, ['secret:read'])
	const allowed = await t.read({
		request: t.request(t.memberId, 'member', 'member'),
		token: token('cli-login'),
		names: ['databaseUrl'],
	})
	expect(allowed.ok).toBe(true)
})

test('reads are all or nothing: one refused secret reads none', async () => {
	const t = await setup()
	await t.turnOn('databaseUrl')
	const result = await t.read({
		request: t.request(t.ownerStableId, 'owner', 'owner'),
		token: token('cli-login'),
		names: ['databaseUrl', 'apiKey', 'missingName'],
	})
	expect(result).toMatchObject({
		ok: false,
		refusals: [
			{ name: 'databaseUrl', reason: 'other_secret_refused' },
			{ name: 'apiKey', reason: 'local_reads_off' },
			{ name: 'missingName', reason: 'not_found' },
		],
	})
	expect(JSON.stringify(result)).not.toContain(fixtureValue)
})

test('the read API refuses the MCP api tool and execution-context runs', async () => {
	for (const principal of [
		{ kind: 'mcp' },
		{ kind: 'mcp-oauth', expiresAtUnix: 0, grantScopes: [] },
	]) {
		await expect(
			secretLocalReadDefinition.handler(
				{ names: ['databaseUrl'], command: 'get' },
				{ principal, callerContext: {}, env: {} } as never,
			),
		).rejects.toMatchObject({ code: 'invalid_request' })
	}
})

test('only a website session with Reveal turns local reads on', async () => {
	const t = await setup()
	const credentialId = await t.idOf('databaseUrl')
	const user = (request: ReturnType<typeof t.request>) =>
		({
			request,
			mcpUser: { userId: request.actor?.userId },
		}) as unknown as AuthenticatedAppUser
	const viaToken = await setCredentialLocalReads({
		env: t.env,
		user: user(t.request(t.ownerStableId, 'owner', 'owner', 'api-token')),
		credentialId,
		enabled: true,
	})
	expect(viaToken.status).toBe(403)
	await t.grant(t.memberId, credentialId, ['secret:write'])
	const memberSession = await setCredentialLocalReads({
		env: t.env,
		user: user(t.request(t.memberId, 'member', 'member', 'session')),
		credentialId,
		enabled: true,
	})
	expect(memberSession.status).toBe(403)
	expect((await readLocalReadSetting(t.db, credentialId))?.enabled).not.toBe(
		true,
	)
	const ownerSession = await setCredentialLocalReads({
		env: t.env,
		user: user(t.request(t.ownerStableId, 'owner', 'owner', 'session')),
		credentialId,
		enabled: true,
	})
	expect(ownerSession.status).toBe(200)
	expect((await readLocalReadSetting(t.db, credentialId))?.enabled).toBe(true)
})

test.each(['owner', 'admin'] as const)(
	'%s cannot turn on local reads or reveal a secret without an explicit Reveal grant',
	async (role) => {
		const t = await setup()
		const credentialId = await t.idOf('databaseUrl')
		const userId = role === 'owner' ? t.ownerStableId : t.memberId
		t.sqlite
			.prepare(
				'UPDATE org_memberships SET role = ? WHERE org_id = ? AND user_id = ?',
			)
			.run(role, t.orgId, userId)
		await t.grant(userId, credentialId, [
			'secret:view',
			'secret:use',
			'secret:write',
		])
		const toggle = () =>
			setCredentialLocalReads({
				env: t.env,
				user: sessionUser(t.request(userId, role, role, 'session')),
				credentialId,
				enabled: true,
			})
		const read = () =>
			t.read({
				request: t.request(userId, role, role),
				token: token('cli-login'),
				names: ['databaseUrl'],
			})

		expect((await toggle()).status).toBe(403)
		await t.turnOn('databaseUrl')
		await expect(read()).resolves.toMatchObject({
			ok: false,
			refusals: [{ reason: 'no_access' }],
		})
		await t.grant(userId, credentialId, ['secret:read'])
		expect((await toggle()).status).toBe(200)
		await expect(read()).resolves.toMatchObject({ ok: true })
	},
)

test('revoking Reveal before the toggle commits refuses the write', async () => {
	const t = await setup()
	const credentialId = await t.idOf('databaseUrl')
	const prepare = t.db.prepare.bind(t.db)
	vi.spyOn(t.db, 'prepare').mockImplementation((query) => {
		if (query.includes('INSERT INTO credential_local_read_settings')) {
			t.sqlite
				.prepare(
					`DELETE FROM grant_permissions WHERE permission = 'secret:read'`,
				)
				.run()
			t.sqlite
				.prepare('UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = ?')
				.run(t.orgId)
		}
		return prepare(query)
	})
	const result = await setCredentialLocalReads({
		env: t.env,
		user: sessionUser(t.request(t.ownerStableId, 'owner', 'owner', 'session')),
		credentialId,
		enabled: true,
	})
	expect(result.status).toBe(409)
	expect(await readLocalReadSetting(t.db, credentialId)).toBeNull()
	expect(
		await t.env.AUDIT_DB.prepare(
			"SELECT 1 FROM org_audit_events WHERE action = 'credential.local_reads_enabled'",
		).first(),
	).toBeNull()
})

test.each([
	{
		label: 'Admin with Reveal',
		role: 'admin',
		permissions: ['secret:read'],
		allowed: true,
	},
	{
		label: 'Admin without Reveal',
		role: 'admin',
		permissions: [],
		allowed: false,
	},
	{
		label: 'Member with Reveal',
		role: 'member',
		permissions: ['secret:read'],
		allowed: true,
	},
	{
		label: 'Member with only Modify',
		role: 'member',
		permissions: ['secret:manage_access'],
		allowed: false,
	},
	{
		label: 'outside collaborator with Reveal',
		role: null,
		permissions: ['secret:read'],
		allowed: true,
	},
	{
		label: 'Member with finite Reveal',
		role: 'member',
		permissions: ['secret:read'],
		finite: true,
		allowed: true,
	},
] as const)(
	'the toggle requires current Reveal: $label',
	async ({ role, permissions, allowed, ...options }) => {
		const t = await setup()
		const id = await t.idOf('databaseUrl')
		if (role)
			t.sqlite
				.prepare(
					'UPDATE org_memberships SET role = ? WHERE org_id = ? AND user_id = ?',
				)
				.run(role, t.orgId, t.memberId)
		else
			t.sqlite
				.prepare('DELETE FROM org_memberships WHERE org_id = ? AND user_id = ?')
				.run(t.orgId, t.memberId)
		const expiry = new Date(Date.now() + 60_000).toISOString()
		if (permissions.length)
			await t.grant(
				t.memberId,
				id,
				[...permissions],
				'finite' in options ? expiry : undefined,
			)
		const result = await setCredentialLocalReads({
			env: t.env,
			user: sessionUser(t.request(t.memberId, 'member', role, 'session')),
			credentialId: id,
			enabled: true,
		})
		expect(result.status).toBe(allowed ? 200 : 403)
		expect(Boolean((await readLocalReadSetting(t.db, id))?.enabled)).toBe(
			allowed,
		)
		if ('finite' in options) {
			const readToken = token('cli-login')
			t.sqlite
				.prepare(
					"UPDATE grants SET expires_at = '2000-01-01T00:00:00.000Z' WHERE subject_id = ?",
				)
				.run(t.memberId)
			t.sqlite
				.prepare('UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = ?')
				.run(t.orgId)
			await expect(
				t.read({
					request: t.request(t.memberId, 'member', 'member'),
					token: readToken,
					names: ['databaseUrl'],
				}),
			).resolves.toMatchObject({
				ok: false,
				refusals: [{ reason: 'no_access' }],
			})
		}
	},
)

test('local-read list helpers tolerate nullish D1 results', async () => {
	const db = {
		prepare: () => ({
			bind: () => ({
				all: async () => ({ results: null }),
				first: async () => null,
			}),
		}),
	} as unknown as D1Database
	await expect(
		listLocalReadEvents({ db, credentialId: 'cred-1' }),
	).resolves.toEqual([])
	await expect(listLocalReadSettings(db, ['cred-1'])).resolves.toEqual(
		new Map(),
	)
})

async function insertSecret(
	t: Awaited<ReturnType<typeof setup>>,
	input: {
		id: string
		name: string
		scope: 'user' | 'package'
		bindingKey?: string
		kind?: 'secret' | 'url'
		allowedPackages?: Array<string>
	},
) {
	await t.db
		.prepare(
			`INSERT OR IGNORE INTO secret_buckets (id, user_id, scope, binding_key, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?)`,
		)
		.bind(
			`bucket-${input.id}`,
			t.orgId,
			input.scope,
			input.bindingKey ?? '',
			now,
			now,
		)
		.run()
	const bucket = await t.db
		.prepare(
			`SELECT id FROM secret_buckets WHERE user_id = ? AND scope = ? AND binding_key = ?`,
		)
		.bind(t.orgId, input.scope, input.bindingKey ?? '')
		.first<{ id: string }>()
	const bucketId = bucket!.id
	await t.db
		.prepare(
			`INSERT INTO secret_entries (id, bucket_id, name, description, encrypted_value,
			   allowed_hosts, allowed_packages, created_at, updated_at, inject_json, source_json, kind)
			 VALUES (?, ?, ?, '', 'x', '[]', ?, ?, ?, 'null', 'null', ?)`,
		)
		.bind(
			input.id,
			bucketId,
			input.name,
			JSON.stringify(input.allowedPackages ?? []),
			now,
			now,
			input.kind ?? 'secret',
		)
		.run()
}

function sessionUser(
	request: ReturnType<Awaited<ReturnType<typeof setup>>['request']>,
) {
	return {
		request,
		mcpUser: { userId: request.actor?.userId },
	} as unknown as AuthenticatedAppUser
}

test('an account secret locked to packages can be read locally', async () => {
	const t = await setup()
	await t.db
		.prepare(`UPDATE secret_entries SET allowed_packages = ? WHERE name = ?`)
		.bind(JSON.stringify(['pkg-a', 'pkg-b']), 'databaseUrl')
		.run()
	const credentialId = await t.idOf('databaseUrl')
	const result = await t.read({
		request: t.request(t.ownerStableId, 'owner', 'owner'),
		token: token('cli-login'),
		names: ['databaseUrl'],
	})
	expect(result).toMatchObject({
		ok: false,
		refusals: [
			{
				reason: 'local_reads_off',
				approveUrl: `https://kody.example/@owner/-/credentials/${credentialId}/local-reads`,
			},
		],
	})
	const approval = await loadLocalReadsApproval({
		env: t.env,
		user: sessionUser(t.request(t.ownerStableId, 'owner', 'owner', 'session')),
		orgSlug: 'owner',
		credentialId,
	})
	expect(approval).toMatchObject({ ok: true, canChange: true, enabled: false })
})

test('a package secret is refused with the reason and no link, and its page offers the fix', async () => {
	const t = await setup()
	await insertSecret(t, {
		id: 'pkg-secret',
		name: 'wakeToken',
		scope: 'package',
		bindingKey: 'pkg-wake',
	})
	await t.grant(t.ownerStableId, 'pkg-secret', ['secret:read', 'secret:view'])
	const result = await t.read({
		request: t.request(t.ownerStableId, 'owner', 'owner'),
		token: token('cli-login'),
		names: ['wakeToken'],
	})
	expect(result).toMatchObject({
		ok: false,
		refusals: [{ reason: 'not_found', approveUrl: null }],
	})
	if (result.ok) return
	expect(result.refusals[0]?.message).toContain('package secrets')
	expect(result.refusals[0]?.message).toContain('{{secret:wakeToken}}')

	const user = sessionUser(
		t.request(t.ownerStableId, 'owner', 'owner', 'session'),
	)
	const approval = await loadLocalReadsApproval({
		env: t.env,
		user,
		orgSlug: 'owner',
		credentialId: 'pkg-secret',
	})
	expect(approval).toEqual({
		ok: false,
		name: 'wakeToken',
		message: expect.stringContaining(
			'wakeToken is a package secret. It belongs to the package pkg-wake',
		),
		fix: {
			label: 'Save as an account secret',
			href: '/@owner/-/credentials/new?kind=secret&name=wakeToken&allowedPackages=pkg-wake',
		},
		detailHref: '/@owner/-/credentials/pkg-secret',
	})
	const save = await setCredentialLocalReads({
		env: t.env,
		user,
		credentialId: 'pkg-secret',
		enabled: true,
	})
	expect(save.status).toBe(400)
	expect(await readLocalReadSetting(t.db, 'pkg-secret')).toBeNull()
})

test('a secret URL page says only Keys can be read locally', async () => {
	const t = await setup()
	await insertSecret(t, {
		id: 'url-secret',
		name: 'hookUrl',
		scope: 'user',
		kind: 'url',
	})
	await t.grant(t.ownerStableId, 'url-secret', ['secret:view'])
	const approval = await loadLocalReadsApproval({
		env: t.env,
		user: sessionUser(t.request(t.ownerStableId, 'owner', 'owner', 'session')),
		orgSlug: 'owner',
		credentialId: 'url-secret',
	})
	expect(approval).toMatchObject({
		ok: false,
		name: 'hookUrl',
		message: expect.stringContaining('only Keys can be read locally'),
		fix: null,
	})
})
