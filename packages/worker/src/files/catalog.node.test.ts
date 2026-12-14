import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { expect, test } from 'vitest'
import type { FileMetadata, FileRevision } from '#universal/files.ts'
import { workspaceDirectoryMediaType } from '#universal/workspace-page.ts'
import { FileCatalog } from './catalog.ts'

async function createCatalog(db: DatabaseSync) {
	const results: Array<ReturnType<ReturnType<DatabaseSync['prepare']>['all']>> =
		[]
	const catalog = new FileCatalog({
		get: async () => true,
		sql: {
			exec(query: string, ...bindings: Array<SQLInputValue>) {
				const rows = db.prepare(query).all(...bindings)
				results.push(rows)
				return {
					toArray: () => rows,
					one: () => rows[0],
				}
			},
		},
	} as unknown as DurableObjectStorage)
	await catalog.initialize()
	return { catalog, results }
}

function revision(index: number): FileRevision {
	return {
		id: `revision-${index}`,
		createdAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
		author: 'Alice',
		bytes: 42,
		sha256: `hash-${index}`,
	}
}

function file(id: string, fields: Partial<FileMetadata> = {}): FileMetadata {
	return {
		id,
		name: id,
		createdAt: revision(0).createdAt,
		updatedAt: revision(0).createdAt,
		mediaType: 'text/plain',
		revisionId: null,
		revisions: [],
		...fields,
	}
}

test('directory pages read only selected heads and counts in bounded SQL statements', async () => {
	using db = new DatabaseSync(':memory:')
	const { catalog, results } = await createCatalog(db)
	const revisions = Array.from({ length: 52 }, (_, index) => revision(index))
	const files = Array.from({ length: 101 }, (_, index) => {
		const id = String(index).padStart(3, '0')
		const head = revisions[index % 2 === 0 ? 0 : 51]!
		const name = index === 100 ? 'fILE 099' : `File ${id}`
		catalog.put(file(id, { name, revisionId: head.id, revisions }))
		return {
			id,
			name,
			revisionId: head.id,
			revisions: [head],
			revisionCount: 52,
		}
	})

	results.length = 0
	const first = catalog.page(null)
	expect(first.files).toMatchObject(files.slice(0, 100))
	expect(
		first.files.every(({ historyCursor }) => historyCursor === undefined),
	).toBe(true)
	expect(first.nextCursor).toBe('099')
	expect(results).toHaveLength(1)
	expect(results[0]!.map((row) => row.head)).toEqual(
		files.map((file) => JSON.stringify(file.revisions[0])),
	)

	results.length = 0
	const second = catalog.page(null, first.nextCursor!)
	expect(second.files).toMatchObject(files.slice(100))
	expect(second.nextCursor).toBeNull()
	expect(results).toHaveLength(2)
	expect(results[0]).toEqual([{ data: expect.any(String) }])
	expect(results[1]!.map((row) => row.head)).toEqual([
		JSON.stringify(files[100]!.revisions[0]),
	])
})

test('directory pages preserve visibility, trash, and empty histories', async () => {
	using db = new DatabaseSync(':memory:')
	const { catalog } = await createCatalog(db)
	const folder = file('folder', { mediaType: workspaceDirectoryMediaType })
	const empty = file('empty', { parentId: folder.id, revisionId: 'missing' })
	const trashed = file('trash', {
		trashedAt: revision(0).createdAt,
		revisionId: revision(0).id,
		revisions: [revision(0)],
	})
	catalog.put(folder)
	catalog.put(empty)
	catalog.put(trashed)
	catalog.put(
		file('hidden', { revisionId: revision(0).id, revisions: [revision(0)] }),
	)
	catalog.setTransferVisibility('hidden', 'transfer', true)

	expect(catalog.page(null)).toEqual({
		files: [{ ...folder, historyCursor: undefined, revisionCount: 0 }],
		nextCursor: null,
	})
	expect(catalog.page(null, undefined, true).files).toMatchObject([
		folder,
		{ ...trashed, revisionCount: 1 },
	])
	expect(catalog.page(folder.id)).toEqual({
		files: [{ ...empty, historyCursor: undefined, revisionCount: 0 }],
		nextCursor: null,
	})
	expect(catalog.page(null, trashed.id)).toEqual({
		files: [],
		nextCursor: null,
	})
	expect(() => catalog.page(null, 'hidden', true)).toThrow(
		'Invalid directory cursor.',
	)
	expect(() => catalog.page(null, 'missing')).toThrow(
		'Invalid directory cursor.',
	)
})
