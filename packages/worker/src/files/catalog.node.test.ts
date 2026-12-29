import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { expect, test } from 'vitest'
import type { FileMetadata, FileRevision } from '#universal/files.ts'
import { workspaceDirectoryMediaType } from '#universal/workspace-page.ts'
import { admitFileOperation, checkCatalogCapacity } from './operation-limits.ts'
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
					rowsWritten: db.prepare('SELECT changes() AS changes').get()!.changes,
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

test('usage tracks only visible managed history, including trash, checkpoints and migration', async () => {
	using db = new DatabaseSync(':memory:')
	const { catalog } = await createCatalog(db)
	const one = file('a', {
		trashedAt: revision(0).createdAt,
		revisions: [
			{ ...revision(0), collaborationBytes: 7 },
			{ ...revision(1), storageId: 'external' },
		],
	})
	catalog.put(one)
	catalog.put(one)
	expect(catalog.includedStorageSummary()).toEqual({
		revisionCount: 1,
		bytes: 49,
	})
	expect(catalog.get('a')?.revisionCount).toBe(2)
	catalog.setTransferVisibility('b', 'target', true)
	catalog.put(file('b', { revisions: [revision(0), revision(1)] }))
	catalog.setTransferVisibility('c', 'aborted', true)
	catalog.put(file('c', { revisions: [revision(0)] }))
	catalog.removeStagedItem('c', 'aborted')
	expect(catalog.usedBytes()).toBe(49)
	catalog.concludeTransfer('target', false)
	catalog.concludeTransfer('target', false)
	expect(catalog.includedStorageSummary()).toEqual({
		revisionCount: 3,
		bytes: 133,
	})
	catalog.setTransferVisibility('b', 'source', false)
	catalog.concludeTransfer('source', true)
	catalog.concludeTransfer('source', true)
	catalog.removeStagedItem('b', 'source')
	expect(catalog.usedBytes()).toBe(49)
	db.exec('BEGIN')
	expect(catalog.setRevisionStorageId('a', revision(0).id, 'bucket')).toBe(true)
	expect(catalog.usedBytes()).toBe(0)
	db.exec('ROLLBACK')
	expect(catalog.usedBytes()).toBe(49)
	catalog.remove('a')
	expect(catalog.includedStorageSummary()).toEqual({
		revisionCount: 0,
		bytes: 0,
	})
})

test('existing catalogs are backfilled once, including staged transfers', async () => {
	using db = new DatabaseSync(':memory:')
	const { catalog } = await createCatalog(db)
	catalog.put(
		file('a', {
			revisions: [revision(0), { ...revision(1), storageId: 'bucket' }],
		}),
	)
	catalog.put(file('b', { revisions: [revision(0)] }))
	catalog.setTransferVisibility('b', 'target', true)
	db.exec('DELETE FROM file_usage; DELETE FROM workspace_file_usage')
	for (let i = 0; i < 2; i++) {
		const { catalog: reopened } = await createCatalog(db)
		expect(reopened.includedStorageSummary()).toEqual({
			revisionCount: 1,
			bytes: 42,
		})
		expect(reopened.get('a')?.revisionCount).toBe(2)
	}
	catalog.concludeTransfer('target', false)
	expect(catalog.usedBytes()).toBe(84)
})

test('recent pages seek across equal timestamps and remain usable after deleting the boundary', async () => {
	using db = new DatabaseSync(':memory:')
	const { catalog } = await createCatalog(db)
	for (let n = 0; n < 202; n++) {
		const r = revision(1)
		catalog.put(
			file(String(n).padStart(3, '0'), {
				revisionId: r.id,
				revisions: [r],
				parentId: n < 101 ? 'parent' : undefined,
			}),
		)
	}
	const page = catalog.recent()
	expect(page.files).toHaveLength(100)
	catalog.remove(page.nextCursor!.id)
	const second = catalog.recent({ cursor: page.nextCursor! })
	const third = catalog.recent({ cursor: second.nextCursor! })
	expect(third.nextCursor).toBeNull()
	expect(
		new Set(
			[...page.files, ...second.files, ...third.files].map((item) => item.id),
		).size,
	).toBe(202)
	expect(catalog.recent({ parentId: 'parent', search: '0%' }).files).toEqual([])
	expect(
		catalog
			.recent({ parentId: 'parent', search: '001' })
			.files.map((item) => item.id),
	).toEqual(['001'])
	expect(catalog.recent({ parentId: null, search: '001' }).files).toEqual([])
})

test('search indexes existing names once and follows rename, trash, transfers and deletion', async () => {
	using db = new DatabaseSync(':memory:')
	const { catalog } = await createCatalog(db)
	const head = revision(1)
	const initial = file('invoice', {
		name: 'North "A" 100%_paid.pdf',
		revisionId: head.id,
		revisions: [head],
	})
	catalog.put(initial)
	// An older catalog has the documents but no search index.
	db.exec(
		'DROP TRIGGER file_names_added; DROP TRIGGER file_names_removed; DROP TRIGGER file_names_renamed; DROP TABLE file_names',
	)
	for (let i = 0; i < 2; i++) {
		const { catalog: reopened } = await createCatalog(db)
		expect(
			reopened.recent({ search: '"a" 100%_' }).files.map((row) => row.id),
		).toEqual(['invoice'])
		expect(reopened.recent({ search: 'northern' }).files).toEqual([])
	}
	const renamed = { ...initial, name: 'West coast.pdf' }
	catalog.putMetadata(renamed)
	expect(catalog.recent({ search: 'North' }).files).toEqual([])
	expect(catalog.recent({ search: 'COAST' }).files).toHaveLength(1)
	catalog.setTransferVisibility(initial.id, 'incoming', true)
	expect(catalog.recent({ search: 'coast' }).files).toEqual([])
	catalog.concludeTransfer('incoming', false)
	catalog.putMetadata({ ...renamed, trashedAt: head.createdAt })
	expect(catalog.recent({ search: 'coast' }).files).toEqual([])
	expect(catalog.recent({ search: 'coast', trash: 'only' }).files).toHaveLength(
		1,
	)
	catalog.remove(initial.id)
	catalog.put({ ...initial, id: 'another', name: 'Proposal.md' })
	expect(catalog.recent({ search: 'coast', trash: 'include' }).files).toEqual(
		[],
	)
	expect(
		catalog.recent({ search: 'proposal' }).files.map((item) => item.id),
	).toEqual(['another'])
	db.exec("INSERT INTO file_names(file_names,rank) VALUES('integrity-check',1)")
})

test('broad name searches page by date and preserve literal characters', async () => {
	using db = new DatabaseSync(':memory:')
	const { catalog } = await createCatalog(db)
	const head = revision(0)
	for (let i = 0; i < 165; i++)
		catalog.put(
			file(String(i), {
				name: `Invoice 50%_${i}.pdf`,
				revisionId: head.id,
				revisions: [head],
			}),
		)
	const first = catalog.recent({ search: '50%_' })
	const second = catalog.recent({ search: '50%_', cursor: first.nextCursor! })
	expect(first.files).toHaveLength(100)
	expect(second.files).toHaveLength(65)
	expect(second.nextCursor).toBeNull()
	expect(catalog.recent({ search: '%_' }).files).toHaveLength(100)
	expect(catalog.recent({ search: '50__' }).files).toEqual([])
})

test('automated budgets refill independently, catalog capacity has a safety margin', async () => {
	using db = new DatabaseSync(':memory:')
	await createCatalog(db)
	const sql = {
		exec(query: string, ...bindings: Array<SQLInputValue>) {
			const rows = db.prepare(query).all(...bindings)
			return { toArray: () => rows }
		},
		databaseSize: 8_000_000_000,
	} as unknown as SqlStorage
	db.exec("INSERT INTO file_operation_budget VALUES('write',0,10)")
	expect(() => admitFileOperation(sql, 'write', 11)).toThrow(
		'automated file activity',
	)
	admitFileOperation(sql, 'read', 11)
	admitFileOperation(sql, 'write', 36_010)
	expect(() => admitFileOperation(sql, 'write', 36_011)).toThrow(
		'automated file activity',
	)
	expect(() => checkCatalogCapacity(sql)).toThrow('too many files')
})

test('published folders page past restricted rows and survive a removed boundary', async () => {
	using db = new DatabaseSync(':memory:')
	const { catalog } = await createCatalog(db)
	const head = revision(0)
	for (let i = 0; i < 204; i++) {
		const id = String(i).padStart(3, '0')
		catalog.put(
			file(id, {
				parentId: 'root',
				accessMode: i % 2 === 0 ? 'restricted' : undefined,
				revisionId: head.id,
				revisions: [head],
			}),
		)
	}
	const first = catalog.page('root', undefined, false, true)
	expect(first.files).toHaveLength(100)
	expect(first.files.every((item) => item.accessMode !== 'restricted')).toBe(
		true,
	)
	const last = first.files.at(-1)!
	expect(last.id).toBe('199')
	catalog.remove(last.id)
	const next = catalog.page(
		'root',
		{ name: last.name, id: last.id },
		false,
		true,
	)
	expect(next.files.map((item) => item.id)).toEqual(['201', '203'])
	expect(next.nextCursor).toBeNull()
})

test('HTML previews look up only an exact, live path even outside the first page', async () => {
	using db = new DatabaseSync(':memory:')
	const { catalog, results } = await createCatalog(db)
	const head = revision(0),
		published = { revisionId: head.id, revisions: [head] }
	for (let i = 0; i < 150; i++) catalog.put(file(String(i), published))
	catalog.put(
		file('Images', { ...published, mediaType: workspaceDirectoryMediaType }),
	)
	catalog.put(file('logo.svg', { ...published, parentId: 'Images' }))
	results.length = 0
	const find = (names: Array<string>) =>
		catalog
			.previewPath(null, names, workspaceDirectoryMediaType)
			.map((item) => item.id)
	expect(find(['Images', 'logo.svg'])).toEqual(['Images', 'logo.svg'])
	expect(results.map((rows) => rows.length)).toEqual([1, 1])
	expect(find(['images', 'logo.svg'])).toEqual([])
	expect(find(['logo.svg'])).toEqual([])
	expect(find(['Images'])).toEqual([])
	catalog.put(
		file('Images', {
			...published,
			mediaType: workspaceDirectoryMediaType,
			trashedAt: head.createdAt,
		}),
	)
	expect(find(['Images', 'logo.svg'])).toEqual([])
})
