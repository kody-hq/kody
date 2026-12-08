import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	apiTokenLifetimeAliases,
	apiTokenPolicy,
	getApiTokenRecord,
	listApiTokens,
	mintApiToken,
} from '#worker/api-tokens/service.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createProfile, revokeProfile, type ProfilesCaller } from './service.ts'
import { resolveProfileTokenTarget } from './tokens.ts'

function setup() {
	const sqlite = new DatabaseSync(':memory:', {
		enableForeignKeyConstraints: false,
	})
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const callerFor = (input: { userId?: string; profileId?: string | null }) =>
		({
			env: { APP_DB: db },
			orgId: 'org_acme',
			actor: {
				userId: input.userId ?? 'user_kent',
				profileId: input.profileId ?? null,
				isOwner: false,
			},
			holds: () => true,
		}) as unknown as ProfilesCaller
	const requestFor = (input: { userId?: string; profileId?: string | null }) =>
		({
			org: { id: 'org_acme' },
			actor: { userId: input.userId ?? 'user_kent' },
			credential: { profileId: input.profileId ?? null },
		}) as unknown as RequestContext
	return { db, callerFor, requestFor }
}

async function chainOfThree() {
	const ctx = setup()
	const root = await createProfile(ctx.callerFor({}), {
		name: 'root',
		expiresAt: '2099-01-01T00:00:00.000Z',
	})
	const child = await createProfile(ctx.callerFor({ profileId: root.id }), {
		name: 'child',
		parentProfileId: root.id,
		expiresAt: '2098-01-01T00:00:00.000Z',
	})
	const grandchild = await createProfile(
		ctx.callerFor({ profileId: child.id }),
		{ name: 'grandchild', parentProfileId: child.id },
	)
	return { ...ctx, root, child, grandchild }
}

test('a person mints for their own profile, capped by the chain expiry', async () => {
	const { db, requestFor, grandchild } = await chainOfThree()
	const target = await resolveProfileTokenTarget({
		db,
		request: requestFor({}),
		profileId: grandchild.id,
	})
	expect(target.chain.map((row) => row.name)).toEqual([
		'root',
		'child',
		'grandchild',
	])
	expect(target.maxExpiresAt).toBe('2098-01-01T00:00:00.000Z')
})

test('a profile mints for itself or a sub-profile, never a parent', async () => {
	const { db, requestFor, root, child, grandchild } = await chainOfThree()
	const asChild = requestFor({ profileId: child.id })
	await expect(
		resolveProfileTokenTarget({ db, request: asChild, profileId: child.id }),
	).resolves.toMatchObject({ maxExpiresAt: '2098-01-01T00:00:00.000Z' })
	await expect(
		resolveProfileTokenTarget({
			db,
			request: asChild,
			profileId: grandchild.id,
		}),
	).resolves.toBeTruthy()
	await expect(
		resolveProfileTokenTarget({ db, request: asChild, profileId: root.id }),
	).rejects.toMatchObject({ status: 403 })
})

test("another person's profile is not found", async () => {
	const { db, requestFor, child } = await chainOfThree()
	await expect(
		resolveProfileTokenTarget({
			db,
			request: requestFor({ userId: 'user_other' }),
			profileId: child.id,
		}),
	).rejects.toMatchObject({ status: 404 })
})

test('a revoked parent stops tokens for every sub-profile', async () => {
	const { db, callerFor, requestFor, root, grandchild } = await chainOfThree()
	await revokeProfile(callerFor({}), { profileId: root.id })
	await expect(
		resolveProfileTokenTarget({
			db,
			request: requestFor({}),
			profileId: grandchild.id,
		}),
	).rejects.toMatchObject({ status: 409 })
})

test('revoking a profile frees slots for its own and descendant tokens without reclaim', async () => {
	const { db, callerFor, requestFor, root, grandchild } = await chainOfThree()
	const replacement = await createProfile(callerFor({}), {
		name: 'replacement',
	})
	const userId = callerFor({}).actor.userId
	const orgId = callerFor({}).orgId
	const mintFor = async (profileId: string, name: string) => {
		const target = await resolveProfileTokenTarget({
			db,
			request: requestFor({}),
			profileId,
		})
		return mintApiToken({
			db,
			userId,
			orgId,
			profileId,
			profileMaxExpiresAt: target.maxExpiresAt,
			name,
			scopes: ['org:read'],
			createdVia: 'api',
			...apiTokenLifetimeAliases.short,
		})
	}
	const rootToken = await mintFor(root.id, 'root-token')
	const descendantToken = await mintFor(grandchild.id, 'descendant-token')
	for (let i = 2; i < apiTokenPolicy.maxActiveProfileTokensPerUser; i++) {
		await mintFor(replacement.id, `active-${i}`)
	}
	await expect(mintFor(replacement.id, 'over-cap')).rejects.toThrow(
		/500 active profile token cap/,
	)

	await revokeProfile(callerFor({}), { profileId: root.id })
	await expect(
		mintFor(replacement.id, 'replacement-1'),
	).resolves.toHaveProperty('id')
	await expect(
		mintFor(replacement.id, 'replacement-2'),
	).resolves.toHaveProperty('id')
	await expect(mintFor(replacement.id, 'over-cap')).rejects.toThrow(
		/500 active profile token cap/,
	)
	for (const token of [rootToken, descendantToken]) {
		await expect(
			getApiTokenRecord({ db, userId, tokenId: token.id }),
		).resolves.toMatchObject({ revoked_at: null })
	}
	const active = await listApiTokens({ db, userId })
	expect(active).toHaveLength(apiTokenPolicy.maxActiveProfileTokensPerUser)
	const all = await listApiTokens({ db, userId, includeInactive: true })
	for (const token of [rootToken, descendantToken]) {
		expect(active.find(({ id }) => id === token.id)).toBeUndefined()
		expect(all.find(({ id }) => id === token.id)).toMatchObject({
			status: 'revoked',
			revoked_at: null,
		})
	}
})
