import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { parseApiToken } from '@kody-internal/shared/api-token-format.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	cliBootstrapCodePrefix,
	cliCredentialBootstrapNarrowScopes,
	cliCredentialBootstrapPolicy,
	mintCliCredentialBootstrap,
	parseCliBootstrapCode,
	redeemCliCredentialBootstrap,
} from './cli-credential-bootstrap.ts'
import {
	apiTokenLifetimeAliases,
	apiTokenPolicy,
	authenticateApiToken,
	listApiTokens,
	mintApiToken,
} from './service.ts'

const migrationsDirectory = new URL('../../migrations/', import.meta.url)
const userId = ownerIdFromStored('stable-user-bootstrap-1')
const start = new Date('2026-10-01T12:00:00.000Z')
/** ADR 0056 / kody login: 14-day idle, 90-day absolute max. */
const loginIdleTtlSeconds = 14 * 24 * 60 * 60
const loginMaxLifetimeSeconds = 90 * 24 * 60 * 60
const shortIdleTtlSeconds = 60 * 60
const shortMaxLifetimeSeconds = 24 * 60 * 60

function createDb() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, migrationsDirectory)
	sqlite
		.prepare(
			`INSERT INTO users (username, email, password_hash, stable_user_id)
			 VALUES ('bootstrap-user', 'bootstrap@example.com', 'hash', ?)`,
		)
		.run(userId)
	return { sqlite, db: createD1FromSqlite(sqlite) }
}

function at(seconds: number) {
	return new Date(start.getTime() + seconds * 1000)
}

test('bootstrap at the personal cap refuses to revoke recent tokens and reuses an expired slot', async () => {
	const { db, sqlite } = createDb()
	for (let index = 0; index < apiTokenPolicy.maxActiveTokensPerUser; index++) {
		await mintApiToken({
			db,
			userId,
			name: `fixture-${index}`,
			scopes: ['org:read'],
			...apiTokenLifetimeAliases.long,
			createdVia: 'api',
			now: start,
		})
	}
	const initial = (await mintCliCredentialBootstrap({ db, userId, now: start }))
		.bootstrap_code
	await expect(
		redeemCliCredentialBootstrap({ db, code: initial, now: at(1) }),
	).rejects.toThrow(
		/500 active API token cap.*Revoke an old token in Account > API tokens or with kody api tokenRevoke --params '\{"token_id":"<id>"\}'/u,
	)
	expect(await listApiTokens({ db, userId, now: at(1) })).toHaveLength(500)
	sqlite
		.prepare('UPDATE api_tokens SET expires_at = ? WHERE name = ?')
		.run(start.toISOString(), 'fixture-0')
	await expect(
		redeemCliCredentialBootstrap({ db, code: initial, now: at(3) }),
	).resolves.toMatchObject({ token: { status: 'active' } })
	await expect(
		redeemCliCredentialBootstrap({ db, code: initial, now: at(4) }),
	).rejects.toThrow('CLI bootstrap code was already redeemed.')
	expect(await listApiTokens({ db, userId, now: at(3) })).toHaveLength(500)
	expect(
		sqlite
			.prepare(
				'SELECT COUNT(*) AS count FROM api_tokens WHERE revoked_at IS NOT NULL',
			)
			.get(),
	).toEqual({ count: 0 })
})

test('concurrent redemption of one bootstrap code mints exactly one token', async () => {
	const { db } = createDb()
	const { bootstrap_code: code } = await mintCliCredentialBootstrap({
		db,
		userId,
		now: start,
	})
	const results = await Promise.allSettled([
		redeemCliCredentialBootstrap({ db, code, now: at(1) }),
		redeemCliCredentialBootstrap({ db, code, now: at(1) }),
	])
	expect(
		results.filter((result) => result.status === 'fulfilled'),
	).toHaveLength(1)
	expect(results).toContainEqual({
		status: 'rejected',
		reason: expect.objectContaining({
			message: 'CLI bootstrap code was already redeemed.',
		}),
	})
	expect(await listApiTokens({ db, userId, now: at(1) })).toHaveLength(1)
})

test('bootstrap mint defaults to the kody login scopes and lifetime', async () => {
	const { db } = createDb()
	const minted = await mintCliCredentialBootstrap({
		db,
		userId,
		now: start,
	})

	expect(minted.bootstrap_code.startsWith(cliBootstrapCodePrefix)).toBe(true)
	// Older CLIs refuse to redeem without lifetime flags, so the command keeps them.
	expect(minted.cli_command).toBe(
		`npx @kodycodes/cli auth bootstrap --code ${minted.bootstrap_code} --lifetime long`,
	)
	expect(minted.scopes).toContain('execution_context:read')
	expect(minted.scopes).toContain('org:execute')
	expect(minted.scopes).toContain('billing:write')
	expect(minted.scopes).toContain('package:write')
	expect(minted.scopes).toContain('package:execute')
	expect(minted.scopes.length).toBeGreaterThan(
		cliCredentialBootstrapNarrowScopes.length,
	)
	expect(minted.idle_ttl_seconds).toBe(loginIdleTtlSeconds)
	expect(minted.max_lifetime_seconds).toBe(loginMaxLifetimeSeconds)
	expect(parseApiToken(minted.bootstrap_code)).toBeNull()
	expect(parseCliBootstrapCode(minted.bootstrap_code)?.codeId).toBeTruthy()
})

test('bootstrap redeem reports the minting session org as login_org', async () => {
	const { db, sqlite } = createDb()
	const orgId = ownerIdFromStored('org-bootstrap-login')
	sqlite
		.prepare(
			`INSERT INTO orgs (id, slug, display_name, created_at, updated_at)
			 VALUES (?, 'bootstrap-team', 'Bootstrap Team', ?, ?)`,
		)
		.run(orgId, start.toISOString(), start.toISOString())
	const minted = await mintCliCredentialBootstrap({
		db,
		userId,
		orgId,
		now: start,
	})
	const redeemed = await redeemCliCredentialBootstrap({
		db,
		code: minted.bootstrap_code,
		now: at(10),
	})
	expect(redeemed.token.org_binding).toBe('user')
	expect(redeemed.loginOrg).toEqual({ slug: 'bootstrap-team' })
})

test('bootstrap redeem reports a personal org with no orgs row by username', async () => {
	const { db } = createDb()
	const minted = await mintCliCredentialBootstrap({ db, userId, now: start })
	const redeemed = await redeemCliCredentialBootstrap({
		db,
		code: minted.bootstrap_code,
		now: at(10),
	})
	expect(redeemed.loginOrg).toEqual({ slug: 'bootstrap-user' })
})

test('bootstrap redeems a code carrying migrated credential scopes', async () => {
	const { db, sqlite } = createDb()
	const minted = await mintCliCredentialBootstrap({ db, userId, now: start })
	sqlite
		.prepare(
			'UPDATE cli_credential_bootstrap_codes SET scopes_json = ? WHERE id = ?',
		)
		.run(
			JSON.stringify(['integration:view', 'secret:read', 'secret:view']),
			parseCliBootstrapCode(minted.bootstrap_code)?.codeId ?? '',
		)
	const redeemed = await redeemCliCredentialBootstrap({
		db,
		code: minted.bootstrap_code,
		now: at(10),
	})
	expect(redeemed.token.scopes).toEqual([
		'integration:read',
		'secret:read_local',
	])
})

test('bootstrap mint narrows only when scopes or lifetime are explicit', async () => {
	const { db } = createDb()
	const requested = [...cliCredentialBootstrapNarrowScopes]
	const minted = await mintCliCredentialBootstrap({
		db,
		userId,
		lifetime: 'short',
		scopes: [...requested],
		now: start,
	})
	expect(minted.cli_command).toBe(
		`npx @kodycodes/cli auth bootstrap --code ${minted.bootstrap_code} --lifetime short`,
	)
	expect(minted.scopes).toEqual(requested)
	expect(minted.scopes).toContain('package:write')
	expect(minted.scopes).toContain('token:delete')
	expect(minted.scopes).not.toContain('execution_context:read')
	expect(minted.scopes).not.toContain('billing:write')
	expect(minted.idle_ttl_seconds).toBe(shortIdleTtlSeconds)
	expect(minted.max_lifetime_seconds).toBe(shortMaxLifetimeSeconds)
})

test('bootstrap redeem without a lifetime yields a kody login equivalent token', async () => {
	const { db } = createDb()
	const minted = await mintCliCredentialBootstrap({
		db,
		userId,
		now: start,
	})

	const redeemed = await redeemCliCredentialBootstrap({
		db,
		code: minted.bootstrap_code,
		now: at(30),
	})
	expect(redeemed.userId).toBe(userId)
	expect(redeemed.token.created_via).toBe('cli-bootstrap')
	expect(redeemed.token.org_binding).toBe('user')
	expect(redeemed.token.scopes).toEqual(minted.scopes)
	expect(redeemed.token.scopes).toContain('execution_context:read')
	expect(redeemed.token.scopes).toContain('org:execute')
	expect(redeemed.token.idle_ttl_seconds).toBe(loginIdleTtlSeconds)
	expect(redeemed.token.expires_at).toBe(
		at(30 + loginIdleTtlSeconds).toISOString(),
	)
	// Absolute expiry is anchored to code created_at + authorized max, not
	// restarted from redeem time.
	expect(redeemed.token.max_expires_at).toBe(
		at(loginMaxLifetimeSeconds).toISOString(),
	)
	const auth = await authenticateApiToken({
		db,
		token: redeemed.token.token,
		now: at(60),
	})
	expect(auth.ok && auth.record.user_id).toBe(userId)

	await expect(
		redeemCliCredentialBootstrap({
			db,
			code: minted.bootstrap_code,
			lifetime: 'short',
			now: at(90),
		}),
	).rejects.toBeInstanceOf(McpCallerError)
})

test('bootstrap redeem rejects a lifetime longer than the code authorized', async () => {
	const { db } = createDb()
	const minted = await mintCliCredentialBootstrap({
		db,
		userId,
		lifetime: 'short',
		now: start,
	})
	await expect(
		redeemCliCredentialBootstrap({
			db,
			code: minted.bootstrap_code,
			lifetime: 'long',
			now: at(30),
		}),
	).rejects.toThrow(/cannot exceed the bootstrap code's authorized/)
})

test('bootstrap redeem rejects when the authorized absolute window already ended', async () => {
	const { db, sqlite } = createDb()
	const minted = await mintCliCredentialBootstrap({
		db,
		userId,
		idleTtlSeconds: 60,
		maxLifetimeSeconds: 60,
		redeemTtlSeconds: 600,
		now: start,
	})
	await expect(
		redeemCliCredentialBootstrap({
			db,
			code: minted.bootstrap_code,
			idleTtlSeconds: 60,
			maxLifetimeSeconds: 60,
			now: at(61),
		}),
	).rejects.toThrow(/authorized token lifetime window has already ended/)
	expect(
		sqlite
			.prepare(
				'SELECT consumed_at FROM cli_credential_bootstrap_codes WHERE user_id = ?',
			)
			.get(userId),
	).toMatchObject({ consumed_at: null })
})

test('bootstrap redeem accepts explicit idle and max lifetime values', async () => {
	const { db } = createDb()
	const minted = await mintCliCredentialBootstrap({
		db,
		userId,
		idleTtlSeconds: 180,
		maxLifetimeSeconds: 900,
		now: start,
	})
	expect(minted.cli_command).toContain('--idle-ttl-seconds 180')
	expect(minted.cli_command).toContain('--max-lifetime-seconds 900')

	const redeemed = await redeemCliCredentialBootstrap({
		db,
		code: minted.bootstrap_code,
		idleTtlSeconds: 120,
		maxLifetimeSeconds: 600,
		now: at(30),
	})
	expect(redeemed.token.idle_ttl_seconds).toBe(120)
	expect(redeemed.token.max_expires_at).toBe(at(30 + 600).toISOString())
})

test('bootstrap rejects idle or max lifetime values above the policy caps', async () => {
	const { db } = createDb()
	await expect(
		mintCliCredentialBootstrap({
			db,
			userId,
			idleTtlSeconds: apiTokenPolicy.maxIdleTtlSeconds + 1,
			maxLifetimeSeconds: apiTokenPolicy.maxMaxLifetimeSeconds,
			now: start,
		}),
	).rejects.toThrow(/idle_ttl_seconds/)
	await expect(
		mintCliCredentialBootstrap({
			db,
			userId,
			idleTtlSeconds: 120,
			maxLifetimeSeconds: apiTokenPolicy.maxMaxLifetimeSeconds + 1,
			now: start,
		}),
	).rejects.toThrow(/max_lifetime_seconds/)
})

test('bootstrap redeem rejects a code whose secret does not match', async () => {
	const { db } = createDb()
	const minted = await mintCliCredentialBootstrap({
		db,
		userId,
		lifetime: 'short',
		now: start,
	})
	const parsed = parseCliBootstrapCode(minted.bootstrap_code)
	if (!parsed) throw new Error('Expected a parseable bootstrap code.')
	const wrongSecret = `${cliBootstrapCodePrefix}${parsed.codeId}_${'A'.repeat(32)}`
	expect(wrongSecret).not.toBe(minted.bootstrap_code)
	await expect(
		redeemCliCredentialBootstrap({
			db,
			code: wrongSecret,
			lifetime: 'short',
			now: start,
		}),
	).rejects.toThrow('Invalid CLI bootstrap code.')
	const redeemed = await redeemCliCredentialBootstrap({
		db,
		code: minted.bootstrap_code,
		lifetime: 'short',
		now: start,
	})
	expect(redeemed.token.created_via).toBe('cli-bootstrap')
})

test('bootstrap redeem rejects expired codes', async () => {
	const { db } = createDb()
	const minted = await mintCliCredentialBootstrap({
		db,
		userId,
		lifetime: 'short',
		redeemTtlSeconds: 60,
		now: start,
	})
	await expect(
		redeemCliCredentialBootstrap({
			db,
			code: minted.bootstrap_code,
			lifetime: 'short',
			now: at(120),
		}),
	).rejects.toThrow(/expired/i)
})

test('bootstrap codes issued before a password change are burned and rejected', async () => {
	const { db, sqlite } = createDb()
	const minted = await mintCliCredentialBootstrap({
		db,
		userId,
		lifetime: 'short',
		now: start,
	})
	sqlite
		.prepare(
			'UPDATE users SET password_changed_at = ? WHERE stable_user_id = ?',
		)
		.run(at(30).toISOString(), userId)

	await expect(
		redeemCliCredentialBootstrap({
			db,
			code: minted.bootstrap_code,
			lifetime: 'short',
			now: at(60),
		}),
	).rejects.toThrow('Invalid CLI bootstrap code.')
	expect(
		sqlite
			.prepare(
				'SELECT consumed_at FROM cli_credential_bootstrap_codes WHERE user_id = ?',
			)
			.get(userId),
	).toMatchObject({ consumed_at: at(60).toISOString() })
})

test('bootstrap codes issued after a password change can be redeemed', async () => {
	const { db, sqlite } = createDb()
	sqlite
		.prepare(
			'UPDATE users SET password_changed_at = ? WHERE stable_user_id = ?',
		)
		.run(at(30).toISOString(), userId)
	const minted = await mintCliCredentialBootstrap({
		db,
		userId,
		lifetime: 'short',
		now: at(60),
	})

	const redeemed = await redeemCliCredentialBootstrap({
		db,
		code: minted.bootstrap_code,
		lifetime: 'short',
		now: at(90),
	})
	expect(redeemed.userId).toBe(userId)
})

test('bootstrap codes for suspended users are burned and rejected generically', async () => {
	const { db, sqlite } = createDb()
	const minted = await mintCliCredentialBootstrap({
		db,
		userId,
		lifetime: 'short',
		now: start,
	})
	sqlite
		.prepare('UPDATE users SET suspended_at = ? WHERE stable_user_id = ?')
		.run(at(30).toISOString(), userId)

	await expect(
		redeemCliCredentialBootstrap({
			db,
			code: minted.bootstrap_code,
			lifetime: 'short',
			now: at(60),
		}),
	).rejects.toThrow('Invalid CLI bootstrap code.')
	expect(
		sqlite
			.prepare(
				'SELECT consumed_at FROM cli_credential_bootstrap_codes WHERE user_id = ?',
			)
			.get(userId),
	).toMatchObject({ consumed_at: at(60).toISOString() })
})

test('bootstrap respects parent token scopes', async () => {
	const { db } = createDb()
	await expect(
		mintCliCredentialBootstrap({
			db,
			userId,
			lifetime: 'short',
			scopes: ['org:execute', 'package:write'],
			parent: {
				scopes: ['token:delete', 'org:execute', 'org:read'],
				maxExpiresAt: at(24 * 60 * 60).toISOString(),
			},
			now: start,
		}),
	).rejects.toThrow(/scopes it does not hold/)
})

test('bootstrap without explicit scopes takes the parent token scopes', async () => {
	const { db } = createDb()
	const minted = await mintCliCredentialBootstrap({
		db,
		userId,
		lifetime: 'short',
		parent: {
			scopes: ['token:delete', 'org:execute', 'org:read'],
			maxExpiresAt: at(24 * 60 * 60).toISOString(),
		},
		now: start,
	})
	expect(minted.scopes).toEqual(['org:execute', 'org:read', 'token:delete'])

	const withoutExecute = await mintCliCredentialBootstrap({
		db,
		userId,
		parent: {
			scopes: ['execution_context:read', 'org:read'],
			maxExpiresAt: at(24 * 60 * 60).toISOString(),
		},
		now: start,
	})
	expect(withoutExecute.scopes).toEqual(['execution_context:read', 'org:read'])
	expect(withoutExecute.max_lifetime_seconds).toBe(24 * 60 * 60)
})

test('bootstrap long lifetime clamps absolute max to a shorter API-token parent', async () => {
	const { db } = createDb()
	const parentRemainingSeconds = 30 * 24 * 60 * 60
	const minted = await mintCliCredentialBootstrap({
		db,
		userId,
		lifetime: 'long',
		parent: {
			scopes: ['token:delete', 'org:execute', 'org:read', 'package:execute'],
			maxExpiresAt: at(parentRemainingSeconds).toISOString(),
		},
		now: start,
	})
	expect(minted.idle_ttl_seconds).toBe(loginIdleTtlSeconds)
	expect(minted.max_lifetime_seconds).toBe(parentRemainingSeconds)
	expect(minted.max_lifetime_seconds).toBeLessThan(loginMaxLifetimeSeconds)
	const idleFlag = minted.cli_command.match(/--idle-ttl-seconds (\d+)/)?.[1]
	const maxFlag = minted.cli_command.match(/--max-lifetime-seconds (\d+)/)?.[1]
	expect(idleFlag).toBe(String(loginIdleTtlSeconds))
	expect(maxFlag).toBe(String(parentRemainingSeconds))
	expect(minted.cli_command).not.toMatch(/--lifetime\s+long/)

	const redeemed = await redeemCliCredentialBootstrap({
		db,
		code: minted.bootstrap_code,
		idleTtlSeconds: Number(idleFlag),
		maxLifetimeSeconds: Number(maxFlag),
		now: start,
	})
	expect(redeemed.token.idle_ttl_seconds).toBe(loginIdleTtlSeconds)
	expect(redeemed.token.max_expires_at).toBe(
		at(parentRemainingSeconds).toISOString(),
	)
})

test('bootstrap redeem keeps the stored org_id and rejects a missing one', async () => {
	const { db, sqlite } = createDb()
	const orgId = ownerIdFromStored('org-bootstrap-team')
	const minted = await mintCliCredentialBootstrap({
		db,
		userId,
		orgBinding: 'org',
		orgId: `  ${orgId}  `,
		lifetime: 'short',
		now: start,
	})
	const redeemed = await redeemCliCredentialBootstrap({
		db,
		code: minted.bootstrap_code,
		lifetime: 'short',
		now: at(10),
	})
	expect(redeemed.token.org_id).toBe(orgId)
	expect(redeemed.token.org_binding).toBe('org')

	const missing = await mintCliCredentialBootstrap({
		db,
		userId,
		orgBinding: 'org',
		orgId,
		lifetime: 'short',
		now: start,
	})
	const missingId = parseCliBootstrapCode(missing.bootstrap_code)?.codeId
	if (!missingId) throw new Error('expected a bootstrap code id')
	sqlite
		.prepare(
			`UPDATE cli_credential_bootstrap_codes SET org_id = NULL WHERE id = ?`,
		)
		.run(missingId)
	await expect(
		redeemCliCredentialBootstrap({
			db,
			code: missing.bootstrap_code,
			lifetime: 'short',
			now: at(20),
		}),
	).rejects.toThrow(/missing an org binding/)
	expect(
		sqlite
			.prepare(
				`SELECT consumed_at FROM cli_credential_bootstrap_codes WHERE id = ?`,
			)
			.get(missingId),
	).toMatchObject({ consumed_at: null })

	sqlite
		.prepare(
			`UPDATE cli_credential_bootstrap_codes SET org_id = '   ' WHERE id = ?`,
		)
		.run(missingId)
	await expect(
		redeemCliCredentialBootstrap({
			db,
			code: missing.bootstrap_code,
			lifetime: 'short',
			now: at(30),
		}),
	).rejects.toThrow(/missing an org binding/)
	expect(
		sqlite.prepare(`SELECT COUNT(*) AS count FROM api_tokens`).get() as {
			count: number
		},
	).toMatchObject({ count: 1 })
	expect(
		sqlite.prepare(`SELECT org_id FROM api_tokens`).get() as { org_id: string },
	).toEqual({ org_id: orgId })
})

test('bootstrap still rejects an explicit idle TTL longer than the parent', async () => {
	const { db } = createDb()
	await expect(
		mintCliCredentialBootstrap({
			db,
			userId,
			idleTtlSeconds: 14 * 24 * 60 * 60,
			maxLifetimeSeconds: 14 * 24 * 60 * 60,
			parent: {
				scopes: ['token:delete', 'org:execute', 'org:read', 'package:execute'],
				maxExpiresAt: at(6 * 24 * 60 * 60).toISOString(),
			},
			now: start,
		}),
	).rejects.toThrow(/expires too soon/)
})

test('bootstrap mint at the outstanding cap says when the oldest code expires', async () => {
	const { db } = createDb()
	for (
		let index = 0;
		index < cliCredentialBootstrapPolicy.maxOutstandingCodesPerUser;
		index += 1
	) {
		await mintCliCredentialBootstrap({
			db,
			userId,
			lifetime: 'short',
			redeemTtlSeconds: 600,
			now: at(index),
		})
	}
	await expect(
		mintCliCredentialBootstrap({
			db,
			userId,
			lifetime: 'short',
			now: at(10),
		}),
	).rejects.toThrow(
		`retry after the oldest expires in 590s (${at(600).toISOString()})`,
	)
})
