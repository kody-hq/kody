/**
 * Temporary hosts, packages, and placement parts on a Key: only the item a
 * change added expires, later edits stay, and a read never returns an expired
 * item even when the scheduled sweep has not run.
 */
import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import {
	createAuditTestDb,
	createTestOrgAuditWriter,
} from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { setCredentialPlacement } from '#app/credential-placement-mutation.ts'
import { setCredentialHosts } from '#app/credential-host-mutation.ts'
import {
	getIntegrationFillPlacement,
	getJoinedIntegrationByName,
} from '#worker/integrations/repo.ts'
import { setIntegrationUsage } from '#worker/integrations/service.ts'
import { approveCredentialPlacement } from '#app/credential-placement-approval.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { secretSetCapability } from '#mcp/capabilities/secrets/secret-set.ts'
import { credentialUpdateCapability } from '#mcp/capabilities/secrets/credential-update.ts'
import {
	findSecret,
	setSecretAllowedHosts,
	setSecretAllowedPackages,
	setSecretsAllowedPackages,
} from '#worker/secrets/service.ts'
import { updateCredentialFields } from './credential-fields.ts'
import { resolveEffectiveFillPlacement } from './fill-placement-enforcement.ts'
import { readFillPlacementOptIn } from './fill-placement-opt-ins.ts'
import {
	endUnknownPlacementGrantsStatement,
	listTemporaryGrants,
	parseTemporaryExpiresAt,
	settleExpiredTemporaryGrants,
	sweepExpiredTemporaryGrants,
	temporaryListGrantStatements,
} from './temporary-grants.ts'

const now = '2026-10-12T00:00:00.000Z'
const inOneHour = () => new Date(Date.now() + 60 * 60 * 1000).toISOString()

async function setup() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const ownerId = testStableUserIdFromEmail('owner@example.com')
	await db
		.prepare(
			`INSERT INTO users (id, username, email, password_hash, created_at, updated_at, stable_user_id)
			 VALUES (1, 'owneruser', 'owneruser@example.com', 'h', ?, ?, ?)`,
		)
		.bind(now, now, ownerId)
		.run()
	await provisionPersonalOrg(db, {
		stableUserId: ownerId,
		username: 'owneruser',
		createdAt: now,
	})
	const env = {
		APP_DB: db,
		AUDIT_DB: createAuditTestDb(),
		...createInMemoryUserMeterEnv().env,
		SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
	} as unknown as Env
	const owner = {
		env,
		openApiPrincipal: { kind: 'mcp' } as const,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://heykody.dev',
			user: {
				userId: personIdFromStored(ownerId),
				email: 'owneruser@example.com',
				displayName: 'owneruser',
				username: 'owneruser',
			},
			orgBinding: {
				org: { id: ownerIdFromStored(ownerId), slug: 'owneruser' },
				role: 'owner',
			},
		}),
	}
	const user = {
		request: owner.callerContext.request,
		mcpUser: owner.callerContext.user,
	} as never
	await secretSetCapability.handler(
		{
			scope: 'user',
			name: 'apiKey',
			value: 'sk_value',
		} as never,
		owner,
	)
	const orgId = ownerIdFromStored(ownerId)
	await setSecretAllowedHosts({
		env,
		userId: orgId,
		name: 'apiKey',
		scope: 'user',
		allowedHosts: ['api.example.com'],
		removedHosts: [],
		audit: null,
	})
	const find = () =>
		findSecret({ env, userId: orgId, name: 'apiKey', scope: 'user' })
	const credentialId = (await find()).credentialId!
	/** Moves every live grant into the past, as if its time had come. */
	const expireAll = () =>
		db
			.prepare(
				`UPDATE credential_temporary_grants SET expires_at = '2000-01-01T00:00:00.000Z'
				 WHERE ended_at IS NULL`,
			)
			.run()
	const grants = async () =>
		(
			await db
				.prepare(
					`SELECT dimension, value, end_reason FROM credential_temporary_grants
					 ORDER BY created_at, dimension, value`,
				)
				.all<{ dimension: string; value: string; end_reason: string | null }>()
		).results
	const stored = () =>
		db
			.prepare(
				`SELECT allowed_hosts, allowed_packages, placement_json, placement_origin
				 FROM secret_entries WHERE id = ?`,
			)
			.bind(credentialId)
			.first<{
				allowed_hosts: string
				allowed_packages: string
				placement_json: string | null
				placement_origin: string | null
			}>()
	const expiryAudits = async () =>
		(
			await db
				.prepare(`SELECT payload_json FROM org_audit_outbox`)
				.all<{ payload_json: string }>()
		).results
			.map((row) => JSON.parse(row.payload_json) as { action: string })
			.filter((row) => row.action === 'credential.temporary_grant_expired')
	const placement = (value: object, expiresAt?: string) =>
		setCredentialPlacement({
			env,
			user,
			body: {
				credentialId,
				placement: value,
				...(expiresAt ? { expiresAt } : {}),
			},
		})
	const hosts = (value: Array<string>, expiresAt?: string) =>
		setCredentialHosts({
			env,
			user,
			body: { credentialId, hosts: value, ...(expiresAt ? { expiresAt } : {}) },
		})
	return {
		db,
		env,
		owner,
		user,
		orgId,
		credentialId,
		find,
		expireAll,
		grants,
		stored,
		expiryAudits,
		placement,
		hosts,
	}
}

test('a temporary body placement stops at its expiration without the sweep', async () => {
	const t = await setup()
	const before = await t.stored()
	expect(
		await t.placement({ headers: true, body: true }, inOneHour()),
	).toMatchObject({
		data: { ok: true, changed: true },
	})
	expect(await t.grants()).toEqual([
		{ dimension: 'placement', value: 'body', end_reason: null },
	])
	expect(
		(await listTemporaryGrants(t.db, [t.credentialId])).get(t.credentialId),
	).toMatchObject([{ dimension: 'placement', value: 'body' }])
	const allowed = async () => {
		const found = await t.find()
		return await resolveEffectiveFillPlacement({
			db: t.db,
			credentialId: found.credentialId,
			stored: found.placement,
		})
	}
	expect(await allowed()).toEqual({ headers: true, body: true })

	await t.expireAll()
	// No sweep ran: the read itself drops the expired part.
	expect(await allowed()).toEqual({ headers: true })
	expect(await readFillPlacementOptIn(t.db, t.credentialId)).toEqual({
		query: false,
		path: false,
		body: false,
	})
	expect(await t.stored()).toEqual(before)
	expect(await t.grants()).toEqual([
		{ dimension: 'placement', value: 'body', end_reason: 'expired' },
	])
	expect(await t.expiryAudits()).toHaveLength(1)

	// Settling again changes nothing and audits nothing.
	expect(await settleExpiredTemporaryGrants(t.db, [t.credentialId])).toBe(0)
	expect(await sweepExpiredTemporaryGrants(t.db)).toBe(0)
	expect(await t.expiryAudits()).toHaveLength(1)
})

test('expiry removes only the temporary part and keeps later placement edits', async () => {
	const t = await setup()
	await t.placement({ headers: true, body: true }, inOneHour())
	await t.placement({ headers: true, body: true, query: true })
	expect(await t.grants()).toEqual([
		{ dimension: 'placement', value: 'body', end_reason: null },
	])
	await t.expireAll()
	const found = await t.find()
	expect(found.placement).toEqual({ headers: true, query: true })
	expect(found.placementOrigin).toBe('owner')
	expect(await readFillPlacementOptIn(t.db, t.credentialId)).toEqual({
		query: true,
		path: false,
		body: false,
	})
})

test('removing a temporary part ends its grant, so adding it again stays', async () => {
	const t = await setup()
	await t.placement({ headers: true, body: true }, inOneHour())
	await t.placement({ headers: true })
	expect(await t.grants()).toEqual([
		{ dimension: 'placement', value: 'body', end_reason: 'removed' },
	])
	await t.placement({ headers: true, body: true })
	await t.expireAll()
	expect((await t.find()).placement).toEqual({ headers: true, body: true })
	expect(await sweepExpiredTemporaryGrants(t.db)).toBe(0)
})

test('an approval link can grant a part that expires', async () => {
	const t = await setup()
	expect(
		await approveCredentialPlacement({
			env: t.env,
			user: t.user,
			names: ['apiKey'],
			parts: ['body'],
			expiresAt: inOneHour(),
		}),
	).toMatchObject({ data: { ok: true, approved: ['apiKey'] } })
	expect((await t.find()).placement).toEqual({ headers: true, body: true })
	await t.expireAll()
	expect((await t.find()).placement).toEqual({ headers: true })
})

test('a part that code already listed expires through the opt-in alone', async () => {
	const t = await setup()
	await credentialUpdateCapability.handler(
		{
			credential_id: t.credentialId,
			placement: { headers: true, query: true },
		},
		t.owner,
	)
	const before = await t.stored()
	// Saving the same placement is the owner opt-in, here with an expiration.
	expect(
		await t.placement({ headers: true, query: true }, inOneHour()),
	).toMatchObject({ data: { ok: true, changed: false } })
	expect(await readFillPlacementOptIn(t.db, t.credentialId)).toMatchObject({
		query: true,
	})
	await t.expireAll()
	await t.find()
	expect(await readFillPlacementOptIn(t.db, t.credentialId)).toMatchObject({
		query: false,
	})
	expect(await t.stored()).toMatchObject({
		placement_json: before!.placement_json,
		placement_origin: before!.placement_origin,
	})
})

test('a placement cannot be left with temporary parts only', async () => {
	const t = await setup()
	expect(await t.placement({ body: true }, inOneHour())).toMatchObject({
		status: 400,
	})
	await t.placement({ headers: true, body: true }, inOneHour())
	expect(await t.placement({ body: true })).toMatchObject({ status: 400 })
	expect((await t.find()).placement).toEqual({ headers: true, body: true })
})

test('choosing every request part with an expiration still expires the added parts', async () => {
	const t = await setup()
	const before = await t.stored()
	// The editor sends null when all four parts are ticked.
	expect(await t.placement(null as never, inOneHour())).toMatchObject({
		data: { ok: true, changed: true },
	})
	expect((await t.grants()).map((grant) => grant.value).sort()).toEqual([
		'body',
		'path',
		'query',
	])
	await t.expireAll()
	expect((await t.find()).placement).toEqual({ headers: true })
	expect(await t.stored()).toEqual(before)
})

test('parts added by separate temporary changes restore the origin once all expire', async () => {
	const t = await setup()
	const before = await t.stored()
	await t.placement({ headers: true, body: true }, inOneHour())
	await t.placement({ headers: true, body: true, query: true }, inOneHour())
	await t.expireAll()
	await t.find()
	expect(await t.stored()).toEqual(before)
})

test('opting in to a part code listed cannot leave temporary parts only', async () => {
	const t = await setup()
	await credentialUpdateCapability.handler(
		{ credential_id: t.credentialId, placement: { body: true } },
		t.owner,
	)
	expect(await t.placement({ body: true }, inOneHour())).toMatchObject({
		status: 400,
	})
	expect(await t.grants()).toEqual([])
})

test('a part without its owner opt-in does not count as the part that stays', async () => {
	const t = await setup()
	// Code lists query, but the owner never opted in, so a fill cannot use it.
	await credentialUpdateCapability.handler(
		{ credential_id: t.credentialId, placement: { query: true } },
		t.owner,
	)
	expect(
		await approveCredentialPlacement({
			env: t.env,
			user: t.user,
			names: ['apiKey'],
			parts: ['body'],
			expiresAt: inOneHour(),
		}),
	).not.toMatchObject({ data: { approved: ['apiKey'] } })
	expect(await t.grants()).toEqual([])
})

test('a grant covers only what the stored list lacks when the write commits', async () => {
	const t = await setup()
	const { before, after } = temporaryListGrantStatements({
		db: t.db,
		credential: t.credentialId,
		dimension: 'host',
		// Someone else already saved api.example.com for good.
		values: ['api.example.com', 'new.example.com'],
		temporary: { expiresAt: inOneHour() },
	})
	await before.run()
	expect(await t.grants()).toEqual([
		{ dimension: 'host', value: 'new.example.com', end_reason: null },
	])
	// The write matched no row, so the grant goes too.
	await after.run()
	expect(await t.grants()).toEqual([])
})

test('a write settles every due grant, past one page', async () => {
	const t = await setup()
	const extra = Array.from(
		{ length: 201 },
		(_, index) => `h${index}.example.com`,
	)
	await t.db
		.prepare(`UPDATE secret_entries SET allowed_hosts = ? WHERE id = ?`)
		.bind(JSON.stringify(['api.example.com', ...extra]), t.credentialId)
		.run()
	await t.db.batch(
		extra.map((host, index) =>
			t.db
				.prepare(
					`INSERT INTO credential_temporary_grants (id, credential_id, dimension, value, expires_at, created_at)
					 VALUES (?, ?, 'host', ?, '2000-01-01T00:00:00.000Z', ?)`,
				)
				.bind(`g${index}`, t.credentialId, host, now),
		),
	)
	await setSecretAllowedHosts({
		env: t.env,
		userId: t.orgId,
		name: 'apiKey',
		scope: 'user',
		allowedHosts: ['kept.example.com'],
		removedHosts: [],
		audit: null,
	})
	expect(JSON.parse((await t.stored())!.allowed_hosts)).toEqual([
		'api.example.com',
		'kept.example.com',
	])
	expect((await t.grants()).every((grant) => grant.end_reason)).toBe(true)
})

test('a temporary host expires and hosts added later stay', async () => {
	const t = await setup()
	expect(
		await t.hosts(['api.example.com', 'temp.example.com'], inOneHour()),
	).toMatchObject({ data: { ok: true, changed: true } })
	// The host that was already allowed is not temporary.
	expect(await t.grants()).toEqual([
		{ dimension: 'host', value: 'temp.example.com', end_reason: null },
	])
	await t.hosts(['api.example.com', 'temp.example.com', 'later.example.com'])
	expect((await t.find()).allowedHosts).toContain('temp.example.com')
	await t.expireAll()
	expect((await t.find()).allowedHosts.sort()).toEqual([
		'api.example.com',
		'later.example.com',
	])
	expect(await t.expiryAudits()).toHaveLength(1)
})

test('a host approval can expire, and removing the host first ends the grant', async () => {
	const t = await setup()
	const temporary = { expiresAt: inOneHour() }
	await setSecretAllowedHosts({
		env: t.env,
		userId: t.orgId,
		name: 'apiKey',
		scope: 'user',
		allowedHosts: ['hooks.example.com'],
		removedHosts: [],
		audit: null,
		temporary,
	})
	expect(await t.grants()).toEqual([
		{ dimension: 'host', value: 'hooks.example.com', end_reason: null },
	])
	await t.hosts(['api.example.com'])
	await t.hosts(['api.example.com', 'hooks.example.com'])
	await t.expireAll()
	expect((await t.find()).allowedHosts.sort()).toEqual([
		'api.example.com',
		'hooks.example.com',
	])
	expect(await t.grants()).toEqual([
		{ dimension: 'host', value: 'hooks.example.com', end_reason: 'removed' },
	])
})

test('a temporary first package expires back to the empty list', async () => {
	const t = await setup()
	const temporary = { expiresAt: inOneHour() }
	const packages = (allowedPackages: Array<string>, withExpiry = false) =>
		setSecretAllowedPackages({
			env: t.env,
			userId: t.orgId,
			name: 'apiKey',
			scope: 'user',
			allowedPackages,
			audit: null,
			temporary: withExpiry ? temporary : null,
		})
	await packages(['pkg-temp'], true)
	expect((await t.find()).allowedPackages).toEqual(['pkg-temp'])
	await t.expireAll()
	// Empty again, so self-authored and adopted packages are allowed as before.
	expect((await t.find()).allowedPackages).toEqual([])
	expect((await t.stored())!.allowed_packages).toBe('[]')

	await packages(['pkg-temp'], true)
	await packages(['pkg-temp', 'pkg-later'])
	await t.expireAll()
	expect((await t.find()).allowedPackages).toEqual(['pkg-later'])
})

test('a change without an expiration records no grant', async () => {
	const t = await setup()
	await t.placement({ headers: true, body: true })
	await t.hosts(['api.example.com', 'more.example.com'])
	expect(await t.grants()).toEqual([])
	expect(await sweepExpiredTemporaryGrants(t.db)).toBe(0)
})

test('the scheduled sweep settles due grants across secrets', async () => {
	const t = await setup()
	await t.hosts(['api.example.com', 'temp.example.com'], inOneHour())
	await t.placement({ headers: true, body: true }, inOneHour())
	await t.expireAll()
	expect(await sweepExpiredTemporaryGrants(t.db)).toBe(2)
	expect(await t.stored()).toMatchObject({
		allowed_hosts: '["api.example.com"]',
		placement_json: '{"headers":true}',
	})
})

test('an expiration must be a future time within a year', () => {
	const at = Date.parse('2026-12-28T00:00:00.000Z')
	expect(parseTemporaryExpiresAt(null, at)).toBeNull()
	expect(parseTemporaryExpiresAt('', at)).toBeNull()
	expect(parseTemporaryExpiresAt('2026-12-28T01:00:00Z', at)).toBe(
		'2026-12-28T01:00:00.000Z',
	)
	expect(() => parseTemporaryExpiresAt('soon', at)).toThrow('valid time')
	expect(() => parseTemporaryExpiresAt('2026-12-27T00:00:00Z', at)).toThrow(
		'in the future',
	)
	expect(() => parseTemporaryExpiresAt('2028-06-01T00:00:00Z', at)).toThrow(
		'one year',
	)
})

async function setupConnection() {
	const t = await setup()
	await t.db
		.prepare(
			`INSERT INTO user_oauth_apps (user_id, slug, provider, client_id, token_url, api_base_url, flow)
			 VALUES (?, 'files', 'files', 'client', 'https://auth.example.com/token', 'https://files.example.com', 'pkce')`,
		)
		.bind(t.orgId)
		.run()
	await t.db
		.prepare(
			`INSERT INTO user_integrations (
				id, user_id, name, app_slug, required_hosts_json, access_token_encrypted,
				connected_at, updated_at
			) VALUES ('conn-1', ?, 'files', 'files', '["files.example.com","auth.example.com"]', 'ct', ?, ?)`,
		)
		.bind(t.orgId, now, now)
		.run()
	const connection = async () =>
		(await getJoinedIntegrationByName({
			db: t.db,
			userId: t.orgId,
			name: 'files',
		}))!.connection
	const usage = (packages: Array<string>, expiresAt?: string) =>
		setIntegrationUsage({
			env: t.env,
			userId: t.orgId,
			name: 'files',
			usageMode: packages.length > 0 ? 'packages' : 'any',
			allowedPackageIds: packages,
			audit: null,
			temporary: expiresAt ? { expiresAt } : null,
		})
	const hosts = (value: Array<string>, expiresAt?: string) =>
		setCredentialHosts({
			env: t.env,
			user: t.user,
			body: {
				credentialId: 'conn-1',
				hosts: value,
				...(expiresAt ? { expiresAt } : {}),
			},
		})
	const placement = (value: object, expiresAt?: string) =>
		setCredentialPlacement({
			env: t.env,
			user: t.user,
			body: {
				credentialId: 'conn-1',
				placement: value,
				...(expiresAt ? { expiresAt } : {}),
			},
		})
	return { ...t, connection, usage, hosts, placement }
}

test('a temporary site on a connected account expires and later sites stay', async () => {
	const t = await setupConnection()
	expect(await t.hosts(['temp.example.com'], inOneHour())).toMatchObject({
		data: { ok: true, changed: true },
	})
	// The app's own hosts are never temporary.
	expect(await t.grants()).toEqual([
		{ dimension: 'host', value: 'temp.example.com', end_reason: null },
	])
	await t.hosts(['temp.example.com', 'later.example.com'])
	await t.expireAll()
	expect((await t.connection()).requiredHosts.sort()).toEqual([
		'auth.example.com',
		'files.example.com',
		'later.example.com',
	])
	expect(await t.expiryAudits()).toHaveLength(1)
})

test('a temporary placement part on a connected account expires on the next fill read', async () => {
	const t = await setupConnection()
	expect(await t.placement({ headers: true })).toMatchObject({
		data: { ok: true },
	})
	expect(
		await t.placement({ headers: true, body: true }, inOneHour()),
	).toMatchObject({ data: { ok: true, changed: true } })
	expect(await t.grants()).toEqual([
		{ dimension: 'placement', value: 'body', end_reason: null },
	])
	expect(await readFillPlacementOptIn(t.db, 'conn-1')).toMatchObject({
		body: true,
	})
	await t.expireAll()
	expect(
		await getIntegrationFillPlacement({
			db: t.db,
			userId: t.orgId,
			name: 'files',
		}),
	).toEqual({ headers: true })
	expect(await readFillPlacementOptIn(t.db, 'conn-1')).toMatchObject({
		body: false,
	})
})

test('a temporary first package on a connected account expires back to any package', async () => {
	const t = await setupConnection()
	await t.usage(['pkg-temp'], inOneHour())
	expect(await t.connection()).toMatchObject({
		usageMode: 'packages',
		allowedPackageIds: ['pkg-temp'],
	})
	await t.expireAll()
	expect(await t.connection()).toMatchObject({
		usageMode: 'any',
		allowedPackageIds: [],
	})
})

test('a temporary package on a connected account leaves the packages kept and added later', async () => {
	const t = await setupConnection()
	await t.usage(['pkg-kept'])
	await t.usage(['pkg-kept', 'pkg-temp'], inOneHour())
	expect(await t.grants()).toEqual([
		{ dimension: 'package', value: 'pkg-temp', end_reason: null },
	])
	await t.usage(['pkg-kept', 'pkg-temp', 'pkg-later'])
	await t.expireAll()
	expect(await t.connection()).toMatchObject({
		usageMode: 'packages',
		allowedPackageIds: ['pkg-kept', 'pkg-later'],
	})
})

test('overlapping temporary packages on a connected account still expire back to any package', async () => {
	const t = await setupConnection()
	await t.usage(['pkg-a'], inOneHour())
	await t.usage(['pkg-a', 'pkg-b'], inOneHour())
	await t.db
		.prepare(
			`UPDATE credential_temporary_grants SET expires_at = '2000-01-01T00:00:00.000Z'
			 WHERE value = 'pkg-a'`,
		)
		.run()
	expect(await t.connection()).toMatchObject({
		usageMode: 'packages',
		allowedPackageIds: ['pkg-b'],
	})
	await t.expireAll()
	expect(await t.connection()).toMatchObject({
		usageMode: 'any',
		allowedPackageIds: [],
	})
})

test('an approval built from a list read before expiry does not bring the package back', async () => {
	const t = await setup()
	await setSecretAllowedPackages({
		env: t.env,
		userId: t.orgId,
		name: 'apiKey',
		scope: 'user',
		allowedPackages: ['pkg-temp'],
		audit: null,
		temporary: { expiresAt: inOneHour() },
	})
	const read = (await t.find()).allowedPackages
	await t.expireAll()
	await expect(
		setSecretsAllowedPackages({
			env: t.env,
			userId: t.orgId,
			scope: 'user',
			audit: null,
			updates: [
				{
					name: 'apiKey',
					allowedPackages: [...read, 'pkg-new'],
					previousPackages: read,
				},
			],
		}),
	).rejects.toThrow('Credential changed')
	expect((await t.find()).allowedPackages).toEqual([])
})

test('an update checked against a placement that has since expired is refused', async () => {
	const t = await setup()
	await t.placement({ headers: true, body: true }, inOneHour())
	const checked = (await t.find()).placement
	await t.expireAll()
	await expect(
		updateCredentialFields({
			db: t.db,
			orgId: t.orgId,
			credentialId: t.credentialId,
			update: { placement: checked },
			audit: createTestOrgAuditWriter(),
			expectedPlacement: checked,
		}),
	).rejects.toThrow('Credential changed')
	expect((await t.find()).placement).toEqual({ headers: true })
})

test('a save that writes no placement leaves a grant on a part it did not save', async () => {
	const t = await setup()
	await t.placement({ headers: true, body: true }, inOneHour())
	// As if body was added after this saver read a headers-only placement.
	await endUnknownPlacementGrantsStatement({
		db: t.db,
		credentialId: t.credentialId,
		known: [],
		parts: ['headers'],
	}).run()
	await t.expireAll()
	expect((await t.find()).placement).toEqual({ headers: true })
})

test('a same-placement save is refused when the placement changed after its read', async () => {
	const t = await setup()
	await t.placement({ headers: true })
	const batch = t.db.batch.bind(t.db)
	let raced = false
	// The first batch is the same-placement save; the other save lands first.
	t.db.batch = (async (statements: Array<D1PreparedStatement>) => {
		if (!raced) {
			raced = true
			await t.placement({ headers: true, body: true }, inOneHour())
		}
		return batch(statements)
	}) as typeof t.db.batch
	expect(await t.placement({ headers: true })).toMatchObject({
		data: { ok: false, error: expect.stringContaining('Credential changed') },
	})
	t.db.batch = batch
	expect((await t.find()).placement).toEqual({ headers: true, body: true })
	await t.expireAll()
	expect((await t.find()).placement).toEqual({ headers: true })
})
