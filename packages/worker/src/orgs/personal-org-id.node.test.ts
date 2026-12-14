import { DatabaseSync } from 'node:sqlite'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { expect, test, vi } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	forgetPersonalOrgIdForPerson,
	loadPersonalOrgIdForPerson,
	personalOrgIdForPerson,
	personalOrgIdFromUserRow,
} from './personal-org-id.ts'

const personId = 'a'.repeat(64)
const distinctOrgId = 'b'.repeat(64)

test('personalOrgIdFromUserRow prefers a stored personal org id', () => {
	expect(
		personalOrgIdFromUserRow({
			personal_org_id: distinctOrgId,
			stable_user_id: personId,
		}),
	).toBe(distinctOrgId)
	expect(
		personalOrgIdFromUserRow({
			personal_org_id: `  ${distinctOrgId}  `,
			stable_user_id: personId,
		}),
	).toBe(distinctOrgId)
})

const blankPersonalOrgFallbackSymbol = Symbol.for(
	'kody.blankPersonalOrgIdFallback',
)

function withoutBlankStampFallback<T>(fn: () => T): T {
	const store = globalThis as Record<symbol, unknown>
	const previous = store[blankPersonalOrgFallbackSymbol]
	store[blankPersonalOrgFallbackSymbol] = false
	try {
		return fn()
	} finally {
		store[blankPersonalOrgFallbackSymbol] = previous
	}
}

test('personalOrgIdFromUserRow throws outside tests when the column is empty', () => {
	withoutBlankStampFallback(() => {
		for (const personalOrgIdValue of [null, undefined, '', '   ']) {
			expect(() =>
				personalOrgIdFromUserRow({
					personal_org_id: personalOrgIdValue,
					stable_user_id: `  ${personId}  `,
				}),
			).toThrow(/Missing users\.personal_org_id/)
		}
	})
})

test('personalOrgIdForPerson uses a stamped personalOrgId and throws outside tests when unstamped', () => {
	const userId = personIdFromStored(personId)
	expect(
		personalOrgIdForPerson({
			userId,
			personalOrgId: distinctOrgId as never,
		}),
	).toBe(distinctOrgId)
	withoutBlankStampFallback(() => {
		expect(() => personalOrgIdForPerson({ userId })).toThrow(
			/Missing stamped personalOrgId/,
		)
		expect(() =>
			personalOrgIdForPerson({ userId, personalOrgId: null }),
		).toThrow(/Missing stamped personalOrgId/)
	})
})

test('loadPersonalOrgIdForPerson reads users.personal_org_id', async () => {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const equalPerson = personIdFromStored('c'.repeat(64))
	const distinctPerson = personIdFromStored(personId)
	await db
		.prepare(
			`INSERT INTO users (id, username, email, password_hash, stable_user_id, personal_org_id)
			 VALUES (1, 'equal', 'equal@example.com', 'x', ?, ?),
			        (2, 'distinct', 'distinct@example.com', 'x', ?, ?)`,
		)
		.bind(equalPerson, equalPerson, distinctPerson, distinctOrgId)
		.run()
	expect(await loadPersonalOrgIdForPerson(db, equalPerson)).toBe(equalPerson)
	expect(await loadPersonalOrgIdForPerson(db, distinctPerson)).toBe(
		distinctOrgId,
	)
	expect(
		await loadPersonalOrgIdForPerson(db, personIdFromStored('d'.repeat(64))),
	).toBe(personIdFromStored('d'.repeat(64)))
})

test('loadPersonalOrgIdForPerson shares one users read per person (KODY-AZ)', async () => {
	const queries: Array<string> = []
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite, { queries })
	const distinctPerson = personIdFromStored(personId)
	await db
		.prepare(
			`INSERT INTO users (id, username, email, password_hash, stable_user_id, personal_org_id)
			 VALUES (1, 'distinct', 'distinct@example.com', 'x', ?, ?)`,
		)
		.bind(distinctPerson, distinctOrgId)
		.run()
	queries.length = 0

	const results = await Promise.all(
		Array.from({ length: 5 }, () =>
			loadPersonalOrgIdForPerson(db, distinctPerson),
		),
	)
	expect(results.every((id) => id === distinctOrgId)).toBe(true)
	expect(
		queries.filter((query) => query.toLowerCase().includes('from users')),
	).toHaveLength(1)

	// Cleared after settle so a later call (and a post-conversion read) re-queries.
	await expect(loadPersonalOrgIdForPerson(db, distinctPerson)).resolves.toBe(
		distinctOrgId,
	)
	expect(
		queries.filter((query) => query.toLowerCase().includes('from users')),
	).toHaveLength(2)

	const convertedOrgId = 'e'.repeat(64)
	await db
		.prepare(`UPDATE users SET personal_org_id = ? WHERE stable_user_id = ?`)
		.bind(convertedOrgId, distinctPerson)
		.run()
	forgetPersonalOrgIdForPerson(db, distinctPerson)
	queries.length = 0
	await expect(loadPersonalOrgIdForPerson(db, distinctPerson)).resolves.toBe(
		convertedOrgId,
	)
	expect(
		queries.filter((query) => query.toLowerCase().includes('from users')),
	).toHaveLength(1)
})

test('loadPersonalOrgIdForPerson with request keeps one users read across sequential awaits (KODY-BF)', async () => {
	const queries: Array<string> = []
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite, { queries })
	const distinctPerson = personIdFromStored(personId)
	const request = {} as RequestContext
	await db
		.prepare(
			`INSERT INTO users (id, username, email, password_hash, stable_user_id, personal_org_id)
			 VALUES (1, 'distinct', 'distinct@example.com', 'x', ?, ?)`,
		)
		.bind(distinctPerson, distinctOrgId)
		.run()
	queries.length = 0

	await expect(
		loadPersonalOrgIdForPerson(db, distinctPerson, request),
	).resolves.toBe(distinctOrgId)
	await expect(
		loadPersonalOrgIdForPerson(db, distinctPerson, request),
	).resolves.toBe(distinctOrgId)
	expect(
		queries.filter((query) => query.toLowerCase().includes('from users')),
	).toHaveLength(1)

	const otherRequest = {} as RequestContext
	await expect(
		loadPersonalOrgIdForPerson(db, distinctPerson, otherRequest),
	).resolves.toBe(distinctOrgId)
	expect(
		queries.filter((query) => query.toLowerCase().includes('from users')),
	).toHaveLength(2)
})

test('a new caller recovers a users read owned by an ended Worker request', async () => {
	const row = { personal_org_id: distinctOrgId, stable_user_id: personId }
	const stopped = Promise.withResolvers<typeof row>()
	const first = vi
		.fn<() => Promise<typeof row>>()
		.mockReturnValueOnce(stopped.promise)
		.mockResolvedValueOnce(row)
	const db = {
		prepare: () => ({ bind: () => ({ first }) }),
	} as unknown as D1Database
	const person = personIdFromStored(personId)
	const initial = loadPersonalOrgIdForPerson(db, person)
	const later = loadPersonalOrgIdForPerson(db, person)
	stopped.reject(
		new Error('This promise was created by a request that has since ended.'),
	)
	await Promise.all([
		expect(initial).rejects.toThrow('request that has since ended'),
		expect(later).resolves.toBe(distinctOrgId),
	])
	expect(first).toHaveBeenCalledTimes(2)
})
