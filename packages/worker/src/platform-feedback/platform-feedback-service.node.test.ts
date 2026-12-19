import { DatabaseSync } from 'node:sqlite'
import { expect, onTestFinished, test, vi } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { platformFeedbackTestSchemaSql } from './test-schema.ts'
import * as feedbackRepo from './repo.ts'
import {
	PlatformFeedbackConcurrentUpdateError,
	PlatformFeedbackInvalidTransitionError,
	PlatformFeedbackReopenError,
	PlatformFeedbackSubmissionRateLimitError,
} from './errors.ts'
import {
	platformFeedbackReopenHistoryMaxEntries,
	platformFeedbackSubmissionRateLimit,
} from './limits.ts'
import {
	buildPlatformFeedbackSubmissionQuota,
	getPlatformFeedbackForAdmin,
	getPlatformFeedbackForSubmitter,
	getPlatformFeedbackSubmissionQuota,
	listPlatformFeedbackForAdmin,
	listPlatformFeedbackForSubmitter,
	recordPlatformFeedbackFollowUpForAdmin,
	submitPlatformFeedback,
	updatePlatformFeedbackForAdmin,
} from './service.ts'
import type { PlatformFeedbackAction, PlatformFeedbackStatus } from './types.ts'

type Db = D1Database
type SubmitInput = Parameters<typeof submitPlatformFeedback>[0]

function createPlatformFeedbackDb() {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(platformFeedbackTestSchemaSql)
	const queries: Array<string> = []
	return {
		sqlite,
		db: createD1FromSqlite(sqlite, { queries }),
		queries,
	}
}

function submit(
	db: Db,
	userId: string,
	input: Partial<Pick<SubmitInput, 'category' | 'summary' | 'details'>> = {},
) {
	return submitPlatformFeedback({
		db,
		submitterUserId: userId,
		submitterUsername: `${userId}-name`,
		submitterEmail: `${userId}@example.com`,
		category: input.category ?? 'friction',
		summary: input.summary ?? 'Feedback',
		details: input.details ?? 'Feedback details',
	})
}

function review(
	db: Db,
	feedbackId: string,
	reviewerUserId: string,
	action: PlatformFeedbackAction,
	adminNote?: string,
	outcome?: {
		resolutionNote?: string
		resolutionPrUrls?: Array<string>
	},
) {
	return updatePlatformFeedbackForAdmin({
		db,
		feedbackId,
		reviewerUserId,
		action,
		...(adminNote === undefined ? {} : { adminNote }),
		...(outcome?.resolutionNote === undefined
			? {}
			: { resolutionNote: outcome.resolutionNote }),
		...(outcome?.resolutionPrUrls === undefined
			? {}
			: { resolutionPrUrls: outcome.resolutionPrUrls }),
	})
}

test('platform feedback workflow submits, lists, reads, transitions, and preserves submitter attribution', async () => {
	const { sqlite, db, queries } = createPlatformFeedbackDb()
	const first = await submit(db, 'user-a', {
		summary: '  Setup is confusing  ',
		details: '  The setup flow does not explain the next action.  ',
	})
	const second = await submit(db, 'user-b', {
		category: 'bug',
		summary: 'Button does not save',
		details: 'The save button leaves the form unchanged.',
	})
	const third = await submit(db, 'user-a', { category: 'experience' })
	expect(first).toMatchObject({
		submitterUserId: 'user-a',
		submitterUsername: 'user-a-name',
		submitterEmail: 'user-a@example.com',
		category: 'friction',
		summary: 'Setup is confusing',
		details: 'The setup flow does not explain the next action.',
		status: 'open',
	})
	expect(second.submitterUserId).toBe('user-b')
	expect(third.submitterUserId).toBe('user-a')

	const page = await listPlatformFeedbackForAdmin({ db, page: 1, pageSize: 2 })
	expect(page).toMatchObject({ total: 3, page: 1, pageSize: 2 })
	expect(page.items.map((item) => Object.keys(item).sort())).toEqual(
		Array(2).fill([
			'category',
			'createdAt',
			'id',
			'resolutionNote',
			'resolutionPrUrls',
			'reviewedAt',
			'reviewedByUserId',
			'status',
			'submitterUserId',
			'summary',
			'updatedAt',
		]),
	)
	queries.length = 0
	const clampedPage = await listPlatformFeedbackForAdmin({
		db,
		page: 99,
		pageSize: 2,
	})
	expect(clampedPage).toMatchObject({ total: 3, page: 2, pageSize: 2 })
	expect(clampedPage.items).toHaveLength(1)
	expect(
		queries.filter((query) => query.startsWith('SELECT COUNT(*) AS total')),
	).toHaveLength(1)
	expect(
		queries.filter((query) =>
			query.startsWith('SELECT id, submitter_user_id, category, summary'),
		),
	).toHaveLength(2)
	const bugFeedback = await listPlatformFeedbackForAdmin({
		db,
		status: 'open',
		category: 'bug',
	})
	expect(bugFeedback).toMatchObject({ page: 1, pageSize: 20, total: 1 })
	expect(bugFeedback.items).toEqual([
		expect.objectContaining({ id: second.id, submitterUserId: 'user-b' }),
	])

	expect(
		await getPlatformFeedbackForAdmin({ db, feedbackId: first.id }),
	).toMatchObject({
		submitterUsername: 'user-a-name',
		submitterEmail: 'user-a@example.com',
	})
	expect(
		await getPlatformFeedbackForAdmin({ db, feedbackId: second.id }),
	).toMatchObject({
		id: second.id,
		submitterUsername: 'user-b-name',
		submitterEmail: 'user-b@example.com',
		details: 'The save button leaves the form unchanged.',
		adminNote: null,
	})

	expect(
		await review(db, first.id, 'admin-a', 'triage', 'Needs setup-flow review.'),
	).toMatchObject({
		previousStatus: 'open',
		didChangeStatus: true,
		feedback: {
			status: 'triaged',
			reviewedByUserId: 'admin-a',
			adminNote: 'Needs setup-flow review.',
		},
	})
	const correctedTriage = await review(
		db,
		first.id,
		'admin-b',
		'triage',
		'Corrected setup-flow note.',
	)
	expect(correctedTriage).toMatchObject({
		previousStatus: 'triaged',
		didChangeStatus: false,
		feedback: {
			status: 'triaged',
			reviewedByUserId: 'admin-b',
			adminNote: 'Corrected setup-flow note.',
		},
	})
	expect(
		await review(
			db,
			first.id,
			'admin-c',
			'triage',
			'Corrected setup-flow note.',
		),
	).toEqual(correctedTriage)
	expect(await review(db, first.id, 'admin-c', 'triage', '   ')).toMatchObject({
		didChangeStatus: false,
		feedback: {
			status: 'triaged',
			reviewedByUserId: 'admin-c',
			adminNote: null,
		},
	})
	const preservedNote = 'Preserve this note when resolving.'
	const restoredTriage = await review(
		db,
		first.id,
		'admin-d',
		'triage',
		preservedNote,
	)
	expect(restoredTriage.feedback.adminNote).toBe(preservedNote)

	const resolved = await review(db, first.id, 'admin-e', 'resolve')
	expect(resolved).toMatchObject({
		previousStatus: 'triaged',
		didChangeStatus: true,
		feedback: {
			status: 'resolved',
			reviewedByUserId: 'admin-e',
			adminNote: preservedNote,
		},
	})
	const resolvedAgain = await review(db, first.id, 'admin-c', 'resolve')
	expect(resolvedAgain.feedback).toEqual(resolved.feedback)
	expect(resolvedAgain).toMatchObject({
		previousStatus: 'resolved',
		didChangeStatus: false,
	})
	await expect(review(db, first.id, 'admin-c', 'dismiss')).rejects.toThrow(
		`Cannot dismiss platform feedback "${first.id}" from status "resolved".`,
	)
	await expect(
		review(db, 'missing-feedback', 'admin-a', 'triage'),
	).rejects.toThrow('Platform feedback "missing-feedback" was not found.')

	const rows = sqlite
		.prepare(
			`SELECT id, submitter_user_id, submitter_username, submitter_email
			 FROM platform_feedback
			 ORDER BY submitter_user_id, id`,
		)
		.all() as Array<{ id: string; submitter_user_id: string }>
	expect(rows.filter((row) => row.submitter_user_id === 'user-a')).toHaveLength(
		2,
	)
	expect(rows.find((row) => row.id === first.id)).toMatchObject({
		submitter_username: 'user-a-name',
		submitter_email: 'user-a@example.com',
	})
	expect(rows.filter((row) => row.submitter_user_id === 'user-b')).toEqual([
		{
			id: second.id,
			submitter_user_id: 'user-b',
			submitter_username: 'user-b-name',
			submitter_email: 'user-b@example.com',
		},
	])
})

test('a close returns its own outcome even when a second review reopens and closes before the response', async () => {
	const { db } = createPlatformFeedbackDb()
	const { id } = await submit(db, 'user-a')
	const update = feedbackRepo.updatePlatformFeedbackStatusForAdmin
	const competingReview = vi
		.spyOn(feedbackRepo, 'updatePlatformFeedbackStatusForAdmin')
		.mockImplementationOnce(async (db, input) => {
			const first = await update(db, input)
			await review(db, id, 'admin-b', 'triage', 'The problem came back.')
			await review(db, id, 'admin-b', 'resolve', undefined, {
				resolutionNote: 'Second fix.',
			})
			return first
		})
	onTestFinished(() => competingReview.mockRestore())
	const first = await review(db, id, 'admin-a', 'resolve', undefined, {
		resolutionNote: 'First fix.',
	})
	expect(first.feedback).toMatchObject({
		status: 'resolved',
		reviewedByUserId: 'admin-a',
		resolutionNote: 'First fix.',
		reopenHistory: [],
	})
	const latest = await getPlatformFeedbackForAdmin({ db, feedbackId: id })
	expect(latest?.resolutionNote).toBe('Second fix.')
	expect(latest?.reopenHistory).toHaveLength(1)
})

function interleaveFeedbackUpdate(competing: () => Promise<void>) {
	const update = feedbackRepo.updatePlatformFeedbackStatusForAdmin
	const write = vi
		.spyOn(feedbackRepo, 'updatePlatformFeedbackStatusForAdmin')
		.mockImplementationOnce(async (db, input) => {
			await competing()
			return update(db, input)
		})
	onTestFinished(() => write.mockRestore())
}

test('triage cannot turn into a reopen during the submitter contact lookup', async () => {
	const { db } = createPlatformFeedbackDb()
	const preflight = await submit(db, 'user-a')
	await review(db, preflight.id, 'admin-b', 'resolve')
	await expect(
		updatePlatformFeedbackForAdmin({
			db,
			feedbackId: preflight.id,
			preflight,
			reviewerUserId: 'admin-a',
			action: 'triage',
			adminNote: 'Take a look.',
		}),
	).rejects.toThrow(PlatformFeedbackConcurrentUpdateError)
	expect(
		await getPlatformFeedbackForAdmin({ db, feedbackId: preflight.id }),
	).toMatchObject({ status: 'resolved', reopenHistory: [] })
})

test('a delayed triage cannot reopen newly resolved feedback', async () => {
	const { db } = createPlatformFeedbackDb()
	const { id } = await submit(db, 'user-a')
	interleaveFeedbackUpdate(async () => {
		await review(db, id, 'admin-b', 'resolve', undefined, {
			resolutionNote: 'Already fixed.',
		})
	})
	await expect(
		review(db, id, 'admin-a', 'triage', 'Check this report.'),
	).rejects.toThrow(PlatformFeedbackConcurrentUpdateError)
	expect(
		await getPlatformFeedbackForAdmin({ db, feedbackId: id }),
	).toMatchObject({
		status: 'resolved',
		resolutionNote: 'Already fixed.',
		reopenHistory: [],
	})
})

test('a delayed closure cannot resolve a report another reviewer has already reopened', async () => {
	const { db } = createPlatformFeedbackDb()
	const { id } = await submit(db, 'user-a')
	await review(db, id, 'admin-b', 'triage')
	interleaveFeedbackUpdate(async () => {
		await review(db, id, 'admin-b', 'resolve')
		await review(db, id, 'admin-b', 'triage', 'We need another fix.')
	})
	await expect(
		review(db, id, 'admin-a', 'resolve', undefined, {
			resolutionNote: 'Old fix.',
		}),
	).rejects.toThrow(PlatformFeedbackConcurrentUpdateError)
	expect(
		await getPlatformFeedbackForAdmin({ db, feedbackId: id }),
	).toMatchObject({
		status: 'triaged',
		adminNote: 'We need another fix.',
		resolutionNote: null,
	})
})

test('a lost reopen race leaves the winning review note intact', async () => {
	const { db } = createPlatformFeedbackDb()
	const { id } = await submit(db, 'user-a')
	await review(db, id, 'admin-a', 'resolve')
	interleaveFeedbackUpdate(async () => {
		await review(db, id, 'admin-b', 'triage', 'The fix needs more work.')
	})
	const retry = await review(db, id, 'admin-a', 'triage', 'Try again.')
	expect(retry.didChangeStatus).toBe(false)
	expect(retry.feedback).toMatchObject({
		status: 'triaged',
		reviewedByUserId: 'admin-b',
		adminNote: 'The fix needs more work.',
		reopenHistory: [{ note: 'The fix needs more work.' }],
	})
})

test.each(['contact lookup', 'write retry'])(
	'a follow-up cannot overwrite a newer note during %s',
	async (stage) => {
		const { db } = createPlatformFeedbackDb()
		const { id } = await submit(db, 'user-a')
		const { feedback } = await review(db, id, 'admin-a', 'resolve')
		const replace = async () => {
			await recordPlatformFeedbackFollowUpForAdmin({
				db,
				feedbackId: id,
				reviewerUserId: 'admin-b',
				resolutionNote: 'Newer instructions.',
			})
		}
		if (stage === 'contact lookup') await replace()
		else interleaveFeedbackUpdate(replace)
		await expect(
			recordPlatformFeedbackFollowUpForAdmin({
				db,
				feedbackId: id,
				preflight: stage === 'contact lookup' ? feedback : undefined,
				reviewerUserId: 'admin-a',
				resolutionNote: 'Older instructions.',
			}),
		).rejects.toThrow(PlatformFeedbackConcurrentUpdateError)
		expect(
			await getPlatformFeedbackForAdmin({ db, feedbackId: id }),
		).toMatchObject({
			resolutionNote: 'Newer instructions.',
			reviewedByUserId: 'admin-b',
			reopenHistory: [],
		})
	},
)

test('a follow-up checks the preflight closure even if the same outcome is restored', async () => {
	const { db } = createPlatformFeedbackDb()
	const { id } = await submit(db, 'user-a')
	const { feedback } = await review(db, id, 'admin-a', 'resolve')
	await review(db, id, 'admin-b', 'triage', 'The issue came back.')
	await review(db, id, 'admin-b', 'resolve')
	await expect(
		recordPlatformFeedbackFollowUpForAdmin({
			db,
			feedbackId: id,
			preflight: feedback,
			reviewerUserId: 'admin-a',
			resolutionNote: 'More on the first fix.',
		}),
	).rejects.toThrow(PlatformFeedbackConcurrentUpdateError)
})

test('a follow-up cannot replace the outcome of a later closure', async () => {
	const { db } = createPlatformFeedbackDb()
	const { id } = await submit(db, 'user-a')
	await review(db, id, 'admin-a', 'resolve', undefined, {
		resolutionNote: 'First fix.',
	})
	interleaveFeedbackUpdate(async () => {
		await review(db, id, 'admin-b', 'triage', 'The issue came back.')
		await review(db, id, 'admin-b', 'resolve', undefined, {
			resolutionNote: 'Second fix.',
		})
	})
	await expect(
		recordPlatformFeedbackFollowUpForAdmin({
			db,
			feedbackId: id,
			reviewerUserId: 'admin-a',
			resolutionNote: 'More on the first fix.',
		}),
	).rejects.toThrow(PlatformFeedbackConcurrentUpdateError)
	expect(
		await getPlatformFeedbackForAdmin({ db, feedbackId: id }),
	).toMatchObject({
		status: 'resolved',
		reviewedByUserId: 'admin-b',
		resolutionNote: 'Second fix.',
		resolutionHistory: [{ note: 'First fix.' }],
	})
})

test('platform feedback admin note updates reject the same stale revision', async () => {
	const { db } = createPlatformFeedbackDb()
	const submitted = await submit(db, 'user-a')
	const stale = await feedbackRepo.getPlatformFeedbackByIdForAdmin(
		db,
		submitted.id,
	)
	if (!stale) throw new Error('Expected submitted platform feedback.')
	expect(stale.revision).toBe(0)

	const updateNote = (reviewedByUserId: string, adminNote: string) =>
		feedbackRepo.updatePlatformFeedbackStatusForAdmin(db, {
			feedbackId: stale.id,
			expectedStatus: stale.status,
			expectedRevision: stale.revision,
			status: stale.status,
			reviewedByUserId,
			reviewedAt: '2026-07-19T01:00:00.000Z',
			adminNote,
			resolutionNote: undefined,
			resolutionPrUrlsJson: undefined,
		})
	expect(await updateNote('admin-a', 'First competing note.')).toMatchObject({
		revision: 1,
		adminNote: 'First competing note.',
	})
	expect(await updateNote('admin-b', 'Second competing note.')).toBeNull()
	expect(
		await feedbackRepo.getPlatformFeedbackByIdForAdmin(db, submitted.id),
	).toMatchObject({
		status: 'open',
		reviewedByUserId: 'admin-a',
		adminNote: 'First competing note.',
		revision: 1,
	})
	expect(
		await getPlatformFeedbackForAdmin({ db, feedbackId: submitted.id }),
	).not.toHaveProperty('revision')
})

test('platform feedback submission enforces the rolling rate limit and atomic active queue cap', async () => {
	const rateLimited = createPlatformFeedbackDb()
	for (let index = 0; index < platformFeedbackSubmissionRateLimit; index += 1) {
		await submit(rateLimited.db, 'rate-limited-user')
	}
	await expect(submit(rateLimited.db, 'rate-limited-user')).rejects.toThrow(
		/Retry after 86400 seconds/,
	)
	expect(
		rateLimited.sqlite
			.prepare(`SELECT COUNT(*) AS total FROM platform_feedback`)
			.get(),
	).toEqual({ total: platformFeedbackSubmissionRateLimit })

	vi.useFakeTimers()
	try {
		const now = new Date('2026-07-19T12:00:00.000Z')
		vi.setSystemTime(now)
		const { sqlite, db } = createPlatformFeedbackDb()
		const createdAt = new Date(
			now.getTime() - 23 * 60 * 60 * 1_000,
		).toISOString()
		const insertFeedback = sqlite.prepare(
			`INSERT INTO platform_feedback (
				id, submitter_user_id, submitter_username, submitter_email,
				category, summary, details, created_at, updated_at
			) VALUES (?, 'rate-limited-user', 'rate-limited-user',
				'rate-limited-user@example.com', 'friction', 'Feedback', 'Details', ?, ?)`,
		)
		for (
			let index = 0;
			index < platformFeedbackSubmissionRateLimit;
			index += 1
		) {
			insertFeedback.run(`feedback-${index}`, createdAt, createdAt)
		}
		await expect(submit(db, 'rate-limited-user')).rejects.toThrow(
			/Retry after 3600 seconds/,
		)
	} finally {
		vi.useRealTimers()
	}

	const queueLimited = createPlatformFeedbackDb()
	const insertQueued = queueLimited.sqlite.prepare(
		`INSERT INTO platform_feedback (
			id, submitter_user_id, submitter_username, submitter_email,
			category, summary, details, status, created_at, updated_at
		) VALUES (?, 'queue-limited-user', 'queue-limited-user',
			'queue-limited-user@example.com', 'friction', 'Queued', 'Details', ?, ?, ?)`,
	)
	const createdAt = new Date(Date.now() - 48 * 60 * 60 * 1_000).toISOString()
	for (let index = 0; index < 99; index += 1) {
		insertQueued.run(
			`queued-${index}`,
			['open', 'triaged', 'in_progress'][index % 3]!,
			createdAt,
			createdAt,
		)
	}
	await submit(queueLimited.db, 'queue-limited-user', { category: 'bug' })
	await expect(
		submit(queueLimited.db, 'queue-limited-user', { category: 'bug' }),
	).rejects.toThrow(/You already have 100 active/)
	queueLimited.sqlite
		.prepare(
			`UPDATE platform_feedback SET status = 'resolved', updated_at = ? WHERE id = 'queued-0'`,
		)
		.run(createdAt)
	await submit(queueLimited.db, 'queue-limited-user', { category: 'bug' })
	expect(
		queueLimited.sqlite
			.prepare(
				`SELECT COUNT(*) AS total
				FROM platform_feedback
				WHERE submitter_user_id = 'queue-limited-user'
					AND status IN ('open', 'triaged', 'in_progress')`,
			)
			.get(),
	).toEqual({ total: 100 })
})

test('starting feedback adds trust without changing the original submission time', async () => {
	const { db } = createPlatformFeedbackDb()
	const direct = await submit(db, 'user-a')
	const triaged = await submit(db, 'user-a')
	const quota = () =>
		getPlatformFeedbackSubmissionQuota({ db, submitterUserId: 'user-a' })
	expect(await quota()).toMatchObject({ limit: 20, remaining: 18 })

	const started = await review(
		db,
		direct.id,
		'admin-a',
		'start',
		'Work started.',
	)
	expect(started).toMatchObject({
		previousStatus: 'open',
		didChangeStatus: true,
		feedback: {
			status: 'in_progress',
			createdAt: direct.createdAt,
			adminNote: 'Work started.',
		},
	})
	expect(await review(db, direct.id, 'admin-a', 'start')).toMatchObject({
		previousStatus: 'in_progress',
		didChangeStatus: false,
	})
	expect(await quota()).toMatchObject({ limit: 21, remaining: 19 })

	await review(db, triaged.id, 'admin-a', 'triage')
	await review(db, triaged.id, 'admin-a', 'start')
	await review(db, direct.id, 'admin-a', 'resolve')
	expect(await quota()).toMatchObject({ limit: 22, remaining: 20 })
	await expect(
		review(db, direct.id, 'admin-a', 'start'),
	).rejects.toBeInstanceOf(PlatformFeedbackInvalidTransitionError)
	const backToTriage = await review(db, triaged.id, 'admin-a', 'triage')
	expect(backToTriage.feedback).toMatchObject({
		status: 'triaged',
		reopenHistory: [],
	})
	expect(await quota()).toMatchObject({ limit: 21, remaining: 19 })
	await review(db, triaged.id, 'admin-a', 'start')
	await review(db, triaged.id, 'admin-a', 'dismiss')
	expect(await quota()).toMatchObject({ limit: 21, remaining: 19 })
	await review(db, direct.id, 'admin-a', 'triage', 'Further review needed.')
	expect(await quota()).toMatchObject({ limit: 20, remaining: 18 })
})

test('trust uses the last 80 submissions in creation and ID order, not the last 80 positives', async () => {
	const { db, sqlite } = createPlatformFeedbackDb()
	const insert = sqlite.prepare(
		`INSERT INTO platform_feedback (
			id, submitter_user_id, submitter_username, submitter_email,
			category, summary, details, status, created_at, updated_at
		) VALUES (?, ?, 'reporter', 'reporter@example.com', 'friction', 'Feedback', 'Details', ?, ?, ?)`,
	)
	const now = '2026-07-19T12:00:00.000Z'
	const oldTime = '2026-07-17T12:00:00.000Z'
	const quota = (submitterUserId: string) =>
		getPlatformFeedbackSubmissionQuota({ db, submitterUserId, now })
	const seed = (
		userId: string,
		index: number,
		status: PlatformFeedbackStatus,
	) =>
		insert.run(
			`${userId}-${String(index).padStart(3, '0')}`,
			userId,
			status,
			oldTime,
			now,
		)

	for (let index = 0; index < 83; index++) {
		seed('reporter', index, index % 2 === 0 ? 'resolved' : 'in_progress')
		seed('other', index, 'resolved')
	}
	expect(await quota('reporter')).toEqual({
		limit: 100,
		remaining: 100,
		nextSlotAt: null,
	})

	const nonPositive = ['open', 'triaged', 'dismissed'] as const
	for (let index = 0; index < 80; index++) {
		seed('reporter', 83 + index, nonPositive[index % 3]!)
	}
	// A bigger ID does not outrank a newer creation timestamp.
	insert.run(
		'reporter-z',
		'reporter',
		'resolved',
		'2026-07-16T12:00:00.000Z',
		now,
	)
	expect(await quota('reporter')).toEqual({
		limit: 20,
		remaining: 20,
		nextSlotAt: null,
	})
	expect(await quota('other')).toMatchObject({ limit: 100 })
})

test('atomic submission enforcement uses earned quota and retries only once enough slots expire', async () => {
	vi.useFakeTimers()
	onTestFinished(() => {
		vi.useRealTimers()
	})
	const now = '2026-07-19T12:00:00.000Z'
	vi.setSystemTime(new Date(now))
	const { db, sqlite } = createPlatformFeedbackDb()
	const insert = sqlite.prepare(
		`INSERT INTO platform_feedback (
			id, submitter_user_id, submitter_username, submitter_email,
			category, summary, details, status, created_at, updated_at
		) VALUES (?, 'reporter', 'reporter', 'reporter@example.com', 'friction', 'Feedback', 'Details', ?, ?, ?)`,
	)
	insert.run('older-positive', 'resolved', '2026-07-17T10:00:00.000Z', now)
	insert.run('positive', 'in_progress', '2026-07-18T13:00:00.000Z', now)
	insert.run('older-in-window', 'dismissed', '2026-07-18T14:00:00.000Z', now)
	for (let index = 0; index < 19; index++) {
		insert.run(`recent-${index}`, 'open', now, now)
	}
	await expect(submit(db, 'reporter')).resolves.toMatchObject({
		status: 'open',
	})
	await expect(submit(db, 'reporter')).rejects.toMatchObject({
		limit: 22,
		retryAfterSeconds: 3600,
	})

	sqlite
		.prepare(
			"UPDATE platform_feedback SET status = 'triaged' WHERE id = 'positive'",
		)
		.run()
	await expect(submit(db, 'reporter')).rejects.toThrow(
		/limited to 21 submissions per rolling 24 hours\. Retry after 7200 seconds/,
	)
	await expect(
		getPlatformFeedbackSubmissionQuota({
			db,
			submitterUserId: 'reporter',
			now,
		}),
	).resolves.toEqual({
		limit: 21,
		remaining: 0,
		nextSlotAt: '2026-07-19T14:00:00.000Z',
	})
	vi.setSystemTime(new Date('2026-07-19T14:00:00.000Z'))
	await expect(submit(db, 'reporter')).resolves.toMatchObject({
		status: 'open',
	})
	await expect(submit(db, 'reporter')).rejects.toBeInstanceOf(
		PlatformFeedbackSubmissionRateLimitError,
	)
})

test('submitter get and list are owner-scoped and omit reviewer fields', async () => {
	const { db } = createPlatformFeedbackDb()
	const owned = await submit(db, 'user-a', {
		summary: 'Owned feedback',
		details: 'Owned details for status checks.',
	})
	const other = await submit(db, 'user-b', {
		summary: 'Other user feedback',
		details: 'Should not be readable by user-a.',
	})
	await review(db, owned.id, 'admin-a', 'resolve', 'Internal note')
	await review(db, other.id, 'admin-a', 'triage', 'Other note')

	const got = await getPlatformFeedbackForSubmitter({
		db,
		feedbackId: owned.id,
		submitterUserId: 'user-a',
	})
	expect(got).toEqual({
		id: owned.id,
		category: 'friction',
		summary: 'Owned feedback',
		details: 'Owned details for status checks.',
		status: 'resolved',
		resolutionNote: null,
		resolutionPrUrls: [],
		createdAt: owned.createdAt,
		updatedAt: expect.any(String),
	})
	expect(got).not.toHaveProperty('reviewedByUserId')
	expect(got).not.toHaveProperty('reviewedAt')
	expect(got).not.toHaveProperty('adminNote')
	expect(got).not.toHaveProperty('submitterUserId')

	expect(
		await getPlatformFeedbackForSubmitter({
			db,
			feedbackId: other.id,
			submitterUserId: 'user-a',
		}),
	).toBeNull()
	expect(
		await getPlatformFeedbackForSubmitter({
			db,
			feedbackId: 'missing-feedback',
			submitterUserId: 'user-a',
		}),
	).toBeNull()

	const listed = await listPlatformFeedbackForSubmitter({
		db,
		submitterUserId: 'user-a',
	})
	expect(listed).toMatchObject({
		total: 1,
		page: 1,
		pageSize: 20,
		submissionQuota: {
			limit: platformFeedbackSubmissionRateLimit + 1,
			remaining: platformFeedbackSubmissionRateLimit,
			nextSlotAt: null,
		},
	})
	expect(listed.items).toEqual([
		{
			id: owned.id,
			category: 'friction',
			summary: 'Owned feedback',
			status: 'resolved',
			resolutionNote: null,
			resolutionPrUrls: [],
			createdAt: owned.createdAt,
			updatedAt: expect.any(String),
		},
	])
	expect(listed.items[0]).not.toHaveProperty('details')
	expect(listed.items[0]).not.toHaveProperty('adminNote')
	expect(listed.items[0]).not.toHaveProperty('reviewedByUserId')
	expect(listed.items.map((item) => item.id)).not.toContain(other.id)

	const openOnly = await listPlatformFeedbackForSubmitter({
		db,
		submitterUserId: 'user-a',
		status: 'open',
	})
	expect(openOnly).toMatchObject({ total: 0, page: 1, items: [] })

	const resolvedOnly = await listPlatformFeedbackForSubmitter({
		db,
		submitterUserId: 'user-a',
		status: 'resolved',
	})
	expect(resolvedOnly.total).toBe(1)
	expect(resolvedOnly.items[0]?.id).toBe(owned.id)
})

test('platform feedback submission quota: fresh, partial, at cap, and window rollover', async () => {
	vi.useFakeTimers()
	try {
		const now = new Date('2026-07-19T12:00:00.000Z')
		vi.setSystemTime(now)
		const nowIso = now.toISOString()
		const { sqlite, db } = createPlatformFeedbackDb()

		expect(
			await getPlatformFeedbackSubmissionQuota({
				db,
				submitterUserId: 'quota-user',
				now: nowIso,
			}),
		).toEqual({
			limit: platformFeedbackSubmissionRateLimit,
			remaining: platformFeedbackSubmissionRateLimit,
			nextSlotAt: null,
		})
		expect(
			buildPlatformFeedbackSubmissionQuota(
				{
					rollingCount: 0,
					effectiveLimit: platformFeedbackSubmissionRateLimit,
					nextSlotCreatedAt: null,
				},
				nowIso,
			),
		).toEqual({
			limit: platformFeedbackSubmissionRateLimit,
			remaining: platformFeedbackSubmissionRateLimit,
			nextSlotAt: null,
		})

		const insertFeedback = sqlite.prepare(
			`INSERT INTO platform_feedback (
				id, submitter_user_id, submitter_username, submitter_email,
				category, summary, details, created_at, updated_at
			) VALUES (?, 'quota-user', 'quota-user', 'quota-user@example.com',
				'friction', 'Feedback', 'Details', ?, ?)`,
		)
		const oldestInWindow = new Date(
			now.getTime() - 6 * 60 * 60 * 1_000,
		).toISOString()
		for (let index = 0; index < 3; index += 1) {
			const createdAt =
				index === 0
					? oldestInWindow
					: new Date(now.getTime() - index * 60 * 1_000).toISOString()
			insertFeedback.run(`partial-${index}`, createdAt, createdAt)
		}
		expect(
			await getPlatformFeedbackSubmissionQuota({
				db,
				submitterUserId: 'quota-user',
				now: nowIso,
			}),
		).toEqual({
			limit: platformFeedbackSubmissionRateLimit,
			remaining: platformFeedbackSubmissionRateLimit - 3,
			nextSlotAt: null,
		})
		const partialList = await listPlatformFeedbackForSubmitter({
			db,
			submitterUserId: 'quota-user',
			now: nowIso,
		})
		expect(partialList.submissionQuota).toEqual({
			limit: platformFeedbackSubmissionRateLimit,
			remaining: platformFeedbackSubmissionRateLimit - 3,
			nextSlotAt: null,
		})

		for (
			let index = 3;
			index < platformFeedbackSubmissionRateLimit;
			index += 1
		) {
			const createdAt = new Date(
				now.getTime() - index * 60 * 1_000,
			).toISOString()
			insertFeedback.run(`capped-${index}`, createdAt, createdAt)
		}
		const nextSlotAt = new Date(
			new Date(oldestInWindow).getTime() + 24 * 60 * 60 * 1_000,
		).toISOString()
		expect(
			await getPlatformFeedbackSubmissionQuota({
				db,
				submitterUserId: 'quota-user',
				now: nowIso,
			}),
		).toEqual({
			limit: platformFeedbackSubmissionRateLimit,
			remaining: 0,
			nextSlotAt,
		})
		expect(
			buildPlatformFeedbackSubmissionQuota(
				{
					rollingCount: platformFeedbackSubmissionRateLimit,
					effectiveLimit: platformFeedbackSubmissionRateLimit,
					nextSlotCreatedAt: oldestInWindow,
				},
				nowIso,
			),
		).toEqual({
			limit: platformFeedbackSubmissionRateLimit,
			remaining: 0,
			nextSlotAt,
		})
		const cappedList = await listPlatformFeedbackForSubmitter({
			db,
			submitterUserId: 'quota-user',
			now: nowIso,
		})
		expect(cappedList.submissionQuota).toEqual({
			limit: platformFeedbackSubmissionRateLimit,
			remaining: 0,
			nextSlotAt,
		})

		const afterOldestAgesOut = new Date(
			new Date(oldestInWindow).getTime() + 24 * 60 * 60 * 1_000 + 1,
		)
		vi.setSystemTime(afterOldestAgesOut)
		const rolled = await getPlatformFeedbackSubmissionQuota({
			db,
			submitterUserId: 'quota-user',
			now: afterOldestAgesOut.toISOString(),
		})
		expect(rolled).toEqual({
			limit: platformFeedbackSubmissionRateLimit,
			remaining: 1,
			nextSlotAt: null,
		})
		const rolledList = await listPlatformFeedbackForSubmitter({
			db,
			submitterUserId: 'quota-user',
			now: afterOldestAgesOut.toISOString(),
		})
		expect(rolledList.submissionQuota).toEqual({
			limit: platformFeedbackSubmissionRateLimit,
			remaining: 1,
			nextSlotAt: null,
		})
	} finally {
		vi.useRealTimers()
	}
})

test('resolve stores submitter-visible resolution note and PR URLs separate from admin_note', async () => {
	const { db } = createPlatformFeedbackDb()
	const submitted = await submit(db, 'user-a', {
		summary: 'Broken save button',
		details: 'Clicking save does nothing.',
	})
	const resolved = await review(
		db,
		submitted.id,
		'admin-a',
		'resolve',
		'Internal triage: assign to setup team.',
		{
			resolutionNote: 'We fixed the save path and shipped it.',
			resolutionPrUrls: [
				'https://github.com/example/repo/pull/1',
				'https://github.com/example/repo/pull/2',
			],
		},
	)
	expect(resolved).toMatchObject({
		didChangeStatus: true,
		feedback: {
			status: 'resolved',
			adminNote: 'Internal triage: assign to setup team.',
			resolutionNote: 'We fixed the save path and shipped it.',
			resolutionPrUrls: [
				'https://github.com/example/repo/pull/1',
				'https://github.com/example/repo/pull/2',
			],
		},
	})

	const forSubmitter = await getPlatformFeedbackForSubmitter({
		db,
		feedbackId: submitted.id,
		submitterUserId: 'user-a',
	})
	expect(forSubmitter).toEqual({
		id: submitted.id,
		category: 'friction',
		summary: 'Broken save button',
		details: 'Clicking save does nothing.',
		status: 'resolved',
		resolutionNote: 'We fixed the save path and shipped it.',
		resolutionPrUrls: [
			'https://github.com/example/repo/pull/1',
			'https://github.com/example/repo/pull/2',
		],
		createdAt: submitted.createdAt,
		updatedAt: expect.any(String),
	})
	expect(JSON.stringify(forSubmitter)).not.toContain(
		'Internal triage: assign to setup team.',
	)
	expect(forSubmitter).not.toHaveProperty('adminNote')

	const adminList = await listPlatformFeedbackForAdmin({
		db,
		status: 'resolved',
	})
	expect(adminList.items[0]).toMatchObject({
		id: submitted.id,
		resolutionNote: resolved.feedback.resolutionNote,
		resolutionPrUrls: resolved.feedback.resolutionPrUrls,
	})

	const listed = await listPlatformFeedbackForSubmitter({
		db,
		submitterUserId: 'user-a',
		status: 'resolved',
	})
	expect(listed.items[0]).toMatchObject({
		id: submitted.id,
		resolutionNote: 'We fixed the save path and shipped it.',
		resolutionPrUrls: [
			'https://github.com/example/repo/pull/1',
			'https://github.com/example/repo/pull/2',
		],
	})
	expect(JSON.stringify(listed.items)).not.toContain(
		'Internal triage: assign to setup team.',
	)
})

test('dismiss stores resolution_note for the submitter without leaking admin_note', async () => {
	const { db } = createPlatformFeedbackDb()
	const submitted = await submit(db, 'user-a', {
		summary: 'Want a purple theme',
		details: 'Please add purple.',
	})
	const dismissed = await review(
		db,
		submitted.id,
		'admin-a',
		'dismiss',
		'Out of brand guidelines; do not mention this.',
		{
			resolutionNote:
				'We are not planning a purple theme, but thanks for asking.',
		},
	)
	expect(dismissed.feedback).toMatchObject({
		status: 'dismissed',
		adminNote: 'Out of brand guidelines; do not mention this.',
		resolutionNote:
			'We are not planning a purple theme, but thanks for asking.',
		resolutionPrUrls: [],
	})
	const forSubmitter = await getPlatformFeedbackForSubmitter({
		db,
		feedbackId: submitted.id,
		submitterUserId: 'user-a',
	})
	expect(forSubmitter).toMatchObject({
		status: 'dismissed',
		resolutionNote:
			'We are not planning a purple theme, but thanks for asking.',
		resolutionPrUrls: [],
	})
	expect(JSON.stringify(forSubmitter)).not.toContain('Out of brand guidelines')
	expect(forSubmitter).not.toHaveProperty('adminNote')
})

test('another user cannot read someone else resolution fields', async () => {
	const { db } = createPlatformFeedbackDb()
	const owned = await submit(db, 'user-a')
	await review(db, owned.id, 'admin-a', 'resolve', 'secret admin note', {
		resolutionNote: 'Shipped a clearer setup flow.',
		resolutionPrUrls: ['https://github.com/example/repo/pull/9'],
	})
	expect(
		await getPlatformFeedbackForSubmitter({
			db,
			feedbackId: owned.id,
			submitterUserId: 'user-b',
		}),
	).toBeNull()
	const listed = await listPlatformFeedbackForSubmitter({
		db,
		submitterUserId: 'user-b',
	})
	expect(listed.total).toBe(0)
	expect(listed.items).toEqual([])
})

test('triage and terminal no-ops ignore invalid resolution fields without validating them', async () => {
	const { db } = createPlatformFeedbackDb()
	const submitted = await submit(db, 'user-a')
	const triaged = await updatePlatformFeedbackForAdmin({
		db,
		feedbackId: submitted.id,
		reviewerUserId: 'admin-a',
		action: 'triage',
		adminNote: 'Keep triage moving.',
		resolutionNote: 'x'.repeat(2_001),
		resolutionPrUrls: ['http://example.com/not-https'],
	})
	expect(triaged).toMatchObject({
		didChangeStatus: true,
		feedback: {
			status: 'triaged',
			adminNote: 'Keep triage moving.',
			resolutionNote: null,
			resolutionPrUrls: [],
		},
	})
	const resolved = await review(
		db,
		submitted.id,
		'admin-a',
		'resolve',
		undefined,
		{
			resolutionNote: 'Shipped.',
			resolutionPrUrls: ['https://example.com/pull/1'],
		},
	)
	expect(resolved.feedback.resolutionNote).toBe('Shipped.')
	const noop = await updatePlatformFeedbackForAdmin({
		db,
		feedbackId: submitted.id,
		reviewerUserId: 'admin-b',
		action: 'resolve',
		resolutionNote: 'Shipped.',
		resolutionPrUrls: ['https://example.com/pull/1'],
	})
	expect(noop).toMatchObject({
		didChangeStatus: false,
		feedback: {
			status: 'resolved',
			resolutionNote: 'Shipped.',
			resolutionPrUrls: ['https://example.com/pull/1'],
		},
	})
	await expect(
		updatePlatformFeedbackForAdmin({
			db,
			feedbackId: submitted.id,
			reviewerUserId: 'admin-b',
			action: 'resolve',
			resolutionNote: 'A different note.',
		}),
	).rejects.toThrow(/already resolved.*follow_up/)
	await expect(
		updatePlatformFeedbackForAdmin({
			db,
			feedbackId: submitted.id,
			reviewerUserId: 'admin-b',
			action: 'resolve',
			resolutionPrUrls: ['https://example.com/pull/2'],
		}),
	).rejects.toThrow(/already resolved.*follow_up/)
	await expect(
		updatePlatformFeedbackForAdmin({
			db,
			feedbackId: submitted.id,
			reviewerUserId: 'admin-b',
			action: 'resolve',
			resolutionNote: 'x'.repeat(2_001),
		}),
	).rejects.toThrow(/at most 2000/)
	const unchanged = await getPlatformFeedbackForAdmin({
		db,
		feedbackId: submitted.id,
	})
	expect(unchanged).toMatchObject({
		resolutionNote: 'Shipped.',
		resolutionPrUrls: ['https://example.com/pull/1'],
		resolutionHistory: [],
	})
})

test('follow-ups store a new outcome note on closed feedback and keep history', async () => {
	const { db } = createPlatformFeedbackDb()
	const submitted = await submit(db, 'user-a')
	await expect(
		recordPlatformFeedbackFollowUpForAdmin({
			db,
			feedbackId: submitted.id,
			reviewerUserId: 'admin-a',
			resolutionNote: 'Too early.',
		}),
	).rejects.toThrow(/status "open".*Resolve or dismiss it first/)
	const resolved = await review(
		db,
		submitted.id,
		'admin-a',
		'resolve',
		undefined,
		{
			resolutionNote: 'Shipped.',
			resolutionPrUrls: ['https://example.com/pull/1'],
		},
	)
	await expect(
		recordPlatformFeedbackFollowUpForAdmin({
			db,
			feedbackId: submitted.id,
			reviewerUserId: 'admin-a',
			resolutionNote: '   ',
		}),
	).rejects.toThrow(/non-empty user_message/)
	const first = await recordPlatformFeedbackFollowUpForAdmin({
		db,
		feedbackId: submitted.id,
		reviewerUserId: 'admin-b',
		resolutionNote: 'Follow-up: also fixed on mobile.',
	})
	expect(first).toMatchObject({
		didChange: true,
		feedback: {
			status: 'resolved',
			reviewedByUserId: 'admin-b',
			resolutionNote: 'Follow-up: also fixed on mobile.',
			resolutionPrUrls: ['https://example.com/pull/1'],
			resolutionHistory: [
				{
					note: 'Shipped.',
					prUrls: ['https://example.com/pull/1'],
					recordedAt: resolved.feedback.reviewedAt,
				},
			],
		},
	})
	const retry = await recordPlatformFeedbackFollowUpForAdmin({
		db,
		feedbackId: submitted.id,
		reviewerUserId: 'admin-b',
		resolutionNote: 'Follow-up: also fixed on mobile.',
	})
	expect(retry.didChange).toBe(false)
	expect(retry.feedback.updatedAt).toBe(first.feedback.updatedAt)
	expect(retry.followUp).toEqual(first.followUp)
	const adminNoteOnly = await recordPlatformFeedbackFollowUpForAdmin({
		db,
		feedbackId: submitted.id,
		reviewerUserId: 'admin-b',
		adminNote: 'Internal only.',
		resolutionNote: 'Follow-up: also fixed on mobile.',
	})
	expect(adminNoteOnly.feedback.adminNote).toBe('Internal only.')
	expect(adminNoteOnly.followUp.version).toBe(first.followUp.version)
	expect(retry.feedback.resolutionHistory).toHaveLength(1)
	const second = await recordPlatformFeedbackFollowUpForAdmin({
		db,
		feedbackId: submitted.id,
		reviewerUserId: 'admin-b',
		resolutionNote: 'Follow-up two.',
		resolutionPrUrls: [],
	})
	expect(second.feedback).toMatchObject({
		resolutionNote: 'Follow-up two.',
		resolutionPrUrls: [],
	})
	expect(second.followUp).toMatchObject({
		note: 'Follow-up two.',
		prUrls: [],
	})
	expect(second.followUp.version).not.toBe(first.followUp.version)
	expect(second.feedback.resolutionHistory.map((entry) => entry.note)).toEqual([
		'Shipped.',
		'Follow-up: also fixed on mobile.',
	])
})

test('resolution PR URL validation rejects non-https, oversize lists, and overlong entries', async () => {
	const { db } = createPlatformFeedbackDb()
	const submitted = await submit(db, 'user-a')
	await expect(
		review(db, submitted.id, 'admin-a', 'resolve', undefined, {
			resolutionPrUrls: ['http://example.com/pull/1'],
		}),
	).rejects.toThrow(/https only/)
	await expect(
		review(db, submitted.id, 'admin-a', 'resolve', undefined, {
			resolutionPrUrls: ['not a url'],
		}),
	).rejects.toThrow(/not a valid URL/)
	await expect(
		review(db, submitted.id, 'admin-a', 'resolve', undefined, {
			resolutionPrUrls: Array.from(
				{ length: 6 },
				(_, index) => `https://example.com/pull/${index}`,
			),
		}),
	).rejects.toThrow(/at most 5/)
	await expect(
		review(db, submitted.id, 'admin-a', 'resolve', undefined, {
			resolutionPrUrls: [`https://example.com/${'a'.repeat(2_100)}`],
		}),
	).rejects.toThrow(/at most 2048/)
	expect(
		await getPlatformFeedbackForAdmin({ db, feedbackId: submitted.id }),
	).toMatchObject({
		status: 'open',
		resolutionNote: null,
		resolutionPrUrls: [],
	})
})

function readFeedbackRow(sqlite: DatabaseSync, feedbackId: string) {
	return sqlite
		.prepare(`SELECT * FROM platform_feedback WHERE id = ?`)
		.get(feedbackId)
}

test('admin reopen moves resolved and dismissed feedback to triaged and records actor, server time, and note in reopen_history', async () => {
	const { db } = createPlatformFeedbackDb()
	const resolvedSubmission = await submit(db, 'user-a')
	const dismissedSubmission = await submit(db, 'user-a')
	const resolved = await review(
		db,
		resolvedSubmission.id,
		'admin-a',
		'resolve',
		'Closed after deploy.',
		{
			resolutionNote: 'Shipped.',
			resolutionPrUrls: ['https://example.com/pull/1'],
		},
	)
	await review(db, dismissedSubmission.id, 'admin-a', 'dismiss')

	vi.useFakeTimers({ toFake: ['Date'] })
	try {
		vi.setSystemTime(new Date('2026-11-07T16:30:00.000Z'))
		const reopened = await review(
			db,
			resolvedSubmission.id,
			'admin-b',
			'triage',
			'  Regressed after the last deploy.  ',
		)
		expect(reopened).toMatchObject({
			previousStatus: 'resolved',
			didChangeStatus: true,
			feedback: {
				status: 'triaged',
				reviewedByUserId: 'admin-b',
				reviewedAt: '2026-11-07T16:30:00.000Z',
				adminNote: 'Regressed after the last deploy.',
				resolutionNote: null,
				resolutionPrUrls: [],
				resolutionHistory: [
					{
						note: 'Shipped.',
						prUrls: ['https://example.com/pull/1'],
						recordedAt: resolved.feedback.reviewedAt,
					},
				],
				reopenHistory: [
					{
						fromStatus: 'resolved',
						toStatus: 'triaged',
						note: 'Regressed after the last deploy.',
						actorUserId: 'admin-b',
						recordedAt: '2026-11-07T16:30:00.000Z',
					},
				],
			},
		})

		vi.setSystemTime(new Date('2026-11-07T16:31:00.000Z'))
		const retry = await review(
			db,
			resolvedSubmission.id,
			'admin-b',
			'triage',
			'Regressed after the last deploy.',
		)
		expect(retry.didChangeStatus).toBe(false)
		expect(retry.feedback.updatedAt).toBe('2026-11-07T16:30:00.000Z')
		expect(retry.feedback.reopenHistory).toHaveLength(1)

		const reopenedDismissed = await review(
			db,
			dismissedSubmission.id,
			'admin-c',
			'triage',
			'Dismissed by mistake.',
		)
		expect(reopenedDismissed).toMatchObject({
			previousStatus: 'dismissed',
			didChangeStatus: true,
			feedback: {
				status: 'triaged',
				adminNote: 'Dismissed by mistake.',
				resolutionHistory: [],
				reopenHistory: [
					{
						fromStatus: 'dismissed',
						toStatus: 'triaged',
						note: 'Dismissed by mistake.',
						actorUserId: 'admin-c',
						recordedAt: '2026-11-07T16:31:00.000Z',
					},
				],
			},
		})

		vi.setSystemTime(new Date('2026-11-07T17:00:00.000Z'))
		await review(db, resolvedSubmission.id, 'admin-a', 'resolve', undefined, {
			resolutionNote: 'Fixed again.',
		})
		vi.setSystemTime(new Date('2026-11-07T18:00:00.000Z'))
		const secondReopen = await review(
			db,
			resolvedSubmission.id,
			'admin-a',
			'triage',
			'Second regression.',
		)
		expect(
			secondReopen.feedback.reopenHistory.map((entry) => [
				entry.note,
				entry.actorUserId,
				entry.recordedAt,
			]),
		).toEqual([
			[
				'Regressed after the last deploy.',
				'admin-b',
				'2026-11-07T16:30:00.000Z',
			],
			['Second regression.', 'admin-a', '2026-11-07T18:00:00.000Z'],
		])
		expect(
			secondReopen.feedback.resolutionHistory.map((entry) => entry.note),
		).toEqual(['Shipped.', 'Fixed again.'])
	} finally {
		vi.useRealTimers()
	}

	const submitterView = await getPlatformFeedbackForSubmitter({
		db,
		feedbackId: resolvedSubmission.id,
		submitterUserId: 'user-a',
	})
	expect(submitterView).toMatchObject({
		status: 'triaged',
		resolutionNote: null,
	})
	expect(JSON.stringify(submitterView)).not.toMatch(/regression|reopen|admin-/i)
	const submitterList = await listPlatformFeedbackForSubmitter({
		db,
		submitterUserId: 'user-a',
	})
	expect(JSON.stringify(submitterList.items)).not.toMatch(
		/regression|reopen|mistake|admin-/i,
	)
})

test('admin reopen refuses a missing, empty, or whitespace-only note without changing the record', async () => {
	const { sqlite, db } = createPlatformFeedbackDb()
	const resolvedSubmission = await submit(db, 'user-a')
	const dismissedSubmission = await submit(db, 'user-a')
	await review(db, resolvedSubmission.id, 'admin-a', 'resolve', 'Kept note.', {
		resolutionNote: 'Shipped.',
	})
	await review(db, dismissedSubmission.id, 'admin-a', 'dismiss')
	for (const feedbackId of [resolvedSubmission.id, dismissedSubmission.id]) {
		const before = readFeedbackRow(sqlite, feedbackId)
		for (const adminNote of [undefined, '', '   \n\t ']) {
			await expect(
				review(db, feedbackId, 'admin-b', 'triage', adminNote),
			).rejects.toSatisfy(
				(error: unknown) =>
					error instanceof PlatformFeedbackReopenError &&
					/needs a non-empty admin_note.*Nothing was changed/.test(
						error.message,
					),
			)
		}
		expect(readFeedbackRow(sqlite, feedbackId)).toEqual(before)
	}
})

test('terminal changes other than a reopen to triaged stay refused', async () => {
	const { sqlite, db } = createPlatformFeedbackDb()
	const resolvedSubmission = await submit(db, 'user-a')
	const dismissedSubmission = await submit(db, 'user-a')
	await review(db, resolvedSubmission.id, 'admin-a', 'resolve')
	await review(db, dismissedSubmission.id, 'admin-a', 'dismiss')
	const cases = [
		[resolvedSubmission.id, 'dismiss'],
		[dismissedSubmission.id, 'resolve'],
	] as const
	for (const [feedbackId, action] of cases) {
		const before = readFeedbackRow(sqlite, feedbackId)
		await expect(
			review(db, feedbackId, 'admin-b', action, 'A note does not unlock this.'),
		).rejects.toSatisfy(
			(error: unknown) =>
				error instanceof PlatformFeedbackInvalidTransitionError &&
				/Terminal feedback cannot change to another status/.test(error.message),
		)
		expect(readFeedbackRow(sqlite, feedbackId)).toEqual(before)
	}
})

test('admin reopen refuses past the reopen_history cap instead of dropping entries', async () => {
	const { sqlite, db } = createPlatformFeedbackDb()
	const submitted = await submit(db, 'user-a')
	await review(db, submitted.id, 'admin-a', 'resolve')
	const fullHistory = JSON.stringify(
		Array.from({ length: platformFeedbackReopenHistoryMaxEntries }, (_, i) => ({
			from_status: 'resolved',
			to_status: 'triaged',
			note: `Reopen ${i}`,
			actor_user_id: 'admin-a',
			recorded_at: `2026-11-01T00:00:${String(i).padStart(2, '0')}.000Z`,
		})),
	)
	sqlite
		.prepare(`UPDATE platform_feedback SET reopen_history = ? WHERE id = ?`)
		.run(fullHistory, submitted.id)
	const before = readFeedbackRow(sqlite, submitted.id)
	await expect(
		review(db, submitted.id, 'admin-b', 'triage', 'One more reopen.'),
	).rejects.toThrow(PlatformFeedbackReopenError)
	expect(readFeedbackRow(sqlite, submitted.id)).toEqual(before)
})

test('concurrent admin reopens record exactly one reopen_history entry', async () => {
	const { db } = createPlatformFeedbackDb()
	const submitted = await submit(db, 'user-a')
	await review(db, submitted.id, 'admin-a', 'resolve')
	const results = await Promise.all([
		review(db, submitted.id, 'admin-a', 'triage', 'Reopen from admin A.'),
		review(db, submitted.id, 'admin-b', 'triage', 'Reopen from admin B.'),
	])
	expect(results.filter((result) => result.didChangeStatus)).toHaveLength(1)
	const stored = await getPlatformFeedbackForAdmin({
		db,
		feedbackId: submitted.id,
	})
	expect(stored?.status).toBe('triaged')
	expect(stored?.reopenHistory).toHaveLength(1)
})
