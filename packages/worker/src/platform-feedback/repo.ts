import * as Effect from 'effect/Effect'
import { d1 } from '@kody-internal/shared/effect/outbound.ts'
import {
	IllegalStateTransitionError,
	sqlSourceOf,
} from '@kody-internal/shared/state-machine.ts'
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
	status, reviewed_by_user_id, reviewed_at, created_at, updated_at`

const platformFeedbackSubmitterListColumns = `id, category, summary, status,
	resolution_note, resolution_pr_urls, created_at, updated_at`

const platformFeedbackSubmitterGetColumns = `id, category, summary, details,
	status, resolution_note, resolution_pr_urls, created_at, updated_at`

function mapPlatformFeedbackRow(
	row: Record<string, unknown>,
): PlatformFeedbackRecordWithRevision {
	return {
		id: String(row['id']),
		submitterUserId: String(row['submitter_user_id']),
		submitterUsername: String(row['submitter_username']),
		submitterEmail: String(row['submitter_email']),
		category: String(row['category']) as PlatformFeedbackCategory,
		summary: String(row['summary']),
		details: String(row['details']),
		status: String(row['status']) as PlatformFeedbackStatus,
		reviewedByUserId:
			row['reviewed_by_user_id'] == null
				? null
				: String(row['reviewed_by_user_id']),
		reviewedAt: row['reviewed_at'] == null ? null : String(row['reviewed_at']),
		adminNote: row['admin_note'] == null ? null : String(row['admin_note']),
		resolutionNote:
			row['resolution_note'] == null ? null : String(row['resolution_note']),
		resolutionPrUrls: parsePlatformFeedbackResolutionPrUrls(
			row['resolution_pr_urls'],
		),
		resolutionHistory: parsePlatformFeedbackResolutionHistory(
			row['resolution_history'],
		),
		reopenHistory: parsePlatformFeedbackReopenHistory(row['reopen_history']),
		revision: Number(row['revision']),
		createdAt: String(row['created_at']),
		updatedAt: String(row['updated_at']),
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

export const insertPlatformFeedback = Effect.fn(
	'platform-feedback.repo.insertPlatformFeedback',
)(function* (
	db: D1Database,
	row: PlatformFeedbackRow,
	limits: {
		activeQueueLimit: number
		rollingWindowStart: string
		submissionRateLimit: number
	},
) {
	const result = yield* d1(
		'platform-feedback.repo.insertPlatformFeedback.run',
		() =>
			db
				.prepare(
					`INSERT INTO platform_feedback (
				id, submitter_user_id, submitter_username, submitter_email,
				category, summary, details, status, reviewed_by_user_id,
				reviewed_at, admin_note, resolution_note, resolution_pr_urls,
				created_at, updated_at
			)
			SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
			WHERE (
				SELECT COUNT(*)
				FROM platform_feedback
				WHERE submitter_user_id = ?
					AND status IN ('open', 'triaged')
			) < ?
			AND (
				SELECT COUNT(*)
				FROM platform_feedback
				WHERE submitter_user_id = ?
					AND created_at > ?
			) < ?`,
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
					limits.activeQueueLimit,
					row.submitter_user_id,
					limits.rollingWindowStart,
					limits.submissionRateLimit,
				)
				.run(),
	)
	return (result.meta.changes ?? 0) > 0
})

export const getPlatformFeedbackSubmissionLimitCounts = Effect.fn(
	'platform-feedback.repo.getPlatformFeedbackSubmissionLimitCounts',
)(function* (
	db: D1Database,
	input: {
		submitterUserId: string
		rollingWindowStart: string
	},
) {
	const counts = yield* d1(
		'platform-feedback.repo.getPlatformFeedbackSubmissionLimitCounts.first',
		() =>
			db
				.prepare(
					`SELECT
				rolling.rolling_count,
				rolling.oldest_created_at,
				(
					SELECT COUNT(*)
					FROM platform_feedback
					WHERE submitter_user_id = ?
						AND status IN ('open', 'triaged')
				) AS active_count
			FROM (
				SELECT
					COUNT(*) AS rolling_count,
					MIN(created_at) AS oldest_created_at
				FROM platform_feedback
				WHERE submitter_user_id = ?
					AND created_at > ?
			) AS rolling`,
				)
				.bind(
					input.submitterUserId,
					input.submitterUserId,
					input.rollingWindowStart,
				)
				.first<{
					rolling_count: number
					oldest_created_at: string | null
					active_count: number
				}>(),
	)
	return {
		rollingCount: Number(counts?.rolling_count ?? 0),
		oldestCreatedAt:
			typeof counts?.oldest_created_at === 'string'
				? counts.oldest_created_at
				: null,
		activeCount: Number(counts?.active_count ?? 0),
	}
})

export const getPlatformFeedbackByIdForAdmin = Effect.fn(
	'platform-feedback.repo.getPlatformFeedbackByIdForAdmin',
)(function* (db: D1Database, feedbackId: string) {
	const row = yield* d1(
		'platform-feedback.repo.getPlatformFeedbackByIdForAdmin.first',
		() =>
			db
				.prepare(
					`SELECT ${platformFeedbackFullColumns}
			FROM platform_feedback
			WHERE id = ?`,
				)
				.bind(feedbackId)
				.first<Record<string, unknown>>(),
	)
	return row ? mapPlatformFeedbackRow(row) : null
})

/**
 * Owner-scoped read. Not-owned ids return null (same as missing) so callers
 * cannot probe another user's feedback by id.
 */
export const getPlatformFeedbackByIdForSubmitter = Effect.fn(
	'platform-feedback.repo.getPlatformFeedbackByIdForSubmitter',
)(function* (
	db: D1Database,
	input: {
		feedbackId: string
		submitterUserId: string
	},
) {
	const row = yield* d1(
		'platform-feedback.repo.getPlatformFeedbackByIdForSubmitter.first',
		() =>
			db
				.prepare(
					`SELECT ${platformFeedbackSubmitterGetColumns}
			FROM platform_feedback
			WHERE id = ? AND submitter_user_id = ?`,
				)
				.bind(input.feedbackId, input.submitterUserId)
				.first<Record<string, unknown>>(),
	)
	return row ? mapPlatformFeedbackSubmitterRecord(row) : null
})

export const listPlatformFeedbackRowsForAdmin = Effect.fn(
	'platform-feedback.repo.listPlatformFeedbackRowsForAdmin',
)(function* (
	db: D1Database,
	input: {
		page: number
		pageSize: number
		status?: PlatformFeedbackStatus
		category?: PlatformFeedbackCategory
	},
) {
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
	const countRow = yield* d1(
		'platform-feedback.repo.listPlatformFeedbackRowsForAdmin.first',
		() =>
			db
				.prepare(`SELECT COUNT(*) AS total FROM platform_feedback ${where}`)
				.bind(...bindings)
				.first<{ total: number }>(),
	)
	const items = yield* listPlatformFeedbackPageRowsForAdmin(db, input)
	return {
		total: Number(countRow?.total ?? 0),
		items,
	} satisfies { total: number; items: Array<PlatformFeedbackListItem> }
})

export const listPlatformFeedbackPageRowsForAdmin = Effect.fn(
	'platform-feedback.repo.listPlatformFeedbackPageRowsForAdmin',
)(function* (
	db: D1Database,
	input: {
		page: number
		pageSize: number
		status?: PlatformFeedbackStatus
		category?: PlatformFeedbackCategory
	},
) {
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
	const rows = yield* d1(
		'platform-feedback.repo.listPlatformFeedbackPageRowsForAdmin.all',
		() =>
			db
				.prepare(
					`SELECT ${platformFeedbackListColumns}
			FROM platform_feedback
			${where}
			ORDER BY created_at DESC, id DESC
			LIMIT ? OFFSET ?`,
				)
				.bind(...bindings, input.pageSize, (input.page - 1) * input.pageSize)
				.all<Record<string, unknown>>(),
	)
	return (rows.results ?? []).map(mapPlatformFeedbackListRow)
})

export const listPlatformFeedbackRowsForSubmitter = Effect.fn(
	'platform-feedback.repo.listPlatformFeedbackRowsForSubmitter',
)(function* (
	db: D1Database,
	input: {
		submitterUserId: string
		page: number
		pageSize: number
		status?: PlatformFeedbackStatus
	},
) {
	const filters: Array<string> = ['submitter_user_id = ?']
	const bindings: Array<unknown> = [input.submitterUserId]
	if (input.status !== undefined) {
		filters.push('status = ?')
		bindings.push(input.status)
	}
	const where = `WHERE ${filters.join(' AND ')}`
	const countRow = yield* d1(
		'platform-feedback.repo.listPlatformFeedbackRowsForSubmitter.first',
		() =>
			db
				.prepare(`SELECT COUNT(*) AS total FROM platform_feedback ${where}`)
				.bind(...bindings)
				.first<{ total: number }>(),
	)
	const items = yield* listPlatformFeedbackPageRowsForSubmitter(db, input)
	return {
		total: Number(countRow?.total ?? 0),
		items,
	} satisfies { total: number; items: Array<PlatformFeedbackSubmitterListItem> }
})

export const listPlatformFeedbackPageRowsForSubmitter = Effect.fn(
	'platform-feedback.repo.listPlatformFeedbackPageRowsForSubmitter',
)(function* (
	db: D1Database,
	input: {
		submitterUserId: string
		page: number
		pageSize: number
		status?: PlatformFeedbackStatus
	},
) {
	const filters: Array<string> = ['submitter_user_id = ?']
	const bindings: Array<unknown> = [input.submitterUserId]
	if (input.status !== undefined) {
		filters.push('status = ?')
		bindings.push(input.status)
	}
	const where = `WHERE ${filters.join(' AND ')}`
	const rows = yield* d1(
		'platform-feedback.repo.listPlatformFeedbackPageRowsForSubmitter.all',
		() =>
			db
				.prepare(
					`SELECT ${platformFeedbackSubmitterListColumns}
			FROM platform_feedback
			${where}
			ORDER BY created_at DESC, id DESC
			LIMIT ? OFFSET ?`,
				)
				.bind(...bindings, input.pageSize, (input.page - 1) * input.pageSize)
				.all<Record<string, unknown>>(),
	)
	return (rows.results ?? []).map(mapPlatformFeedbackSubmitterListRow)
})

export const getPlatformFeedbackAcknowledgementMessageId = Effect.fn(
	'platform-feedback.repo.getPlatformFeedbackAcknowledgementMessageId',
)(function* (db: D1Database, feedbackId: string) {
	const id = feedbackId.trim()
	if (!id) return null
	const row = yield* d1(
		'platform-feedback.repo.getPlatformFeedbackAcknowledgementMessageId.first',
		() =>
			db
				.prepare(
					`SELECT acknowledgement_message_id
			 FROM platform_feedback
			 WHERE id = ?`,
				)
				.bind(id)
				.first<{ acknowledgement_message_id: string | null }>(),
	)
	const value = row?.acknowledgement_message_id
	return typeof value === 'string' && value.trim().length > 0
		? value.trim()
		: null
})

/**
 * Persist the Cloudflare Message-ID from a successful acknowledgement send.
 * Idempotent: does not overwrite a non-empty value (first successful ack wins).
 */
export const setPlatformFeedbackAcknowledgementMessageId = Effect.fn(
	'platform-feedback.repo.setPlatformFeedbackAcknowledgementMessageId',
)(function* (
	db: D1Database,
	input: {
		feedbackId: string
		messageId: string
	},
) {
	const feedbackId = input.feedbackId.trim()
	const messageId = input.messageId.trim()
	if (!feedbackId || !messageId) return false
	const result = yield* d1(
		'platform-feedback.repo.setPlatformFeedbackAcknowledgementMessageId.run',
		() =>
			db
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
				.run(),
	)
	return (result.meta.changes ?? 0) > 0
})

export const updatePlatformFeedbackStatusForAdmin = Effect.fn(
	'platform-feedback.repo.updatePlatformFeedbackStatusForAdmin',
)(function* (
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
) {
	const statusGuard = sqlSourceOf(platformFeedbackState, input.expectedStatus, {
		type: (() => {
			switch (input.status as string) {
				case 'open':
					return 'REVIEW_OPEN' as const
				case 'triaged':
					return 'TRIAGE' as const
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
	const result = yield* d1(
		'platform-feedback.repo.updatePlatformFeedbackStatusForAdmin.run',
		() =>
			db
				.prepare(
					`UPDATE platform_feedback
			SET status = ?, reviewed_by_user_id = ?, reviewed_at = ?,
				admin_note = CASE WHEN ? = 1 THEN ? ELSE admin_note END,
				resolution_note = CASE WHEN ? = 1 THEN ? ELSE resolution_note END,
				resolution_pr_urls = CASE WHEN ? = 1 THEN ? ELSE resolution_pr_urls END,
				resolution_history = CASE WHEN ? = 1 THEN ? ELSE resolution_history END,
				reopen_history = CASE WHEN ? = 1 THEN ? ELSE reopen_history END,
				updated_at = ?, revision = revision + 1
			WHERE id = ? AND status IN ${statusGuard} AND revision = ?`,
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
				.run(),
	)
	return (result.meta.changes ?? 0) > 0
})
