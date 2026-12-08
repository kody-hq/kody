import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { countWebhooksByPackageId } from '#worker/community/profile-repo.ts'
import { allInChunks } from './d1-chunked-reads.ts'

function database() {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(`CREATE TABLE items (id TEXT PRIMARY KEY)`)
	const insert = sqlite.prepare(`INSERT INTO items (id) VALUES (?)`)
	for (let index = 0; index < 250; index += 1) insert.run(`item-${index}`)
	return createD1FromSqlite(sqlite)
}

test('chunks of a long id list are read in one batch round trip', async () => {
	const db = database()
	const batch = vi.spyOn(db, 'batch')
	const ids = Array.from({ length: 250 }, (_, index) => `item-${index}`)
	const rows = await allInChunks<{ id: string }, string>(db, ids, 90, (chunk) =>
		db
			.prepare(
				`SELECT id FROM items WHERE id IN (${chunk.map(() => '?').join(', ')})`,
			)
			.bind(...chunk),
	)
	expect(rows.map((row) => row.id).sort()).toEqual([...ids].sort())
	expect(batch).toHaveBeenCalledTimes(1)
	expect(batch.mock.calls[0]?.[0]).toHaveLength(3)
})

test('a short id list is one statement and no batch', async () => {
	const db = database()
	const batch = vi.spyOn(db, 'batch')
	const rows = await allInChunks<{ id: string }, string>(
		db,
		['item-1', 'item-2'],
		90,
		(chunk) =>
			db
				.prepare(
					`SELECT id FROM items WHERE id IN (${chunk.map(() => '?').join(', ')})`,
				)
				.bind(...chunk),
	)
	expect(rows).toHaveLength(2)
	expect(batch).not.toHaveBeenCalled()
	expect(await allInChunks(db, [], 90, () => db.prepare('SELECT 1'))).toEqual(
		[],
	)
})

test('webhook counts for 200 packages take one round trip', async () => {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(`CREATE TABLE webhook_endpoints (
		id TEXT PRIMARY KEY, user_id TEXT, package_id TEXT, deleted_at TEXT
	)`)
	const insert = sqlite.prepare(
		`INSERT INTO webhook_endpoints (id, user_id, package_id) VALUES (?, 'owner', ?)`,
	)
	for (let index = 0; index < 200; index += 1) {
		insert.run(`hook-${index}`, `pkg-${index}`)
		if (index % 2 === 0) insert.run(`hook-${index}-b`, `pkg-${index}`)
	}
	const db = createD1FromSqlite(sqlite)
	const batch = vi.spyOn(db, 'batch')
	const counts = await countWebhooksByPackageId(db, {
		ownerStableUserId: 'owner',
		packageIds: Array.from({ length: 200 }, (_, index) => `pkg-${index}`),
	})
	expect(counts.size).toBe(200)
	expect(counts.get('pkg-0')).toBe(2)
	expect(counts.get('pkg-1')).toBe(1)
	expect(batch).toHaveBeenCalledTimes(1)
})
