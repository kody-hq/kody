import type { FileMetadata, FileRevision } from '#universal/files.ts'
import { initializeRetention, ensureFreshRevision } from './retention.ts'
import type { FileTreeEntry } from './tree-access.ts'

export type RevisionCursor = { fileId: string; revisionId: string }

type CatalogCursor = { updatedAt: string; id: string }
export type CatalogQuery = {
	cursor?: CatalogCursor
	trash?: 'include' | 'only'
	search?: string
	parentId?: string | null
	backlinks?: { targetId: string; paths: Array<string>; mediaType: string }
}
type HeaderRow = { data: string; head: string | null; count: number }
const headerColumns = `c.data,h.data AS head,COALESCE((SELECT revisions FROM file_usage WHERE file_id=c.id),0) AS count`
const headJoin = `LEFT JOIN file_history h ON h.file_id=c.id AND h.id=json_extract(c.data,'$.revisionId')`
function header<T extends FileMetadata>(row: HeaderRow): T {
	return {
		...JSON.parse(row.data),
		revisions: row.head ? [JSON.parse(row.head)] : [],
		revisionCount: row.count,
	} as T
}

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
		this.storage.sql.exec(
			'CREATE INDEX IF NOT EXISTS file_catalog_all_children ON file_catalog(parent_id,name COLLATE NOCASE,id)',
		)
		this.storage.sql.exec(
			"CREATE INDEX IF NOT EXISTS file_catalog_rooms ON file_catalog(id) WHERE json_extract(data,'$.collaboration')=1",
		)
		// SQLite cannot seek a tuple starting with an expression. One ordered key also
		// handles thousands of rows with the same ISO timestamp on a bulk import.
		this.storage.sql.exec(
			"CREATE INDEX IF NOT EXISTS file_catalog_recent ON file_catalog((json_extract(data,'$.updatedAt')||':'||id)) WHERE json_extract(data,'$.revisionId') IS NOT NULL",
		)
		this.storage.sql.exec(
			"CREATE INDEX IF NOT EXISTS file_catalog_recent_by_state ON file_catalog(trashed,(json_extract(data,'$.updatedAt')||':'||id)) WHERE json_extract(data,'$.revisionId') IS NOT NULL",
		)
		this.storage.sql.exec(
			"CREATE INDEX IF NOT EXISTS file_catalog_children_by_state ON file_catalog(parent_id,trashed,(json_extract(data,'$.updatedAt')||':'||id)) WHERE json_extract(data,'$.revisionId') IS NOT NULL",
		)
		this.storage.sql.exec(
			"CREATE INDEX IF NOT EXISTS file_catalog_kinds ON file_catalog(trashed,json_extract(data,'$.mediaType'),(json_extract(data,'$.updatedAt')||':'||id)) WHERE json_extract(data,'$.revisionId') IS NOT NULL",
		)
		this.storage.sql.exec(
			'CREATE TABLE IF NOT EXISTS file_upload_parts (write_id TEXT NOT NULL,part INTEGER NOT NULL,etag TEXT NOT NULL,PRIMARY KEY(write_id,part))',
		)
		this.storage.sql.exec(
			'CREATE TABLE IF NOT EXISTS file_operation_budget (kind TEXT PRIMARY KEY,tokens REAL NOT NULL,updated INTEGER NOT NULL)',
		)
		this.initializeNameSearch()
		this.initializeTotals()
		initializeRetention(this.storage.sql)
		if (!(await this.storage.get('catalog-sql-v1'))) {
			// Keep the memory cost of an older workspace's first visit bounded.
			// Each committed batch removes only the keys it imported. A restart
			// can safely continue from the first key left in the old catalog.
			const limit = 32
			for (;;) {
				const complete = await this.storage.transaction(async (tx) => {
					const batch = await tx.list<T>({ prefix: 'file:', limit })
					for (const file of batch.values()) this.put(file)
					if (batch.size) await tx.delete([...batch.keys()])
					if (batch.size === limit) return false
					await tx.put('catalog-sql-v1', true)
					return true
				})
				if (complete) break
			}
		}
		this.ready = true
	}
	/** The index stores trigrams only. The catalog is the source of names and
	 * visibility. Rebuild existing names once, then index actual name changes. */
	private initializeNameSearch() {
		const sql = this.storage.sql
		if (
			sql
				.exec(
					"SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='file_names_renamed'",
				)
				.toArray().length
		)
			return
		sql.exec(
			"CREATE VIRTUAL TABLE IF NOT EXISTS file_names USING fts5(name,content='file_catalog',tokenize='trigram')",
		)
		sql.exec("INSERT INTO file_names(file_names) VALUES('rebuild')")
		const add = 'INSERT INTO file_names(rowid,name) VALUES(NEW.rowid,NEW.name)'
		const remove =
			"INSERT INTO file_names(file_names,rowid,name) VALUES('delete',OLD.rowid,OLD.name)"
		sql.exec(
			`CREATE TRIGGER IF NOT EXISTS file_names_added AFTER INSERT ON file_catalog BEGIN ${add}; END`,
		)
		sql.exec(
			`CREATE TRIGGER IF NOT EXISTS file_names_removed AFTER DELETE ON file_catalog BEGIN ${remove}; END`,
		)
		sql.exec(`CREATE TRIGGER IF NOT EXISTS file_names_renamed AFTER UPDATE OF name ON file_catalog
			WHEN OLD.name<>NEW.name BEGIN ${remove}; ${add}; END`)
	}
	/** Keep counts in the same SQL statement as each mutation. Hidden transfer
	 * rows count only after publication. Trash still occupies storage. */
	private initializeTotals() {
		const sql = this.storage.sql
		sql.exec(`CREATE TABLE IF NOT EXISTS file_usage (
			file_id TEXT PRIMARY KEY, revisions INTEGER NOT NULL,
			included INTEGER NOT NULL, bytes INTEGER NOT NULL
		)`)
		sql.exec(`CREATE TABLE IF NOT EXISTS workspace_file_usage (
			id INTEGER PRIMARY KEY CHECK(id=1), revisions INTEGER NOT NULL, bytes INTEGER NOT NULL
		)`)
		if (
			sql.exec('SELECT 1 FROM workspace_file_usage WHERE id=1').toArray().length
		)
			return
		// Permanent: initialize totals once for each workspace. KV imports below use the same triggers as new writes.
		sql.exec(`INSERT OR REPLACE INTO file_usage
			SELECT file_id,COUNT(*),SUM(json_extract(data,'$.storageId') IS NULL),
			SUM(CASE WHEN json_extract(data,'$.storageId') IS NULL THEN bytes ELSE 0 END)
			FROM file_history GROUP BY file_id`)
		const managed = (row: string) =>
			`(json_extract(${row}.data,'$.storageId') IS NULL)`
		const visible = (row: string) =>
			`NOT EXISTS (SELECT 1 FROM file_transfer_visibility WHERE file_id=${row}.file_id AND hidden=1)`
		const add = managed('NEW')
		const remove = managed('OLD')
		sql.exec(`CREATE TRIGGER IF NOT EXISTS file_usage_insert AFTER INSERT ON file_history BEGIN
			INSERT INTO file_usage VALUES(NEW.file_id,1,${add},NEW.bytes*${add})
			ON CONFLICT(file_id) DO UPDATE SET revisions=revisions+1,
				included=included+excluded.included,bytes=bytes+excluded.bytes;
			UPDATE workspace_file_usage SET revisions=revisions+1,bytes=bytes+NEW.bytes
				WHERE ${add} AND ${visible('NEW')};
		END`)
		sql.exec(`CREATE TRIGGER IF NOT EXISTS file_usage_delete AFTER DELETE ON file_history BEGIN
			UPDATE file_usage SET revisions=revisions-1,included=included-${remove},
				bytes=bytes-OLD.bytes*${remove} WHERE file_id=OLD.file_id;
			DELETE FROM file_usage WHERE file_id=OLD.file_id AND revisions=0;
			UPDATE workspace_file_usage SET revisions=revisions-1,bytes=bytes-OLD.bytes
				WHERE ${remove} AND ${visible('OLD')};
		END`)
		const delta = `bytes=bytes+NEW.bytes*${add}-OLD.bytes*${remove}`
		sql.exec(`CREATE TRIGGER IF NOT EXISTS file_usage_update AFTER UPDATE OF data,bytes ON file_history BEGIN
			UPDATE file_usage SET included=included+${add}-${remove},${delta} WHERE file_id=NEW.file_id;
			UPDATE workspace_file_usage SET revisions=revisions+${add}-${remove},${delta}
				WHERE ${visible('NEW')};
		END`)
		for (const [event, row, sign, condition] of [
			['INSERT', 'NEW', '-', 'NEW.hidden=1'],
			['DELETE', 'OLD', '+', 'OLD.hidden=1'],
			['UPDATE', 'NEW', '-', 'NEW.hidden=1 AND OLD.hidden=0'],
			['UPDATE', 'NEW', '+', 'NEW.hidden=0 AND OLD.hidden=1'],
		] as const) {
			sql.exec(`CREATE TRIGGER IF NOT EXISTS file_usage_${event}_${sign === '+' ? 'show' : 'hide'}
				AFTER ${event} ON file_transfer_visibility WHEN ${condition} BEGIN
				UPDATE workspace_file_usage SET
					revisions=revisions${sign}COALESCE((SELECT included FROM file_usage WHERE file_id=${row}.file_id),0),
					bytes=bytes${sign}COALESCE((SELECT bytes FROM file_usage WHERE file_id=${row}.file_id),0);
			END`)
		}
		sql.exec(`INSERT INTO workspace_file_usage
			SELECT 1,COALESCE(SUM(included),0),COALESCE(SUM(bytes),0) FROM file_usage u
			WHERE NOT EXISTS (SELECT 1 FROM file_transfer_visibility WHERE file_id=u.file_id AND hidden=1)`)
	}
	put(file: T) {
		this.putMetadata(file)
		for (const revision of file.revisions) this.putRevision(file.id, revision)
	}
	// Renames, moves and collaboration activation never rewrite history.
	putMetadata(file: T) {
		const {
			revisions: _revisions,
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
	}
	checkRevisionId(fileId: string, id: string) {
		ensureFreshRevision(this.storage.sql, fileId, id)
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
					'SELECT COALESCE((SELECT revisions FROM file_usage WHERE file_id=?),0) AS count',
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
	header(id: string) {
		const row = this.storage.sql
			.exec<HeaderRow>(
				`SELECT ${headerColumns} FROM visible_file_catalog c ${headJoin} WHERE c.id=?`,
				id,
			)
			.toArray()[0]
		return row ? header<T>(row) : null
	}
	previewPath(
		parentId: string | null,
		names: Array<string>,
		directory: string,
	) {
		const path: Array<T> = []
		for (const [i, name] of names.entries()) {
			const row = this.storage.sql
				.exec<HeaderRow>(
					`SELECT ${headerColumns} FROM visible_file_catalog c ${headJoin}
				WHERE c.parent_id IS ? AND c.trashed=0 AND c.name COLLATE NOCASE=? AND c.name=?
				AND json_extract(c.data,'$.revisionId') IS NOT NULL
				AND (json_extract(c.data,'$.mediaType')=?)=? ORDER BY c.id LIMIT 1`,
					parentId,
					name,
					name,
					directory,
					Number(i < names.length - 1),
				)
				.toArray()[0]
			if (!row) return []
			const file = header<T>(row)
			path.push(file)
			parentId = file.id
		}
		return path
	}
	hasChildren(id: string) {
		return (
			this.storage.sql
				.exec(
					'SELECT 1 FROM visible_file_catalog WHERE parent_id=? LIMIT 1',
					id,
				)
				.toArray().length > 0
		)
	}
	/** Keyset pagination stays valid when the last item is renamed, moved or deleted. */
	recent({ cursor, trash, search, parentId, backlinks }: CatalogQuery = {}) {
		const filters = ["json_extract(c.data,'$.revisionId') IS NOT NULL"]
		const values: Array<string | null> = []
		if (trash !== 'include')
			filters.push(trash === 'only' ? 'c.trashed=1' : 'c.trashed=0')
		if (parentId !== undefined) {
			filters.push('c.parent_id IS ?')
			values.push(parentId)
		}
		if (cursor) {
			filters.push("(json_extract(c.data,'$.updatedAt')||':'||c.id) < ?")
			values.push(cursor.updatedAt + ':' + cursor.id)
		}
		if (backlinks) {
			filters.push(`json_extract(c.data,'$.mediaType')=? AND (
				NOT EXISTS (SELECT 1 FROM file_page_link_heads existing WHERE existing.id=c.id AND existing.revision_id=json_extract(c.data,'$.revisionId'))
				OR EXISTS (SELECT 1 FROM file_page_links links WHERE links.source_id=c.id
					AND links.target_id=? AND (links.path='' OR links.path IN (SELECT value FROM json_each(?))))
			)`)
			values.push(
				backlinks.mediaType,
				backlinks.targetId,
				JSON.stringify(backlinks.paths),
			)
		}
		let source = 'visible_file_catalog c'
		if (search) {
			// A rare name should drive the join. For a common substring like
			// ".pdf", use the recent index and stop after a page of matches.
			if (Array.from(search).length >= 3 && !search.includes('\0')) {
				const matches = this.storage.sql
					.exec<{ rowid: number }>(
						'SELECT rowid FROM file_names WHERE name MATCH ? LIMIT 129',
						'"' + search.replaceAll('"', '""') + '"',
					)
					.toArray()
				if (!matches.length) return { files: [], nextCursor: null }
				if (matches.length <= 128) {
					source =
						'json_each(?) n CROSS JOIN file_catalog f ON f.rowid=n.value CROSS JOIN visible_file_catalog c ON c.id=f.id'
					values.unshift(JSON.stringify(matches.map((row) => row.rowid)))
				}
			}
			filters.push('instr(lower(c.name),lower(?))>0')
			values.push(search)
		}
		const size = backlinks ? 12 : 100
		const rows = this.storage.sql
			.exec<HeaderRow>(
				`SELECT ${headerColumns} FROM ${source} ${headJoin}
			WHERE ${filters.join(' AND ')}
			ORDER BY (json_extract(c.data,'$.updatedAt')||':'||c.id) DESC LIMIT ?`,
				...values,
				size + 1,
			)
			.toArray()
		const files = rows.slice(0, size).map(header<T>)
		const last = rows.length > size ? files[size - 1]! : null
		return {
			files,
			nextCursor: last ? { id: last.id, updatedAt: last.updatedAt } : null,
		}
	}
	/** Stream permissions before one atomic update. Never collect a whole tree or its revisions in the Worker. */
	changeTrash(
		change: {
			id: string
			action: 'trash' | 'restore'
			batch?: string
			operationId: string
			fingerprint: string
			now: string
		},
		canManage: (item: FileTreeEntry) => boolean,
	) {
		const trash = change.action === 'trash'
		const targets = `WITH RECURSIVE branch(id) AS (
			SELECT id FROM visible_file_catalog WHERE id=?
			UNION SELECT c.id FROM visible_file_catalog c JOIN branch b ON c.parent_id=b.id
		), targets(id) AS (
			SELECT c.id FROM branch JOIN file_catalog c ON c.id=branch.id
			WHERE ${trash ? 'c.trashed=0' : "c.trashed=1 AND json_extract(c.data,'$.trashBatch') IS ?"}
		)`
		const args = trash ? [change.id] : [change.id, change.batch ?? null]
		const rows = this.storage.sql.exec<{
			id: string
			parentId: string | null
			accessMode: 'inherit' | 'restricted' | null
		}>(
			`${targets} SELECT c.id,c.parent_id AS parentId,json_extract(c.data,'$.accessMode') AS accessMode
			FROM targets t JOIN file_catalog c ON c.id=t.id`,
			...args,
		)
		for (const item of rows) {
			if (
				!canManage({
					id: item.id,
					parentId: item.parentId ?? undefined,
					accessMode: item.accessMode ?? undefined,
				})
			)
				throw new Error(
					'This file contains items you cannot manage. Nothing was changed.',
				)
		}
		const data = trash
			? "json_set(data,'$.trashedAt',?,'$.trashBatch',?)"
			: "json_remove(data,'$.trashedAt','$.trashBatch')"
		this.storage.sql.exec(
			`${targets}
			UPDATE file_catalog SET trashed=?,data=json_set(${data},
				'$.metadataVersion',COALESCE(json_extract(data,'$.metadataVersion'),0)+1,
				'$.lastOperationId',?,'$.lastOperationFingerprint',?,'$.updatedAt',?)
			WHERE id IN (SELECT id FROM targets)`,
			...args,
			trash ? 1 : 0,
			...(trash ? [change.now, change.operationId] : []),
			change.operationId,
			change.fingerprint,
			change.now,
		)
	}
	roomIds(after: string, limit: number) {
		return this.storage.sql
			.exec<{ id: string }>(
				"SELECT id FROM visible_file_catalog WHERE id>? AND json_extract(data,'$.collaboration')=1 ORDER BY id LIMIT ?",
				after,
				limit,
			)
			.toArray()
			.map(({ id }) => id)
	}
	all(after = '', limit = -1) {
		return this.storage.sql
			.exec<HeaderRow>(
				`SELECT ${headerColumns} FROM visible_file_catalog c ${headJoin}
			WHERE c.id>? ORDER BY c.id LIMIT ?`,
				after,
				limit,
			)
			.toArray()
			.map(header<T>)
	}
	exportCounts() {
		return {
			files: this.storage.sql
				.exec<{ n: number }>('SELECT COUNT(*) AS n FROM visible_file_catalog')
				.one().n,
			objects: this.storage.sql
				.exec<{ n: number }>(
					"SELECT COUNT(*) + COALESCE(SUM(json_extract(data,'$.collaborationBytes')>0),0) AS n FROM visible_file_history",
				)
				.one().n,
		}
	}
	exportHistory(after: string, last: string) {
		const byFile = new Map<string, Array<FileRevision>>()
		for (const row of this.storage.sql
			.exec<{ file_id: string; data: string }>(
				'SELECT file_id,data FROM visible_file_history WHERE file_id>? AND file_id<=? ORDER BY file_id,created_at,id',
				after,
				last,
			)
			.toArray()) {
			const versions = byFile.get(row.file_id) ?? []
			versions.push(JSON.parse(row.data))
			byFile.set(row.file_id, versions)
		}
		return byFile
	}
	objectKeys(fileId: string, revisionId: string, limit: number) {
		return this.storage.sql
			.exec<{ file_id: string; id: string; checkpoint: number | null }>(
				"SELECT file_id,id,json_extract(data,'$.collaborationBytes') AS checkpoint FROM visible_file_history WHERE (file_id,id)>=(?,?) ORDER BY file_id,id LIMIT ?",
				fileId,
				revisionId,
				limit,
			)
			.toArray()
	}
	externalRevisions(fileId?: string, after?: RevisionCursor, limit = -1) {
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
				WHERE json_extract(data,'$.storageId') IS NOT NULL${fileId ? ' AND file_id=?' : ''} AND (file_id,id)>(?,?)
					ORDER BY file_id,id LIMIT ?`,
				...(fileId ? [fileId] : []),
				after?.fileId ?? '',
				after?.revisionId ?? '',
				limit,
			)
			.toArray()
	}
	usedBytes() {
		return this.includedStorageSummary().bytes
	}
	includedStorageSummary() {
		return this.storage.sql
			.exec<{ revisionCount: number; bytes: number }>(
				'SELECT revisions AS revisionCount,bytes FROM workspace_file_usage WHERE id=1',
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
	page(
		parentId: string | null,
		cursor?: string | { id: string; name: string },
		includeTrash = false,
		publicOnly = false,
	) {
		const after =
			typeof cursor === 'string' ? this.transferMetadata(cursor) : cursor
		if (cursor && !after) throw new Error('Invalid directory cursor.')
		const rows = this.storage.sql
			.exec<{ id: string; data: string; head: string | null; count: number }>(
				`SELECT c.id,c.data,h.data AS head,COALESCE((SELECT revisions FROM file_usage WHERE file_id=c.id),0) AS count
				FROM (
					SELECT id,name,data FROM visible_file_catalog
					WHERE parent_id IS ? ${includeTrash ? '' : 'AND trashed=0'}
					${publicOnly ? "AND json_extract(data,'$.revisionId') IS NOT NULL AND json_extract(data,'$.accessMode') IS NOT 'restricted'" : ''}
					AND (name COLLATE NOCASE,id)>(?,?)
					ORDER BY name COLLATE NOCASE,id LIMIT 101
				) c
				LEFT JOIN file_history h ON h.file_id=c.id AND h.id=json_extract(c.data,'$.revisionId')
				ORDER BY c.name COLLATE NOCASE,c.id`,
				parentId,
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
