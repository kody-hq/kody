import { parseJsonWithFallback } from '../json-parsing.ts'
import type { OwnerId } from '../owner-person-ids.ts'
import {
	buildPackageJobId,
	requirePackageIdFromJobId,
} from './package-job-id.ts'
import { jobExpiredDisabledReason } from './disabled-reason.ts'
import { computeNextRunAt } from './schedule.ts'
import { createJobStorageId } from './storage-id.ts'
import type { JobRecord, PersistedJobCallerContext } from './types.ts'

type JobRowRecord = {
	id: string
	/** Owner id bytes as stored. JobManager names use this value untrimmed. */
	user_id: OwnerId
	/** Provenance only (Teams P3+). Falls back to user_id when absent. */
	created_by_user_id: string | null
	/** The last move into this owner, retained after cutover. */
	owner_transfer_id: string | null
	deleted_at: string | null
	deleting_at: string | null
	name: string
	source_id: string
	published_commit: string | null
	repo_check_policy_json: string | null
	storage_id: string | null
	params_json: string | null
	schedule_json: string
	timezone: string
	enabled: number
	kill_switch_enabled: number
	expires_at: string | null
	disabled_reason: string | null
	caller_context_json: string
	created_at: string
	updated_at: string
	last_run_at: string | null
	last_run_status: JobRecord['lastRunStatus'] | null
	next_run_at: string
	claim_token: string | null
	scheduled_start_ms?: number | null
	running_since: string | null
	lease_expires_at: string | null
	claimed_scheduled_for: string | null
	retry_scheduled_for: string | null
	retry_count: number
	last_completed_scheduled_for: string | null
}

export type JobRow = JobRowRecord & {
	record: JobRecord
	callerContextJson: string
	callerContext: PersistedJobCallerContext | null
	schedulerWakeAt: string
}

function serializeJob(job: JobRecord) {
	return {
		id: job.id,
		name: job.name,
		source_id: job.sourceId,
		published_commit: job.publishedCommit ?? null,
		repo_check_policy_json: job.repoCheckPolicy
			? JSON.stringify(job.repoCheckPolicy)
			: null,
		storage_id: job.storageId,
		params_json: job.params ? JSON.stringify(job.params) : null,
		schedule_json: JSON.stringify(job.schedule),
		timezone: job.timezone,
		enabled: job.enabled ? 1 : 0,
		kill_switch_enabled: job.killSwitchEnabled ? 1 : 0,
		expires_at: job.expiresAt ?? null,
		// A job that is on has no disabled reason.
		disabled_reason: job.enabled ? null : (job.disabledReason ?? null),
		created_at: job.createdAt,
		updated_at: job.updatedAt,
		last_run_at: job.lastRunAt ?? null,
		last_run_status: job.lastRunStatus ?? null,
		next_run_at: job.nextRunAt,
	}
}

function readSchedule(json: string, jobId: string) {
	const schedule = parseJsonWithFallback<JobRecord['schedule'] | null>(
		json,
		null,
	)
	if (!schedule) {
		throw new Error(
			`Job "${jobId}" has an invalid schedule_json; expected a cron or interval schedule.`,
		)
	}
	return schedule
}

function mapRow(row: Record<string, unknown>): JobRow {
	const jobId = String(row['id'])
	const rawStorageId = row['storage_id']
	const storageId =
		rawStorageId == null ? createJobStorageId(jobId) : String(rawStorageId)
	const record: JobRecord = {
		version: 1,
		id: jobId,
		userId: String(row['user_id']) as OwnerId,
		name: String(row['name']),
		sourceId: String(row['source_id']),
		publishedCommit:
			row['published_commit'] == null ? null : String(row['published_commit']),
		repoCheckPolicy: parseJsonWithFallback<
			JobRecord['repoCheckPolicy'] | undefined
		>(
			row['repo_check_policy_json'] == null
				? null
				: String(row['repo_check_policy_json']),
			undefined,
		),
		storageId,
		params: parseJsonWithFallback<Record<string, unknown> | undefined>(
			row['params_json'] == null ? null : String(row['params_json']),
			undefined,
		),
		schedule: readSchedule(String(row['schedule_json']), jobId),
		timezone: String(row['timezone']),
		enabled: Number(row['enabled']) === 1,
		killSwitchEnabled: Number(row['kill_switch_enabled']) === 1,
		expiresAt: row['expires_at'] == null ? null : String(row['expires_at']),
		disabledReason:
			Number(row['enabled']) === 1 || row['disabled_reason'] == null
				? null
				: String(row['disabled_reason']),
		createdAt: String(row['created_at']),
		updatedAt: String(row['updated_at']),
		lastRunAt:
			row['last_run_at'] == null ? undefined : String(row['last_run_at']),
		lastRunStatus:
			row['last_run_status'] == null
				? undefined
				: (String(row['last_run_status']) as JobRecord['lastRunStatus']),
		lastRunError: undefined,
		lastDurationMs: undefined,
		nextRunAt: String(row['next_run_at']),
		runCount: 0,
		successCount: 0,
		errorCount: 0,
	}
	return {
		id: record.id,
		user_id: String(row['user_id']) as OwnerId,
		created_by_user_id:
			row['created_by_user_id'] == null
				? null
				: String(row['created_by_user_id']),
		owner_transfer_id:
			row['owner_transfer_id'] == null
				? null
				: String(row['owner_transfer_id']),
		deleted_at: row['deleted_at'] == null ? null : String(row['deleted_at']),
		deleting_at: row['deleting_at'] == null ? null : String(row['deleting_at']),
		name: record.name,
		source_id: record.sourceId,
		published_commit: record.publishedCommit ?? null,
		repo_check_policy_json:
			row['repo_check_policy_json'] == null
				? null
				: String(row['repo_check_policy_json']),
		storage_id: rawStorageId == null ? null : String(rawStorageId),
		params_json: row['params_json'] == null ? null : String(row['params_json']),
		schedule_json: String(row['schedule_json']),
		timezone: record.timezone,
		enabled: record.enabled ? 1 : 0,
		kill_switch_enabled: record.killSwitchEnabled ? 1 : 0,
		expires_at: record.expiresAt,
		disabled_reason:
			row['disabled_reason'] == null ? null : String(row['disabled_reason']),
		caller_context_json: String(row['caller_context_json']),
		created_at: record.createdAt,
		updated_at: record.updatedAt,
		last_run_at: record.lastRunAt ?? null,
		last_run_status: record.lastRunStatus ?? null,
		next_run_at: record.nextRunAt,
		claim_token: row['claim_token'] == null ? null : String(row['claim_token']),
		scheduled_start_ms:
			row['scheduled_start_ms'] == null
				? null
				: Number(row['scheduled_start_ms']),
		running_since:
			row['running_since'] == null ? null : String(row['running_since']),
		lease_expires_at:
			row['lease_expires_at'] == null ? null : String(row['lease_expires_at']),
		claimed_scheduled_for:
			row['claimed_scheduled_for'] == null
				? null
				: String(row['claimed_scheduled_for']),
		retry_scheduled_for:
			row['retry_scheduled_for'] == null
				? null
				: String(row['retry_scheduled_for']),
		retry_count: Number(row['retry_count']) || 0,
		last_completed_scheduled_for:
			row['last_completed_scheduled_for'] == null
				? null
				: String(row['last_completed_scheduled_for']),
		record,
		callerContextJson: String(row['caller_context_json']),
		callerContext: parseJsonWithFallback<PersistedJobCallerContext | null>(
			row['caller_context_json'] == null
				? null
				: String(row['caller_context_json']),
			null,
		),
		schedulerWakeAt:
			row['scheduler_wake_at'] == null
				? record.nextRunAt
				: String(row['scheduler_wake_at']),
	}
}

// A deferred finish can land between a read and an edit, Run now result or
// claim finalization. Keep the timestamp and status together. An older or
// tied finish still needs to apply the other fields and release any claim.
// A null candidate (no completion or a deferred dispatch) leaves both
// fields untouched, including when the job has never run.
const latestRunAssignments = `(last_run_at, last_run_status) = (
	SELECT
		CASE WHEN finished_at > COALESCE(jobs.last_run_at, '') THEN finished_at ELSE jobs.last_run_at END,
		CASE WHEN finished_at > COALESCE(jobs.last_run_at, '') THEN outcome ELSE jobs.last_run_status END
	FROM (SELECT ? AS finished_at, ? AS outcome)
)`

export async function insertJobRow(input: {
	db: D1Database
	userId: string
	job: JobRecord
	callerContextJson: string
}) {
	requirePackageIdFromJobId(input.job.id)
	const serialized = serializeJob(input.job)
	const result = await input.db
		.prepare(
			`INSERT INTO jobs (
				id, user_id, name, source_id, published_commit, repo_check_policy_json, storage_id, params_json, schedule_json, timezone, enabled,
				kill_switch_enabled, expires_at, caller_context_json, created_at, updated_at,
				last_run_at, last_run_status, next_run_at, disabled_reason
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(id) DO UPDATE SET id = excluded.id
			WHERE jobs.user_id = excluded.user_id AND jobs.source_id = excluded.source_id
				AND jobs.name = excluded.name AND jobs.published_commit IS excluded.published_commit
				AND jobs.deleted_at IS NULL AND jobs.deleting_at IS NULL`,
		)
		.bind(
			serialized.id,
			input.userId,
			serialized.name,
			serialized.source_id,
			serialized.published_commit,
			serialized.repo_check_policy_json,
			serialized.storage_id,
			serialized.params_json,
			serialized.schedule_json,
			serialized.timezone,
			serialized.enabled,
			serialized.kill_switch_enabled,
			serialized.expires_at,
			input.callerContextJson,
			serialized.created_at,
			serialized.updated_at,
			serialized.last_run_at,
			serialized.last_run_status,
			serialized.next_run_at,
			serialized.disabled_reason,
		)
		.run()
	// An insert can be retried after the first write committed. Preserve the
	// existing job's runtime state and reject a conflict with another identity
	// or a job being deleted.
	if ((result.meta.changes ?? 0) === 0) {
		throw new Error(
			`Package job "${input.job.id}" conflicts with an existing job.`,
		)
	}
}

/**
 * Enabling a trigger is not a job edit. A scheduler or another writer may
 * have changed the job since the caller read it, even in the same millisecond.
 * Only arm the disabled occurrence the caller saw, without replacing settings,
 * caller context, run history or a scheduler claim.
 */
export async function armJobRowForEnablement(
	db: D1Database,
	input: {
		userId: string
		jobId: string
		expectedCreatedAt: string
		expectedUpdatedAt: string
		expectedNextRunAt: string
		expectedDisabledReason: string | null
		expectedExpiresAt: string | null
		expectedKillSwitchEnabled: boolean
		scheduleJson: string
		timezone: string
		nowIso?: string
	},
) {
	// Schedule from arrival at the jobs worker. A delayed RPC can cross expiry.
	const now = input.nowIso == null ? new Date() : new Date(input.nowIso)
	const nowIso = now.toISOString()
	const nextRunAt = computeNextRunAt({
		schedule: readSchedule(input.scheduleJson, input.jobId),
		timezone: input.timezone,
		from: now,
	})
	const result = await db
		.prepare(
			`UPDATE jobs SET enabled = 1, disabled_reason = NULL, next_run_at = ?, updated_at = ?,
				retry_scheduled_for = NULL, retry_count = 0
			WHERE id = ? AND user_id = ? AND deleted_at IS NULL AND deleting_at IS NULL
				AND enabled = 0 AND claim_token IS NULL
				AND created_at = ? AND updated_at = ? AND next_run_at = ?
				AND schedule_json = ? AND timezone = ? AND kill_switch_enabled = ?
				AND disabled_reason IS ? AND expires_at IS ?
				AND (expires_at IS NULL OR expires_at > ?)`,
		)
		.bind(
			nextRunAt,
			nowIso,
			input.jobId,
			input.userId,
			input.expectedCreatedAt,
			input.expectedUpdatedAt,
			input.expectedNextRunAt,
			input.scheduleJson,
			input.timezone,
			input.expectedKillSwitchEnabled ? 1 : 0,
			input.expectedDisabledReason,
			input.expectedExpiresAt,
			nowIso,
		)
		.run()
	return (result.meta.changes ?? 0) > 0
}

// Caller timestamps can tie, and parsing a record loses distinctions such as
// JSON spelling or a stale reason on an enabled job. Compare stored values
// directly. A pin refresh leaves occurrence state alone, so it can safely
// proceed across a new claim or lease renewal. A full edit cancels only the
// occurrence it observed. Run history is merged by latestRunAssignments.
const jobSettingsColumns = [
	'owner_transfer_id',
	'created_at',
	'updated_at',
	'name',
	'source_id',
	'published_commit',
	'repo_check_policy_json',
	'storage_id',
	'params_json',
	'schedule_json',
	'timezone',
	'enabled',
	'kill_switch_enabled',
	'expires_at',
	'disabled_reason',
	'caller_context_json',
] as const satisfies ReadonlyArray<keyof JobRowRecord>
const jobEditColumns = [
	...jobSettingsColumns,
	'next_run_at',
	'claim_token',
	'running_since',
	'lease_expires_at',
	'claimed_scheduled_for',
	'retry_scheduled_for',
	'retry_count',
	'last_completed_scheduled_for',
] as const satisfies ReadonlyArray<keyof JobRowRecord>

function jobSnapshotSql(columns: ReadonlyArray<keyof JobRowRecord>) {
	return `deleted_at IS NULL AND deleting_at IS NULL AND ${columns.map((column) => `${column} IS ?`).join(' AND ')}`
}

export async function updateJobRow(input: {
	db: D1Database
	userId: string
	job: JobRecord
	callerContextJson: string
	expected: JobRow
}) {
	if (
		input.expected.id !== input.job.id ||
		input.expected.user_id !== input.userId
	)
		return false
	const serialized = serializeJob(input.job)
	const result = await input.db
		.prepare(
			`UPDATE jobs SET
				name = ?, source_id = ?, published_commit = ?, repo_check_policy_json = ?, storage_id = ?, params_json = ?, schedule_json = ?, timezone = ?,
				enabled = ?, kill_switch_enabled = ?, expires_at = ?, caller_context_json = ?, updated_at = MAX(updated_at, ?),
				${latestRunAssignments},
				next_run_at = ?,
				claim_token = NULL, running_since = NULL, lease_expires_at = NULL,
				claimed_scheduled_for = NULL, retry_scheduled_for = NULL,
				retry_count = 0, disabled_reason = ?
			WHERE id = ? AND user_id = ? AND ${jobSnapshotSql(jobEditColumns)}`,
		)
		.bind(
			serialized.name,
			serialized.source_id,
			serialized.published_commit,
			serialized.repo_check_policy_json,
			serialized.storage_id,
			serialized.params_json,
			serialized.schedule_json,
			serialized.timezone,
			serialized.enabled,
			serialized.kill_switch_enabled,
			serialized.expires_at,
			input.callerContextJson,
			serialized.updated_at,
			serialized.last_run_at,
			serialized.last_run_status,
			serialized.next_run_at,
			serialized.disabled_reason,
			serialized.id,
			input.userId,
			...jobEditColumns.map((column) => input.expected[column]),
		)
		.run()
	return (result.meta.changes ?? 0) > 0
}

export async function getJobRowById(
	db: D1Database,
	userId: string,
	jobId: string,
): Promise<JobRow | null> {
	const result = await db
		.prepare(
			`SELECT * FROM jobs WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
		)
		.bind(jobId, userId)
		.first<Record<string, unknown>>()
	return result ? mapRow(result) : null
}

/** Keep parameters, caller context and run history out of command search. */
export async function listJobSearchPage(
	db: D1Database,
	input: { userId: string; afterId: string | null },
) {
	const { results } = await db
		.prepare(
			`SELECT id, name, schedule_json, timezone, kill_switch_enabled, expires_at
		 FROM jobs WHERE user_id = ? AND deleted_at IS NULL AND id > ?
		 ORDER BY id LIMIT 101`,
		)
		.bind(input.userId, input.afterId ?? '')
		.all<
			Pick<
				JobRowRecord,
				| 'id'
				| 'name'
				| 'schedule_json'
				| 'timezone'
				| 'kill_switch_enabled'
				| 'expires_at'
			>
		>()
	const jobs = results.slice(0, 100).map((row) => ({
		id: row.id,
		name: row.name,
		schedule: readSchedule(row.schedule_json, row.id),
		timezone: row.timezone,
		killSwitchEnabled: row.kill_switch_enabled === 1,
		expiresAt: row.expires_at,
	}))
	return { jobs, nextId: results.length > jobs.length ? jobs.at(-1)!.id : null }
}

export type JobRowsForUserOptions = {
	/** Only jobs that will run: enabled, kill switch off, not expired at this ISO time. */
	runnableAt?: string
	limit?: number
	offset?: number
}

export type ScopedJobRowsForUserOptions = JobRowsForUserOptions & {
	packageId?: string
	visibleJobIds?: Array<string>
}

export async function listJobRowsByUserId(
	db: D1Database,
	userId: string,
	options: ScopedJobRowsForUserOptions = {},
): Promise<Array<JobRow>> {
	const conditions = ['user_id = ?', 'deleted_at IS NULL']
	const bindings: Array<unknown> = [userId]
	if (options.packageId !== undefined) {
		conditions.push('instr(id, ?) = 1')
		bindings.push(buildPackageJobId(options.packageId, ''))
	}
	if (options.visibleJobIds !== undefined) {
		conditions.push('id IN (SELECT value FROM json_each(?))')
		bindings.push(JSON.stringify(options.visibleJobIds))
	}
	if (options.runnableAt !== undefined) {
		conditions.push(
			'enabled = 1',
			'kill_switch_enabled = 0',
			'(expires_at IS NULL OR expires_at > ?)',
		)
		bindings.push(options.runnableAt)
	}
	let page = ''
	if (options.limit !== undefined) {
		page = ' LIMIT ? OFFSET ?'
		bindings.push(options.limit, options.offset ?? 0)
	}
	const { results } = await db
		.prepare(
			`SELECT * FROM jobs WHERE ${conditions.join(' AND ')} ORDER BY enabled DESC, next_run_at ASC, name ASC, id ASC${page}`,
		)
		.bind(...bindings)
		.all<Record<string, unknown>>()
	return (results ?? []).map(mapRow)
}

/**
 * Caps how many due jobs a single JobManager alarm invocation picks up so a
 * large backlog cannot exhaust the Durable Object CPU budget in one wake. The
 * post-run alarm resync schedules a near-immediate follow-up wake whenever
 * more due jobs remain, so backlogs drain across successive alarms.
 */
export const maxDueJobsPerAlarm = 25

// Keyset-paged listing across all users, used by maintenance reindex so a
// single query never loads the whole table. Pass the last row id of the
// previous page (or null for the first page).
export async function listJobRowsPage(
	db: D1Database,
	input: {
		afterId: string | null
		limit: number
	},
): Promise<Array<JobRow>> {
	const { results } = await db
		.prepare(`SELECT * FROM jobs WHERE id > ? ORDER BY id LIMIT ?`)
		.bind(input.afterId ?? '', input.limit)
		.all<Record<string, unknown>>()
	return (results ?? []).map(mapRow)
}

export async function listDueJobRows(
	db: D1Database,
	userId: string,
	nowIso: string,
	excludeOwnerTransferIds?: ReadonlyArray<string>,
): Promise<Array<JobRow>> {
	const exclude = excludeOwnerTransferIds?.length
		? 'AND (owner_transfer_id IS NULL OR owner_transfer_id NOT IN (SELECT value FROM json_each(?)))'
		: ''
	const { results } = await db
		.prepare(
			`SELECT * FROM jobs
			WHERE user_id = ?
				AND enabled = 1
				AND kill_switch_enabled = 0
				AND (expires_at IS NULL OR expires_at > ?)
				AND next_run_at <= ?
				AND (
					claim_token IS NULL
					OR lease_expires_at IS NULL
					OR lease_expires_at <= ?
				)
				AND (
					last_completed_scheduled_for IS NULL
					OR last_completed_scheduled_for != COALESCE(retry_scheduled_for, next_run_at)
				)
				${exclude}
			ORDER BY next_run_at ASC, name ASC
			LIMIT ?`,
		)
		.bind(
			userId,
			nowIso,
			nowIso,
			nowIso,
			...(exclude ? [JSON.stringify(excludeOwnerTransferIds)] : []),
			maxDueJobsPerAlarm,
		)
		.all<Record<string, unknown>>()
	return (results ?? []).map(mapRow)
}

/**
 * Cross-user keyset page of enabled jobs whose next occurrence is past the
 * watchdog grace cutoff and not currently leased. Used by the schedule
 * watchdog to re-arm JobManager alarms when a user's Durable Object alarm was
 * lost or drifted while due work remained claimable.
 */
export async function listSilentlyOverdueJobRowsPage(
	db: D1Database,
	input: {
		overdueBeforeIso: string
		nowIso: string
		after: Pick<JobRow, 'next_run_at' | 'id'> | null
		limit: number
	},
): Promise<Array<JobRow>> {
	const { results } = await db
		.prepare(
			`SELECT * FROM jobs
			WHERE (next_run_at,id) > (?,?)
				AND enabled = 1
				AND kill_switch_enabled = 0
				AND (expires_at IS NULL OR expires_at > ?)
				AND next_run_at <= ?
				AND (
					claim_token IS NULL
					OR lease_expires_at IS NULL
					OR lease_expires_at <= ?
				)
				AND (
					last_completed_scheduled_for IS NULL
					OR last_completed_scheduled_for != COALESCE(retry_scheduled_for, next_run_at)
				)
			ORDER BY next_run_at ASC,id ASC
			LIMIT ?`,
		)
		.bind(
			input.after?.next_run_at ?? '',
			input.after?.id ?? '',
			input.nowIso,
			input.overdueBeforeIso,
			input.nowIso,
			input.limit,
		)
		.all<Record<string, unknown>>()
	return (results ?? []).map(mapRow)
}

/**
 * Enabled jobs permanently skipped by the occurrence fence:
 * `last_completed_scheduled_for` still equals the current occurrence key, so
 * due selection and claims never pick them up again until next_run_at moves.
 */
export async function listStuckSkippedJobRowsPage(
	db: D1Database,
	input: {
		nowIso: string
		afterId: string | null
		limit: number
	},
): Promise<Array<JobRow>> {
	const { results } = await db
		.prepare(
			`SELECT * FROM jobs
			WHERE id > ?
				AND enabled = 1
				AND kill_switch_enabled = 0
				AND (expires_at IS NULL OR expires_at > ?)
				AND last_completed_scheduled_for IS NOT NULL
				AND last_completed_scheduled_for = COALESCE(retry_scheduled_for, next_run_at)
			ORDER BY id ASC
			LIMIT ?`,
		)
		.bind(input.afterId ?? '', input.nowIso, input.limit)
		.all<Record<string, unknown>>()
	return (results ?? []).map(mapRow)
}

export async function advanceStuckSkippedJobNextRunAt(input: {
	db: D1Database
	userId: string
	jobId: string
	nextRunAt: string
	updatedAt: string
}): Promise<boolean> {
	const result = await input.db
		.prepare(
			`UPDATE jobs SET
				next_run_at = ?,
				updated_at = ?,
				retry_scheduled_for = NULL,
				retry_count = 0
			WHERE id = ?
				AND user_id = ?
				AND enabled = 1
				AND kill_switch_enabled = 0
				AND last_completed_scheduled_for IS NOT NULL
				AND last_completed_scheduled_for = COALESCE(retry_scheduled_for, next_run_at)
				AND next_run_at != ?`,
		)
		.bind(
			input.nextRunAt,
			input.updatedAt,
			input.jobId,
			input.userId,
			input.nextRunAt,
		)
		.run()
	return (result.meta.changes ?? 0) > 0
}

export async function getNextRunnableJobRow(
	db: D1Database,
	userId: string,
	nowIso = new Date().toISOString(),
): Promise<JobRow | null> {
	const result = await db
		.prepare(
			`SELECT jobs.*,
				CASE
					WHEN claim_token IS NOT NULL
						AND lease_expires_at IS NOT NULL
						AND lease_expires_at > ?
					THEN lease_expires_at
					WHEN expires_at IS NOT NULL
						AND expires_at < next_run_at
					THEN expires_at
					ELSE next_run_at
				END AS scheduler_wake_at
			FROM jobs
			WHERE user_id = ?
				AND enabled = 1
				AND kill_switch_enabled = 0
				AND (expires_at IS NULL OR expires_at > ?)
				AND (
					last_completed_scheduled_for IS NULL
					OR last_completed_scheduled_for != COALESCE(retry_scheduled_for, next_run_at)
				)
			ORDER BY scheduler_wake_at ASC, name ASC
			LIMIT 1`,
		)
		.bind(nowIso, userId, nowIso)
		.first<Record<string, unknown>>()
	return result ? mapRow(result) : null
}

/**
 * Scheduled executions use a ten-minute lease, twice the 5-minute job
 * sandbox budget (`backgroundExecutorTimeoutMs`), renewed before each further
 * enablement run of the same tick ({@link renewClaimedJobRow}). A single
 * conditional D1 write is the ownership boundary; reading due rows alone never
 * grants ownership.
 */
export const jobExecutionLeaseMs = 10 * 60 * 1_000

export async function claimJobRow(input: {
	db: D1Database
	userId: string
	jobId: string
	expectedOwnerTransferId?: string | null
	now: Date
	claimToken: string
}): Promise<JobRow | null> {
	const nowIso = input.now.toISOString()
	const leaseExpiresAt = new Date(
		input.now.valueOf() + jobExecutionLeaseMs,
	).toISOString()
	const result = await input.db
		.prepare(
			`UPDATE jobs SET
				claim_token = ?,
				running_since = ?,
				lease_expires_at = ?,
				claimed_scheduled_for = COALESCE(retry_scheduled_for, next_run_at)
			WHERE id = ?
				AND user_id = ?
				AND owner_transfer_id IS ?
				AND enabled = 1
				AND kill_switch_enabled = 0
				AND (expires_at IS NULL OR expires_at > ?)
				AND next_run_at <= ?
				AND (
					claim_token IS NULL
					OR lease_expires_at IS NULL
					OR lease_expires_at <= ?
				)
				AND (
					last_completed_scheduled_for IS NULL
					OR last_completed_scheduled_for != COALESCE(retry_scheduled_for, next_run_at)
				)
			RETURNING *`,
		)
		.bind(
			input.claimToken,
			nowIso,
			leaseExpiresAt,
			input.jobId,
			input.userId,
			input.expectedOwnerTransferId ?? null,
			nowIso,
			nowIso,
			nowIso,
		)
		.first<Record<string, unknown>>()
	return result ? mapRow(result) : null
}

/**
 * Pushes a held claim's lease to `now + jobExecutionLeaseMs` before the next
 * run of a multi-enablement tick, so each run starts with the full lease.
 * Returns false when the claim was lost (token no longer matches).
 */
export async function renewClaimedJobRow(input: {
	db: D1Database
	userId: string
	jobId: string
	claimToken: string
	scheduledStart?: boolean
	nowMs: number
}): Promise<boolean> {
	const leaseExpiresAt = new Date(
		input.nowMs + jobExecutionLeaseMs,
	).toISOString()
	const result = await input.db
		.prepare(
			`UPDATE jobs SET lease_expires_at = ? ${input.scheduledStart ? ', scheduled_start_ms = ?' : ''}
			WHERE id = ? AND user_id = ? AND claim_token = ?`,
		)
		.bind(
			leaseExpiresAt,
			...(input.scheduledStart ? [input.nowMs] : []),
			input.jobId,
			input.userId,
			input.claimToken,
		)
		.run()
	return (result.meta.changes ?? 0) > 0
}

export async function finalizeClaimedJobRow(input: {
	db: D1Database
	userId: string
	job: JobRecord
	claimToken: string
	scheduledFor: string
	preserveLastRun?: boolean
}): Promise<boolean> {
	const serialized = serializeJob(input.job)
	const result = await input.db
		.prepare(
			`UPDATE jobs SET
				enabled = ?, updated_at = MAX(updated_at, ?),
				${latestRunAssignments},
				next_run_at = ?,
				claim_token = NULL, running_since = NULL, lease_expires_at = NULL,
				claimed_scheduled_for = NULL, retry_scheduled_for = NULL,
				retry_count = 0, last_completed_scheduled_for = ?, disabled_reason = ?
			WHERE id = ? AND user_id = ? AND claim_token = ?`,
		)
		.bind(
			serialized.enabled,
			serialized.updated_at,
			input.preserveLastRun ? null : serialized.last_run_at,
			serialized.last_run_status,
			serialized.next_run_at,
			input.scheduledFor,
			serialized.disabled_reason,
			serialized.id,
			input.userId,
			input.claimToken,
		)
		.run()
	return (result.meta.changes ?? 0) > 0
}

export async function retryClaimedJobRow(input: {
	db: D1Database
	userId: string
	jobId: string
	claimToken: string
	nextRunAt: string
}): Promise<boolean> {
	const result = await input.db
		.prepare(
			`UPDATE jobs SET
				next_run_at = ?,
				updated_at = ?,
				retry_scheduled_for = claimed_scheduled_for,
				retry_count = retry_count + 1,
				claim_token = NULL,
				running_since = NULL,
				lease_expires_at = NULL,
				claimed_scheduled_for = NULL
			WHERE id = ? AND user_id = ? AND claim_token = ?`,
		)
		.bind(
			input.nextRunAt,
			new Date().toISOString(),
			input.jobId,
			input.userId,
			input.claimToken,
		)
		.run()
	return (result.meta.changes ?? 0) > 0
}

/**
 * Records a Run now outcome without rewriting the job's settings. Run now can
 * execute for minutes, so it must not save the row it read before running:
 * that would undo a turn-off, an edit, or a publish that landed meanwhile.
 * `next_run_at` moves only when the schedule is still the one it ran under.
 */
export async function recordJobRunNowOutcomeRow(input: {
	db: D1Database
	userId: string
	jobId: string
	lastRunAt: string
	lastRunStatus: JobRecord['lastRunStatus']
	updatedAt: string
	nextRunAt: string
	scheduleJson: string
	timezone: string
	preserveLastRun?: boolean
}) {
	const result = await input.db
		.prepare(
			`UPDATE jobs SET
				${latestRunAssignments},
				updated_at = MAX(updated_at, ?),
				next_run_at = CASE
					WHEN schedule_json = ? AND timezone = ? THEN ?
					ELSE next_run_at
				END
			WHERE id = ? AND user_id = ?`,
		)
		.bind(
			input.preserveLastRun ? null : input.lastRunAt,
			input.lastRunStatus ?? null,
			input.updatedAt,
			input.scheduleJson,
			input.timezone,
			input.nextRunAt,
			input.jobId,
			input.userId,
		)
		.run()
	return (result.meta.changes ?? 0) > 0
}

/** Refresh the package pin without disturbing a scheduler claim or retry. */
export async function refreshPackageJobRowIdentity(input: {
	db: D1Database
	userId: string
	jobId: string
	sourceId: string
	publishedCommit: string | null
	callerContextJson: string
	updatedAt: string
	expected: JobRow
}) {
	if (
		input.expected.id !== input.jobId ||
		input.expected.user_id !== input.userId
	)
		return false
	const result = await input.db
		.prepare(
			`UPDATE jobs SET
				source_id = ?, published_commit = ?, caller_context_json = ?, updated_at = MAX(updated_at, ?)
			WHERE id = ? AND user_id = ? AND ${jobSnapshotSql(jobSettingsColumns)}`,
		)
		.bind(
			input.sourceId,
			input.publishedCommit,
			input.callerContextJson,
			input.updatedAt,
			input.jobId,
			input.userId,
			...jobSettingsColumns.map((column) => input.expected[column]),
		)
		.run()
	return (result.meta.changes ?? 0) > 0
}

export async function recordDeferredJobTerminalStatusRow(input: {
	db: D1Database
	userId: string
	jobId: string
	lastRunStatus: 'success' | 'error'
	lastRunAt: string
	updatedAt: string
}) {
	const result = await input.db
		.prepare(
			`UPDATE jobs SET
				last_run_status = ?, last_run_at = ?, updated_at = MAX(updated_at, ?)
			WHERE id = ? AND user_id = ? AND deleted_at IS NULL
				AND (last_run_at IS NULL OR last_run_at < ?)`,
		)
		.bind(
			input.lastRunStatus,
			input.lastRunAt,
			input.updatedAt,
			input.jobId,
			input.userId,
			input.lastRunAt,
		)
		.run()
	return (result.meta.changes ?? 0) > 0
}

/**
 * Clear D1 `last_run_at` / `last_run_status` for one live, unclaimed job row
 * (used by `adminJobRunObservabilityReset` alongside deleting the RunLog
 * `job_run_observability` row). Validates that the row is live, unclaimed,
 * and still matches `expectedLastRunAt` / `expectedLastRunStatus` (including
 * `null` / `null`, returning `{ matched: true, cleared: false }` when already
 * clear and `{ matched: false, cleared: false }` if the row changed or was
 * claimed concurrently). Does not touch enabled, schedule, params, claims,
 * retries, or next_run_at.
 */
export async function clearJobRowLastRunStatus(input: {
	db: D1Database
	userId: string
	jobId: string
	updatedAt: string
	expectedLastRunAt: string | null
	expectedLastRunStatus: string | null
}): Promise<{ matched: boolean; cleared: boolean }> {
	if (
		input.expectedLastRunAt === null &&
		input.expectedLastRunStatus === null
	) {
		const row = await input.db
			.prepare(
				`SELECT 1 AS matched FROM jobs
				WHERE id = ? AND user_id = ? AND deleted_at IS NULL
					AND claim_token IS NULL
					AND last_run_at IS NULL AND last_run_status IS NULL
				LIMIT 1`,
			)
			.bind(input.jobId, input.userId)
			.first<{ matched: number }>()
		return { matched: Boolean(row), cleared: false }
	}
	const result = await input.db
		.prepare(
			`UPDATE jobs SET
				last_run_at = NULL, last_run_status = NULL, updated_at = MAX(updated_at, ?)
			WHERE id = ? AND user_id = ? AND deleted_at IS NULL
				AND claim_token IS NULL
				AND last_run_at IS ? AND last_run_status IS ?`,
		)
		.bind(
			input.updatedAt,
			input.jobId,
			input.userId,
			input.expectedLastRunAt,
			input.expectedLastRunStatus,
		)
		.run()
	const cleared = (result.meta.changes ?? 0) > 0
	return { matched: cleared, cleared }
}

/**
 * Admin attribution repair: replace only `published_commit` (and
 * `updated_at`) when the row still records `expectedPublishedCommit` for
 * `sourceId`. Does not touch enabled, schedule, params, caller context,
 * claims, retries, or last/next-run fields.
 */
export async function repairPackageJobRowPublishedCommit(input: {
	db: D1Database
	userId: string
	jobId: string
	sourceId: string
	expectedPublishedCommit: string
	publishedCommit: string
	updatedAt: string
}) {
	const result = await input.db
		.prepare(
			`UPDATE jobs SET published_commit = ?, updated_at = ?
			WHERE id = ? AND user_id = ? AND source_id = ? AND published_commit = ?
				AND deleted_at IS NULL`,
		)
		.bind(
			input.publishedCommit,
			input.updatedAt,
			input.jobId,
			input.userId,
			input.sourceId,
			input.expectedPublishedCommit,
		)
		.run()
	return (result.meta.changes ?? 0) > 0
}

/**
 * Replace only `caller_context_json` (and `updated_at`) when the row still
 * holds `expectedCallerContextJson`. Does not touch schedule, claims, or
 * retry fields — for repair backfills that must not race a live tick.
 */
export async function updateJobRowCallerContextJson(input: {
	db: D1Database
	userId: string
	jobId: string
	expectedCallerContextJson: string
	callerContextJson: string
	updatedAt: string
}) {
	const result = await input.db
		.prepare(
			`UPDATE jobs SET caller_context_json = ?, updated_at = ?
			WHERE id = ? AND user_id = ? AND caller_context_json = ?
				AND deleted_at IS NULL`,
		)
		.bind(
			input.callerContextJson,
			input.updatedAt,
			input.jobId,
			input.userId,
			input.expectedCallerContextJson,
		)
		.run()
	return (result.meta.changes ?? 0) > 0
}

export async function softDeleteJobRowsForUser(input: {
	db: D1Database
	userId: string
	deletedAt: string
}): Promise<number> {
	const result = await input.db
		.prepare(
			`UPDATE jobs
			 SET deleted_at = ?,
			     enabled_before_soft_delete = enabled,
			     enabled = 0,
			     updated_at = ?
			 WHERE user_id = ? AND deleted_at IS NULL`,
		)
		.bind(input.deletedAt, input.deletedAt, input.userId)
		.run()
	return result.meta.changes ?? 0
}

export async function restoreJobRowsForUser(input: {
	db: D1Database
	userId: string
	deletedAt: string
	restoredAt: string
}): Promise<number> {
	const result = await input.db
		.prepare(
			`UPDATE jobs
			 SET deleted_at = NULL,
			     deleting_at = NULL,
			     enabled = COALESCE(enabled_before_soft_delete, enabled),
			     enabled_before_soft_delete = NULL,
			     updated_at = ?
			 WHERE user_id = ? AND deleted_at = ?`,
		)
		.bind(input.restoredAt, input.userId, input.deletedAt)
		.run()
	return result.meta.changes ?? 0
}

// Unlike an edit, a delete cannot merge a concurrent run outcome. Offboarding
// also relies on the creator of the observed job.
const jobDeleteColumns = [
	...jobEditColumns,
	'created_by_user_id',
	'last_run_at',
	'last_run_status',
] as const satisfies ReadonlyArray<keyof JobRowRecord>

export async function deleteJobRow(input: {
	db: D1Database
	userId: string
	jobId: string
	expected: JobRow
}): Promise<boolean> {
	if (
		input.expected.id !== input.jobId ||
		input.expected.user_id !== input.userId
	)
		return false
	const result = await input.db
		.prepare(
			`DELETE FROM jobs WHERE id = ? AND user_id = ? AND ${jobSnapshotSql(jobDeleteColumns)}`,
		)
		.bind(
			input.jobId,
			input.userId,
			...jobDeleteColumns.map((column) => input.expected[column]),
		)
		.run()
	return (result.meta.changes ?? 0) > 0
}

type JobTransferState = Pick<
	JobRow,
	| 'claim_token'
	| 'lease_expires_at'
	| 'retry_scheduled_for'
	| 'enabled'
	| 'expires_at'
>

// A runnable occurrence can already have completed one or more enablements.
// Only its current owner's RunLog can replay those outcomes. Let that owner
// finish the occurrence, including retries between claims.
export function jobClaimBlocksOwnerTransfer(
	job: JobTransferState,
	nowIso: string,
) {
	if (job.claim_token == null && job.retry_scheduled_for == null) return false
	if (job.claim_token != null) {
		const lease = job.lease_expires_at
		if (!lease || new Date(lease).toJSON() !== lease || lease > nowIso)
			return true
	}
	if (job.enabled === 0) return false
	const expiry = job.expires_at
	return !expiry || new Date(expiry).toJSON() !== expiry || expiry > nowIso
}

// Repeat the checks in the batch. Claim and renewal always write UTC ISO
// timestamps with milliseconds. Never clear a live or unknown lease.
const inactiveJobClaimSql = `(claim_token IS NULL OR (
	strftime('%Y-%m-%dT%H:%M:%fZ', lease_expires_at) = lease_expires_at
	AND lease_expires_at <= ?
))`
const pendingOccurrenceSql =
	'(claim_token IS NOT NULL OR retry_scheduled_for IS NOT NULL)'

export async function transferJobRowsOwner(input: {
	db: D1Database
	fromUserId: string
	toUserId: string
	jobs: Array<{
		jobId: string
		/** Must match the exact bytes saved for rollback before this RPC. */
		expectedCallerContextJson: string
		callerContextJson: string
	}>
	transferId?: string
	updatedAt: string
}): Promise<{ transferred: number }> {
	if (input.jobs.length === 0) return { transferred: 0 }
	const jobIds = input.jobs.map((job) => job.jobId)
	const { results } = await input.db
		.prepare(
			`SELECT id, claim_token, lease_expires_at, retry_scheduled_for, enabled, expires_at
			 FROM jobs
			 WHERE user_id = ? AND deleted_at IS NULL
			   AND id IN (SELECT value FROM json_each(?))`,
		)
		.bind(input.fromUserId, JSON.stringify(jobIds))
		.all<JobTransferState & { id: string }>()
	const current = new Map((results ?? []).map((row) => [row.id, row]))
	for (const { jobId } of input.jobs) {
		const row = current.get(jobId)
		if (!row) throw new Error(`Job ${jobId} is not a live job of the source.`)
		if (jobClaimBlocksOwnerTransfer(row, input.updatedAt)) {
			throw new Error(`Job ${jobId} is running; retry.`)
		}
	}
	// The expiry sweep may not have run yet. Switch off an expired pending
	// occurrence so extending the expiry cannot revive the old slot. A later
	// enable schedules a fresh one from the new owner's activation time.
	await input.db.batch(
		input.jobs.flatMap((job) => [
			input.db
				.prepare(
					`UPDATE jobs
					 SET user_id = ?, caller_context_json = ?, updated_at = MAX(updated_at, ?), owner_transfer_id = ?,
					   enabled = CASE WHEN ${pendingOccurrenceSql} THEN 0 ELSE enabled END,
					   disabled_reason = CASE WHEN enabled = 1 AND ${pendingOccurrenceSql} THEN ? ELSE disabled_reason END,
					   claim_token = NULL, running_since = NULL, lease_expires_at = NULL, claimed_scheduled_for = NULL,
					   retry_scheduled_for = NULL, retry_count = 0
					 WHERE id = ? AND user_id = ? AND deleted_at IS NULL AND deleting_at IS NULL
					   AND caller_context_json = ? AND ${inactiveJobClaimSql}
					   AND (NOT ${pendingOccurrenceSql} OR enabled = 0 OR (
					     strftime('%Y-%m-%dT%H:%M:%fZ', expires_at) = expires_at AND expires_at <= ?
					   ))
					   AND NOT EXISTS (SELECT 1 FROM job_owner_transfer_aborts WHERE transfer_id = ?)`,
				)
				.bind(
					input.toUserId,
					job.callerContextJson,
					input.updatedAt,
					input.transferId ?? null,
					jobExpiredDisabledReason,
					job.jobId,
					input.fromUserId,
					job.expectedCallerContextJson,
					input.updatedAt,
					input.updatedAt,
					input.transferId ?? null,
				),
			input.db.prepare(
				`SELECT CASE WHEN changes() != 1 THEN json('job changed during transfer') END`,
			),
		]),
	)
	return { transferred: input.jobs.length }
}

export async function rollbackJobRowOwner(input: {
	db: D1Database
	transferId: string
	jobId: string
	fromUserId: string
	toUserId: string
	previousContext: string
	updatedAt: string
}): Promise<void> {
	const { db } = input
	// An aborted cutover never moved the enablements. Return the occurrence to
	// the original RunLog owner once the temporary owner's claim expires.
	const [, , pending] = await db.batch<{ id: string }>([
		db
			.prepare(
				`INSERT INTO job_owner_transfer_aborts (transfer_id) VALUES (?) ON CONFLICT DO NOTHING`,
			)
			.bind(input.transferId),
		db
			.prepare(
				`UPDATE jobs
			 SET user_id = ?, caller_context_json = ?, updated_at = MAX(updated_at, ?), owner_transfer_id = NULL,
			   deleted_at = NULL, deleting_at = NULL,
			   claim_token = NULL, running_since = NULL, lease_expires_at = NULL, claimed_scheduled_for = NULL,
			   enabled = COALESCE(enabled_before_soft_delete, enabled), enabled_before_soft_delete = NULL
			 WHERE id = ? AND owner_transfer_id = ? AND user_id = ?
			   AND ${inactiveJobClaimSql}`,
			)
			.bind(
				input.toUserId,
				input.previousContext,
				input.updatedAt,
				input.jobId,
				input.transferId,
				input.fromUserId,
				input.updatedAt,
			),
		db
			.prepare(`SELECT id FROM jobs WHERE id = ? AND owner_transfer_id = ?`)
			.bind(input.jobId, input.transferId),
	])
	// Keep the abort fence even if a claimed job needs a retry.
	if (pending?.results.length !== 0)
		throw new Error('Job changed during transfer rollback; retry.')
}

/**
 * Auto-disable enabled jobs whose expires_at has passed. Expiry stops
 * scheduling. Returns the number of rows flipped to enabled = 0.
 */
export async function disableExpiredJobRowsForUser(input: {
	db: D1Database
	userId: string
	nowIso: string
}): Promise<number> {
	const result = await input.db
		.prepare(
			`UPDATE jobs SET
				enabled = 0,
				disabled_reason = ?,
				updated_at = ?
			WHERE user_id = ?
				AND enabled = 1
				AND expires_at IS NOT NULL
				AND expires_at <= ?`,
		)
		.bind(jobExpiredDisabledReason, input.nowIso, input.userId, input.nowIso)
		.run()
	return result.meta.changes ?? 0
}

export async function countJobRowsForUser(
	db: D1Database,
	userId: string,
): Promise<number> {
	const row = await db
		.prepare(`SELECT COUNT(*) AS count FROM jobs WHERE user_id = ?`)
		.bind(userId)
		.first<{ count: number }>()
	return Number(row?.count ?? 0)
}

export type JobCountBySourceId = {
	sourceId: string
	count: number
}

/** Per-`source_id` job counts for one user. Does not load job rows. */
export async function countJobRowsBySourceId(
	db: D1Database,
	userId: string,
): Promise<Array<JobCountBySourceId>> {
	const { results } = await db
		.prepare(
			`SELECT source_id, COUNT(*) AS job_count
			FROM jobs
			WHERE user_id = ?
			GROUP BY source_id`,
		)
		.bind(userId)
		.all<{ source_id: string; job_count: number }>()
	return (results ?? []).map((row) => ({
		sourceId: String(row.source_id),
		count: Number(row.job_count ?? 0),
	}))
}

/**
 * Physical text-byte estimate of a user's job rows, mirroring the main
 * worker's `calculateUserD1StorageBytes` per-table formula so jobs data in the
 * jobs database counts toward the D1 storage quota.
 */
export async function sumJobRowsStorageBytesForUser(
	db: D1Database,
	userId: string,
): Promise<number> {
	const columns = [
		'name',
		'params_json',
		'schedule_json',
		'timezone',
		'caller_context_json',
		'last_run_status',
		'source_id',
		'published_commit',
		'storage_id',
	]
	const expression = columns
		.map((column) => `length(CAST(COALESCE(${column}, '') AS BLOB))`)
		.join(' + ')
	const row = await db
		.prepare(
			`SELECT COALESCE(SUM(${expression}), 0) AS count
			FROM jobs
			WHERE user_id = ?`,
		)
		.bind(userId)
		.first<{ count: number }>()
	return Number(row?.count ?? 0)
}

export async function listJobIdRowsForUser(
	db: D1Database,
	userId: string,
): Promise<Array<string>> {
	const { results } = await db
		.prepare(`SELECT id FROM jobs WHERE user_id = ? ORDER BY id ASC`)
		.bind(userId)
		.all<{ id: string }>()
	return (results ?? []).map((row) => row.id)
}

export async function listJobStorageIdRowsForUser(
	db: D1Database,
	userId: string,
): Promise<Array<string>> {
	const { results } = await db
		.prepare(
			`SELECT storage_id AS storageId FROM jobs
			WHERE user_id = ? AND storage_id IS NOT NULL`,
		)
		.bind(userId)
		.all<{ storageId: string }>()
	return (results ?? []).map((row) => row.storageId)
}

/**
 * Platform-wide (userId, storageId) pairs for every job row with storage.
 * Operator-level DR inventory only — not for user-facing paths.
 */
export async function listAllJobStorageOwnerRows(
	db: D1Database,
): Promise<Array<{ userId: string; storageId: string }>> {
	const { results } = await db
		.prepare(
			`SELECT user_id AS userId, storage_id AS storageId
			FROM jobs WHERE storage_id IS NOT NULL`,
		)
		.all<{ userId: string; storageId: string }>()
	return results ?? []
}

export async function getJobRowInsights(
	db: D1Database,
): Promise<{ total: number; enabled: number }> {
	const row = await db
		.prepare(`SELECT COUNT(*) AS total, SUM(enabled) AS enabled FROM jobs`)
		.first<{ total: number; enabled: number | null }>()
	return {
		total: Number(row?.total ?? 0),
		enabled: Number(row?.enabled ?? 0),
	}
}
