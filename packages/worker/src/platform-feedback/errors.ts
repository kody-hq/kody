import type { PlatformFeedbackAction, PlatformFeedbackStatus } from './types.ts'

export class PlatformFeedbackDispatchCancelledError extends Error {
	readonly feedbackId: string

	constructor(feedbackId: string) {
		super(
			`Platform feedback "${feedbackId}" was deleted before notification dispatch.`,
		)
		this.name = 'PlatformFeedbackDispatchCancelledError'
		this.feedbackId = feedbackId
	}
}

export class PlatformFeedbackNotFoundError extends Error {
	constructor(feedbackId: string) {
		super(`Platform feedback "${feedbackId}" was not found.`)
		this.name = 'PlatformFeedbackNotFoundError'
	}
}

export class PlatformFeedbackInvalidTransitionError extends Error {
	constructor(input: {
		feedbackId: string
		status: PlatformFeedbackStatus
		action: PlatformFeedbackAction
	}) {
		super(
			`Cannot ${input.action} platform feedback "${input.feedbackId}" from status "${input.status}". Terminal feedback cannot change to another status; the only allowed change is a reopen to "triaged" (action "triage" with a non-empty admin_note).`,
		)
		this.name = 'PlatformFeedbackInvalidTransitionError'
	}
}

export class PlatformFeedbackConcurrentUpdateError extends Error {
	constructor(feedbackId: string) {
		super(
			`Platform feedback "${feedbackId}" changed concurrently. Read it again and retry the requested action.`,
		)
		this.name = 'PlatformFeedbackConcurrentUpdateError'
	}
}

/** A follow-up outcome note was requested but cannot be stored as asked. */
export class PlatformFeedbackFollowUpError extends Error {
	constructor(message: string) {
		super(message)
		this.name = 'PlatformFeedbackFollowUpError'
	}
}

/** A reopen of resolved/dismissed feedback was refused before any write. */
export class PlatformFeedbackReopenError extends Error {
	constructor(message: string) {
		super(message)
		this.name = 'PlatformFeedbackReopenError'
	}
}

const platformFeedbackUrgentSupportNote =
	'For urgent issues, email support@kody.codes.'

export class PlatformFeedbackSubmissionRateLimitError extends Error {
	readonly limit: number
	readonly retryAfterSeconds: number

	constructor(limit: number, retryAfterSeconds: number) {
		super(
			`Platform feedback is limited to ${limit} submissions per rolling 24 hours. Retry after ${retryAfterSeconds} seconds. ${platformFeedbackUrgentSupportNote}`,
		)
		this.name = 'PlatformFeedbackSubmissionRateLimitError'
		this.limit = limit
		this.retryAfterSeconds = retryAfterSeconds
	}
}

export class PlatformFeedbackActiveQueueLimitError extends Error {
	constructor(limit: number) {
		super(
			`You already have ${limit} active platform feedback submissions (open, triaged, or in progress). Wait for some to be resolved or dismissed before submitting more. ${platformFeedbackUrgentSupportNote}`,
		)
		this.name = 'PlatformFeedbackActiveQueueLimitError'
	}
}

export class PlatformFeedbackSubmissionConflictError extends Error {
	constructor() {
		super(
			`Platform feedback submission limits changed concurrently. Retry the submission. ${platformFeedbackUrgentSupportNote}`,
		)
		this.name = 'PlatformFeedbackSubmissionConflictError'
	}
}

export type PlatformFeedbackDomainError =
	| PlatformFeedbackNotFoundError
	| PlatformFeedbackInvalidTransitionError
	| PlatformFeedbackConcurrentUpdateError
	| PlatformFeedbackFollowUpError
	| PlatformFeedbackReopenError
	| PlatformFeedbackSubmissionRateLimitError
	| PlatformFeedbackActiveQueueLimitError
	| PlatformFeedbackSubmissionConflictError

export function isPlatformFeedbackDomainError(
	error: unknown,
): error is PlatformFeedbackDomainError {
	return (
		error instanceof PlatformFeedbackNotFoundError ||
		error instanceof PlatformFeedbackInvalidTransitionError ||
		error instanceof PlatformFeedbackConcurrentUpdateError ||
		error instanceof PlatformFeedbackFollowUpError ||
		error instanceof PlatformFeedbackReopenError ||
		error instanceof PlatformFeedbackSubmissionRateLimitError ||
		error instanceof PlatformFeedbackActiveQueueLimitError ||
		error instanceof PlatformFeedbackSubmissionConflictError
	)
}
