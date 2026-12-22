import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import {
	chatCreationPermissions,
	chatRoomPermissions,
} from '@kody-internal/shared/org-permissions.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import {
	parseApiToken,
	redactApiTokens,
} from '@kody-internal/shared/api-token-format.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	apiTokenScopes,
	apiTokenScopeDescriptions,
	apiTokenScopeIncludes,
	normalizeApiTokenScopes,
} from './scopes.ts'
import {
	apiTokenLifetimeAliases,
	apiTokenPolicy,
	authenticateApiToken,
	getApiTokenRecord,
	listApiTokens,
	mintApiToken,
	resolveApiTokenLifetime,
	revokeApiToken,
	rotateApiToken,
	slideApiTokenExpiry,
	touchApiToken,
} from './service.ts'

const migrationsDirectory = new URL('../../migrations/', import.meta.url)
const userId = ownerIdFromStored('stable-user-1')
const start = new Date('2026-09-30T12:00:00.000Z')
const shortLife = apiTokenLifetimeAliases.short

function createDb() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, migrationsDirectory)
	return { sqlite, db: createD1FromSqlite(sqlite) }
}

function createAuditDb() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(
		sqlite,
		new URL('../../audit-migrations/', import.meta.url),
	)
	return { sqlite, db: createD1FromSqlite(sqlite) }
}

function at(seconds: number) {
	return new Date(start.getTime() + seconds * 1000)
}

function rejection(promise: Promise<unknown>) {
	return promise.then(
		() => null,
		(thrown: unknown) => thrown,
	)
}

test('mint returns the plaintext once, stores only a hash, and authenticates', async () => {
	const { sqlite, db } = createDb()
	const minted = await mintApiToken({
		db,
		userId,
		name: '  cli  ',
		scopes: ['package:read', 'secret:use', 'package:read'],
		idleTtlSeconds: shortLife.idleTtlSeconds,
		maxLifetimeSeconds: shortLife.maxLifetimeSeconds,
		createdVia: 'api',
		now: start,
	})

	expect(minted).toMatchObject({
		name: 'cli',
		scopes: ['package:read', 'secret:use'],
		status: 'active',
		token_type: 'Bearer',
		idle_ttl_seconds: shortLife.idleTtlSeconds,
		expires_at: at(shortLife.idleTtlSeconds).toISOString(),
		max_expires_at: at(shortLife.maxLifetimeSeconds).toISOString(),
	})
	const parsed = parseApiToken(minted.token)
	expect(parsed?.tokenId).toBe(minted.id)
	const stored = sqlite
		.prepare(`SELECT token_hash FROM api_tokens WHERE id = ?`)
		.get(minted.id) as { token_hash: string }
	expect(stored.token_hash).not.toContain(parsed?.secret)
	expect(redactApiTokens(`Bearer ${minted.token}`)).toBe(
		'Bearer kody_at_[redacted]',
	)

	const auth = await authenticateApiToken({
		db,
		token: minted.token,
		now: at(60),
	})
	expect(auth.ok && auth.record.user_id).toBe(userId)

	const listed = await listApiTokens({ db, userId, now: at(60) })
	expect(listed).toHaveLength(1)
	expect(JSON.stringify(listed)).not.toContain(parsed?.secret)
	expect(JSON.stringify(listed)).not.toContain(stored.token_hash)
})

test('all Chat actions are separate, documented token scopes and round-trip through storage', async () => {
	const { db } = createDb()
	const scopes = [...chatCreationPermissions, ...chatRoomPermissions]
	for (const scope of scopes) {
		expect(apiTokenScopes).toContain(scope)
		expect(apiTokenScopeDescriptions[scope]).not.toContain('Granted `')
		expect(normalizeApiTokenScopes([scope])).toEqual([scope])
		expect(
			scopes.filter((required) => apiTokenScopeIncludes([scope], required)),
		).toEqual([scope])
	}
	await mintApiToken({
		db,
		userId,
		name: 'Chat',
		scopes,
		idleTtlSeconds: shortLife.idleTtlSeconds,
		maxLifetimeSeconds: shortLife.maxLifetimeSeconds,
		createdVia: 'api',
		now: start,
	})
	const [saved] = await listApiTokens({ db, userId, now: at(60) })
	expect(saved?.scopes).toEqual(scopes.sort())
})

test('resolveApiTokenLifetime rejects prototype keys as aliases', () => {
	expect(() => resolveApiTokenLifetime({ lifetime: 'toString' })).toThrow(
		/lifetime must be "short" or "long"/,
	)
})

test('stored tokens accept both credential scope spellings without granting unknown scopes', async () => {
	const { sqlite, db } = createDb()
	const minted = await mintApiToken({
		db,
		userId,
		name: 'compatibility',
		scopes: ['integration:read', 'secret:read_local'],
		idleTtlSeconds: shortLife.idleTtlSeconds,
		maxLifetimeSeconds: shortLife.maxLifetimeSeconds,
		createdVia: 'api',
		now: start,
	})
	const expected = ['integration:read', 'secret:read_local']
	expect(normalizeApiTokenScopes(['integration:view', 'secret:read'])).toEqual(
		expected,
	)
	expect(() => normalizeApiTokenScopes(['secret:view'])).toThrow(
		/Unknown API token scope/,
	)
	for (const scopes of [
		expected,
		['integration:view', 'secret:read', 'secret:view'],
	]) {
		sqlite
			.prepare('UPDATE api_tokens SET scopes_json = ? WHERE id = ?')
			.run(JSON.stringify(scopes), minted.id)
		const result = await authenticateApiToken({
			db,
			token: minted.token,
			now: at(60),
		})
		expect(result.ok && result.record.scopes).toEqual(expected)
	}
})

test('authentication rejects malformed, wrong-secret, expired, and revoked tokens', async () => {
	const { db } = createDb()
	const minted = await mintApiToken({
		db,
		userId,
		name: 'short',
		scopes: ['org:read'],
		idleTtlSeconds: 60,
		maxLifetimeSeconds: 60,
		createdVia: 'api',
		now: start,
	})
	const parsed = parseApiToken(minted.token)!
	const wrongSecret = `kody_at_${parsed.tokenId}_${'A'.repeat(43)}`

	expect(await authenticateApiToken({ db, token: 'nope' })).toEqual({
		ok: false,
		reason: 'malformed',
	})
	expect(
		await authenticateApiToken({ db, token: wrongSecret, now: at(1) }),
	).toEqual({ ok: false, reason: 'unknown' })
	expect(
		await authenticateApiToken({ db, token: minted.token, now: at(61) }),
	).toMatchObject({ ok: false, reason: 'expired', record: { id: minted.id } })

	expect(await revokeApiToken({ db, userId, tokenId: minted.id })).toBe(true)
	expect(
		await authenticateApiToken({ db, token: minted.token, now: at(1) }),
	).toMatchObject({ ok: false, reason: 'revoked', record: { id: minted.id } })
	expect(await revokeApiToken({ db, userId, tokenId: minted.id })).toBe(false)
})

test('use slides expiry forward, debounced, and never past the absolute expiry', async () => {
	const { db } = createDb()
	const minted = await mintApiToken({
		db,
		userId,
		name: 'sliding',
		scopes: ['job:read'],
		idleTtlSeconds: 300,
		maxLifetimeSeconds: 600,
		createdVia: 'api',
		now: start,
	})
	const load = async () =>
		(await getApiTokenRecord({ db, userId, tokenId: minted.id }))!
	const touch = async (seconds: number) => {
		const slid = slideApiTokenExpiry(await load(), at(seconds))
		return slid ? touchApiToken({ db, record: slid, now: at(seconds) }) : false
	}

	expect(await touch(200)).toBe(true)
	expect((await load()).expires_at).toBe(at(500).toISOString())
	expect((await load()).last_used_at).toBe(at(200).toISOString())

	expect(await touch(230)).toBe(false)

	expect(await touch(450)).toBe(true)
	expect((await load()).expires_at).toBe(at(600).toISOString())
	expect(
		await authenticateApiToken({ db, token: minted.token, now: at(601) }),
	).toMatchObject({ ok: false, reason: 'expired' })
})

test('a deferred touch cannot revive an expired token', async () => {
	const { db } = createDb()
	const minted = await mintApiToken({
		db,
		userId,
		name: 'deferred',
		scopes: ['org:read'],
		idleTtlSeconds: 300,
		maxLifetimeSeconds: 600,
		createdVia: 'api',
		now: start,
	})
	const record = (await getApiTokenRecord({ db, userId, tokenId: minted.id }))!
	const slid = slideApiTokenExpiry(record, at(200))!
	expect(slid.expires_at).toBe(at(500).toISOString())
	await expect(touchApiToken({ db, record: slid, now: at(301) })).resolves.toBe(
		false,
	)
	await expect(
		getApiTokenRecord({ db, userId, tokenId: minted.id }),
	).resolves.toMatchObject({
		expires_at: at(300).toISOString(),
		last_used_at: null,
	})
})

test('a token used at its minimum idle TTL keeps at least three quarters of it', async () => {
	const { db } = createDb()
	const minted = await mintApiToken({
		db,
		userId,
		name: 'minimum',
		scopes: ['job:read'],
		idleTtlSeconds: apiTokenPolicy.minIdleTtlSeconds,
		maxLifetimeSeconds: apiTokenLifetimeAliases.short.maxLifetimeSeconds,
		createdVia: 'api',
		now: start,
	})
	let record = (await getApiTokenRecord({ db, userId, tokenId: minted.id }))!
	for (let seconds = 5; seconds <= 600; seconds += 5) {
		const slid = slideApiTokenExpiry(record, at(seconds))
		if (slid) {
			await touchApiToken({ db, record: slid, now: at(seconds) })
			record = slid
		}
		expect(
			Date.parse(record.expires_at) - at(seconds).getTime(),
		).toBeGreaterThanOrEqual(apiTokenPolicy.minIdleTtlSeconds * 750)
	}
	expect(
		await authenticateApiToken({ db, token: minted.token, now: at(601) }),
	).toMatchObject({ ok: true })
})

test('rotate invalidates the old secret and keeps scopes and absolute expiry', async () => {
	const { db } = createDb()
	const minted = await mintApiToken({
		db,
		userId,
		name: 'rotating',
		scopes: ['job:write'],
		idleTtlSeconds: shortLife.idleTtlSeconds,
		maxLifetimeSeconds: shortLife.maxLifetimeSeconds,
		createdVia: 'mcp-api',
		now: start,
	})
	const rotated = await rotateApiToken({
		db,
		userId,
		tokenId: minted.id,
		now: at(30),
	})

	expect(rotated).toMatchObject({
		id: minted.id,
		scopes: ['job:write'],
		max_expires_at: minted.max_expires_at,
		rotated_at: at(30).toISOString(),
	})
	expect(rotated?.token).not.toBe(minted.token)
	expect(
		await authenticateApiToken({ db, token: minted.token, now: at(31) }),
	).toMatchObject({ ok: false, reason: 'unknown' })
	const auth = await authenticateApiToken({
		db,
		token: rotated!.token,
		now: at(31),
	})
	expect(auth.ok).toBe(true)
	expect(
		await rotateApiToken({
			db,
			userId: ownerIdFromStored('someone-else'),
			tokenId: minted.id,
		}),
	).toBeNull()
})

test('mint validates scopes, ttl bounds, org:execute access, and parent limits', async () => {
	const { db } = createDb()
	const base = {
		db,
		userId,
		name: 'bad',
		idleTtlSeconds: shortLife.idleTtlSeconds,
		maxLifetimeSeconds: shortLife.maxLifetimeSeconds,
		createdVia: 'api' as const,
		now: start,
	}

	expect(
		await rejection(mintApiToken({ ...base, scopes: ['packages:admin'] })),
	).toBeInstanceOf(McpCallerError)
	expect(await rejection(mintApiToken({ ...base, scopes: [] }))).toBeInstanceOf(
		McpCallerError,
	)
	expect(
		await rejection(
			mintApiToken({
				...base,
				scopes: ['job:read'],
				idleTtlSeconds: 5,
				maxLifetimeSeconds: 60,
			}),
		),
	).toBeInstanceOf(McpCallerError)
	const localExecute = await mintApiToken({
		...base,
		scopes: ['org:execute'],
	})
	expect(localExecute.scopes).toEqual(['org:execute'])

	const parent = {
		scopes: ['package:write', 'token:delete'] as const,
		maxExpiresAt: at(3600).toISOString(),
	}
	expect(
		await rejection(mintApiToken({ ...base, scopes: ['secret:use'], parent })),
	).toBeInstanceOf(McpCallerError)
	const child = await mintApiToken({
		...base,
		scopes: ['package:write'],
		parent,
	})
	expect(child.max_expires_at).toBe(at(3600).toISOString())
})

test('at the personal cap, mint reclaims the least recently active token and audits it', async () => {
	const { db } = createDb()
	const { sqlite: auditSqlite, db: auditDb } = createAuditDb()
	const reclaimAt = at(86_401)
	const base = {
		db,
		userId,
		scopes: ['org:read'] as const,
		createdVia: 'api' as const,
		now: start,
	}
	const longLife = apiTokenLifetimeAliases.long
	for (
		let index = 0;
		index < apiTokenPolicy.maxActiveTokensPerUser - 2;
		index++
	) {
		await mintApiToken({
			...base,
			name: `bulk-${index}`,
			idleTtlSeconds: longLife.idleTtlSeconds,
			maxLifetimeSeconds: longLife.maxLifetimeSeconds,
			now: at(3_600),
		})
	}
	const oldest = await mintApiToken({
		...base,
		name: 'oldest',
		...longLife,
	})
	const recentShort = await mintApiToken({
		...base,
		name: 'recent-short-bootstrap',
		createdVia: 'cli-bootstrap',
		idleTtlSeconds: 3_600,
		maxLifetimeSeconds: 7_200,
		now: at(86_301),
	})
	expect(
		await authenticateApiToken({
			db,
			token: recentShort.token,
			now: at(86_302),
		}),
	).toMatchObject({ ok: true })

	const next = await mintApiToken({
		...base,
		auditDb,
		name: 'after-cap',
		idleTtlSeconds: shortLife.idleTtlSeconds,
		maxLifetimeSeconds: shortLife.maxLifetimeSeconds,
		now: reclaimAt,
	})
	expect(next.status).toBe('active')
	expect(
		await getApiTokenRecord({ db, userId, tokenId: oldest.id }),
	).toMatchObject({ revoked_at: reclaimAt.toISOString() })
	const active = await listApiTokens({ db, userId, now: reclaimAt })
	expect(active).toHaveLength(apiTokenPolicy.maxActiveTokensPerUser)
	expect(active.some((token) => token.id === oldest.id)).toBe(false)
	expect(active.some((token) => token.id === next.id)).toBe(true)
	expect(active.some((token) => token.id === recentShort.id)).toBe(true)
	expect(
		auditSqlite
			.prepare('SELECT action, resource_id, details_json FROM org_audit_events')
			.all(),
	).toEqual([
		{
			action: 'token.api_token.reclaimed',
			resource_id: oldest.id,
			details_json: JSON.stringify({
				reason: 'personal_token_cap_idle',
				revoker: 'platform',
				cap: 500,
			}),
		},
	])
})

test('a mint that loses a reclaim race reselects the next idle token', async () => {
	const { db } = createDb()
	const { db: auditDb, sqlite: auditSqlite } = createAuditDb()
	const base = {
		db,
		auditDb,
		userId,
		scopes: ['org:read'],
		createdVia: 'api' as const,
		...apiTokenLifetimeAliases.long,
	}
	const oldest = await mintApiToken({ ...base, name: 'oldest', now: start })
	const nextOldest = await mintApiToken({
		...base,
		name: 'next-oldest',
		now: at(1),
	})
	const now = at(86_402)
	for (let i = 2; i < apiTokenPolicy.maxActiveTokensPerUser; i++) {
		await mintApiToken({ ...base, name: `recent-${i}`, now })
	}
	const batch = db.batch.bind(db)
	const race = vi
		.spyOn(db, 'batch')
		.mockImplementationOnce(async (statements) => {
			await mintApiToken({ ...base, name: 'competing-mint', now })
			return batch(statements)
		})
	try {
		await expect(
			mintApiToken({ ...base, name: 'retrying-mint', now }),
		).resolves.toMatchObject({ status: 'active' })
	} finally {
		race.mockRestore()
	}
	expect(await listApiTokens({ db, userId, now })).toHaveLength(500)
	expect(
		auditSqlite.prepare('SELECT resource_id FROM org_audit_events').all(),
	).toEqual([{ resource_id: oldest.id }, { resource_id: nextOldest.id }])
})

test('a full profile pool refuses minting rather than reclaim a recently used token', async () => {
	const { db } = createDb()
	const { db: auditDb } = createAuditDb()
	const profileId = 'profile-test'
	await db
		.prepare(
			`INSERT INTO profiles (
				id, org_id, acting_user_id, name, depth, created_by_user_id, created_at, updated_at
			) VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
		)
		.bind(
			profileId,
			userId,
			userId,
			profileId,
			userId,
			start.toISOString(),
			start.toISOString(),
		)
		.run()
	const base = {
		db,
		auditDb,
		userId,
		profileId,
		scopes: ['org:read'],
		createdVia: 'api' as const,
		...shortLife,
	}
	for (
		let index = 0;
		index < apiTokenPolicy.maxActiveProfileTokensPerUser;
		index++
	) {
		await mintApiToken({ ...base, name: `profile-token-${index}`, now: start })
	}
	await expect(
		mintApiToken({ ...base, name: 'over-cap', now: at(1) }),
	).rejects.toThrow(/500 active profile token cap/)
	expect(await listApiTokens({ db, userId, now: at(1) })).toHaveLength(
		apiTokenPolicy.maxActiveProfileTokensPerUser,
	)
})

test('reclaim never revokes the caller token even when it is soonest to expire', async () => {
	const { db } = createDb()
	const caller = await mintApiToken({
		db,
		userId,
		name: 'caller',
		scopes: ['token:delete', 'org:read'],
		idleTtlSeconds: 88_000,
		maxLifetimeSeconds: 90_000,
		createdVia: 'api',
		now: start,
	})
	for (
		let index = 0;
		index < apiTokenPolicy.maxActiveTokensPerUser - 1;
		index++
	) {
		await mintApiToken({
			db,
			userId,
			name: `other-${index}`,
			scopes: ['org:read'],
			idleTtlSeconds: apiTokenLifetimeAliases.long.idleTtlSeconds,
			maxLifetimeSeconds: apiTokenLifetimeAliases.long.maxLifetimeSeconds,
			createdVia: 'api',
			now: start,
		})
	}

	const next = await mintApiToken({
		db,
		userId,
		name: 'protected-mint',
		auditDb: createAuditDb().db,
		scopes: ['org:read'],
		idleTtlSeconds: shortLife.idleTtlSeconds,
		maxLifetimeSeconds: shortLife.maxLifetimeSeconds,
		createdVia: 'api',
		excludeTokenId: caller.id,
		now: at(86_401),
	})
	expect(next.status).toBe('active')
	expect(
		await getApiTokenRecord({ db, userId, tokenId: caller.id }),
	).toMatchObject({ revoked_at: null })
	const active = await listApiTokens({ db, userId, now: at(86_401) })
	expect(active.some((token) => token.id === caller.id)).toBe(true)
	expect(active).toHaveLength(apiTokenPolicy.maxActiveTokensPerUser)
})

test('minting above the personal cap either reclaims every needed slot or none', async () => {
	const { sqlite, db } = createDb()
	const { sqlite: auditSqlite, db: auditDb } = createAuditDb()
	const later = at(86_401)
	const base = {
		db,
		auditDb,
		userId,
		scopes: ['org:read'] as const,
		createdVia: 'api' as const,
		...apiTokenLifetimeAliases.long,
	}
	const idle = await mintApiToken({ ...base, name: 'idle', now: start })
	const recent = await mintApiToken({ ...base, name: 'recent', now: at(60) })
	sqlite
		.prepare(
			`WITH RECURSIVE cap(n) AS (
			SELECT 1 UNION ALL SELECT n + 1 FROM cap WHERE n < 499
		)
		INSERT INTO api_tokens (
			id, user_id, org_id, org_binding, name, token_hash, scopes_json,
			idle_ttl_seconds, expires_at, max_expires_at, created_via, created_at, updated_at
		)
		SELECT 'fixture-' || n, user_id, org_id, org_binding, name, 'fixture-hash-' || n,
			scopes_json, idle_ttl_seconds, expires_at, max_expires_at, created_via,
			created_at, updated_at
		FROM api_tokens CROSS JOIN cap WHERE id = ?`,
		)
		.run(recent.id)
	const audits = auditSqlite.prepare(
		'SELECT resource_id FROM org_audit_events ORDER BY resource_id',
	)
	await expect(
		mintApiToken({ ...base, name: 'refused', now: later }),
	).rejects.toThrow(/500 active API token cap/)
	expect(
		await getApiTokenRecord({ db, userId, tokenId: idle.id }),
	).toMatchObject({ revoked_at: null })
	expect(audits.all()).toEqual([])
	expect(await listApiTokens({ db, userId, now: later })).toHaveLength(501)

	sqlite
		.prepare('UPDATE api_tokens SET created_at = ? WHERE id = ?')
		.run(start.toISOString(), recent.id)
	const minted = await mintApiToken({
		...base,
		name: 'replacement',
		now: later,
	})
	const active = await listApiTokens({ db, userId, now: later })
	expect(active).toHaveLength(500)
	expect(active.some(({ id }) => id === minted.id)).toBe(true)
	expect(audits.all()).toEqual(
		[idle.id, recent.id].sort().map((resource_id) => ({ resource_id })),
	)
})

test('reclaim protects a recently rotated token even if its expiry is sooner', async () => {
	const { db } = createDb()
	const longLife = apiTokenLifetimeAliases.long
	for (
		let index = 0;
		index < apiTokenPolicy.maxActiveTokensPerUser - 2;
		index++
	) {
		await mintApiToken({
			db,
			userId,
			name: `bulk-${index}`,
			scopes: ['org:read'],
			idleTtlSeconds: longLife.idleTtlSeconds,
			maxLifetimeSeconds: longLife.maxLifetimeSeconds,
			createdVia: 'api',
			now: at(3_600),
		})
	}
	const aged = await mintApiToken({
		db,
		userId,
		name: 'aged-then-rotated',
		scopes: ['org:read'],
		idleTtlSeconds: 90_000,
		maxLifetimeSeconds: 100_000,
		createdVia: 'api',
		now: start,
	})
	const soon = await mintApiToken({
		db,
		userId,
		name: 'soon',
		scopes: ['org:read'],
		...longLife,
		createdVia: 'api',
		now: start,
	})
	const rotated = await rotateApiToken({
		db,
		userId,
		tokenId: aged.id,
		now: at(86_400),
	})
	expect(rotated?.expires_at).toBe(at(100_000).toISOString())

	const next = await mintApiToken({
		db,
		userId,
		name: 'after-cap',
		auditDb: createAuditDb().db,
		scopes: ['org:read'],
		idleTtlSeconds: shortLife.idleTtlSeconds,
		maxLifetimeSeconds: shortLife.maxLifetimeSeconds,
		createdVia: 'api',
		now: at(86_401),
	})
	expect(next.status).toBe('active')
	expect(
		await getApiTokenRecord({ db, userId, tokenId: soon.id }),
	).toMatchObject({ revoked_at: at(86_401).toISOString() })
	expect(
		await getApiTokenRecord({ db, userId, tokenId: aged.id }),
	).toMatchObject({ revoked_at: null })
})

test('mint prunes long-dead rows before reclaim', async () => {
	const { sqlite, db } = createDb()
	const base = {
		db,
		userId,
		name: 'bulk',
		scopes: ['org:read'],
		idleTtlSeconds: 60,
		maxLifetimeSeconds: 120,
		createdVia: 'api' as const,
	}
	for (let index = 0; index < 3; index++) {
		await mintApiToken({ ...base, name: `dead-${index}`, now: start })
	}

	const later = at(apiTokenPolicy.inactiveRetentionSeconds + 2 * 86_400)
	await mintApiToken({
		...base,
		name: 'survivor',
		idleTtlSeconds: shortLife.idleTtlSeconds,
		maxLifetimeSeconds: shortLife.maxLifetimeSeconds,
		now: later,
	})
	const remaining = sqlite
		.prepare(`SELECT COUNT(*) AS count FROM api_tokens WHERE user_id = ?`)
		.get(userId) as { count: number }
	expect(remaining.count).toBe(1)
})

test('a token row with a blank org_id fails closed instead of using user_id', async () => {
	const { sqlite, db } = createDb()
	const minted = await mintApiToken({
		db,
		userId,
		name: 'bound',
		scopes: ['org:read'],
		idleTtlSeconds: shortLife.idleTtlSeconds,
		maxLifetimeSeconds: shortLife.maxLifetimeSeconds,
		createdVia: 'api',
		now: start,
	})
	expect(minted.org_id).toBe(userId)

	const teamOrgId = ownerIdFromStored('org-team-token')
	const team = await mintApiToken({
		db,
		userId,
		orgId: `  ${teamOrgId}  `,
		name: 'team',
		scopes: ['org:read'],
		idleTtlSeconds: shortLife.idleTtlSeconds,
		maxLifetimeSeconds: shortLife.maxLifetimeSeconds,
		createdVia: 'api',
		now: start,
	})
	expect(team.org_id).toBe(teamOrgId)
	expect(
		(await getApiTokenRecord({ db, userId, tokenId: team.id }))?.org_id,
	).toBe(teamOrgId)

	// Schema stores org_id NOT NULL; blank strings still fail closed in mapRow.
	sqlite
		.prepare(`UPDATE api_tokens SET org_id = '   ' WHERE id = ?`)
		.run(minted.id)
	await expect(
		getApiTokenRecord({ db, userId, tokenId: minted.id }),
	).rejects.toThrow(/org_id is required/)
	await expect(
		authenticateApiToken({ db, token: minted.token, now: at(1) }),
	).rejects.toThrow(/org_id is required/)
	await expect(listApiTokens({ db, userId, now: at(1) })).rejects.toThrow(
		/org_id is required/,
	)
})

test('org-permission scopes do not imply a write-to-read hierarchy', () => {
	expect(apiTokenScopeIncludes(['package:write'], 'package:read')).toBe(false)
	expect(apiTokenScopeIncludes(['package:read'], 'package:write')).toBe(false)
	expect(apiTokenScopeIncludes(['secret:write'], 'package:read')).toBe(false)
	expect(apiTokenScopeIncludes(['org:execute'], 'org:execute')).toBe(true)
})
