import * as Effect from 'effect/Effect'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	listDueRepoSessionOwners,
	listRepoSessionDueOwnersPage,
	replaceRepoSessionDueOwner,
} from './repo-session-due-owners.ts'

test('due-owners upsert, page, and delete stay one row per user', async () => {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const now = new Date('2026-06-24T20:00:00.000Z')

	await Effect.runPromise(
		replaceRepoSessionDueOwner({
			db,
			userId: ownerIdFromStored('user-b'),
			dueAt: '2026-06-24T21:00:00.000Z',
			now,
		}),
	)
	await Effect.runPromise(
		replaceRepoSessionDueOwner({
			db,
			userId: ownerIdFromStored('user-a'),
			dueAt: '2026-06-24T19:00:00.000Z',
			now,
		}),
	)
	await Effect.runPromise(
		replaceRepoSessionDueOwner({
			db,
			userId: ownerIdFromStored('user-a'),
			dueAt: '2026-06-24T18:00:00.000Z',
			now,
		}),
	)

	expect(
		await Effect.runPromise(
			listDueRepoSessionOwners({
				db,
				now,
				limit: 10,
			}),
		),
	).toEqual([
		{ userId: ownerIdFromStored('user-a'), dueAt: '2026-06-24T18:00:00.000Z' },
	])
	expect(
		await Effect.runPromise(listRepoSessionDueOwnersPage({ db, limit: 10 })),
	).toEqual([
		{ userId: ownerIdFromStored('user-a'), dueAt: '2026-06-24T18:00:00.000Z' },
		{ userId: ownerIdFromStored('user-b'), dueAt: '2026-06-24T21:00:00.000Z' },
	])

	await Effect.runPromise(
		replaceRepoSessionDueOwner({
			db,
			userId: ownerIdFromStored('user-a'),
			dueAt: null,
			now,
		}),
	)
	expect(
		await Effect.runPromise(listRepoSessionDueOwnersPage({ db, limit: 10 })),
	).toEqual([
		{ userId: ownerIdFromStored('user-b'), dueAt: '2026-06-24T21:00:00.000Z' },
	])
})
