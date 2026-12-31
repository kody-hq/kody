/** Explicit CLI/context builders start before dispatching the publish.
 * Only the owning workspace's run log receives this ticket-free projection. */
export type BuildUploadChange =
	| {
			type: 'start'
			id: string
			origin: 'cli' | 'context'
			packageId: string
			sourceId: string
			repo: string
			commit: string
			gitRef: string
			expiresAt: string
	  }
	| { type: 'sealed' | 'failed'; id: string }
	| {
			type: 'provider'
			id: string
			workflowId: string
			packageId: string
			sourceId: string
			commit: string
	  }
	| { type: 'provider_done'; id: string }
	| { type: 'published'; id: string; workflowId: string }

export function initializeBuildHistory(
	sql: SqlStorage,
	version: number | null,
) {
	// A provider upload is part of an existing publish. The temporary route
	// contains no ticket and is removed when the provider seals or exits.
	sql.exec(`CREATE TABLE IF NOT EXISTS build_provider_routes (
		id TEXT PRIMARY KEY,
		workflow_id TEXT NOT NULL REFERENCES workflow_projections(id) ON DELETE CASCADE,
		output_offset INTEGER NOT NULL DEFAULT 0
	)`)
	sql.exec(
		'CREATE INDEX IF NOT EXISTS idx_build_provider_workflow ON build_provider_routes(workflow_id)',
	)
	sql.exec(`CREATE TABLE IF NOT EXISTS build_uploads (
		id TEXT PRIMARY KEY,
		origin TEXT NOT NULL,
		package_id TEXT NOT NULL,
		source_id TEXT NOT NULL,
		kody_id TEXT NOT NULL,
		enqueued_commit TEXT NOT NULL,
		created_at TEXT NOT NULL,
		expires_at TEXT NOT NULL,
		completed_at TEXT,
		progress_json TEXT NOT NULL,
		status TEXT NOT NULL,
		last_error TEXT,
		output_offset INTEGER NOT NULL DEFAULT 0,
		publish_id TEXT UNIQUE REFERENCES workflow_projections(id) ON DELETE SET NULL
	)`)
	sql.exec(
		'CREATE INDEX IF NOT EXISTS idx_build_uploads_created ON build_uploads(created_at DESC, id DESC)',
	)
	sql.exec(
		'CREATE INDEX IF NOT EXISTS idx_build_uploads_expiry ON build_uploads(expires_at) WHERE completed_at IS NULL',
	)
	sql.exec(
		'CREATE INDEX IF NOT EXISTS idx_build_uploads_retention ON build_uploads(completed_at) WHERE completed_at IS NOT NULL',
	)
	// A publish can try multiple execution contexts. Each committed lease
	// replays its own transcript, even when all attempts share a workflow.
	sql.exec(`CREATE TABLE IF NOT EXISTS build_context_cursors (
		run_id TEXT PRIMARY KEY,
		workflow_id TEXT REFERENCES workflow_projections(id) ON DELETE CASCADE,
		upload_id TEXT REFERENCES build_uploads(id) ON DELETE CASCADE,
		output_offset INTEGER NOT NULL,
		CHECK ((workflow_id IS NULL) != (upload_id IS NULL))
	)`)
	for (const column of ['workflow_id', 'upload_id'])
		sql.exec(
			`CREATE INDEX IF NOT EXISTS idx_build_context_${column} ON build_context_cursors(${column}) WHERE ${column} IS NOT NULL`,
		)
	// Keep the mask even if the console RPC is still in flight. Nothing
	// here contains a secret or any of the text that was removed.
	sql.exec(`CREATE TABLE IF NOT EXISTS build_output_masks (
		workflow_id TEXT NOT NULL REFERENCES workflow_projections(id) ON DELETE CASCADE,
		console_key TEXT NOT NULL,
		PRIMARY KEY(workflow_id, console_key)
	)`)
	// Older event journals had only the workflow foreign key. Preserve
	// their cursors, including line links issued before live output existed.
	const migrate =
		version != null &&
		version >= 31 &&
		version < 34 &&
		sql
			.exec(
				"SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'build_events'",
			)
			.toArray().length > 0
	if (migrate) sql.exec('ALTER TABLE build_events RENAME TO old_build_events')
	sql.exec(`CREATE TABLE IF NOT EXISTS build_events (
		seq INTEGER PRIMARY KEY,
		workflow_id TEXT REFERENCES workflow_projections(id) ON DELETE CASCADE,
		upload_id TEXT REFERENCES build_uploads(id) ON DELETE CASCADE,
		at TEXT NOT NULL,
		phase TEXT NOT NULL,
		message TEXT NOT NULL,
		output_json TEXT,
		output_lines INTEGER,
		output_cost INTEGER,
		CHECK ((workflow_id IS NULL) != (upload_id IS NULL))
	)`)
	if (migrate) {
		const columns =
			'seq, workflow_id, at, phase, message' +
			(version >= 33 ? ', output_json, output_lines, output_cost' : '')
		sql.exec(
			`INSERT INTO build_events (${columns}) SELECT ${columns} FROM old_build_events`,
		)
		sql.exec('DROP TABLE old_build_events')
	}
	sql.exec(
		'CREATE INDEX IF NOT EXISTS idx_build_events_upload ON build_events(upload_id, seq) WHERE upload_id IS NOT NULL',
	)
	sql.exec(
		'CREATE INDEX IF NOT EXISTS idx_build_events_workflow ON build_events(workflow_id, seq) WHERE workflow_id IS NOT NULL',
	)
	sql.exec(
		'CREATE INDEX IF NOT EXISTS idx_build_output_expiry ON build_events(at) WHERE output_json IS NOT NULL',
	)
}

export function recordBuildUpload(
	sql: SqlStorage,
	change: BuildUploadChange | { type: 'expired'; id: string; ended: string },
) {
	// A late alarm should not add its own delay to the builder's duration.
	const at = change.type === 'expired' ? change.ended : new Date().toISOString()
	const { id } = change
	if (change.type === 'provider') {
		return (
			sql.exec(
				`INSERT INTO build_provider_routes (id, workflow_id)
			SELECT ?, id FROM workflow_projections WHERE id = ? AND is_package_build = 1
				AND workflow_name IN ('packagePublishExternalPush','packagePublishReconciledPush')
				AND package_id = ? AND source_id = ? AND enqueued_commit = ? AND completed_at IS NULL`,
				id,
				change.workflowId,
				change.packageId,
				change.sourceId,
				change.commit,
			).rowsWritten > 0
		)
	}
	if (change.type === 'provider_done') {
		return (
			sql.exec('DELETE FROM build_provider_routes WHERE id = ?', id)
				.rowsWritten > 0
		)
	}
	if (change.type === 'published') {
		// The publish capability checks the sealed ticket. Require the same
		// package, source and exact commit on its durable handle as well.
		return (
			sql.exec(
				`UPDATE build_uploads SET publish_id = ? WHERE id = ? AND status = 'complete'
			AND EXISTS (SELECT 1 FROM workflow_projections p WHERE p.id = ?
				AND p.is_package_build = 1 AND p.workflow_name = 'packagePublishExternalPush'
				AND p.package_id = build_uploads.package_id AND p.source_id = build_uploads.source_id
				AND p.enqueued_commit = build_uploads.enqueued_commit)`,
				change.workflowId,
				id,
				change.workflowId,
			).rowsWritten > 0
		)
	}
	let phase: string
	let message: string
	if (change.type === 'start') {
		phase = change.origin === 'cli' ? 'local_build' : 'context_build'
		message =
			change.origin === 'cli'
				? 'Building on the publishing machine.'
				: 'Building on an execution context.'
		if (
			!sql.exec(
				`INSERT OR IGNORE INTO build_uploads
				(id, origin, package_id, source_id, kody_id, enqueued_commit, created_at, expires_at, progress_json, status)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'running')`,
				id,
				change.origin,
				change.packageId,
				change.sourceId,
				change.repo,
				change.commit,
				at,
				change.expiresAt,
				JSON.stringify({ phase, message, gitRef: change.gitRef }),
			).rowsWritten
		)
			return false
	} else {
		const ready = change.type === 'sealed'
		phase = ready ? 'upload_sealed' : 'upload_failed'
		message = ready
			? 'Upload sealed and ready to publish.'
			: change.type === 'expired'
				? 'The upload expired before the builder finished.'
				: 'The builder stopped before the upload was sealed.'
		if (
			!sql.exec(
				`UPDATE build_uploads SET completed_at = ?, status = ?, last_error = ?,
				progress_json = json_set(json_remove(progress_json, '$.done', '$.total'), '$.phase', ?, '$.message', ?)
			WHERE id = ? AND completed_at IS NULL`,
				at,
				ready ? 'complete' : 'errored',
				ready ? null : message,
				phase,
				message,
				id,
			).rowsWritten
		)
			return false
	}
	sql.exec(
		'INSERT INTO build_events(upload_id, at, phase, message) VALUES(?, ?, ?, ?)',
		id,
		at,
		phase,
		message,
	)
	return true
}

export function relatedBuild(sql: SqlStorage, id: string) {
	const record = sql
		.exec<{ id: string; origin: string; publish_id: string | null }>(
			'SELECT id, origin, publish_id FROM build_uploads WHERE id = ? OR publish_id = ?',
			id,
			id,
		)
		.toArray()[0]
	if (!record?.publish_id) return
	return record.id === id
		? { id: record.publish_id, label: 'View publish' }
		: {
				id: record.id,
				label:
					record.origin === 'cli' ? 'View local build' : 'View context build',
			}
}
