import {
	IllegalStateTransitionError,
	sqlSourcesOf,
	isState,
	sqlSourceOf,
} from '@kody-internal/shared/state-machine.ts'
import {
	maxRestorableTextColumnBytes,
	truncateToUtf8Bytes,
	utf8ByteLength,
} from '@kody-internal/shared/backup-restore-safety.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { PackageCodemodFinding } from './types.ts'
import {
	packageCodemodRunState,
	type PackageCodemodRunStatus,
} from './package-codemod-run-state.ts'

export type { PackageCodemodRunStatus } from './package-codemod-run-state.ts'

export const packageHistoryRepairId = 'history-repair'

const abandonGuard = sqlSourcesOf(packageCodemodRunState, 'ABANDON', [
	'running',
])
const resumeGuard = sqlSourcesOf(packageCodemodRunState, 'CONTINUE', [
	'abandoned',
	'failed',
])
const staleRunningGuard = `status IN ${abandonGuard} AND updated_at < ?`

function staleRunCutoff(now: number) {
	return new Date(now - 60 * 60 * 1000).toISOString()
}

export type PackageCodemodRunRecord = {
	id: string
	codemodId: string
	mode: string
	scopeUserId: string | null
	initiatedByUserId: string
	filtersJson: string
	status: PackageCodemodRunStatus
	revertOfRunId: string | null
	createdAt: string
	updatedAt: string
}

export type PackageCodemodRunItemRecord = {
	id: string
	runId: string
	userId: OwnerId
	packageId: string
	kodyId: string
	status: string
	beforeCommit: string | null
	afterCommit: string | null
	proposedCommit: string | null
	changedPaths: Array<string>
	findings: Array<PackageCodemodFinding>
	checkSummaryJson: string | null
	error: string | null
	revertSnapshotKey: string | null
	/** Owner-private codemod detail (admin-only); see `ownerDetail`. */
	ownerDetailJson: string | null
	createdAt: string
	updatedAt: string
}

const runSelectColumns = `id, codemod_id, mode, scope_user_id, initiated_by_user_id,
	filters_json, status, revert_of_run_id, created_at, updated_at`

const itemSelectColumns = `id, run_id, user_id, package_id, kody_id, status,
	before_commit, after_commit, changed_paths_json, findings_json,
	proposed_commit, check_summary_json, error, revert_snapshot_key,
	owner_detail_json, created_at, updated_at`

const maxFindingsStored = 50
const maxChangedPathsStored = 200
const truncationNotice = '\n…[truncated]'

function parseJsonArray<T>(value: string | null | undefined): Array<T> {
	if (value == null || value === '') return []
	try {
		const parsed: unknown = JSON.parse(value)
		return Array.isArray(parsed) ? (parsed as Array<T>) : []
	} catch {
		return []
	}
}

function boundTextColumn(value: string | null | undefined): string | null {
	if (value == null) return null
	if (utf8ByteLength(value) <= maxRestorableTextColumnBytes) return value
	return (
		truncateToUtf8Bytes(
			value,
			maxRestorableTextColumnBytes - utf8ByteLength(truncationNotice),
		) + truncationNotice
	)
}

function boundJsonStringArray(values: Array<string>): string {
	const capped = values.slice(0, maxChangedPathsStored)
	for (let size = capped.length; size >= 0; size -= 1) {
		const slice = capped.slice(0, size)
		const payload =
			size < values.length
				? [...slice, `…truncated ${values.length - size} more`]
				: slice
		const json = JSON.stringify(payload)
		if (utf8ByteLength(json) <= maxRestorableTextColumnBytes) {
			return json
		}
	}
	return JSON.stringify(['…truncated'])
}

function boundFindingsJson(findings: Array<PackageCodemodFinding>): string {
	const capped = findings.slice(0, maxFindingsStored)
	for (let size = capped.length; size >= 0; size -= 1) {
		const slice = capped.slice(0, size)
		const payload =
			size < findings.length
				? [
						...slice,
						{
							path: null,
							message: `…truncated ${findings.length - size} more findings`,
						},
					]
				: slice
		const json = JSON.stringify(payload)
		if (utf8ByteLength(json) <= maxRestorableTextColumnBytes) {
			return json
		}
	}
	return JSON.stringify([
		{
			path: null,
			message: 'findings truncated',
		},
	])
}

function mapRunRow(row: Record<string, unknown>): PackageCodemodRunRecord {
	const status = String(row['status'])
	return {
		id: String(row['id']),
		codemodId: String(row['codemod_id']),
		mode: String(row['mode']),
		scopeUserId:
			row['scope_user_id'] == null ? null : String(row['scope_user_id']),
		initiatedByUserId: String(row['initiated_by_user_id']),
		filtersJson: String(row['filters_json'] ?? '{}'),
		status: isState(packageCodemodRunState, status) ? status : 'failed',
		revertOfRunId:
			row['revert_of_run_id'] == null ? null : String(row['revert_of_run_id']),
		createdAt: String(row['created_at']),
		updatedAt: String(row['updated_at']),
	}
}

function mapItemRow(row: Record<string, unknown>): PackageCodemodRunItemRecord {
	return {
		id: String(row['id']),
		runId: String(row['run_id']),
		userId: String(row['user_id']) as OwnerId,
		packageId: String(row['package_id']),
		kodyId: String(row['kody_id']),
		status: String(row['status']),
		beforeCommit:
			row['before_commit'] == null ? null : String(row['before_commit']),
		afterCommit:
			row['after_commit'] == null ? null : String(row['after_commit']),
		proposedCommit:
			row['proposed_commit'] == null ? null : String(row['proposed_commit']),
		changedPaths: parseJsonArray<string>(
			row['changed_paths_json'] == null
				? '[]'
				: String(row['changed_paths_json']),
		),
		findings: parseJsonArray<PackageCodemodFinding>(
			row['findings_json'] == null ? '[]' : String(row['findings_json']),
		),
		checkSummaryJson:
			row['check_summary_json'] == null
				? null
				: String(row['check_summary_json']),
		error: row['error'] == null ? null : String(row['error']),
		revertSnapshotKey:
			row['revert_snapshot_key'] == null
				? null
				: String(row['revert_snapshot_key']),
		ownerDetailJson:
			row['owner_detail_json'] == null
				? null
				: String(row['owner_detail_json']),
		createdAt: String(row['created_at']),
		updatedAt: String(row['updated_at']),
	}
}

export async function createPackageCodemodRun(
	db: D1Database,
	input: {
		id: string
		codemodId: string
		mode: string
		scopeUserId: string | null
		initiatedByUserId: string
		filtersJson?: string
		status?: PackageCodemodRunStatus
		revertOfRunId?: string | null
		createdAt?: string
		updatedAt?: string
	},
): Promise<PackageCodemodRunRecord> {
	const now = new Date().toISOString()
	const createdAt = input.createdAt ?? now
	const updatedAt = input.updatedAt ?? now
	const status = input.status ?? 'running'
	await db
		.prepare(
			`INSERT INTO package_codemod_runs (
				id, codemod_id, mode, scope_user_id, initiated_by_user_id,
				filters_json, status, revert_of_run_id, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(
			input.id,
			input.codemodId,
			input.mode,
			input.scopeUserId,
			input.initiatedByUserId,
			input.filtersJson ?? '{}',
			status,
			input.revertOfRunId ?? null,
			createdAt,
			updatedAt,
		)
		.run()
	return {
		id: input.id,
		codemodId: input.codemodId,
		mode: input.mode,
		scopeUserId: input.scopeUserId,
		initiatedByUserId: input.initiatedByUserId,
		filtersJson: input.filtersJson ?? '{}',
		status,
		revertOfRunId: input.revertOfRunId ?? null,
		createdAt,
		updatedAt,
	}
}

/**
 * Set a run's status. When `expectedStatus` is given the write only applies
 * while the row still has that status, so a read-check-write caller (e.g. the
 * admin stop endpoint) cannot overwrite a concurrent transition. Returns the
 * number of rows changed.
 */
export async function updatePackageCodemodRunStatus(
	db: D1Database,
	input: {
		id: string
		status: PackageCodemodRunStatus
		expectedStatus?: PackageCodemodRunStatus
		updatedAt?: string
	},
): Promise<number> {
	const updatedAt = input.updatedAt ?? new Date().toISOString()
	const statusCondition =
		input.expectedStatus != null
			? ` AND status IN ${sqlSourceOf(
					packageCodemodRunState,
					input.expectedStatus,
					{
						type: (() => {
							switch (input.status as string) {
								case 'running':
									return 'CONTINUE' as const
								case 'completed':
									return 'COMPLETE' as const
								case 'failed':
									return 'FAIL' as const
								case 'abandoned':
									return 'ABANDON' as const
								default:
									throw new IllegalStateTransitionError(
										packageCodemodRunState.id,
										input.expectedStatus,
										{ type: String(input.status) },
									)
							}
						})(),
					},
				)}`
			: ''
	const params: Array<unknown> = [input.status, updatedAt, input.id]
	const result = await db
		.prepare(
			`UPDATE package_codemod_runs
			SET status = ?, updated_at = ?
			WHERE id = ?${statusCondition}`,
		)
		.bind(...params)
		.run()
	return result.meta.changes ?? 0
}

/**
 * Compare-and-swap on `filters_json`: writes only when the stored value still
 * equals `expectedFiltersJson`. Returns the number of rows changed (0 on a
 * concurrent change).
 */
export async function updatePackageCodemodRunFilters(
	db: D1Database,
	input: {
		id: string
		expectedFiltersJson: string
		filtersJson: string
		updatedAt?: string
	},
) {
	const result = await db
		.prepare(
			`UPDATE package_codemod_runs SET filters_json = ?, updated_at = ?
			WHERE id = ? AND filters_json = ?`,
		)
		.bind(
			input.filtersJson,
			input.updatedAt ?? new Date().toISOString(),
			input.id,
			input.expectedFiltersJson,
		)
		.run()
	return result.meta.changes ?? 0
}

export async function listStalePackageCodemodRuns(
	db: D1Database,
	input: { afterId?: string; limit: number },
) {
	const { results } = await db
		.prepare(
			`SELECT ${runSelectColumns} FROM package_codemod_runs
			WHERE ${staleRunningGuard} AND id > ?
			ORDER BY id LIMIT ?`,
		)
		.bind(staleRunCutoff(Date.now()), input.afterId ?? '', input.limit)
		.all<Record<string, unknown>>()
	return results.map(mapRunRow)
}

/**
 * Abandon stale runs or reopen a run without processing packages. Check the
 * current heartbeat in the write so a fresh continuation wins over recovery.
 */
export async function recoverStalePackageCodemodRuns(
	db: D1Database,
	input:
		| { action: 'abandon'; runId?: string }
		| { action: 'resume'; runId: string },
) {
	const now = Date.now()
	const cutoff = staleRunCutoff(now)
	const status: 'abandoned' | 'running' =
		input.action === 'abandon' ? 'abandoned' : 'running'
	const guard =
		input.action === 'abandon'
			? staleRunningGuard
			: `((${staleRunningGuard}) OR status IN ${resumeGuard}) AND codemod_id != ?`
	const params = [status, new Date(now).toISOString(), cutoff]
	if (input.action === 'resume') params.push(packageHistoryRepairId)
	if (input.runId !== undefined) params.push(input.runId)
	const { results } = await db
		.prepare(
			`UPDATE package_codemod_runs
			SET status = ?, updated_at = ?
			WHERE ${guard}${input.runId === undefined ? '' : ' AND id = ?'}
			RETURNING id AS runId, codemod_id AS codemodId,
				revert_of_run_id AS revertOfRunId, updated_at AS updatedAt`,
		)
		.bind(...params)
		.all<{
			runId: string
			codemodId: string
			revertOfRunId: string | null
			updatedAt: string
		}>()
	return results.map((run) => ({ ...run, status }))
}

export async function getPackageCodemodRunById(
	db: D1Database,
	runId: string,
	options?: { userId?: string },
): Promise<PackageCodemodRunRecord | null> {
	if (options?.userId != null) {
		const row = await db
			.prepare(
				`SELECT ${runSelectColumns}
				FROM package_codemod_runs
				WHERE id = ? AND scope_user_id = ?`,
			)
			.bind(runId, options.userId)
			.first<Record<string, unknown>>()
		return row ? mapRunRow(row) : null
	}
	const row = await db
		.prepare(
			`SELECT ${runSelectColumns}
			FROM package_codemod_runs
			WHERE id = ?`,
		)
		.bind(runId)
		.first<Record<string, unknown>>()
	return row ? mapRunRow(row) : null
}

export async function listPackageCodemodRuns(
	db: D1Database,
	input: {
		codemodId?: string
		scopeUserId?: string | null
		limit?: number
	} = {},
): Promise<Array<PackageCodemodRunRecord>> {
	const limit = Math.min(Math.max(input.limit ?? 50, 1), 200)
	const conditions: Array<string> = []
	const params: Array<unknown> = []
	if (input.codemodId != null) {
		conditions.push('codemod_id = ?')
		params.push(input.codemodId)
	}
	if (input.scopeUserId !== undefined) {
		if (input.scopeUserId == null) {
			conditions.push('scope_user_id IS NULL')
		} else {
			conditions.push('scope_user_id = ?')
			params.push(input.scopeUserId)
		}
	}
	const whereClause =
		conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''
	const rows = await db
		.prepare(
			`SELECT ${runSelectColumns}
			FROM package_codemod_runs
			${whereClause}
			ORDER BY created_at DESC, id DESC
			LIMIT ?`,
		)
		.bind(...params, limit)
		.all<Record<string, unknown>>()
	return (rows.results ?? []).map(mapRunRow)
}

export async function insertPackageCodemodRunItem(
	db: D1Database,
	input: {
		id: string
		runId: string
		userId: OwnerId
		packageId: string
		kodyId: string
		status: string
		beforeCommit?: string | null
		afterCommit?: string | null
		proposedCommit?: string | null
		changedPaths?: Array<string>
		findings?: Array<PackageCodemodFinding>
		checkSummaryJson?: string | null
		error?: string | null
		revertSnapshotKey?: string | null
		ownerDetailJson?: string | null
		createdAt?: string
		updatedAt?: string
	},
): Promise<PackageCodemodRunItemRecord> {
	const now = new Date().toISOString()
	const createdAt = input.createdAt ?? now
	const updatedAt = input.updatedAt ?? now
	const changedPaths = input.changedPaths ?? []
	const findings = input.findings ?? []
	const changedPathsJson = boundJsonStringArray(changedPaths)
	const findingsJson = boundFindingsJson(findings)
	const checkSummaryJson = boundTextColumn(input.checkSummaryJson ?? null)
	const error = boundTextColumn(input.error ?? null)
	const revertSnapshotKey = input.revertSnapshotKey ?? null
	const ownerDetailJson = boundTextColumn(input.ownerDetailJson ?? null)
	await db
		.prepare(
			`INSERT INTO package_codemod_run_items (
				id, run_id, user_id, package_id, kody_id, status,
				before_commit, after_commit, changed_paths_json, findings_json,
				proposed_commit, check_summary_json, error, revert_snapshot_key,
				owner_detail_json, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.bind(
			input.id,
			input.runId,
			input.userId,
			input.packageId,
			input.kodyId,
			input.status,
			input.beforeCommit ?? null,
			input.afterCommit ?? null,
			changedPathsJson,
			findingsJson,
			input.proposedCommit ?? null,
			checkSummaryJson,
			error,
			revertSnapshotKey,
			ownerDetailJson,
			createdAt,
			updatedAt,
		)
		.run()
	return {
		id: input.id,
		runId: input.runId,
		userId: input.userId,
		packageId: input.packageId,
		kodyId: input.kodyId,
		status: input.status,
		beforeCommit: input.beforeCommit ?? null,
		afterCommit: input.afterCommit ?? null,
		proposedCommit: input.proposedCommit ?? null,
		changedPaths: parseJsonArray<string>(changedPathsJson),
		findings: parseJsonArray<PackageCodemodFinding>(findingsJson),
		checkSummaryJson,
		error,
		revertSnapshotKey,
		ownerDetailJson,
		createdAt,
		updatedAt,
	}
}

export async function updatePackageCodemodRunItem(
	db: D1Database,
	input: {
		id: string
		status?: string
		beforeCommit?: string | null
		afterCommit?: string | null
		proposedCommit?: string | null
		changedPaths?: Array<string>
		findings?: Array<PackageCodemodFinding>
		checkSummaryJson?: string | null
		error?: string | null
		revertSnapshotKey?: string | null
		updatedAt?: string
	},
) {
	const updates: Array<string> = []
	const params: Array<unknown> = []
	if (input.status !== undefined) {
		updates.push('status = ?')
		params.push(input.status)
	}
	if (input.beforeCommit !== undefined) {
		updates.push('before_commit = ?')
		params.push(input.beforeCommit)
	}
	if (input.afterCommit !== undefined) {
		updates.push('after_commit = ?')
		params.push(input.afterCommit)
	}
	if (input.proposedCommit !== undefined) {
		updates.push('proposed_commit = ?')
		params.push(input.proposedCommit)
	}
	if (input.changedPaths !== undefined) {
		updates.push('changed_paths_json = ?')
		params.push(boundJsonStringArray(input.changedPaths))
	}
	if (input.findings !== undefined) {
		updates.push('findings_json = ?')
		params.push(boundFindingsJson(input.findings))
	}
	if (input.checkSummaryJson !== undefined) {
		updates.push('check_summary_json = ?')
		params.push(boundTextColumn(input.checkSummaryJson))
	}
	if (input.error !== undefined) {
		updates.push('error = ?')
		params.push(boundTextColumn(input.error))
	}
	if (input.revertSnapshotKey !== undefined) {
		updates.push('revert_snapshot_key = ?')
		params.push(input.revertSnapshotKey)
	}
	const updatedAt = input.updatedAt ?? new Date().toISOString()
	updates.push('updated_at = ?')
	params.push(updatedAt)
	if (updates.length === 1) return
	params.push(input.id)
	await db
		.prepare(
			`UPDATE package_codemod_run_items
			SET ${updates.join(', ')}
			WHERE id = ?`,
		)
		.bind(...params)
		.run()
}

export async function listPackageCodemodRunItems(
	db: D1Database,
	input: {
		runId: string
		afterId?: string | null
		limit?: number
		status?: string
		userId?: string
	},
): Promise<Array<PackageCodemodRunItemRecord>> {
	const limit = Math.min(Math.max(input.limit ?? 50, 1), 200)
	const conditions = ['run_id = ?', 'id > ?']
	const params: Array<unknown> = [input.runId, input.afterId ?? '']
	if (input.status != null) {
		conditions.push('status = ?')
		params.push(input.status)
	}
	if (input.userId != null) {
		conditions.push('user_id = ?')
		params.push(input.userId)
	}
	const rows = await db
		.prepare(
			`SELECT ${itemSelectColumns}
			FROM package_codemod_run_items
			WHERE ${conditions.join(' AND ')}
			ORDER BY id ASC
			LIMIT ?`,
		)
		.bind(...params, limit)
		.all<Record<string, unknown>>()
	return (rows.results ?? []).map(mapItemRow)
}

/** The package's latest item in the run, the same one the run totals count. */
export async function getPackageCodemodRunItemForPackage(
	db: D1Database,
	input: { runId: string; packageId: string },
): Promise<PackageCodemodRunItemRecord | null> {
	const row = await db
		.prepare(
			`SELECT ${itemSelectColumns} FROM package_codemod_run_items
			WHERE run_id = ? AND package_id = ?
			ORDER BY created_at DESC, rowid DESC
			LIMIT 1`,
		)
		.bind(input.runId, input.packageId)
		.first<Record<string, unknown>>()
	return row == null ? null : mapItemRow(row)
}

/** Counts each package once, by its latest item, so retried items are not double counted. */
export async function countPackageCodemodRunItemsByStatus(
	db: D1Database,
	runId: string,
): Promise<Record<string, number>> {
	const rows = await db
		.prepare(
			`SELECT status, COUNT(*) AS count FROM (
				SELECT status, ROW_NUMBER() OVER (
					PARTITION BY package_id ORDER BY created_at DESC, rowid DESC
				) AS attempt_rank
				FROM package_codemod_run_items
				WHERE run_id = ?
			)
			WHERE attempt_rank = 1
			GROUP BY status`,
		)
		.bind(runId)
		.all<{ status: string; count: number }>()
	return Object.fromEntries(
		(rows.results ?? []).map((row) => [row.status, Number(row.count)]),
	)
}

export async function getLatestPackageCodemodRunItemForCodemod(
	db: D1Database,
	input: { packageId: string; codemodId: string },
): Promise<{
	id: string
	status: string
	beforeCommit: string | null
	afterCommit: string | null
	proposedCommit: string | null
} | null> {
	const row = await db
		.prepare(
			`SELECT items.id, items.status, items.before_commit,
				items.after_commit, items.proposed_commit
			FROM package_codemod_run_items AS items
			JOIN package_codemod_runs AS runs ON runs.id = items.run_id
			WHERE items.package_id = ? AND runs.codemod_id = ?
			ORDER BY items.created_at DESC, items.id DESC
			LIMIT 1`,
		)
		.bind(input.packageId, input.codemodId)
		.first<Record<string, unknown>>()
	if (!row) return null
	return {
		id: String(row['id']),
		status: String(row['status']),
		beforeCommit:
			row['before_commit'] == null ? null : String(row['before_commit']),
		afterCommit:
			row['after_commit'] == null ? null : String(row['after_commit']),
		proposedCommit:
			row['proposed_commit'] == null ? null : String(row['proposed_commit']),
	}
}

export async function hasDeclinedPackageCodemodRunItem(
	db: D1Database,
	input: { packageId: string; codemodId: string },
): Promise<boolean> {
	const row = await db
		.prepare(
			`SELECT 1 AS found
			FROM package_codemod_run_items AS items
			JOIN package_codemod_runs AS runs ON runs.id = items.run_id
			WHERE items.package_id = ? AND runs.codemod_id = ?
				AND items.status = 'declined'
			LIMIT 1`,
		)
		.bind(input.packageId, input.codemodId)
		.first<{ found: number }>()
	return row != null
}

export async function getPackageCodemodRunItemById(
	db: D1Database,
	itemId: string,
	options?: { userId?: string },
): Promise<PackageCodemodRunItemRecord | null> {
	if (options?.userId != null) {
		const row = await db
			.prepare(
				`SELECT ${itemSelectColumns}
				FROM package_codemod_run_items
				WHERE id = ? AND user_id = ?`,
			)
			.bind(itemId, options.userId)
			.first<Record<string, unknown>>()
		return row ? mapItemRow(row) : null
	}
	const row = await db
		.prepare(
			`SELECT ${itemSelectColumns}
			FROM package_codemod_run_items
			WHERE id = ?`,
		)
		.bind(itemId)
		.first<Record<string, unknown>>()
	return row ? mapItemRow(row) : null
}

/** Exported for unit tests that assert truncation helpers stay under the D1 bound. */
export const packageCodemodLedgerTextBounds = {
	maxRestorableTextColumnBytes,
	maxFindingsStored,
	maxChangedPathsStored,
	boundJsonStringArray,
	boundFindingsJson,
	boundTextColumn,
}
