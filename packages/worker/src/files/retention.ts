import {
	withDeadline,
	outboundTimeoutMs,
} from '@kody-internal/shared/with-deadline.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { fileBlobKey } from './object-keys.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'

const day = 86_400_000
const fileRetentionMs = 30 * day
const seedSize = 500
const revisionBatch = 64
const trashBatch = 4

// Only an owner opting in creates a policy row. Queue a version when it
// stops being current, even if it was created years earlier. New historical
// rows can also arrive during a transfer. Imported rows get a fresh 30 days.
export function initializeRetention(sql: SqlStorage) {
	sql.exec(`CREATE TABLE IF NOT EXISTS file_retention (
		id INTEGER PRIMARY KEY CHECK (id=1), enabled_at INTEGER NOT NULL,
		after_file TEXT, after_revision TEXT
	)`)
	sql.exec(`CREATE TABLE IF NOT EXISTS file_version_expiry (
		file_id TEXT NOT NULL, id TEXT NOT NULL, since INTEGER NOT NULL,
		PRIMARY KEY(file_id,id)
	) WITHOUT ROWID`)
	sql.exec(
		'CREATE INDEX IF NOT EXISTS file_version_expiry_due ON file_version_expiry(since)',
	)
	sql.exec(
		`CREATE INDEX IF NOT EXISTS file_trash_age ON file_catalog(json_extract(data,'$.trashedAt')) WHERE trashed=1`,
	)
	// Object deletion can be retried after a reset. Keep the immutable id
	// retired even after R2 acknowledges the deletion.
	sql.exec(`CREATE TABLE IF NOT EXISTS file_retired_versions (
		file_id TEXT NOT NULL, id TEXT NOT NULL, pending INTEGER NOT NULL,
		PRIMARY KEY(file_id,id)
	) WITHOUT ROWID`)
	sql.exec(
		'CREATE INDEX IF NOT EXISTS file_retired_pending ON file_retired_versions(pending) WHERE pending=1',
	)
	sql.exec(`CREATE TRIGGER IF NOT EXISTS file_version_replaced AFTER UPDATE OF data ON file_catalog
		WHEN json_extract(OLD.data,'$.revisionId') IS NOT NULL
		AND json_extract(OLD.data,'$.revisionId') IS NOT json_extract(NEW.data,'$.revisionId')
		AND EXISTS (SELECT 1 FROM file_retention)
		BEGIN
			INSERT OR IGNORE INTO file_version_expiry VALUES (OLD.id,json_extract(OLD.data,'$.revisionId'),(unixepoch()+1)*1000);
		END`)
	sql.exec(`CREATE TRIGGER IF NOT EXISTS file_version_imported AFTER INSERT ON file_history
		WHEN EXISTS (SELECT 1 FROM file_retention) AND EXISTS (
			SELECT 1 FROM file_catalog WHERE id=NEW.file_id AND json_extract(data,'$.revisionId')<>NEW.id)
		BEGIN
			INSERT OR IGNORE INTO file_version_expiry VALUES (NEW.file_id,NEW.id,(unixepoch()+1)*1000);
		END`)
	sql.exec(`CREATE TRIGGER IF NOT EXISTS file_version_removed AFTER DELETE ON file_history BEGIN
		DELETE FROM file_version_expiry WHERE file_id=OLD.file_id AND id=OLD.id;
	END`)
	sql.exec(`CREATE TRIGGER IF NOT EXISTS file_retirement_removed AFTER DELETE ON file_catalog BEGIN
		DELETE FROM file_retired_versions WHERE file_id=OLD.id AND pending=0;
	END`)
}

export function ensureFreshRevision(
	sql: SqlStorage,
	fileId: string,
	id: string,
) {
	if (
		sql
			.exec(
				'SELECT 1 FROM file_retired_versions WHERE file_id=? AND id=?',
				fileId,
				id,
			)
			.toArray().length
	)
		throw new McpCallerError(
			'This file version has expired. Save with a new write ID.',
		)
}

export class FileRetention {
	private sql: SqlStorage
	constructor(sql: SqlStorage) {
		this.sql = sql
	}
	policy() {
		return this.sql
			.exec<{
				enabled_at: number
				after_file: string | null
				after_revision: string | null
			}>('SELECT * FROM file_retention WHERE id=1')
			.toArray()[0]
	}
	setEnabled(enabled: boolean, now = Date.now()) {
		if (enabled)
			this.sql.exec(
				"INSERT OR IGNORE INTO file_retention VALUES(1,?,'','')",
				now,
			)
		else this.sql.exec('DELETE FROM file_retention')
	}

	/** Seed existing versions in short passes. Regular writes are covered by
	 * triggers from the moment the owner opts in. */
	private seed(file: string, revision: string, since: number) {
		const rows = this.sql
			.exec<{ file_id: string; id: string; old: number }>(
				`
			SELECT h.file_id,h.id, h.id<>json_extract(c.data,'$.revisionId') AS old
			FROM file_history h JOIN file_catalog c ON c.id=h.file_id
			WHERE (h.file_id,h.id)>(?,?) ORDER BY h.file_id,h.id LIMIT ?`,
				file,
				revision,
				seedSize,
			)
			.toArray()
		for (const row of rows)
			if (row.old)
				this.sql.exec(
					'INSERT OR IGNORE INTO file_version_expiry VALUES(?,?,?)',
					row.file_id,
					row.id,
					since,
				)
		const last = rows.length === seedSize ? rows.at(-1) : null
		this.sql.exec(
			'UPDATE file_retention SET after_file=?,after_revision=? WHERE id=1',
			last?.file_id ?? null,
			last?.id ?? null,
		)
		return !!last
	}

	private expireVersions(cutoff: number) {
		const candidates = this.sql
			.exec<{ file_id: string; id: string }>(
				'SELECT file_id,id FROM file_version_expiry WHERE since<=? ORDER BY since LIMIT ?',
				cutoff,
				revisionBatch,
			)
			.toArray()
		for (const { file_id, id } of candidates) {
			// Presentation timelines can point at a specific HTML revision.
			const allowed = this.sql
				.exec(
					`SELECT 1 FROM visible_file_catalog c JOIN visible_file_history h ON h.file_id=c.id
				WHERE h.file_id=? AND h.id=? AND json_extract(c.data,'$.revisionId')<>h.id
				AND json_extract(h.data,'$.storageId') IS NULL
				AND lower(json_extract(c.data,'$.mediaType')) NOT LIKE 'text/html%'
				AND lower(c.name) NOT LIKE '%.html' AND lower(c.name) NOT LIKE '%.htm'`,
					file_id,
					id,
				)
				.toArray().length
			if (!allowed) {
				this.sql.exec(
					'DELETE FROM file_version_expiry WHERE file_id=? AND id=?',
					file_id,
					id,
				)
				continue
			}
			this.sql.exec(
				'INSERT INTO file_retired_versions VALUES(?,?,1)',
				file_id,
				id,
			)
			this.sql.exec(
				'DELETE FROM file_history WHERE file_id=? AND id=?',
				file_id,
				id,
			)
		}
		return candidates.length === revisionBatch
	}

	// Delete leaves first. Do not remove a folder with a live, hidden or
	// external child, or a file with even one externally stored version.
	private trash(cutoff: number, id?: string) {
		return this.sql
			.exec<{ id: string; version: number }>(
				`
			SELECT c.id,COALESCE(json_extract(c.data,'$.metadataVersion'),0) AS version
			FROM visible_file_catalog c JOIN file_usage u ON u.file_id=c.id
			WHERE c.trashed=1 AND json_extract(c.data,'$.trashedAt')<=?
			AND u.revisions=u.included
			AND NOT EXISTS (SELECT 1 FROM file_catalog kids WHERE kids.parent_id=c.id)
			${id ? 'AND c.id=?' : ''}
			ORDER BY json_extract(c.data,'$.trashedAt') LIMIT ${trashBatch}`,
				new Date(cutoff).toISOString(),
				...(id ? [id] : []),
			)
			.toArray()
	}
	canRemove(id: string, enabledAt: number, now = Date.now()) {
		return (
			this.policy()?.enabled_at === enabledAt &&
			now - enabledAt >= fileRetentionMs &&
			this.trash(now - fileRetentionMs, id).length === 1
		)
	}

	/** Run inside the catalog transaction. Disabling and then re-enabling
	 * restarts the grace period for every outstanding item. */
	advance(now = Date.now()) {
		const policy = this.policy()
		if (!policy) return
		const {
			enabled_at: enabledAt,
			after_file: file,
			after_revision: revision,
		} = policy
		const more =
			file !== null && revision !== null && this.seed(file, revision, enabledAt)
		const cutoff = now - fileRetentionMs
		if (enabledAt > cutoff)
			return {
				enabledAt,
				trash: [],
				next: more ? now + 5000 : enabledAt + fileRetentionMs,
			}
		const revisions = this.expireVersions(cutoff)
		const trash = this.trash(cutoff)
		return {
			enabledAt,
			trash,
			next: now + (more || revisions || trash.length ? 5000 : day),
		}
	}

	pending() {
		return this.sql
			.exec<{ file_id: string; id: string }>(
				'SELECT file_id,id FROM file_retired_versions WHERE pending=1 LIMIT ?',
				revisionBatch,
			)
			.toArray()
	}
	async deleteBlobs(owner: OwnerId, bucket: Pick<R2Bucket, 'delete'>) {
		const rows = this.pending()
		if (!rows.length) return
		await withDeadline(
			{
				label: 'files.retired_version.delete',
				timeoutMs: outboundTimeoutMs.r2,
			},
			() =>
				bucket.delete(
					rows.flatMap(({ file_id, id }) => {
						const key = fileBlobKey(owner, file_id, id)
						return [key, key + '/yjs']
					}),
				),
		)
		for (const row of rows)
			this.sql.exec(
				'UPDATE file_retired_versions SET pending=0 WHERE file_id=? AND id=?',
				row.file_id,
				row.id,
			)
	}
}
