import {
	IllegalStateTransitionError,
	sqlSourceOf,
} from '@kody-internal/shared/state-machine.ts'
import {
	platformFeedbackActiveQueueLimit,
	platformFeedbackSubmissionRateLimit,
	platformFeedbackSubmissionRateLimitMax,
	platformFeedbackTrustWindowSize,
} from './limits.ts'
import { platformFeedbackState } from './platform-feedback-state.ts'
import {
	parsePlatformFeedbackReopenHistory,
	parsePlatformFeedbackResolutionHistory,
	parsePlatformFeedbackResolutionPrUrls,
} from './resolution.ts'
import type {
	PlatformFeedbackCategory,
	PlatformFeedbackListItem,
	PlatformFeedbackRecordWithRevision,
	PlatformFeedbackRow,
	PlatformFeedbackStatus,
	PlatformFeedbackSubmitterListItem,
	PlatformFeedbackSubmitterRecord,
} from './types.ts'

const platformFeedbackFullColumns = `id, submitter_user_id, submitter_username,
	submitter_email, category, summary, details, status, reviewed_by_user_id,
	reviewed_at, admin_note, resolution_note, resolution_pr_urls,
	resolution_history, reopen_history, revision, created_at, updated_at`

const platformFeedbackListColumns = `id, submitter_user_id, category, summary,
	status, reviewed_by_user_id, reviewed_at, resolution_note, resolution_pr_urls,
	created_at, updated_at`

const platformFeedbackSubmitterListColumns = `id, category, summary, status,
	resolution_note, resolution_pr_urls, created_at, updated_at`

const platformFeedbackSubmitterGetColumns = `id, category, summary, details,
	status, resolution_note, resolution_pr_urls, created_at, updated_at`

function mapPlatformFeedbackRow(
	row: Record<string, unknown>,
): PlatformFeedbackRecordWithRevision {
	return {
		...mapPlatformFeedbackListRow(row),
		submitterUsername: String(row['submitter_username']),
		submitterEmail: String(row['submitter_email']),
		details: String(row['details']),
		adminNote: row['admin_note'] == null ? null : String(row['admin_note']),
		resolutionHistory: parsePlatformFeedbackResolutionHistory(
			row['resolution_history'],
		),
		reopenHistory: parsePlatformFeedbackReopenHistory(row['reopen_history']),
		revision: Number(row['revision']),
	}
}

function mapPlatformFeedbackListRow(
	row: Record<string, unknown>,
): PlatformFeedbackListItem {
	return {
		id: String(row['id']),
		submitterUserId: String(row['submitter_user_id']),
		category: String(row['category']) as PlatformFeedbackCategory,
		summary: String(row['summary']),
		status: String(row['status']) as PlatformFeedbackStatus,
		reviewedByUserId:
			row['reviewed_by_user_id'] == null
				? null
				: String(row['reviewed_by_user_id']),
		reviewedAt: row['reviewed_at'] == null ? null : String(row['reviewed_at']),
		resolutionNote:
			row['resolution_note'] == null ? null : String(row['resolution_note']),
		resolutionPrUrls: parsePlatformFeedbackResolutionPrUrls(
			row['resolution_pr_urls'],
		),
		createdAt: String(row['created_at']),
		updatedAt: String(row['updated_at']),
	}
}

function mapPlatformFeedbackSubmitterListRow(
	row: Record<string, unknown>,
): PlatformFeedbackSubmitterListItem {
	return {
		id: String(row['id']),
		category: String(row['category']) as PlatformFeedbackCategory,
		summary: String(row['summary']),
		status: String(row['status']) as PlatformFeedbackStatus,
		resolutionNote:
			row['resolution_note'] == null ? null : String(row['resolution_note']),
		resolutionPrUrls: parsePlatformFeedbackResolutionPrUrls(
			row['resolution_pr_urls'],
		),
		createdAt: String(row['created_at']),
		updatedAt: String(row['updated_at']),
	}
}

function mapPlatformFeedbackSubmitterRecord(
	row: Record<string, unknown>,
): PlatformFeedbackSubmitterRecord {
	return {
		...mapPlatformFeedbackSubmitterListRow(row),
		details: String(row['details']),
	}
}

const activeSubmissionCountSql = `
	SELECT COUNT(*)
	FROM platform_feedback
	WHERE submitter_user_id = ?
		AND status IN ('open', 'triaged', 'in_progress')
`

const effectiveSubmissionLimitSql = `
	SELECT MIN(${platformFeedbackSubmissionRateLimitMax},
		${platformFeedbackSubmissionRateLimit} + COUNT(*))
	FROM (
		SELECT status
		FROM platform_feedback
		WHERE submitter_user_id = ?
		ORDER BY created_at DESC, id DESC
		LIMIT ${platformFeedbackTrustWindowSize}
	)
	WHERE status IN ('in_progress', 'resolved')
`

export async function insertPlatformFeedback(
	db: D1Database,
	row: PlatformFeedbackRow,
	rollingWindowStart: string,
): Promise<boolean> {
	const result = await db
		.prepare(
			`INSERT INTO platform_feedback (
				id, submitter_user_id, submitter_username, submitter_email,
				category, summary, details, status, reviewed_by_user_id,
				reviewed_at, admin_note, resolution_note, resolution_pr_urls,
				created_at, updated_at
			)
			SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
			WHERE (${activeSubmissionCountSql}) < ${platformFeedbackActiveQueueLimit}
			AND (
				SELECT COUNT(*)
				FROM platform_feedback
				WHERE submitter_user_id = ?
					AND created_at > ?
			) < (${effectiveSubmissionLimitSql})`,
		)
		.bind(
			row.id,
			row.submitter_user_id,
			row.submitter_username,
			row.submitter_email,
			row.category,
			row.summary,
			row.details,
			row.status,
			row.reviewed_by_user_id,
			row.reviewed_at,
			row.admin_note,
			row.resolution_note,
			row.resolution_pr_urls,
			row.created_at,
			row.updated_at,
			row.submitter_user_id,
			row.submitter_user_id,
			rollingWindowStart,
			row.submitter_user_id,
		)
		.run()
	return (result.meta.changes ?? 0) > 0
}

export async function getPlatformFeedbackSubmissionLimitCounts(
	db: D1Database,
	input: {
		submitterUserId: string
		rollingWindowStart: string
	},
) {
	const counts = await db
		.prepare(
			`WITH quota AS (
				SELECT (${effectiveSubmissionLimitSql}) AS effective_limit
			), rolling AS (
				SELECT created_at, id
				FROM platform_feedback
				WHERE submitter_user_id = ?
					AND created_at > ?
			)
			SELECT
				effective_limit,
				(SELECT COUNT(*) FROM rolling) AS rolling_count,
				(
					SELECT created_at FROM rolling
					ORDER BY created_at DESC, id DESC
					LIMIT 1 OFFSET (SELECT effective_limit - 1 FROM quota)
				) AS next_slot_created_at,
				(${activeSubmissionCountSql}) AS active_count
			FROM quota`,
		)
		.bind(
			input.submitterUserId,
			input.submitterUserId,
			input.rollingWindowStart,
			input.submitterUserId,
		)
		.first<{
			rolling_count: number
			effective_limit: number
			next_slot_created_at: string | null
			active_count: number
		}>()
	return {
		rollingCount: Number(counts?.rolling_count ?? 0),
		effectiveLimit: Number(
			counts?.effective_limit ?? platformFeedbackSubmissionRateLimit,
		),
		nextSlotCreatedAt: counts?.next_slot_created_at ?? null,
		activeCount: Number(counts?.active_count ?? 0),
	}
}

export async function getPlatformFeedbackByIdForAdmin(
	db: D1Database,
	feedbackId: string,
): Promise<PlatformFeedbackRecordWithRevision | null> {
	const row = await db
		.prepare(
			`SELECT ${platformFeedbackFullColumns}
			FROM platform_feedback
			WHERE id = ?`,
		)
		.bind(feedbackId)
		.first<Record<string, unknown>>()
	return row ? mapPlatformFeedbackRow(row) : null
}

/**
 * Owner-scoped read. Not-owned ids return null (same as missing) so callers
 * cannot probe another user's feedback by id.
 */
export async function getPlatformFeedbackByIdForSubmitter(
	db: D1Database,
	input: {
		feedbackId: string
		submitterUserId: string
	},
): Promise<PlatformFeedbackSubmitterRecord | null> {
	const row = await db
		.prepare(
			`SELECT ${platformFeedbackSubmitterGetColumns}
			FROM platform_feedback
			WHERE id = ? AND submitter_user_id = ?`,
		)
		.bind(input.feedbackId, input.submitterUserId)
		.first<Record<string, unknown>>()
	return row ? mapPlatformFeedbackSubmitterRecord(row) : null
}

export async function listPlatformFeedbackRowsForAdmin(
	db: D1Database,
	input: {
		page: number
		pageSize: number
		status?: PlatformFeedbackStatus
		category?: PlatformFeedbackCategory
	},
): Promise<{ total: number; items: Array<PlatformFeedbackListItem> }> {
	const filters: Array<string> = []
	const bindings: Array<unknown> = []
	if (input.status !== undefined) {
		filters.push('status = ?')
		bindings.push(input.status)
	}
	if (input.category !== undefined) {
		filters.push('category = ?')
		bindings.push(input.category)
	}
	const where = filters.length > 0 ? `WHERE ${filters.join(' AND ')}` : ''
	const countRow = await db
		.prepare(`SELECT COUNT(*) AS total FROM platform_feedback ${where}`)
		.bind(...bindings)
		.first<{ total: number }>()
	const items = await listPlatformFeedbackPageRowsForAdmin(db, input)
	return {
		total: Number(countRow?.total ?? 0),
		items,
	}
}

export async function listPlatformFeedbackPageRowsForAdmin(
	db: D1Database,
	input: {
		page: number
		pageSize: number
		status?: PlatformFeedbackStatus
		category?: PlatformFeedbackCategory
	},
): Promise<Array<PlatformFeedbackListItem>> {
	const filters: Array<string> = []
	const bindings: Array<unknown> = []
	if (input.status !== undefined) {
		filters.push('status = ?')
		bindings.push(input.status)
	}
	if (input.category !== undefined) {
		filters.push('category = ?')
		bindings.push(input.category)
	}
	const where = filters.length > 0 ? `WHERE ${filters.join(' AND ')}` : ''
	const rows = await db
		.prepare(
			`SELECT ${platformFeedbackListColumns}
			FROM platform_feedback
			${where}
			ORDER BY created_at DESC, id DESC
			LIMIT ? OFFSET ?`,
		)
		.bind(...bindings, input.pageSize, (input.page - 1) * input.pageSize)
		.all<Record<string, unknown>>()
	return (rows.results ?? []).map(mapPlatformFeedbackListRow)
}

export async function listPlatformFeedbackRowsForSubmitter(
	db: D1Database,
	input: {
		submitterUserId: string
		page: number
		pageSize: number
		status?: PlatformFeedbackStatus
	},
): Promise<{ total: number; items: Array<PlatformFeedbackSubmitterListItem> }> {
	const filters: Array<string> = ['submitter_user_id = ?']
	const bindings: Array<unknown> = [input.submitterUserId]
	if (input.status !== undefined) {
		filters.push('status = ?')
		bindings.push(input.status)
	}
	const where = `WHERE ${filters.join(' AND ')}`
	const countRow = await db
		.prepare(`SELECT COUNT(*) AS total FROM platform_feedback ${where}`)
		.bind(...bindings)
		.first<{ total: number }>()
	const items = await listPlatformFeedbackPageRowsForSubmitter(db, input)
	return {
		total: Number(countRow?.total ?? 0),
		items,
	}
}

export async function listPlatformFeedbackPageRowsForSubmitter(
	db: D1Database,
	input: {
		submitterUserId: string
		page: number
		pageSize: number
		status?: PlatformFeedbackStatus
	},
): Promise<Array<PlatformFeedbackSubmitterListItem>> {
	const filters: Array<string> = ['submitter_user_id = ?']
	const bindings: Array<unknown> = [input.submitterUserId]
	if (input.status !== undefined) {
		filters.push('status = ?')
		bindings.push(input.status)
	}
	const where = `WHERE ${filters.join(' AND ')}`
	const rows = await db
		.prepare(
			`SELECT ${platformFeedbackSubmitterListColumns}
			FROM platform_feedback
			${where}
			ORDER BY created_at DESC, id DESC
			LIMIT ? OFFSET ?`,
		)
		.bind(...bindings, input.pageSize, (input.page - 1) * input.pageSize)
		.all<Record<string, unknown>>()
	return (rows.results ?? []).map(mapPlatformFeedbackSubmitterListRow)
}

export async function getPlatformFeedbackAcknowledgementMessageId(
	db: D1Database,
	feedbackId: string,
): Promise<string | null> {
	const id = feedbackId.trim()
	if (!id) return null
	const row = await db
		.prepare(
			`SELECT acknowledgement_message_id
			 FROM platform_feedback
			 WHERE id = ?`,
		)
		.bind(id)
		.first<{ acknowledgement_message_id: string | null }>()
	const value = row?.acknowledgement_message_id
	return typeof value === 'string' && value.trim().length > 0
		? value.trim()
		: null
}

/**
 * Persist the Cloudflare Message-ID from a successful acknowledgement send.
 * Idempotent: does not overwrite a non-empty value (first successful ack wins).
 */
export async function setPlatformFeedbackAcknowledgementMessageId(
	db: D1Database,
	input: {
		feedbackId: string
		messageId: string
	},
): Promise<boolean> {
	const feedbackId = input.feedbackId.trim()
	const messageId = input.messageId.trim()
	if (!feedbackId || !messageId) return false
	const result = await db
		.prepare(
			`UPDATE platform_feedback
			 SET acknowledgement_message_id = ?
			 WHERE id = ?
			   AND (
					acknowledgement_message_id IS NULL
					OR TRIM(acknowledgement_message_id) = ''
			   )`,
		)
		.bind(messageId, feedbackId)
		.run()
	return (result.meta.changes ?? 0) > 0
}

/** Return this revision's outcome and reopen history for the email claim.
 * A later SELECT could already see a different closure. */
export async function updatePlatformFeedbackStatusForAdmin(
	db: D1Database,
	input: {
		feedbackId: string
		expectedStatus: PlatformFeedbackStatus
		expectedRevision: number
		status: PlatformFeedbackStatus
		reviewedByUserId: string
		reviewedAt: string
		adminNote: string | null | undefined
		resolutionNote: string | null | undefined
		resolutionPrUrlsJson: string | null | undefined
		resolutionHistoryJson?: string | null
		reopenHistoryJson?: string | null
	},
): Promise<PlatformFeedbackRecordWithRevision | null> {
	const statusGuard = sqlSourceOf(platformFeedbackState, input.expectedStatus, {
		type: (() => {
			switch (input.status as string) {
				case 'open':
					return 'REVIEW_OPEN' as const
				case 'triaged':
					return 'TRIAGE' as const
				case 'in_progress':
					return 'START' as const
				case 'resolved':
					return 'RESOLVE' as const
				case 'dismissed':
					return 'DISMISS' as const
				default:
					throw new IllegalStateTransitionError(
						platformFeedbackState.id,
						input.expectedStatus,
						{ type: String(input.status) },
					)
			}
		})(),
	})
	const row = await db
		.prepare(
			`UPDATE platform_feedback
			SET status = ?, reviewed_by_user_id = ?, reviewed_at = ?,
				admin_note = CASE WHEN ? = 1 THEN ? ELSE admin_note END,
				resolution_note = CASE WHEN ? = 1 THEN ? ELSE resolution_note END,
				resolution_pr_urls = CASE WHEN ? = 1 THEN ? ELSE resolution_pr_urls END,
				resolution_history = CASE WHEN ? = 1 THEN ? ELSE resolution_history END,
				reopen_history = CASE WHEN ? = 1 THEN ? ELSE reopen_history END,
				updated_at = ?, revision = revision + 1
			WHERE id = ? AND status IN ${statusGuard} AND revision = ?
			RETURNING ${platformFeedbackFullColumns}`,
		)
		.bind(
			input.status,
			input.reviewedByUserId,
			input.reviewedAt,
			input.adminNote === undefined ? 0 : 1,
			input.adminNote ?? null,
			input.resolutionNote === undefined ? 0 : 1,
			input.resolutionNote ?? null,
			input.resolutionPrUrlsJson === undefined ? 0 : 1,
			input.resolutionPrUrlsJson ?? null,
			input.resolutionHistoryJson === undefined ? 0 : 1,
			input.resolutionHistoryJson ?? null,
			input.reopenHistoryJson === undefined ? 0 : 1,
			input.reopenHistoryJson ?? null,
			input.reviewedAt,
			input.feedbackId,
			input.expectedRevision,
		)
		.first<Record<string, unknown>>()
	return row ? mapPlatformFeedbackRow(row) : null
}
