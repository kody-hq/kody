import {
	PlatformFeedbackActiveQueueLimitError,
	PlatformFeedbackConcurrentUpdateError,
	PlatformFeedbackFollowUpError,
	PlatformFeedbackInvalidTransitionError,
	PlatformFeedbackNotFoundError,
	PlatformFeedbackReopenError,
	PlatformFeedbackSubmissionConflictError,
	PlatformFeedbackSubmissionRateLimitError,
} from './errors.ts'
import {
	platformFeedbackActiveQueueLimit,
	platformFeedbackReopenHistoryMaxEntries,
	platformFeedbackSubmissionRateLimit,
	platformFeedbackSubmissionRateLimitWindowMs,
	platformFeedbackSubmissionRateLimitWindowSeconds,
} from './limits.ts'
import {
	getPlatformFeedbackByIdForAdmin,
	getPlatformFeedbackByIdForSubmitter,
	getPlatformFeedbackSubmissionLimitCounts,
	insertPlatformFeedback,
	listPlatformFeedbackPageRowsForAdmin,
	listPlatformFeedbackPageRowsForSubmitter,
	listPlatformFeedbackRowsForAdmin,
	listPlatformFeedbackRowsForSubmitter,
	updatePlatformFeedbackStatusForAdmin,
} from './repo.ts'
import {
	normalizePlatformFeedbackResolutionNote,
	normalizePlatformFeedbackResolutionPrUrls,
	parsePlatformFeedbackResolutionHistory,
	platformFeedbackFollowUpVersion,
	serializePlatformFeedbackReopenHistory,
	serializePlatformFeedbackResolutionHistory,
	serializePlatformFeedbackResolutionPrUrls,
} from './resolution.ts'
import {
	type PlatformFeedbackAction,
	type PlatformFeedbackAdminUpdate,
	type PlatformFeedbackCategory,
	type PlatformFeedbackOutcomeStatus,
	type PlatformFeedbackRecord,
	type PlatformFeedbackRecordWithRevision,
	type PlatformFeedbackRow,
	type PlatformFeedbackStatus,
	type PlatformFeedbackSubmitterListItem,
	type PlatformFeedbackSubmitterRecord,
	platformFeedbackOutcomeStatuses,
} from './types.ts'

export {
	platformFeedbackActiveQueueLimit,
	platformFeedbackSubmissionRateLimit,
} from './limits.ts'

const maxSummaryLength = 200
const maxDetailsLength = 8_000
const maxAdminNoteLength = 2_000
const defaultPageSize = 20
const maxPageSize = 100
const submissionInsertAttempts = 2

function isOutcomeAction(
	action: PlatformFeedbackAction,
): action is Exclude<PlatformFeedbackAction, 'triage'> {
	return action === 'resolve' || action === 'dismiss'
}

function isOutcomeStatus(
	status: PlatformFeedbackStatus,
): status is PlatformFeedbackOutcomeStatus {
	return (platformFeedbackOutcomeStatuses as ReadonlyArray<string>).includes(
		status,
	)
}

export type PlatformFeedbackSubmissionQuota = {
	limit: number
	remaining: number
	/** ISO timestamp when the next rolling-window slot frees; null when remaining > 0. */
	nextSlotAt: string | null
}

function getRollingWindowStart(now: string) {
	return new Date(
		new Date(now).getTime() - platformFeedbackSubmissionRateLimitWindowMs,
	).toISOString()
}

/**
 * Shared rolling-window quota math for submit enforcement and list reads so
 * remaining / next-slot cannot drift from the rate-limit error path.
 */
export function buildPlatformFeedbackSubmissionQuota(
	counts: { rollingCount: number; oldestCreatedAt: string | null },
	now: string,
): PlatformFeedbackSubmissionQuota {
	const remaining = Math.max(
		0,
		platformFeedbackSubmissionRateLimit - counts.rollingCount,
	)
	if (remaining > 0) {
		return {
			limit: platformFeedbackSubmissionRateLimit,
			remaining,
			nextSlotAt: null,
		}
	}
	const oldestCreatedAtMs = Date.parse(counts.oldestCreatedAt ?? '')
	const nowMs = Date.parse(now)
	const nextSlotAtMs =
		Number.isFinite(oldestCreatedAtMs) && Number.isFinite(nowMs)
			? oldestCreatedAtMs + platformFeedbackSubmissionRateLimitWindowMs
			: nowMs + platformFeedbackSubmissionRateLimitWindowMs
	return {
		limit: platformFeedbackSubmissionRateLimit,
		remaining: 0,
		nextSlotAt: new Date(nextSlotAtMs).toISOString(),
	}
}

function getSubmissionRateLimitRetryAfterSeconds(
	oldestCreatedAt: string | null,
	now: string,
) {
	const quota = buildPlatformFeedbackSubmissionQuota(
		{ rollingCount: platformFeedbackSubmissionRateLimit, oldestCreatedAt },
		now,
	)
	const nextSlotAtMs = Date.parse(quota.nextSlotAt ?? '')
	const nowMs = Date.parse(now)
	if (!Number.isFinite(nextSlotAtMs) || !Number.isFinite(nowMs)) {
		return platformFeedbackSubmissionRateLimitWindowSeconds
	}
	return Math.min(
		platformFeedbackSubmissionRateLimitWindowSeconds,
		Math.max(1, Math.ceil((nextSlotAtMs - nowMs) / 1_000)),
	)
}

export async function getPlatformFeedbackSubmissionQuota(input: {
	db: D1Database
	submitterUserId: string
	now?: string
}): Promise<PlatformFeedbackSubmissionQuota> {
	const now = input.now ?? new Date().toISOString()
	const counts = await getPlatformFeedbackSubmissionLimitCounts(input.db, {
		submitterUserId: input.submitterUserId,
		rollingWindowStart: getRollingWindowStart(now),
	})
	return buildPlatformFeedbackSubmissionQuota(counts, now)
}

function toPlatformFeedbackRecord({
	revision: _revision,
	...record
}: PlatformFeedbackRecordWithRevision): PlatformFeedbackRecord {
	return record
}

function normalizeRequiredText(
	value: string,
	input: { field: string; maxLength: number },
) {
	const normalized = value.trim()
	if (normalized.length < 1 || normalized.length > input.maxLength) {
		throw new Error(
			`${input.field} must contain between 1 and ${input.maxLength} characters.`,
		)
	}
	return normalized
}

function normalizeAdminNote(
	adminNote: string | undefined,
): string | null | undefined {
	if (adminNote === undefined) return undefined
	const normalized = adminNote.trim()
	if (normalized.length > maxAdminNoteLength) {
		throw new Error(
			`admin_note must contain at most ${maxAdminNoteLength} characters.`,
		)
	}
	return normalized.length > 0 ? normalized : null
}

function normalizePage(value: number | undefined) {
	if (value === undefined || !Number.isFinite(value)) return 1
	return Math.max(1, Math.trunc(value))
}

function normalizePageSize(value: number | undefined) {
	if (value === undefined || !Number.isFinite(value)) return defaultPageSize
	return Math.min(maxPageSize, Math.max(1, Math.trunc(value)))
}

function invalidTransition(input: {
	feedbackId: string
	status: PlatformFeedbackStatus
	action: PlatformFeedbackAction
}): never {
	throw new PlatformFeedbackInvalidTransitionError(input)
}

function planTransition(input: {
	feedbackId: string
	status: PlatformFeedbackStatus
	action: PlatformFeedbackAction
}): PlatformFeedbackStatus | null {
	switch (input.action) {
		case 'triage': {
			switch (input.status) {
				case 'open':
					return 'triaged'
				case 'triaged':
					return null
				// Reopen: allowed only with a required internal note, enforced by
				// `updatePlatformFeedbackForAdmin`.
				case 'resolved':
				case 'dismissed':
					return 'triaged'
				default: {
					const exhaustive: never = input.status
					throw new Error(`Unsupported platform feedback status: ${exhaustive}`)
				}
			}
		}
		case 'resolve': {
			switch (input.status) {
				case 'open':
				case 'triaged':
					return 'resolved'
				case 'resolved':
					return null
				case 'dismissed':
					return invalidTransition(input)
				default: {
					const exhaustive: never = input.status
					throw new Error(`Unsupported platform feedback status: ${exhaustive}`)
				}
			}
		}
		case 'dismiss': {
			switch (input.status) {
				case 'open':
				case 'triaged':
					return 'dismissed'
				case 'dismissed':
					return null
				case 'resolved':
					return invalidTransition(input)
				default: {
					const exhaustive: never = input.status
					throw new Error(`Unsupported platform feedback status: ${exhaustive}`)
				}
			}
		}
		default: {
			const exhaustive: never = input.action
			throw new Error(`Unsupported platform feedback action: ${exhaustive}`)
		}
	}
}

export async function submitPlatformFeedback(input: {
	db: D1Database
	submitterUserId: string
	submitterUsername: string
	submitterEmail: string
	category: PlatformFeedbackCategory
	summary: string
	details: string
}): Promise<PlatformFeedbackRecord> {
	const submitterUserId = normalizeRequiredText(input.submitterUserId, {
		field: 'submitterUserId',
		maxLength: 1_000,
	})
	const summary = normalizeRequiredText(input.summary, {
		field: 'summary',
		maxLength: maxSummaryLength,
	})
	const details = normalizeRequiredText(input.details, {
		field: 'details',
		maxLength: maxDetailsLength,
	})
	const now = new Date().toISOString()
	const feedbackId = crypto.randomUUID()
	const row: PlatformFeedbackRow = {
		id: feedbackId,
		submitter_user_id: submitterUserId,
		submitter_username: input.submitterUsername,
		submitter_email: input.submitterEmail,
		category: input.category,
		summary,
		details,
		status: 'open',
		reviewed_by_user_id: null,
		reviewed_at: null,
		admin_note: null,
		resolution_note: null,
		resolution_pr_urls: null,
		created_at: now,
		updated_at: now,
	}
	const rollingWindowStart = getRollingWindowStart(now)
	for (let attempt = 0; attempt < submissionInsertAttempts; attempt += 1) {
		const didInsert = await insertPlatformFeedback(input.db, row, {
			activeQueueLimit: platformFeedbackActiveQueueLimit,
			rollingWindowStart,
			submissionRateLimit: platformFeedbackSubmissionRateLimit,
		})
		if (didInsert) {
			break
		}
		const limitCounts = await getPlatformFeedbackSubmissionLimitCounts(
			input.db,
			{
				submitterUserId,
				rollingWindowStart,
			},
		)
		if (limitCounts.rollingCount >= platformFeedbackSubmissionRateLimit) {
			throw new PlatformFeedbackSubmissionRateLimitError(
				platformFeedbackSubmissionRateLimit,
				getSubmissionRateLimitRetryAfterSeconds(
					limitCounts.oldestCreatedAt,
					now,
				),
			)
		}
		if (limitCounts.activeCount >= platformFeedbackActiveQueueLimit) {
			throw new PlatformFeedbackActiveQueueLimitError(
				platformFeedbackActiveQueueLimit,
			)
		}
		if (attempt === submissionInsertAttempts - 1) {
			throw new PlatformFeedbackSubmissionConflictError()
		}
	}
	return {
		id: row.id,
		submitterUserId: row.submitter_user_id,
		submitterUsername: row.submitter_username,
		submitterEmail: row.submitter_email,
		category: row.category,
		summary: row.summary,
		details: row.details,
		status: row.status,
		reviewedByUserId: row.reviewed_by_user_id,
		reviewedAt: row.reviewed_at,
		adminNote: row.admin_note,
		resolutionNote: row.resolution_note,
		resolutionPrUrls: [],
		resolutionHistory: [],
		reopenHistory: [],
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	}
}

export async function listPlatformFeedbackForAdmin(input: {
	db: D1Database
	page?: number
	pageSize?: number
	status?: PlatformFeedbackStatus
	category?: PlatformFeedbackCategory
}) {
	let page = normalizePage(input.page)
	const pageSize = normalizePageSize(input.pageSize)
	const query = {
		page,
		pageSize,
		status: input.status,
		category: input.category,
	}
	const result = await listPlatformFeedbackRowsForAdmin(input.db, query)
	const lastPage = Math.ceil(result.total / pageSize)
	if (result.total > 0 && page > lastPage) {
		page = lastPage
		result.items = await listPlatformFeedbackPageRowsForAdmin(input.db, {
			...query,
			page,
		})
	}
	return { ...result, page, pageSize }
}

export async function getPlatformFeedbackForAdmin(input: {
	db: D1Database
	feedbackId: string
}) {
	const feedback = await getPlatformFeedbackByIdForAdmin(
		input.db,
		input.feedbackId,
	)
	return feedback ? toPlatformFeedbackRecord(feedback) : null
}

export async function getPlatformFeedbackForSubmitter(input: {
	db: D1Database
	feedbackId: string
	submitterUserId: string
}): Promise<PlatformFeedbackSubmitterRecord | null> {
	return getPlatformFeedbackByIdForSubmitter(input.db, {
		feedbackId: input.feedbackId,
		submitterUserId: input.submitterUserId,
	})
}

export async function listPlatformFeedbackForSubmitter(input: {
	db: D1Database
	submitterUserId: string
	page?: number
	pageSize?: number
	status?: PlatformFeedbackStatus
	now?: string
}): Promise<{
	total: number
	page: number
	pageSize: number
	items: Array<PlatformFeedbackSubmitterListItem>
	submissionQuota: PlatformFeedbackSubmissionQuota
}> {
	let page = normalizePage(input.page)
	const pageSize = normalizePageSize(input.pageSize)
	const query = {
		submitterUserId: input.submitterUserId,
		page,
		pageSize,
		status: input.status,
	}
	const [result, submissionQuota] = await Promise.all([
		listPlatformFeedbackRowsForSubmitter(input.db, query),
		getPlatformFeedbackSubmissionQuota({
			db: input.db,
			submitterUserId: input.submitterUserId,
			now: input.now,
		}),
	])
	const lastPage = Math.ceil(result.total / pageSize)
	if (result.total > 0 && page > lastPage) {
		page = lastPage
		result.items = await listPlatformFeedbackPageRowsForSubmitter(input.db, {
			...query,
			page,
		})
	}
	return { ...result, page, pageSize, submissionQuota }
}

export async function updatePlatformFeedbackForAdmin(input: {
	db: D1Database
	feedbackId: string
	/** The report read before looking up the submitter's contact. */
	preflight?: PlatformFeedbackRecord
	reviewerUserId: string
	action: PlatformFeedbackAction
	/**
	 * Internal admin note. Required (non-empty) when `triage` reopens
	 * resolved/dismissed feedback; that note is also appended to
	 * `reopen_history` with the reviewer and server time.
	 */
	adminNote?: string
	/**
	 * Submitter-visible outcome note. Stored as `resolution_note` when this
	 * update transitions into resolved/dismissed (same text mailed as
	 * `user_message`). Ignored for triage. On a terminal no-op (resolve on
	 * resolved), a different note throws: use
	 * `recordPlatformFeedbackFollowUpForAdmin` instead.
	 */
	resolutionNote?: string
	/**
	 * Optional https PR URLs stored as `resolution_pr_urls` on the same
	 * outcome transition. Ignored for triage; a different list on a terminal
	 * no-op throws like `resolutionNote`.
	 */
	resolutionPrUrls?: Array<string>
}): Promise<PlatformFeedbackAdminUpdate> {
	const reviewerUserId = normalizeRequiredText(input.reviewerUserId, {
		field: 'reviewerUserId',
		maxLength: 1_000,
	})
	const adminNote = normalizeAdminNote(input.adminNote)
	let initial = input.preflight
	for (let attempt = 0; attempt < 2; attempt += 1) {
		const existing = await getPlatformFeedbackByIdForAdmin(
			input.db,
			input.feedbackId,
		)
		if (!existing) {
			throw new PlatformFeedbackNotFoundError(input.feedbackId)
		}
		// A retry can use a newer revision, but it must still mean the same
		// thing. Re-reading a newly closed report turns ordinary triage into
		// a reopen. Matching status alone can also hide a full reopen cycle.
		initial ??= existing
		const cycle = initial.reopenHistory.length
		const reopening =
			input.action === 'triage' && isOutcomeStatus(initial.status)
		if (
			reopening &&
			existing.status === 'triaged' &&
			existing.reopenHistory.length === cycle + 1
		) {
			// A concurrent reopen already succeeded. Keep its reviewer's note.
			return {
				feedback: toPlatformFeedbackRecord(existing),
				previousStatus: existing.status,
				didChangeStatus: false,
			}
		}
		if (
			existing.reopenHistory.length !== cycle ||
			(reopening && !sameFeedbackOutcome(initial, existing)) ||
			(input.action === 'triage' &&
				!reopening &&
				isOutcomeStatus(existing.status))
		) {
			throw new PlatformFeedbackConcurrentUpdateError(input.feedbackId)
		}
		const nextStatus = planTransition({
			feedbackId: input.feedbackId,
			status: existing.status,
			action: input.action,
		})
		const reopen =
			input.action === 'triage' && isOutcomeStatus(existing.status)
				? planReopen({
						feedbackId: input.feedbackId,
						existing,
						adminNote,
					})
				: null
		const adminNoteChanged =
			adminNote !== undefined && adminNote !== existing.adminNote
		const storeOutcomeFields =
			nextStatus !== null &&
			isOutcomeAction(input.action) &&
			isOutcomeStatus(nextStatus)
		// Ignore resolution fields on triage and terminal no-ops: do not validate
		// them unless this update is storing an outcome.
		const resolutionNote = storeOutcomeFields
			? normalizePlatformFeedbackResolutionNote(input.resolutionNote)
			: undefined
		const resolutionPrUrls = storeOutcomeFields
			? normalizePlatformFeedbackResolutionPrUrls(input.resolutionPrUrls)
			: undefined
		const nextResolutionNote = storeOutcomeFields
			? (resolutionNote ?? null)
			: undefined
		const nextResolutionPrUrlsJson = storeOutcomeFields
			? serializePlatformFeedbackResolutionPrUrls(resolutionPrUrls ?? null)
			: undefined
		if (nextStatus === null && isOutcomeAction(input.action)) {
			assertNoNewOutcomeFieldsOnTerminalNoop({
				feedbackId: input.feedbackId,
				existing,
				resolutionNote: input.resolutionNote,
				resolutionPrUrls: input.resolutionPrUrls,
			})
		}
		if (nextStatus === null && !adminNoteChanged && !storeOutcomeFields) {
			return {
				feedback: toPlatformFeedbackRecord(existing),
				previousStatus: existing.status,
				didChangeStatus: false,
			}
		}
		const reviewedAt = new Date().toISOString()
		const updated = await updatePlatformFeedbackStatusForAdmin(input.db, {
			feedbackId: input.feedbackId,
			expectedStatus: existing.status,
			expectedRevision: existing.revision,
			status: nextStatus ?? existing.status,
			reviewedByUserId: reviewerUserId,
			reviewedAt,
			adminNote,
			...(reopen
				? reopenWriteFields({ existing, reopen, reviewerUserId, reviewedAt })
				: {
						resolutionNote: nextResolutionNote,
						resolutionPrUrlsJson: nextResolutionPrUrlsJson,
					}),
		})
		if (!updated) continue
		return {
			feedback: toPlatformFeedbackRecord(updated),
			previousStatus: existing.status,
			didChangeStatus: nextStatus !== null,
		}
	}
	throw new PlatformFeedbackConcurrentUpdateError(input.feedbackId)
}

/**
 * Validate a reopen (resolved/dismissed to triaged) before any write: it
 * needs a non-empty internal admin note and room in `reopen_history`.
 */
function planReopen(input: {
	feedbackId: string
	existing: PlatformFeedbackRecordWithRevision
	adminNote: string | null | undefined
}): { fromStatus: PlatformFeedbackOutcomeStatus; note: string } {
	const fromStatus = input.existing.status
	if (!isOutcomeStatus(fromStatus)) {
		throw new Error(`Cannot reopen platform feedback from "${fromStatus}".`)
	}
	if (!input.adminNote) {
		throw new PlatformFeedbackReopenError(
			`Reopening platform feedback "${input.feedbackId}" from "${fromStatus}" to "triaged" needs a non-empty admin_note explaining why. Nothing was changed.`,
		)
	}
	if (
		input.existing.reopenHistory.length >=
		platformFeedbackReopenHistoryMaxEntries
	) {
		throw new PlatformFeedbackReopenError(
			`Platform feedback "${input.feedbackId}" already has ${platformFeedbackReopenHistoryMaxEntries} recorded reopens, the most its history keeps. Nothing was changed.`,
		)
	}
	return { fromStatus, note: input.adminNote }
}

/**
 * Columns a reopen writes in the same revision-guarded UPDATE as the status
 * change, so a reopened record always carries its history entry. The closed
 * submitter-visible outcome moves to `resolution_history` and is cleared so a
 * later resolve/dismiss stores a fresh one. No email is sent for a reopen.
 */
function reopenWriteFields(input: {
	existing: PlatformFeedbackRecordWithRevision
	reopen: { fromStatus: PlatformFeedbackOutcomeStatus; note: string }
	reviewerUserId: string
	reviewedAt: string
}) {
	const { existing } = input
	const hadOutcome =
		existing.resolutionNote !== null || existing.resolutionPrUrls.length > 0
	return {
		resolutionNote: null,
		resolutionPrUrlsJson: null,
		resolutionHistoryJson: hadOutcome
			? serializePlatformFeedbackResolutionHistory([
					...existing.resolutionHistory,
					{
						note: existing.resolutionNote,
						prUrls: existing.resolutionPrUrls,
						recordedAt: existing.reviewedAt ?? existing.updatedAt,
					},
				])
			: undefined,
		reopenHistoryJson: serializePlatformFeedbackReopenHistory([
			...existing.reopenHistory,
			{
				fromStatus: input.reopen.fromStatus,
				toStatus: 'triaged',
				note: input.reopen.note,
				actorUserId: input.reviewerUserId,
				recordedAt: input.reviewedAt,
			},
		]),
	}
}

function sameStringList(a: ReadonlyArray<string>, b: ReadonlyArray<string>) {
	return a.length === b.length && a.every((value, index) => value === b[index])
}

// An internal note edit can safely retry. Replacing the public outcome, even
// with a later change back to the same text, changes what the reviewer saw.
function sameFeedbackOutcome(
	a: PlatformFeedbackRecord,
	b: PlatformFeedbackRecord,
) {
	return (
		a.status === b.status &&
		a.resolutionNote === b.resolutionNote &&
		sameStringList(a.resolutionPrUrls, b.resolutionPrUrls) &&
		serializePlatformFeedbackResolutionHistory(a.resolutionHistory) ===
			serializePlatformFeedbackResolutionHistory(b.resolutionHistory)
	)
}

/**
 * Same-status resolve/dismiss stays an idempotent no-op, but only when it
 * would not silently drop a new submitter-visible note or PR list.
 */
function assertNoNewOutcomeFieldsOnTerminalNoop(input: {
	feedbackId: string
	existing: PlatformFeedbackRecordWithRevision
	resolutionNote: string | undefined
	resolutionPrUrls: Array<string> | undefined
}) {
	const noteChanged =
		input.resolutionNote !== undefined &&
		(normalizePlatformFeedbackResolutionNote(input.resolutionNote) ?? null) !==
			input.existing.resolutionNote
	const prUrlsChanged =
		input.resolutionPrUrls !== undefined &&
		!sameStringList(
			normalizePlatformFeedbackResolutionPrUrls(input.resolutionPrUrls) ?? [],
			input.existing.resolutionPrUrls,
		)
	if (!noteChanged && !prUrlsChanged) return
	throw new PlatformFeedbackFollowUpError(
		`Platform feedback "${input.feedbackId}" is already ${input.existing.status}, so a new user_message or pr_urls would not be stored or emailed. Use action "follow_up" to store and email a follow-up outcome note.`,
	)
}

/**
 * Store a new submitter-visible outcome note on resolved/dismissed feedback
 * without changing status. The replaced note and PR URLs move into
 * `resolution_history`. Re-sending the stored note and PR URLs is a no-op
 * (`didChange: false`) so retries do not duplicate history.
 */
export async function recordPlatformFeedbackFollowUpForAdmin(input: {
	db: D1Database
	feedbackId: string
	/** The report read before looking up the submitter's contact. */
	preflight?: PlatformFeedbackRecord
	reviewerUserId: string
	adminNote?: string
	resolutionNote: string | undefined
	/** Omit to keep the stored PR URLs; pass [] to clear them. */
	resolutionPrUrls?: Array<string>
}): Promise<{
	feedback: PlatformFeedbackRecord
	didChange: boolean
	/**
	 * The outcome this call wrote (or found already stored), independent of
	 * any later concurrent write; `version` is its email claim version.
	 */
	followUp: { note: string; prUrls: Array<string>; version: string }
}> {
	const reviewerUserId = normalizeRequiredText(input.reviewerUserId, {
		field: 'reviewerUserId',
		maxLength: 1_000,
	})
	const adminNote = normalizeAdminNote(input.adminNote)
	const resolutionNote = normalizePlatformFeedbackResolutionNote(
		input.resolutionNote,
	)
	if (!resolutionNote) {
		throw new PlatformFeedbackFollowUpError(
			'A follow-up needs a non-empty user_message to store and email.',
		)
	}
	const resolutionPrUrls =
		input.resolutionPrUrls === undefined
			? undefined
			: (normalizePlatformFeedbackResolutionPrUrls(input.resolutionPrUrls) ??
				[])
	let initial = input.preflight
	for (let attempt = 0; attempt < 2; attempt += 1) {
		const existing = await getPlatformFeedbackByIdForAdmin(
			input.db,
			input.feedbackId,
		)
		if (!existing) {
			throw new PlatformFeedbackNotFoundError(input.feedbackId)
		}
		initial ??= existing
		if (
			initial.reopenHistory.length !== existing.reopenHistory.length ||
			!sameFeedbackOutcome(initial, existing)
		) {
			throw new PlatformFeedbackConcurrentUpdateError(input.feedbackId)
		}
		if (!isOutcomeStatus(existing.status)) {
			throw new PlatformFeedbackFollowUpError(
				`Cannot send a follow-up on platform feedback "${input.feedbackId}" with status "${existing.status}". Resolve or dismiss it first (that update stores and emails user_message).`,
			)
		}
		const nextPrUrls = resolutionPrUrls ?? existing.resolutionPrUrls
		const outcomeChanged =
			resolutionNote !== existing.resolutionNote ||
			!sameStringList(nextPrUrls, existing.resolutionPrUrls)
		const adminNoteChanged =
			adminNote !== undefined && adminNote !== existing.adminNote
		const writtenHistory = outcomeChanged
			? parsePlatformFeedbackResolutionHistory(
					serializePlatformFeedbackResolutionHistory([
						...existing.resolutionHistory,
						{
							note: existing.resolutionNote,
							prUrls: existing.resolutionPrUrls,
							recordedAt: existing.reviewedAt ?? existing.updatedAt,
						},
					]),
				)
			: existing.resolutionHistory
		const followUp = {
			note: resolutionNote,
			prUrls: nextPrUrls,
			version: await platformFeedbackFollowUpVersion({
				note: resolutionNote,
				prUrls: nextPrUrls,
				history: writtenHistory,
			}),
		}
		if (!outcomeChanged && !adminNoteChanged) {
			return {
				feedback: toPlatformFeedbackRecord(existing),
				didChange: false,
				followUp,
			}
		}
		const reviewedAt = new Date().toISOString()
		const updated = await updatePlatformFeedbackStatusForAdmin(input.db, {
			feedbackId: input.feedbackId,
			expectedStatus: existing.status,
			expectedRevision: existing.revision,
			status: existing.status,
			reviewedByUserId: reviewerUserId,
			reviewedAt,
			adminNote,
			resolutionNote: outcomeChanged ? resolutionNote : undefined,
			resolutionPrUrlsJson: outcomeChanged
				? serializePlatformFeedbackResolutionPrUrls(nextPrUrls)
				: undefined,
			resolutionHistoryJson: outcomeChanged
				? serializePlatformFeedbackResolutionHistory(writtenHistory)
				: undefined,
		})
		if (!updated) continue
		return {
			feedback: toPlatformFeedbackRecord(updated),
			didChange: outcomeChanged,
			followUp,
		}
	}
	throw new PlatformFeedbackConcurrentUpdateError(input.feedbackId)
}
