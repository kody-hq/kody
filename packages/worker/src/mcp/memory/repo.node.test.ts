import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	getMemoryById as getMemoryByIdEffect,
	searchMemoryMetadata as searchMemoryMetadataEffect,
	deleteMemory as deleteMemoryEffect,
	listMemoriesByUserId as listMemoriesByUserIdEffect,
	listMemoriesByUserIdPage as listMemoriesByUserIdPageEffect,
} from './repo.ts'

const getMemoryById = (...args: Parameters<typeof getMemoryByIdEffect>) =>
	runEdge(getMemoryByIdEffect(...args))
const searchMemoryMetadata = (
	...args: Parameters<typeof searchMemoryMetadataEffect>
) => runEdge(searchMemoryMetadataEffect(...args))
const deleteMemory = (...args: Parameters<typeof deleteMemoryEffect>) =>
	runEdge(deleteMemoryEffect(...args))
const listMemoriesByUserId = (
	...args: Parameters<typeof listMemoriesByUserIdEffect>
) => runEdge(listMemoriesByUserIdEffect(...args))
const listMemoriesByUserIdPage = (
	...args: Parameters<typeof listMemoriesByUserIdPageEffect>
) => runEdge(listMemoriesByUserIdPageEffect(...args))

function createMemoryDb() {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(`
		CREATE TABLE mcp_memories (
			id TEXT PRIMARY KEY NOT NULL,
			user_id TEXT NOT NULL,
			category TEXT,
			status TEXT NOT NULL DEFAULT 'active',
			subject TEXT NOT NULL,
			summary TEXT NOT NULL,
			details TEXT NOT NULL DEFAULT '',
			tags_json TEXT NOT NULL DEFAULT '[]',
			source_uris_json TEXT NOT NULL DEFAULT '[]',
			dedupe_key TEXT,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL,
			last_accessed_at TEXT,
			deleted_at TEXT
		)
	`)
	return { sqlite, db: createD1FromSqlite(sqlite) }
}

function insertMemory(
	sqlite: DatabaseSync,
	row: {
		id: string
		userId: string
		status: string
		subject: string
		deletedAt?: string
	},
) {
	sqlite
		.prepare(
			`INSERT INTO mcp_memories (
				id, user_id, status, subject, summary, details, created_at, updated_at, deleted_at
			) VALUES (?, ?, ?, ?, ?, '', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', ?)`,
		)
		.run(
			row.id,
			row.userId,
			row.status,
			row.subject,
			row.subject,
			row.deletedAt ?? null,
		)
}

test('listMemoriesByUserIdPage is user-scoped, status-filtered, and keyset-paged', async () => {
	const { sqlite, db } = createMemoryDb()
	insertMemory(sqlite, {
		id: 'mem-a',
		userId: ownerIdFromStored('user-1'),
		status: 'active',
		subject: 'Owned active',
	})
	insertMemory(sqlite, {
		id: 'mem-b',
		userId: ownerIdFromStored('user-1'),
		status: 'deleted',
		subject: 'Owned deleted',
		deletedAt: '2026-01-02T00:00:00.000Z',
	})
	insertMemory(sqlite, {
		id: 'mem-c',
		userId: ownerIdFromStored('user-1'),
		status: 'archived',
		subject: 'Owned archived',
	})
	insertMemory(sqlite, {
		id: 'mem-other',
		userId: ownerIdFromStored('user-2'),
		status: 'active',
		subject: 'Foreign active',
	})

	const firstPage = await listMemoriesByUserIdPage({
		db,
		userId: ownerIdFromStored('user-1'),
		afterId: null,
		limit: 2,
		statuses: ['active', 'archived'],
	})
	expect(firstPage.map((row) => row.id)).toEqual(['mem-a', 'mem-c'])
	expect(firstPage.every((row) => row.user_id === 'user-1')).toBe(true)

	const secondPage = await listMemoriesByUserIdPage({
		db,
		userId: ownerIdFromStored('user-1'),
		afterId: firstPage.at(-1)?.id ?? null,
		limit: 2,
		statuses: ['active', 'archived'],
	})
	expect(secondPage).toEqual([])

	const withDeleted = await listMemoriesByUserIdPage({
		includeDeleted: true,
		db,
		userId: ownerIdFromStored('user-1'),
		afterId: null,
		limit: 10,
		statuses: ['active', 'archived', 'deleted'],
	})
	expect(withDeleted.map((row) => row.id)).toEqual(['mem-a', 'mem-b', 'mem-c'])
	expect(withDeleted.some((row) => row.user_id !== 'user-1')).toBe(false)
})

test('deleted memory reads require an explicit owner-scoped opt-in for list, detail, and export pages', async () => {
	const { sqlite, db } = createMemoryDb()
	const owner = ownerIdFromStored('owner')
	const foreign = ownerIdFromStored('foreign')
	for (const userId of [owner, foreign]) {
		insertMemory(sqlite, {
			id: `${userId}-live`,
			userId,
			status: 'active',
			subject: 'Live',
		})
		insertMemory(sqlite, {
			id: `${userId}-deleted`,
			userId,
			status: 'deleted',
			subject: 'Deleted',
			deletedAt: '2026-01-02T00:00:00.000Z',
		})
	}
	const statuses = ['active', 'archived', 'deleted'] as const
	for (const includeDeleted of [undefined, false, true]) {
		const expected = includeDeleted
			? ['owner-deleted', 'owner-live']
			: ['owner-live']
		const list = await listMemoriesByUserId(db, owner, {
			statuses: [...statuses],
			includeDeleted,
		})
		expect(list.map((row) => row.id).sort()).toEqual(expected)
		const page = await listMemoriesByUserIdPage({
			db,
			userId: owner,
			afterId: null,
			limit: 100,
			statuses: [...statuses],
			includeDeleted,
		})
		expect(page.map((row) => row.id)).toEqual(expected)
		const detail = await getMemoryById(db, owner, 'owner-deleted', {
			includeDeleted,
		})
		expect(detail?.id ?? null).toBe(includeDeleted ? 'owner-deleted' : null)
		expect(
			await getMemoryById(db, owner, 'foreign-deleted', { includeDeleted }),
		).toBeNull()
	}
	expect(await getMemoryById(db, owner, 'owner-deleted')).toBeNull()
	expect(await getMemoryById(db, owner, 'owner-live')).toMatchObject({
		id: 'owner-live',
	})
})

test('permanent deletion requires explicit force for deleted rows and remains owner scoped', async () => {
	const { sqlite, db } = createMemoryDb()
	const owner = ownerIdFromStored('owner')
	insertMemory(sqlite, {
		id: 'deleted',
		userId: owner,
		status: 'deleted',
		subject: 'Deleted',
		deletedAt: '2026-01-02T00:00:00.000Z',
	})
	insertMemory(sqlite, {
		id: 'live',
		userId: owner,
		status: 'active',
		subject: 'Live',
	})
	expect(await deleteMemory(db, owner, 'deleted')).toBe(false)
	expect(await deleteMemory(db, owner, 'deleted', { force: false })).toBe(false)
	expect(
		await deleteMemory(db, ownerIdFromStored('foreign'), 'deleted', {
			force: true,
		}),
	).toBe(false)
	expect(
		await getMemoryById(db, owner, 'deleted', { includeDeleted: true }),
	).not.toBeNull()
	expect(await deleteMemory(db, owner, 'deleted', { force: true })).toBe(true)
	expect(
		await getMemoryById(db, owner, 'deleted', { includeDeleted: true }),
	).toBeNull()
	expect(await deleteMemory(db, owner, 'live')).toBe(true)
})

test('command memory search reaches old rows, escapes wildcards, and keeps favorites owner-scoped', async () => {
	const { sqlite, db } = createMemoryDb()
	for (let i = 0; i < 205; i++)
		insertMemory(sqlite, {
			id: `recent-${i}`,
			userId: 'owner',
			status: 'active',
			subject: `Recent memory ${i}`,
		})
	insertMemory(sqlite, {
		id: 'old',
		userId: 'owner',
		status: 'archived',
		subject: 'Quarterly backup 100%_complete',
	})
	sqlite
		.prepare("UPDATE mcp_memories SET updated_at='2020-01-01' WHERE id='old'")
		.run()
	insertMemory(sqlite, {
		id: 'foreign',
		userId: 'other',
		status: 'active',
		subject: 'Quarterly backup 100%_complete',
	})
	insertMemory(sqlite, {
		id: 'deleted',
		userId: 'owner',
		status: 'deleted',
		subject: 'Quarterly backup 100%_complete',
		deletedAt: '2026-01-01',
	})
	expect(
		(await searchMemoryMetadata(db, 'owner', 'bkp', ['foreign'])).map(
			(row) => row.id,
		),
	).toEqual(['old'])
	expect(
		(await searchMemoryMetadata(db, 'owner', '%_', [])).map((row) => row.id),
	).toEqual(['old'])
	expect(
		(await searchMemoryMetadata(db, 'owner', '', ['old', 'foreign']))[0]?.id,
	).toBe('old')
	expect(await searchMemoryMetadata(db, 'owner', "' OR 1=1 --", [])).toEqual([])
	sqlite.close()
})

test('command memory candidates normalize accents and keep older exact matches ahead of newer partial matches', async () => {
	const { sqlite, db } = createMemoryDb()
	for (let i = 0; i < 205; i++)
		insertMemory(sqlite, {
			id: `recent-${i}`,
			userId: 'owner',
			status: 'active',
			subject: `Café notes ${i}`,
		})
	insertMemory(sqlite, {
		id: 'exact',
		userId: 'owner',
		status: 'active',
		subject: 'CAFÉ',
	})
	sqlite
		.prepare("UPDATE mcp_memories SET updated_at='2020-01-01' WHERE id='exact'")
		.run()
	const results = await searchMemoryMetadata(db, 'owner', 'cafe', [])
	expect(results).toHaveLength(200)
	expect(results[0]?.id).toBe('exact')
	sqlite.close()
})
