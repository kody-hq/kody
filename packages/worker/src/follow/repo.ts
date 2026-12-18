import { sqlSourcesOf, isState } from '@kody-internal/shared/state-machine.ts'
import { followState } from './follow-state.ts'
import {
	followRecentUpdatesPerFollow,
	isFollowPauseReason,
	type FollowRecentUpdateDetail,
} from '#universal/follows.ts'
import {
	followPushMaxCommits,
	followPushWindowMs,
	type FollowPauseReason,
	type FollowPushCommit,
	type FollowPushPending,
	type FollowPushWindow,
	type FollowRecentUpdateRecord,
	type FollowRecord,
	type FollowStatus,
	type FollowTargetKind,
	isFollowTargetKind,
} from './types.ts'
import type { FollowPushIngress } from './coalesce.ts'

const pauseGuard = sqlSourcesOf(followState, 'PAUSE', ['active'])
const resumeGuard = sqlSourcesOf(followState, 'REAUTHORIZE', ['paused'])
// Delivery checks the revision it read before awaiting target and creator
// lookups. A same-tick pause and reauthorization must also change the revision.
const nextFollowUpdateSql = `MAX(?, strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds'))`
// A leased push belongs to the captured audience. A published-only setting
// change carries that audience forward even if delivery is already in flight.
// An in-flight publication survives only edits that left it enabled.
const deliveryOwnershipSql = `((? IS NULL AND COALESCE(?, updated_at) BETWEEN
	CASE WHEN ? = 1 THEN COALESCE(published_since, updated_at) ELSE updated_at END
	AND updated_at)
	OR EXISTS (
		SELECT 1 FROM follow_push_pending p JOIN follow_push_recipients r
			ON r.target_kind = p.target_kind AND r.target_id = p.target_id
			AND r.window_started_at = p.window_started_at
		WHERE p.target_kind = follows.target_kind AND p.target_id = follows.target_id
			AND p.delivery_owner = ? AND r.follow_id = follows.id
			AND r.follow_revision = follows.updated_at AND follows.pushed_enabled = 1
	))`

export function hasAppDb(db: D1Database | undefined | null): db is D1Database {
	return Boolean(db && typeof db.prepare === 'function')
}

const followColumns = `id, follower_org_id, creator_user_id, creator_profile_id, target_kind,
	target_owner_id, target_id, target_name, status, paused_at, paused_reason,
	published_enabled, pushed_enabled, last_delivery_skip_reason,
	last_delivery_skip_at, created_at, updated_at`

function mapFollow(row: Record<string, unknown>): FollowRecord {
	const kind = String(row['target_kind'])
	if (!isFollowTargetKind(kind)) {
		throw new Error(`Invalid follow target kind: ${kind}`)
	}
	const status = String(row['status'])
	if (!isFollowStatus(status)) {
		throw new Error(`Invalid follow status: ${status}`)
	}
	return {
		id: String(row['id']),
		followerOrgId: String(row['follower_org_id']),
		creatorUserId: String(row['creator_user_id']),
		creatorProfileId:
			row['creator_profile_id'] == null
				? null
				: String(row['creator_profile_id']),
		targetKind: kind,
		targetOwnerId: String(row['target_owner_id']),
		targetId: String(row['target_id']),
		targetName: String(row['target_name']),
		status,
		pausedAt: nullableString(row['paused_at']),
		pausedReason: pauseReason(row['paused_reason']),
		publishedEnabled: enabledFlag(row['published_enabled']),
		pushedEnabled: enabledFlag(row['pushed_enabled']),
		lastDeliverySkipReason: nullableString(row['last_delivery_skip_reason']),
		lastDeliverySkipAt: nullableString(row['last_delivery_skip_at']),
		createdAt: String(row['created_at']),
		updatedAt: String(row['updated_at']),
	}
}

function isFollowStatus(value: string): value is FollowStatus {
	return isState(followState, value)
}

function pauseReason(value: unknown): FollowPauseReason | null {
	return isFollowPauseReason(value) ? value : null
}

/** Rows written before the event columns existed deliver every event. */
function enabledFlag(value: unknown) {
	return value == null ? true : Number(value) !== 0
}

function nullableString(value: unknown) {
	if (value == null) return null
	const text = String(value)
	return text === '' ? null : text
}

export async function insertFollow(
	db: D1Database,
	row: {
		id: string
		followerOrgId: string
		creatorUserId: string
		creatorProfileId?: string | null
		targetKind: FollowTargetKind
		targetOwnerId: string
		targetId: string
		targetName: string
		createdAt: string
		/** Defaults to both events. */
		publishedEnabled?: boolean
		pushedEnabled?: boolean
	},
): Promise<void> {
	await db
		.prepare(
			`INSERT INTO follows (
				id, follower_org_id, creator_user_id, creator_profile_id, target_kind,
				target_owner_id, target_id, target_name, status, published_enabled,
				pushed_enabled, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
		)
		.bind(
			row.id,
			row.followerOrgId,
			row.creatorUserId,
			row.creatorProfileId ?? null,
			row.targetKind,
			row.targetOwnerId,
			row.targetId,
			row.targetName,
			row.publishedEnabled === false ? 0 : 1,
			row.pushedEnabled === false ? 0 : 1,
			row.createdAt,
			row.createdAt,
		)
		.run()
}

export async function getFollowByTarget(
	db: D1Database,
	input: {
		followerOrgId: string
		targetKind: FollowTargetKind
		targetId: string
	},
): Promise<FollowRecord | null> {
	const row = await db
		.prepare(
			`SELECT ${followColumns}
			FROM follows
			WHERE follower_org_id = ? AND target_kind = ? AND target_id = ?`,
		)
		.bind(input.followerOrgId, input.targetKind, input.targetId)
		.first<Record<string, unknown>>()
	return row ? mapFollow(row) : null
}

export async function listFollowsByFollower(
	db: D1Database,
	followerOrgId: string,
): Promise<Array<FollowRecord>> {
	const result = await db
		.prepare(
			`SELECT ${followColumns}
			FROM follows
			WHERE follower_org_id = ?
			ORDER BY created_at DESC, id ASC`,
		)
		.bind(followerOrgId)
		.all<Record<string, unknown>>()
	return (result.results ?? []).map(mapFollow)
}

/**
 * True when any org the person is a live member of follows the target,
 * active or paused.
 */
export async function viewerOrgsFollowTarget(
	db: D1Database,
	input: { personId: string; targetKind: FollowTargetKind; targetId: string },
): Promise<boolean> {
	const row = await db
		.prepare(
			`SELECT 1 AS ok
			FROM follows f
			INNER JOIN org_memberships m
				ON m.org_id = f.follower_org_id
				AND m.user_id = ?
				AND m.deleted_at IS NULL
			WHERE f.target_kind = ? AND f.target_id = ?
			LIMIT 1`,
		)
		.bind(input.personId, input.targetKind, input.targetId)
		.first<{ ok: number }>()
	return row != null
}

export async function listActiveFollowsByTarget(
	db: D1Database,
	input: { targetKind: FollowTargetKind; targetId: string },
): Promise<Array<FollowRecord>> {
	const result = await db
		.prepare(
			`SELECT ${followColumns}
			FROM follows
			WHERE target_kind = ? AND target_id = ? AND status = 'active'`,
		)
		.bind(input.targetKind, input.targetId)
		.all<Record<string, unknown>>()
	return (result.results ?? []).map(mapFollow)
}

export async function hasActivePushFollow(
	db: D1Database,
	kind: FollowTargetKind,
	id: string,
) {
	return (
		(await db
			.prepare(
				`SELECT 1 FROM follows WHERE target_kind = ? AND target_id = ?
			AND status = 'active' AND pushed_enabled = 1 LIMIT 1`,
			)
			.bind(kind, id)
			.first()) != null
	)
}

/** Recheck after asynchronous discovery and between handlers. */
export async function isFollowDeliveryCurrent(
	db: D1Database,
	follow: FollowRecord,
	published: boolean,
	owner?: string,
) {
	const row = await db
		.prepare(
			`SELECT 1 FROM follows
		WHERE id = ? AND follower_org_id = ?
			AND status = 'active' AND ${deliveryOwnershipSql}`,
		)
		.bind(
			follow.id,
			follow.followerOrgId,
			owner ?? null,
			follow.updatedAt,
			published ? 1 : 0,
			owner ?? null,
		)
		.first()
	return row != null
}

export async function pauseFollow(
	db: D1Database,
	input: {
		follow: Pick<
			FollowRecord,
			'id' | 'creatorUserId' | 'creatorProfileId' | 'updatedAt'
		>
		pausedAt: string
		reason: FollowPauseReason
		published?: boolean
		deliveryOwner?: string
	},
): Promise<void> {
	await db
		.prepare(
			`UPDATE follows
			SET status = 'paused', paused_at = ?, paused_reason = ?, updated_at = ${nextFollowUpdateSql}
			WHERE id = ? AND status IN ${pauseGuard}
				AND creator_user_id = ? AND creator_profile_id IS ?
				AND ${deliveryOwnershipSql}`,
		)
		.bind(
			input.pausedAt,
			input.reason,
			input.pausedAt,
			input.follow.id,
			input.follow.creatorUserId,
			input.follow.creatorProfileId,
			input.deliveryOwner ?? null,
			input.follow.updatedAt,
			input.published ? 1 : 0,
			input.deliveryOwner ?? null,
		)
		.run()
}

/**
 * Resume a paused follow for the given creator. Returns false when the row is
 * no longer paused (another caller resumed it, or it was deleted).
 */
export async function resumeFollow(
	db: D1Database,
	input: {
		id: string
		updatedAt: string
		creatorUserId: string
		creatorProfileId?: string | null
	},
): Promise<boolean> {
	const result = await db
		.prepare(
			`UPDATE follows
			SET status = 'active', paused_at = NULL, paused_reason = NULL,
				creator_user_id = ?, creator_profile_id = ?, updated_at = ${nextFollowUpdateSql}
			WHERE id = ? AND status IN ${resumeGuard}`,
		)
		.bind(
			input.creatorUserId,
			input.creatorProfileId ?? null,
			input.updatedAt,
			input.id,
		)
		.run()
	return (result.meta.changes ?? 0) > 0
}

/**
 * Active followAdd retargets delivery access to the caller who just passed
 * create checks. Returns false when the row is no longer active (for example
 * delivery paused it between the read and this write).
 */
export async function retargetFollowCreator(
	db: D1Database,
	input: {
		id: string
		updatedAt: string
		creatorUserId: string
		creatorProfileId?: string | null
	},
): Promise<boolean> {
	const result = await db
		.prepare(
			`UPDATE follows
			SET creator_user_id = ?, creator_profile_id = ?, updated_at = ${nextFollowUpdateSql}
			WHERE id = ? AND status = 'active'`,
		)
		.bind(
			input.creatorUserId,
			input.creatorProfileId ?? null,
			input.updatedAt,
			input.id,
		)
		.run()
	return (result.meta.changes ?? 0) > 0
}

export async function setFollowEvents(
	db: D1Database,
	input: {
		id: string
		publishedEnabled: boolean
		pushedEnabled: boolean
		updatedAt: string
	},
): Promise<void> {
	await db
		.prepare(
			`UPDATE follows
			SET published_enabled = ?, pushed_enabled = ?, updated_at = ${nextFollowUpdateSql}
			WHERE id = ? AND (published_enabled <> ? OR pushed_enabled <> ?)`,
		)
		.bind(
			input.publishedEnabled ? 1 : 0,
			input.pushedEnabled ? 1 : 0,
			input.updatedAt,
			input.id,
			input.publishedEnabled ? 1 : 0,
			input.pushedEnabled ? 1 : 0,
		)
		.run()
}

export async function getFollowForOrg(
	db: D1Database,
	input: { followerOrgId: string; id: string },
): Promise<FollowRecord | null> {
	const row = await db
		.prepare(
			`SELECT ${followColumns}
			FROM follows
			WHERE follower_org_id = ? AND id = ?`,
		)
		.bind(input.followerOrgId, input.id)
		.first<Record<string, unknown>>()
	return row ? mapFollow(row) : null
}

/** Deletes one follow owned by `followerOrgId`. False when it was not there. */
export async function deleteFollowForOrg(
	db: D1Database,
	input: { followerOrgId: string; id: string },
): Promise<boolean> {
	const result = await db
		.prepare(`DELETE FROM follows WHERE follower_org_id = ? AND id = ?`)
		.bind(input.followerOrgId, input.id)
		.run()
	return (result.meta.changes ?? 0) > 0
}

/**
 * Store one unhandled follow event for the follow's own org. A retried
 * delivery with the same dedupe key is a no-op, a follow that is gone or
 * belongs to another org stores nothing, and only the newest
 * {@link followRecentUpdatesPerFollow} rows per follow are kept.
 */
export async function insertFollowRecentUpdate(
	db: D1Database,
	input: {
		id: string
		followerOrgId: string
		followId: string
		followRevision?: string
		deliveryOwner?: string
		dedupeKey: string
		detail: FollowRecentUpdateDetail
		occurredAt: string
		createdAt: string
	},
): Promise<boolean> {
	const inserted = await db
		.prepare(
			`INSERT OR IGNORE INTO follow_recent_updates (
				id, follower_org_id, follow_id, event, dedupe_key, detail_json,
				occurred_at, created_at
			)
			SELECT ?, ?, ?, ?, ?, ?, ?, ?
			WHERE EXISTS (
				SELECT 1 FROM follows WHERE id = ? AND follower_org_id = ?
					AND status = 'active'
					AND ${deliveryOwnershipSql}
			)`,
		)
		.bind(
			input.id,
			input.followerOrgId,
			input.followId,
			input.detail.event,
			input.dedupeKey,
			JSON.stringify(input.detail),
			input.occurredAt,
			input.createdAt,
			input.followId,
			input.followerOrgId,
			input.deliveryOwner ?? null,
			input.followRevision ?? null,
			input.detail.event === 'published' ? 1 : 0,
			input.deliveryOwner ?? null,
		)
		.run()
	await db
		.prepare(
			`DELETE FROM follow_recent_updates
			WHERE follow_id = ? AND id NOT IN (
				SELECT id FROM follow_recent_updates
				WHERE follow_id = ?
				ORDER BY occurred_at DESC, created_at DESC, id DESC
				LIMIT ?
			)`,
		)
		.bind(input.followId, input.followId, followRecentUpdatesPerFollow)
		.run()
	return (inserted.meta.changes ?? 0) > 0
}

/** Newest first. Only rows whose follow still belongs to the same org. */
export async function listFollowRecentUpdates(
	db: D1Database,
	input: { followerOrgId: string; followId?: string; limit: number },
): Promise<Array<FollowRecentUpdateRecord>> {
	const byFollow = input.followId !== undefined
	const result = await db
		.prepare(
			`SELECT u.id, u.follow_id, u.detail_json, u.occurred_at,
				f.target_name, f.target_kind
			FROM follow_recent_updates u
			JOIN follows f
				ON f.id = u.follow_id AND f.follower_org_id = u.follower_org_id
			WHERE u.follower_org_id = ?${byFollow ? ' AND u.follow_id = ?' : ''}
			ORDER BY u.occurred_at DESC, u.created_at DESC, u.id DESC
			LIMIT ?`,
		)
		.bind(
			input.followerOrgId,
			...(byFollow ? [input.followId] : []),
			input.limit,
		)
		.all<Record<string, unknown>>()
	const records: Array<FollowRecentUpdateRecord> = []
	for (const row of result.results ?? []) {
		const kind = String(row['target_kind'])
		const detail = parseRecentUpdateDetail(row['detail_json'])
		if (!isFollowTargetKind(kind) || !detail) continue
		records.push({
			id: String(row['id']),
			followId: String(row['follow_id']),
			targetName: String(row['target_name']),
			targetKind: kind,
			detail,
			occurredAt: String(row['occurred_at']),
		})
	}
	return records
}

function parseRecentUpdateDetail(
	value: unknown,
): FollowRecentUpdateDetail | null {
	try {
		const parsed = JSON.parse(String(value)) as FollowRecentUpdateDetail
		return parsed.event === 'published' || parsed.event === 'pushed'
			? parsed
			: null
	} catch {
		return null
	}
}

type MaintenanceProgress = {
	sweep_after: number
	sweep_through: number
	next_sweep_at: string
	pending_since: string
	pending_kind: string
	pending_id: string
}

export async function loadFollowMaintenanceProgress(db: D1Database) {
	const progress = await db
		.prepare('SELECT * FROM follow_maintenance_progress WHERE singleton=1')
		.first<MaintenanceProgress>()
	if (!progress) throw new Error('Missing follow maintenance progress')
	return progress
}

type PendingCursor = {
	windowStartedAt: string
	targetKind: string
	targetId: string
}
export async function savePendingCursor(
	db: D1Database,
	after: PendingCursor | null,
) {
	await db
		.prepare(
			`UPDATE follow_maintenance_progress SET pending_since=?,pending_kind=?,pending_id=? WHERE singleton=1`,
		)
		.bind(
			after?.windowStartedAt ?? '',
			after?.targetKind ?? '',
			after?.targetId ?? '',
		)
		.run()
}

const cleanupPageSize = 500
/** Expiration uses the creation-time index. The separate repair sweep covers
 * older orphan records and ownership changes in bounded rowid ranges. */
export async function deleteStaleFollowRecentUpdates(
	db: D1Database,
	cutoffIso: string,
	progress: MaintenanceProgress,
	now: Date,
): Promise<number> {
	const expired = await db
		.prepare(`DELETE FROM follow_recent_updates WHERE rowid IN (
   SELECT rowid FROM follow_recent_updates WHERE created_at<=? ORDER BY created_at LIMIT ?
 )`)
		.bind(cutoffIso, cleanupPageSize)
		.run()
	if (progress.next_sweep_at > now.toISOString()) return expired.meta.changes
	const through =
		progress.sweep_through ||
		((
			await db
				.prepare('SELECT MAX(rowid) AS last FROM follow_recent_updates')
				.first<{ last: number | null }>()
		)?.last ??
			0)
	const after = progress.sweep_after
	const boundary =
		(
			await db
				.prepare(`SELECT rowid AS boundary FROM follow_recent_updates
   WHERE rowid>? AND rowid<=? ORDER BY rowid LIMIT 1 OFFSET ?`)
				.bind(after, through, cleanupPageSize - 1)
				.first<{ boundary: number }>()
		)?.boundary ?? null
	const finished = boundary === null || boundary >= through
	const [removed] = await db.batch([
		db
			.prepare(`DELETE FROM follow_recent_updates
      WHERE rowid>? AND rowid<=? AND NOT EXISTS (
        SELECT 1 FROM follows f WHERE f.id=follow_recent_updates.follow_id
          AND f.follower_org_id=follow_recent_updates.follower_org_id
      )`)
			.bind(after, boundary ?? through),
		db
			.prepare(
				`UPDATE follow_maintenance_progress SET sweep_after=?,sweep_through=?,next_sweep_at=? WHERE singleton=1`,
			)
			.bind(
				finished ? 0 : (boundary ?? through),
				finished ? 0 : through,
				finished ? new Date(now.getTime() + 60 * 60 * 1000).toISOString() : '',
			),
	])
	return expired.meta.changes + (removed?.meta.changes ?? 0)
}

export async function markFollowDeliverySkip(
	db: D1Database,
	input: {
		follow: FollowRecord
		reason: string
		skippedAt: string
		published?: boolean
		deliveryOwner?: string
	},
): Promise<void> {
	await db
		.prepare(
			`UPDATE follows
			SET last_delivery_skip_reason = ?, last_delivery_skip_at = ?
			WHERE id = ? AND status = 'active' AND ${deliveryOwnershipSql}
				AND (last_delivery_skip_at IS NULL OR last_delivery_skip_at <= ?)`,
		)
		.bind(
			input.reason,
			input.skippedAt,
			input.follow.id,
			input.deliveryOwner ?? null,
			input.follow.updatedAt,
			input.published ? 1 : 0,
			input.deliveryOwner ?? null,
			input.skippedAt,
		)
		.run()
}

export async function deletePausedFollowsBefore(
	db: D1Database,
	cutoffIso: string,
): Promise<number> {
	const result = await db
		.prepare(
			`DELETE FROM follows WHERE rowid IN (
    SELECT rowid FROM follows WHERE status='paused' AND paused_at IS NOT NULL AND paused_at<=?
    ORDER BY paused_at LIMIT 100
  )`,
		)
		.bind(cutoffIso)
		.run()
	return result.meta.changes ?? 0
}

function mapPending(row: Record<string, unknown>): FollowPushPending {
	const kind = String(row['target_kind'])
	if (!isFollowTargetKind(kind)) {
		throw new Error(`Invalid follow push target kind: ${kind}`)
	}
	return {
		targetKind: kind,
		targetId: String(row['target_id']),
		windowStartedAt: String(row['window_started_at']),
		beforeCommit: nullableString(row['before_commit']),
		afterCommit: nullableString(row['after_commit']),
		ref: String(row['ref']),
		commits: parseCommits(row['commits_json']),
		totalCommitsCount: Number(row['total_commits_count'] ?? 0),
		updatedAt: String(row['updated_at']),
		revision: Number(row['revision'] ?? 0),
		generation: String(row['generation'] ?? ''),
		...(row['delivery_started'] === 1 ? { deliveryStarted: true } : {}),
		...(row['audience_id'] != null ? { audienceCaptured: true } : {}),
		...(typeof row['successor_json'] === 'string'
			? { successor: JSON.parse(row['successor_json']) as FollowPushWindow }
			: {}),
	}
}

function parseCommits(value: unknown): Array<FollowPushCommit> {
	if (typeof value !== 'string' || !value) return []
	try {
		const parsed = JSON.parse(value) as unknown
		if (!Array.isArray(parsed)) return []
		return parsed.filter(isFollowPushCommit)
	} catch {
		return []
	}
}

function isFollowPushCommit(value: unknown): value is FollowPushCommit {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false
	const record = value as Record<string, unknown>
	return typeof record['id'] === 'string'
}

export async function getFollowPushPending(
	db: D1Database,
	input: { targetKind: FollowTargetKind; targetId: string },
): Promise<FollowPushPending | null> {
	const row = await db
		.prepare(
			`SELECT target_kind, target_id, window_started_at, before_commit,
				after_commit, ref, commits_json, total_commits_count, updated_at,
				revision, generation, successor_json, delivery_started, audience_id
			FROM follow_push_pending
			WHERE target_kind = ? AND target_id = ?`,
		)
		.bind(input.targetKind, input.targetId)
		.first<Record<string, unknown>>()
	return row ? mapPending(row) : null
}

/**
 * Write the open window with compare-and-swap. `expected === null` means the
 * caller saw no row: insert a fresh window with a new `generation`, and miss
 * if any row exists. Otherwise update only while the stored `revision` and
 * `generation` still match what the caller read; a deleted row is never
 * recreated by a stale writer, and a reinserted row (new generation) never
 * matches an old snapshot even though its revision restarts at 0. A miss
 * means a concurrent writer won; the caller re-reads and merges. `updated_at`
 * stays webhook event time for tip ordering and may not change on a write.
 */
export async function upsertFollowPushPending(
	db: D1Database,
	row: FollowPushPending,
	expected: Pick<FollowPushPending, 'revision' | 'generation'> | null,
	incoming?: FollowPushIngress,
): Promise<boolean> {
	const audienceId = crypto.randomUUID()
	const values = [
		row.windowStartedAt,
		row.beforeCommit,
		row.afterCommit,
		row.ref,
		JSON.stringify(row.commits),
		row.totalCommitsCount,
		row.updatedAt,
		row.successor ? JSON.stringify(row.successor) : null,
		row.deliveryStarted || row.successor ? 1 : 0,
		audienceId,
	]
	const write =
		expected === null
			? db
					.prepare(
						`INSERT INTO follow_push_pending (
							target_kind, target_id, window_started_at, before_commit,
							after_commit, ref, commits_json, total_commits_count, updated_at,
							successor_json, delivery_started, audience_id, revision, generation
						) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
						ON CONFLICT (target_kind, target_id) DO NOTHING`,
					)
					.bind(row.targetKind, row.targetId, ...values, crypto.randomUUID())
			: db
					.prepare(
						`UPDATE follow_push_pending SET
							window_started_at = ?,
							before_commit = ?,
							after_commit = ?,
							ref = ?,
							commits_json = ?,
							total_commits_count = ?,
							updated_at = ?,
							successor_json = ?,
							delivery_started = ?,
							audience_id = ?,
							revision = revision + 1
						WHERE target_kind = ? AND target_id = ?
							AND revision = ? AND generation = ?`,
					)
					.bind(
						...values,
						row.targetKind,
						row.targetId,
						expected.revision,
						expected.generation,
					)
	// The tag ties the audience delta to this successful CAS. A loser cannot
	// count its commits twice when it retries against the winning revision.
	const window = row.successor ?? row
	const capture = db
		.prepare(
			`INSERT OR REPLACE INTO follow_push_recipients (
				target_kind, target_id, window_started_at, follow_id, follow_revision,
				before_commit, after_commit, ref, updated_at, total_commits_count, retained_count
			)
			SELECT f.target_kind, f.target_id, ?, f.id, f.updated_at,
				CASE WHEN r.follow_id IS NULL THEN ? ELSE r.before_commit END,
				CASE WHEN r.updated_at > ? THEN r.after_commit ELSE ? END,
				CASE WHEN r.updated_at > ? THEN r.ref ELSE ? END,
				MAX(COALESCE(r.updated_at, ''), ?),
				COALESCE(r.total_commits_count, 0) + ?,
				MIN(?, COALESCE(r.retained_count, 0) + ?)
			FROM follows f
			LEFT JOIN follow_push_recipients r ON r.target_kind = f.target_kind
				AND r.target_id = f.target_id AND r.window_started_at = ?
				AND r.follow_id = f.id AND r.follow_revision = f.updated_at AND ? = 1
			WHERE f.target_kind = ? AND f.target_id = ? AND f.status = 'active'
				AND f.pushed_enabled = 1 AND EXISTS (
					SELECT 1 FROM follow_push_pending
					WHERE target_kind = ? AND target_id = ? AND audience_id = ?
				)`,
		)
		.bind(
			window.windowStartedAt,
			incoming?.before ?? window.beforeCommit,
			incoming?.at ?? window.updatedAt,
			incoming?.after ?? window.afterCommit,
			incoming?.at ?? window.updatedAt,
			incoming?.ref ?? window.ref,
			incoming?.at ?? window.updatedAt,
			incoming?.totalCommitsCount ?? window.totalCommitsCount,
			followPushMaxCommits,
			(incoming ?? window).commits.length,
			window.windowStartedAt,
			incoming ? 1 : 0,
			row.targetKind,
			row.targetId,
			row.targetKind,
			row.targetId,
			audienceId,
		)
	const adopt =
		expected && !row.audienceCaptured ? [adoptFollowPushAudience(db, row)] : []
	const results = await db.batch([...adopt, write, capture])
	return (results[adopt.length]?.meta.changes ?? 0) > 0
}

/** Old workers didn't record an audience. Only adopt the same legacy
 * revision as the subsequent CAS, so a losing writer leaves no stale rows.
 * Remove when: all writers tag windows and no untagged windows remain. */
function adoptFollowPushAudience(db: D1Database, row: FollowPushPending) {
	return db
		.prepare(
			`INSERT OR IGNORE INTO follow_push_recipients (
				target_kind, target_id, window_started_at, follow_id, follow_revision,
				before_commit, after_commit, ref, updated_at, total_commits_count, retained_count
			)
			SELECT p.target_kind, p.target_id, p.window_started_at, f.id, f.updated_at,
				p.before_commit, p.after_commit, p.ref, p.updated_at, p.total_commits_count,
				CASE WHEN json_valid(p.commits_json) THEN json_array_length(p.commits_json) ELSE 0 END
			FROM follow_push_pending p JOIN follows f
				ON f.target_kind = p.target_kind AND f.target_id = p.target_id
			WHERE p.target_kind = ? AND p.target_id = ? AND p.audience_id IS NULL
				AND p.generation = ? AND p.revision = ?
				AND f.status = 'active' AND f.pushed_enabled = 1
				AND f.updated_at <= p.window_started_at`,
		)
		.bind(row.targetKind, row.targetId, row.generation, row.revision)
}

export async function listDueFollowPushPending(
	db: D1Database,
	cutoffIso: string,
	after: PendingCursor,
	limit: number,
): Promise<Array<FollowPushPending>> {
	const result = await db
		.prepare(
			`SELECT target_kind, target_id, window_started_at, before_commit,
				after_commit, ref, commits_json, total_commits_count, updated_at,
				revision, generation, successor_json, delivery_started, audience_id
			FROM follow_push_pending
			WHERE window_started_at <= ? AND (window_started_at,target_kind,target_id) > (?,?,?)
       ORDER BY window_started_at,target_kind,target_id LIMIT ?`,
		)
		.bind(
			cutoffIso,
			after.windowStartedAt,
			after.targetKind,
			after.targetId,
			limit,
		)
		.all<Record<string, unknown>>()
	return (result.results ?? []).map(mapPending)
}

/** The audience is fixed at ingress. Rejoin only the still-active revision.
 * Each recipient owns a suffix of the shared, capped history. */
export async function listFollowPushRecipients(
	db: D1Database,
	window: FollowPushPending,
	after: string,
	limit: number,
) {
	const result = await db
		.prepare(
			`SELECT f.*, r.before_commit, r.after_commit, r.ref, r.updated_at AS tip_at,
			r.total_commits_count, r.retained_count, r.outcome
		FROM follow_push_recipients r JOIN follows f ON f.id = r.follow_id
		WHERE r.target_kind = ? AND r.target_id = ? AND r.window_started_at = ?
			AND r.follow_id > ? AND r.outcome IS NOT 'done' AND r.outcome IS NOT 'failed'
			AND f.status = 'active' AND f.pushed_enabled = 1 AND f.updated_at = r.follow_revision
		ORDER BY r.follow_id LIMIT ?`,
		)
		.bind(
			window.targetKind,
			window.targetId,
			window.windowStartedAt,
			after,
			limit,
		)
		.all<Record<string, unknown>>()
	return result.results.map((row) => {
		const retained = Number(row['retained_count'])
		const outcome = row['outcome']
		const pushed: FollowPushPending = {
			...window,
			beforeCommit: nullableString(row['before_commit']),
			afterCommit: nullableString(row['after_commit']),
			ref: String(row['ref']),
			updatedAt: String(row['tip_at']),
			totalCommitsCount: Number(row['total_commits_count']),
			commits: retained ? window.commits.slice(-retained) : [],
			outcome:
				outcome === 'recent' || outcome === 'zero_credits'
					? outcome
					: undefined,
		}
		return { follow: mapFollow(row), pushed }
	})
}

/** Pin the event name and renew the lease as each recipient starts. Live
 * target lookups still happen, including when the original name is pinned. */
export async function pinFollowPushName(
	db: D1Database,
	window: FollowPushPending,
	name: string,
) {
	if (!window.deliveryOwner) return name
	const saved = await db
		.prepare(
			`UPDATE follow_push_pending SET delivery_name = COALESCE(delivery_name, ?), delivery_until = ?
		WHERE target_kind = ? AND target_id = ? AND delivery_owner = ?
		RETURNING delivery_name`,
		)
		.bind(
			name,
			Date.now() + followPushWindowMs,
			window.targetKind,
			window.targetId,
			window.deliveryOwner,
		)
		.first<{ delivery_name: string }>()
	if (!saved) throw new Error('Follow push delivery ownership changed')
	return saved.delivery_name
}

// A permanently broken subscriber must not keep every later push in the
// successor window. Count only failures the current owner actually observed.
const maxFollowHandlerAttempts = 5

export async function recordFollowPushFailure(
	db: D1Database,
	window: FollowPushPending,
	follow: FollowRecord,
) {
	if (!window.deliveryOwner) return false
	const row = await db
		.prepare(
			`UPDATE follow_push_recipients SET delivery_failures = delivery_failures + 1,
			outcome = CASE WHEN delivery_failures + 1 >= ? THEN 'failed' END
		WHERE target_kind = ? AND target_id = ? AND window_started_at = ?
			AND follow_id = ? AND outcome IS NULL AND EXISTS (
				SELECT 1 FROM follow_push_pending
				WHERE target_kind = ? AND target_id = ? AND delivery_owner = ?
			)
		RETURNING delivery_failures`,
		)
		.bind(
			maxFollowHandlerAttempts,
			window.targetKind,
			window.targetId,
			window.windowStartedAt,
			follow.id,
			window.targetKind,
			window.targetId,
			window.deliveryOwner,
		)
		.first<{ delivery_failures: number }>()
	if (!row || row.delivery_failures < maxFollowHandlerAttempts) return false
	console.error('follow-push-handler-exhausted', {
		followId: follow.id,
		attempts: row.delivery_failures,
		windowStartedAt: window.windowStartedAt,
	})
	return true
}

export async function saveFollowPushOutcome(
	db: D1Database,
	window: FollowPushPending,
	follow: FollowRecord,
	outcome: 'recent' | 'zero_credits' | 'done',
) {
	if (!window.deliveryOwner) return
	await db
		.prepare(
			`UPDATE follow_push_recipients SET outcome = ?
		WHERE target_kind = ? AND target_id = ? AND window_started_at = ?
			AND follow_id = ? AND EXISTS (
				SELECT 1 FROM follow_push_pending
				WHERE target_kind = ? AND target_id = ? AND delivery_owner = ?
			)`,
		)
		.bind(
			outcome,
			window.targetKind,
			window.targetId,
			window.windowStartedAt,
			follow.id,
			window.targetKind,
			window.targetId,
			window.deliveryOwner,
		)
		.run()
}

/** Claim the frozen predecessor only. Later arrivals may still extend the
 * successor. An interrupted worker leaves a lease that expires in one window. */
export async function settleFollowPushWindow(
	db: D1Database,
	row: FollowPushPending,
	flush: (frozen: FollowPushPending) => Promise<boolean>,
): Promise<boolean> {
	const owner = crypto.randomUUID()
	const now = Date.now()
	const claim = db
		.prepare(
			`UPDATE follow_push_pending
			SET delivery_started = 1, revision = revision + (1 - delivery_started),
				delivery_owner = ?, delivery_until = ?, audience_id = COALESCE(audience_id, ?)
			WHERE target_kind = ? AND target_id = ? AND generation = ? AND window_started_at = ?
				AND (revision = ? OR (? = 1 AND delivery_started = 1))
				AND (delivery_owner IS NULL OR delivery_until <= ?)`,
		)
		.bind(
			owner,
			now + followPushWindowMs,
			owner,
			row.targetKind,
			row.targetId,
			row.generation,
			row.windowStartedAt,
			row.revision,
			row.deliveryStarted ? 1 : 0,
			now,
		)
	const result = row.audienceCaptured
		? await claim.run()
		: (await db.batch([adoptFollowPushAudience(db, row), claim]))[1]
	if (!result?.meta.changes) return false
	const frozen = {
		...row,
		deliveryOwner: owner,
		deliveryStarted: true,
		revision: row.revision + (row.deliveryStarted ? 0 : 1),
	}
	let completed = false
	try {
		if (await flush(frozen))
			completed = await completeFollowPushPendingIfUnchanged(db, frozen)
		return completed
	} finally {
		if (!completed) {
			await db
				.prepare(
					`UPDATE follow_push_pending SET delivery_owner = NULL, delivery_until = NULL
				WHERE target_kind = ? AND target_id = ? AND delivery_owner = ?`,
				)
				.bind(row.targetKind, row.targetId, owner)
				.run()
		}
	}
}

/** Read the successor inside the write. New arrivals during delivery can't
 * invalidate a successful flush or be replaced by a stale JS snapshot. */
export async function completeFollowPushPendingIfUnchanged(
	db: D1Database,
	row: FollowPushPending,
): Promise<boolean> {
	const key = [row.targetKind, row.targetId, row.windowStartedAt]
	const match = `target_kind = ? AND target_id = ? AND window_started_at = ?
		AND generation = ? AND delivery_owner IS ?
		AND (delivery_started = 0 OR delivery_owner IS NOT NULL)
		AND (revision = ? OR (delivery_owner IS NOT NULL AND successor_json IS NOT NULL))`
	const values = [
		...key,
		row.generation,
		row.deliveryOwner ?? null,
		row.revision,
	]
	const [, removed, promoted] = await db.batch([
		db
			.prepare(
				`DELETE FROM follow_push_recipients
			WHERE target_kind = ? AND target_id = ? AND window_started_at = ?
				AND EXISTS (SELECT 1 FROM follow_push_pending WHERE ${match})`,
			)
			.bind(...key, ...values),
		db
			.prepare(
				`DELETE FROM follow_push_pending WHERE ${match} AND successor_json IS NULL`,
			)
			.bind(...values),
		db
			.prepare(
				`UPDATE follow_push_pending SET
				window_started_at = json_extract(successor_json, '$.windowStartedAt'),
				before_commit = json_extract(successor_json, '$.beforeCommit'),
				after_commit = json_extract(successor_json, '$.afterCommit'),
				ref = json_extract(successor_json, '$.ref'),
				commits_json = json_extract(successor_json, '$.commits'),
				total_commits_count = json_extract(successor_json, '$.totalCommitsCount'),
				updated_at = json_extract(successor_json, '$.updatedAt'),
				successor_json = NULL, delivery_started = 0, delivery_owner = NULL,
				delivery_until = NULL, delivery_name = NULL, revision = revision + 1
			WHERE ${match} AND successor_json IS NOT NULL`,
			)
			.bind(...values),
	])
	return Boolean(removed?.meta.changes || promoted?.meta.changes)
}

export async function ensureFollowTables(db: D1Database) {
	const statements = [
		`CREATE TABLE IF NOT EXISTS follows (
			id TEXT PRIMARY KEY NOT NULL,
			follower_org_id TEXT NOT NULL,
			creator_user_id TEXT NOT NULL,
			creator_profile_id TEXT,
			target_kind TEXT NOT NULL CHECK (target_kind IN ('package', 'repo')),
			target_owner_id TEXT NOT NULL,
			target_id TEXT NOT NULL,
			target_name TEXT NOT NULL,
			status TEXT NOT NULL CHECK (status IN ('active', 'paused')) DEFAULT 'active',
			paused_at TEXT,
			paused_reason TEXT,
			published_enabled INTEGER NOT NULL DEFAULT 1,
			pushed_enabled INTEGER NOT NULL DEFAULT 1,
			published_since TEXT,
			last_delivery_skip_reason TEXT,
			last_delivery_skip_at TEXT,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL,
			UNIQUE (follower_org_id, target_kind, target_id)
		)`,
		`CREATE INDEX IF NOT EXISTS follows_target_idx
			ON follows (target_kind, target_id, status)`,
		`CREATE INDEX IF NOT EXISTS follows_paused_idx
			ON follows (status, paused_at)`,
		`CREATE INDEX IF NOT EXISTS follows_follower_idx
			ON follows (follower_org_id, created_at)`,
		`CREATE TABLE IF NOT EXISTS follow_push_pending (
			target_kind TEXT NOT NULL CHECK (target_kind IN ('package', 'repo')),
			target_id TEXT NOT NULL,
			window_started_at TEXT NOT NULL,
			before_commit TEXT,
			after_commit TEXT,
			ref TEXT NOT NULL,
			commits_json TEXT NOT NULL,
			total_commits_count INTEGER NOT NULL,
			updated_at TEXT NOT NULL,
			revision INTEGER NOT NULL DEFAULT 0,
			generation TEXT NOT NULL DEFAULT '',
			successor_json TEXT CHECK (successor_json IS NULL OR json_valid(successor_json)),
			delivery_started INTEGER NOT NULL DEFAULT 0 CHECK (delivery_started IN (0, 1)),
			audience_id TEXT,
			delivery_owner TEXT,
			delivery_until INTEGER,
			delivery_name TEXT,
			PRIMARY KEY (target_kind, target_id)
		)`,
		`CREATE TABLE IF NOT EXISTS follow_push_recipients (
			target_kind TEXT NOT NULL,
			target_id TEXT NOT NULL,
			window_started_at TEXT NOT NULL,
			follow_id TEXT NOT NULL REFERENCES follows(id) ON DELETE CASCADE,
			follow_revision TEXT NOT NULL,
			before_commit TEXT,
			after_commit TEXT,
			ref TEXT NOT NULL,
			updated_at TEXT NOT NULL,
			total_commits_count INTEGER NOT NULL,
			retained_count INTEGER NOT NULL,
			delivery_failures INTEGER NOT NULL DEFAULT 0,
			outcome TEXT CHECK (outcome IN ('recent', 'zero_credits', 'done', 'failed')),
			FOREIGN KEY (target_kind, target_id) REFERENCES follow_push_pending(target_kind, target_id) ON DELETE CASCADE,
			PRIMARY KEY (target_kind, target_id, window_started_at, follow_id)
		)`,
		`CREATE INDEX IF NOT EXISTS follow_push_recipients_follow_idx ON follow_push_recipients(follow_id)`,
		`CREATE TRIGGER IF NOT EXISTS follow_preserve_published_revision
AFTER UPDATE OF updated_at ON follows
WHEN OLD.published_since IS NOT NULL OR OLD.pushed_enabled <> NEW.pushed_enabled
BEGIN
	UPDATE follows SET published_since = CASE
		WHEN OLD.status = 'active' AND NEW.status = 'active'
			AND OLD.published_enabled = 1 AND NEW.published_enabled = 1
			AND OLD.pushed_enabled <> NEW.pushed_enabled
			AND OLD.creator_user_id = NEW.creator_user_id AND OLD.creator_profile_id IS NEW.creator_profile_id
		THEN COALESCE(OLD.published_since, OLD.updated_at)
	END WHERE id = NEW.id;
END`,
		`CREATE TRIGGER IF NOT EXISTS follow_push_preserve_enabled_audience
AFTER UPDATE OF published_enabled ON follows
WHEN OLD.status = 'active' AND NEW.status = 'active'
	AND OLD.pushed_enabled = 1 AND NEW.pushed_enabled = 1
	AND OLD.creator_user_id = NEW.creator_user_id AND OLD.creator_profile_id IS NEW.creator_profile_id
BEGIN
	UPDATE follow_push_recipients SET follow_revision = NEW.updated_at
	WHERE follow_id = OLD.id AND follow_revision = OLD.updated_at;
END`,
		`CREATE TABLE IF NOT EXISTS follow_recent_updates (
			id TEXT PRIMARY KEY NOT NULL,
			follower_org_id TEXT NOT NULL,
			follow_id TEXT NOT NULL,
			event TEXT NOT NULL CHECK (event IN ('published', 'pushed')),
			dedupe_key TEXT NOT NULL,
			detail_json TEXT NOT NULL,
			occurred_at TEXT NOT NULL,
			created_at TEXT NOT NULL,
			UNIQUE (follow_id, dedupe_key)
		)`,
		`CREATE INDEX IF NOT EXISTS follow_recent_updates_org_idx
			ON follow_recent_updates (follower_org_id, occurred_at)`,
		`CREATE INDEX IF NOT EXISTS follow_recent_updates_follow_idx
			ON follow_recent_updates (follow_id, occurred_at)`,
		`CREATE INDEX IF NOT EXISTS follow_recent_updates_created_idx
			ON follow_recent_updates (created_at)`,
		`CREATE INDEX IF NOT EXISTS follow_push_pending_due_idx
  ON follow_push_pending (window_started_at, target_kind, target_id)`,
		`CREATE TRIGGER IF NOT EXISTS follows_delete_recent_updates AFTER DELETE ON follows
BEGIN
  DELETE FROM follow_recent_updates
  WHERE follow_id = OLD.id AND follower_org_id = OLD.follower_org_id;
END`,
		`CREATE TABLE IF NOT EXISTS follow_maintenance_progress (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  sweep_after INTEGER NOT NULL DEFAULT 0,
  sweep_through INTEGER NOT NULL DEFAULT 0,
  next_sweep_at TEXT NOT NULL DEFAULT '',
  pending_since TEXT NOT NULL DEFAULT '',
  pending_kind TEXT NOT NULL DEFAULT '',
  pending_id TEXT NOT NULL DEFAULT ''
)`,
		`INSERT OR IGNORE INTO follow_maintenance_progress (singleton) VALUES (1)`,
	]
	for (const statement of statements) {
		await db.prepare(statement).run()
	}
}
