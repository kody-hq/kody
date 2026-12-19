import type { FileMetadata, FileRevision } from '#universal/files.ts'
import { allStorageRows } from './storage-pages.ts'

export type RevisionCursor = { fileId: string; revisionId: string }

/** The catalog and history share the FileStore's SQLite transaction boundary. */
export class FileCatalog<T extends FileMetadata> {
	private ready = false
	private initializing?: Promise<void>
	private storage: DurableObjectStorage
	constructor(storage: DurableObjectStorage) {
		this.storage = storage
	}
	async initialize() {
		if (this.ready) return
		return (this.initializing ??= this.migrate().catch((error) => {
			this.initializing = undefined
			throw error
		}))
	}
	private async migrate() {
		this.storage.sql.exec(
			`CREATE TABLE IF NOT EXISTS file_catalog (id TEXT PRIMARY KEY, parent_id TEXT, name TEXT NOT NULL, trashed INTEGER NOT NULL, data TEXT NOT NULL)`,
		)
		this.storage.sql.exec(
			`CREATE INDEX IF NOT EXISTS file_catalog_parent_name ON file_catalog(parent_id,trashed,name COLLATE NOCASE,id)`,
		)
		this.storage.sql.exec(
			`CREATE TABLE IF NOT EXISTS file_history (file_id TEXT NOT NULL, id TEXT NOT NULL, created_at TEXT NOT NULL, bytes INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(file_id,id))`,
		)
		this.storage.sql.exec(
			`CREATE INDEX IF NOT EXISTS file_history_order ON file_history(file_id,created_at,id)`,
		)
		this.storage.sql.exec(
			'CREATE TABLE IF NOT EXISTS file_page_link_heads (id TEXT PRIMARY KEY, revision_id TEXT NOT NULL)',
		)
		this.storage.sql.exec(
			'CREATE TABLE IF NOT EXISTS file_page_links (source_id TEXT NOT NULL, target_id TEXT NOT NULL, path TEXT NOT NULL, PRIMARY KEY(source_id,target_id,path))',
		)
		this.storage.sql.exec(
			'CREATE INDEX IF NOT EXISTS file_page_links_target ON file_page_links(target_id,path,source_id)',
		)
		this.storage.sql.exec(
			'CREATE TABLE IF NOT EXISTS file_transfer_visibility (file_id TEXT PRIMARY KEY, attempt_id TEXT NOT NULL, hidden INTEGER NOT NULL)',
		)
		this.storage.sql.exec(
			'CREATE INDEX IF NOT EXISTS file_transfer_visibility_attempt ON file_transfer_visibility(attempt_id)',
		)
		this.storage.sql.exec(
			'CREATE VIEW IF NOT EXISTS visible_file_catalog AS SELECT * FROM file_catalog c WHERE NOT EXISTS (SELECT 1 FROM file_transfer_visibility v WHERE v.file_id=c.id AND v.hidden=1)',
		)
		this.storage.sql.exec(
			'CREATE VIEW IF NOT EXISTS visible_file_history AS SELECT * FROM file_history h WHERE NOT EXISTS (SELECT 1 FROM file_transfer_visibility v WHERE v.file_id=h.file_id AND v.hidden=1)',
		)
		if (!(await this.storage.get('catalog-sql-v1'))) {
			const legacy = await allStorageRows<T>(this.storage, 'file:')
			await this.storage.transaction(async (tx) => {
				for (const file of legacy.values()) this.put(file)
				await tx.put('catalog-sql-v1', true)
				for (const key of legacy.keys()) await tx.delete(key)
			})
		}
		this.ready = true
	}
	put(file: T) {
		const {
			revisions,
			historyCursor: _cursor,
			revisionCount: _count,
			...metadata
		} = file
		this.storage.sql.exec(
			'INSERT INTO file_catalog(id,parent_id,name,trashed,data) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET parent_id=excluded.parent_id,name=excluded.name,trashed=excluded.trashed,data=excluded.data',
			file.id,
			file.parentId ?? null,
			file.name,
			file.trashedAt ? 1 : 0,
			JSON.stringify(metadata),
		)
		for (const revision of revisions) this.putRevision(file.id, revision)
	}
	putRevision(fileId: string, revision: FileRevision) {
		this.storage.sql.exec(
			'INSERT OR IGNORE INTO file_history(file_id,id,created_at,bytes,data) VALUES(?,?,?,?,?)',
			fileId,
			revision.id,
			revision.createdAt,
			revision.bytes + (revision.collaborationBytes ?? 0),
			JSON.stringify(revision),
		)
	}
	setTransferVisibility(fileId: string, attemptId: string, hidden: boolean) {
		this.storage.sql.exec(
			'INSERT OR IGNORE INTO file_transfer_visibility(file_id,attempt_id,hidden) VALUES(?,?,?)',
			fileId,
			attemptId,
			hidden ? 1 : 0,
		)
	}
	transferOwnsItem(fileId: string, attemptId: string) {
		return !!this.storage.sql
			.exec(
				'SELECT 1 FROM file_transfer_visibility WHERE file_id=? AND attempt_id=?',
				fileId,
				attemptId,
			)
			.toArray().length
	}
	hasStagedItems(attemptId: string) {
		return !!this.storage.sql
			.exec(
				'SELECT 1 FROM file_transfer_visibility WHERE attempt_id=? LIMIT 1',
				attemptId,
			)
			.toArray().length
	}
	stagedItemIds(attemptId: string, limit: number) {
		return this.storage.sql
			.exec<{ file_id: string }>(
				'SELECT file_id FROM file_transfer_visibility WHERE attempt_id=? LIMIT ?',
				attemptId,
				limit,
			)
			.toArray()
			.map(({ file_id }) => file_id)
	}
	concludeTransfer(attemptId: string, hide: boolean) {
		if (hide)
			this.storage.sql.exec(
				'UPDATE file_transfer_visibility SET hidden=1 WHERE attempt_id=?',
				attemptId,
			)
		else
			this.storage.sql.exec(
				'DELETE FROM file_transfer_visibility WHERE attempt_id=?',
				attemptId,
			)
	}
	removeStagedItem(fileId: string, attemptId: string) {
		if (!this.transferOwnsItem(fileId, attemptId)) return
		this.remove(fileId)
		this.storage.sql.exec(
			'DELETE FROM file_transfer_visibility WHERE file_id=?',
			fileId,
		)
	}
	get(id: string): T | undefined {
		const row = this.storage.sql
			.exec<{ data: string }>(
				'SELECT data FROM visible_file_catalog WHERE id=?',
				id,
			)
			.toArray()[0]
		if (!row) return undefined
		const metadata = JSON.parse(row.data)
		const page = this.history(id)
		const revisions = page.revisions.toReversed()
		if (
			metadata.revisionId &&
			!revisions.some((r) => r.id === metadata.revisionId)
		) {
			const head = this.revision(id, metadata.revisionId)
			if (head) revisions.push(head)
		}
		return {
			...metadata,
			revisions,
			historyCursor: page.nextCursor,
			revisionCount: this.storage.sql
				.exec<{ count: number }>(
					'SELECT COUNT(*) AS count FROM visible_file_history WHERE file_id=?',
					id,
				)
				.one().count,
		} as T
	}
	history(fileId: string, cursor?: string) {
		let after: { created_at: string; id: string } | undefined
		if (cursor) {
			after = this.storage.sql
				.exec<{ created_at: string; id: string }>(
					'SELECT created_at,id FROM visible_file_history WHERE file_id=? AND id=?',
					fileId,
					cursor,
				)
				.toArray()[0]
			if (!after) throw new Error('Invalid history cursor.')
		}
		const rows = after
			? this.storage.sql
					.exec<{ id: string; data: string }>(
						'SELECT id,data FROM visible_file_history WHERE file_id=? AND (created_at,id)<(?,?) ORDER BY created_at DESC,id DESC LIMIT 51',
						fileId,
						after.created_at,
						after.id,
					)
					.toArray()
			: this.storage.sql
					.exec<{ id: string; data: string }>(
						'SELECT id,data FROM visible_file_history WHERE file_id=? ORDER BY created_at DESC,id DESC LIMIT 51',
						fileId,
					)
					.toArray()
		return {
			revisions: rows
				.slice(0, 50)
				.map((row) => JSON.parse(row.data) as FileRevision),
			nextCursor: rows.length > 50 ? rows[49]!.id : null,
		}
	}
	revision(fileId: string, id: string, includeHidden = false) {
		const row = this.storage.sql
			.exec<{ data: string }>(
				includeHidden
					? 'SELECT data FROM file_history WHERE file_id=? AND id=?'
					: 'SELECT data FROM visible_file_history WHERE file_id=? AND id=?',
				fileId,
				id,
			)
			.toArray()[0]
		return row ? (JSON.parse(row.data) as FileRevision) : undefined
	}
	transferMetadata(id: string, includeHidden = false) {
		const row = this.storage.sql
			.exec<{ data: string }>(
				includeHidden
					? 'SELECT data FROM file_catalog WHERE id=?'
					: 'SELECT data FROM visible_file_catalog WHERE id=?',
				id,
			)
			.toArray()[0]
		return row ? (JSON.parse(row.data) as Omit<T, 'revisions'>) : null
	}
	hasTransferItem(id: string) {
		return !!this.storage.sql
			.exec('SELECT 1 FROM file_catalog WHERE id=?', id)
			.toArray().length
	}
	transferItemPage(after: string | null) {
		const limit = 32
		const rows = this.storage.sql
			.exec<{ id: string; data: string }>(
				'SELECT id,data FROM visible_file_catalog WHERE id > ? ORDER BY id LIMIT ?',
				after ?? '',
				limit + 1,
			)
			.toArray()
		return {
			items: rows
				.slice(0, limit)
				.map(({ data }) => JSON.parse(data) as Omit<T, 'revisions'>),
			nextCursor: rows.length > limit ? rows[limit - 1]!.id : null,
		}
	}
	transferRevisionPage(after: { fileId: string; revisionId: string } | null) {
		const limit = 64
		const rows = this.storage.sql
			.exec<{ file_id: string; id: string; data: string }>(
				'SELECT file_id,id,data FROM visible_file_history WHERE (file_id,id) > (?,?) ORDER BY file_id,id LIMIT ?',
				after?.fileId ?? '',
				after?.revisionId ?? '',
				limit + 1,
			)
			.toArray()
		const last = rows.length > limit ? rows[limit - 1]! : null
		return {
			revisions: rows.slice(0, limit).map(({ file_id, data }) => ({
				fileId: file_id,
				revision: JSON.parse(data) as FileRevision,
			})),
			nextCursor: last ? { fileId: last.file_id, revisionId: last.id } : null,
		}
	}
	all() {
		return this.storage.sql
			.exec<{ data: string; head: string | null; count: number }>(
				`SELECT c.data,h.data AS head,(SELECT COUNT(*) FROM file_history WHERE file_id=c.id) AS count FROM visible_file_catalog c LEFT JOIN file_history h ON h.file_id=c.id AND h.id=json_extract(c.data,'$.revisionId') ORDER BY c.id`,
			)
			.toArray()
			.map(
				(row) =>
					({
						...JSON.parse(row.data),
						revisions: row.head ? [JSON.parse(row.head)] : [],
						revisionCount: row.count,
					}) as T,
			)
	}

	allRevisions() {
		return this.storage.sql
			.exec<{ file_id: string; data: string }>(
				'SELECT file_id,data FROM visible_file_history ORDER BY file_id,created_at,id',
			)
			.toArray()
			.map((row) => ({
				fileId: row.file_id,
				revision: JSON.parse(row.data) as FileRevision,
			}))
	}
	externalRevisions(fileId?: string) {
		return this.storage.sql
			.exec<{
				file_id: string
				id: string
				storage_id: string
				checkpoint_bytes: number | null
			}>(
				`SELECT file_id,id,json_extract(data,'$.storageId') AS storage_id,
					json_extract(data,'$.collaborationBytes') AS checkpoint_bytes
				FROM visible_file_history
				WHERE json_extract(data,'$.storageId') IS NOT NULL${fileId ? ' AND file_id=?' : ''}`,
				...(fileId ? [fileId] : []),
			)
			.toArray()
	}
	usedBytes() {
		return this.includedStorageSummary().bytes
	}
	includedStorageSummary() {
		return this.storage.sql
			.exec<{ revisionCount: number; bytes: number }>(
				"SELECT COUNT(*) AS revisionCount, COALESCE(SUM(bytes),0) AS bytes FROM visible_file_history WHERE json_extract(data,'$.storageId') IS NULL",
			)
			.one()
	}
	includedRevisionsPage(after: RevisionCursor | null, limit: number) {
		const rows = this.storage.sql
			.exec<{ file_id: string; id: string; data: string }>(
				"SELECT file_id,id,data FROM visible_file_history WHERE json_extract(data,'$.storageId') IS NULL AND (file_id,id) > (?,?) ORDER BY file_id,id LIMIT ?",
				after?.fileId ?? '',
				after?.revisionId ?? '',
				limit + 1,
			)
			.toArray()
		const last = rows.length > limit ? rows[limit - 1]! : null
		return {
			revisions: rows.slice(0, limit).map(({ file_id, data }) => ({
				fileId: file_id,
				revision: JSON.parse(data) as FileRevision,
			})),
			nextCursor: last ? { fileId: last.file_id, revisionId: last.id } : null,
		}
	}
	setRevisionStorageId(fileId: string, revisionId: string, storageId: string) {
		return (
			this.storage.sql.exec(
				"UPDATE file_history SET data=json_set(data,'$.storageId',?) WHERE (file_id,id) IN (SELECT file_id,id FROM visible_file_history WHERE file_id=? AND id=? AND json_extract(data,'$.storageId') IS NULL)",
				storageId,
				fileId,
				revisionId,
			).rowsWritten > 0
		)
	}
	setPageLinks(
		sourceId: string,
		revisionId: string,
		references: Array<{ fileId: string; path: string }>,
	) {
		this.storage.sql.exec(
			'DELETE FROM file_page_links WHERE source_id=?',
			sourceId,
		)
		this.storage.sql.exec(
			"INSERT INTO file_page_links(source_id,target_id,path) SELECT ?,json_extract(value,'$.fileId'),json_extract(value,'$.path') FROM json_each(?)",
			sourceId,
			JSON.stringify(references),
		)
		this.storage.sql.exec(
			'INSERT INTO file_page_link_heads(id,revision_id) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET revision_id=excluded.revision_id',
			sourceId,
			revisionId,
		)
	}
	pagesMissingLinks(
		mediaType: string,
		allowedIds: Array<string>,
		limit: number,
		after?: string,
	) {
		return this.storage.sql
			.exec<{ id: string; revision_id: string }>(
				`SELECT c.id,json_extract(c.data,'$.revisionId') AS revision_id
			FROM visible_file_catalog c LEFT JOIN file_page_link_heads h ON h.id=c.id
			WHERE c.id>? AND c.trashed=0 AND json_extract(c.data,'$.mediaType')=?
					AND c.id IN (SELECT value FROM json_each(?))
				AND json_extract(c.data,'$.revisionId') IS NOT NULL
				AND h.revision_id IS NOT json_extract(c.data,'$.revisionId')
			ORDER BY c.id LIMIT ?`,
				after ?? '',
				mediaType,
				JSON.stringify(allowedIds),
				limit,
			)
			.toArray()
	}
	referencingPages(
		targetId: string,
		paths: Array<string>,
		allowedIds: Array<string>,
	) {
		return this.storage.sql
			.exec<{ source_id: string }>(
				`SELECT DISTINCT links.source_id FROM file_page_links links
			JOIN visible_file_catalog c ON c.id=links.source_id
			WHERE links.target_id=? AND links.source_id<>? AND c.trashed=0
				AND (links.path='' OR links.path IN (SELECT value FROM json_each(?)))
				AND links.source_id IN (SELECT value FROM json_each(?))
			ORDER BY links.source_id`,
				targetId,
				targetId,
				JSON.stringify(paths),
				JSON.stringify(allowedIds),
			)
			.toArray()
			.map(({ source_id }) => source_id)
	}

	remove(id: string) {
		this.storage.sql.exec('DELETE FROM file_page_links WHERE source_id=?', id)
		this.storage.sql.exec('DELETE FROM file_page_link_heads WHERE id=?', id)
		this.storage.sql.exec('DELETE FROM file_history WHERE file_id=?', id)
		this.storage.sql.exec('DELETE FROM file_catalog WHERE id=?', id)
	}
	page(parentId: string | null, cursor?: string, includeTrash = false) {
		const after = cursor ? this.transferMetadata(cursor) : null
		if (cursor && !after) throw new Error('Invalid directory cursor.')
		const rows = this.storage.sql
			.exec<{ id: string; data: string; head: string | null; count: number }>(
				`SELECT c.id,c.data,h.data AS head,(SELECT COUNT(*) FROM file_history WHERE file_id=c.id) AS count
				FROM (
					SELECT id,name,data FROM visible_file_catalog
					WHERE parent_id IS ? AND (? OR trashed=0) AND (name COLLATE NOCASE,id)>(?,?)
					ORDER BY name COLLATE NOCASE,id LIMIT 101
				) c
				LEFT JOIN file_history h ON h.file_id=c.id AND h.id=json_extract(c.data,'$.revisionId')
				ORDER BY c.name COLLATE NOCASE,c.id`,
				parentId,
				includeTrash ? 1 : 0,
				after?.name ?? '',
				after?.id ?? '',
			)
			.toArray()
		return {
			files: rows.slice(0, 100).map(
				(row) =>
					({
						...JSON.parse(row.data),
						revisions: row.head ? [JSON.parse(row.head)] : [],
						historyCursor: undefined,
						revisionCount: row.count,
					}) as T,
			),
			nextCursor: rows.length > 100 ? rows[99]!.id : null,
		}
	}
}
