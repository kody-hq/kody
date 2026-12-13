import { McpCallerError } from '#worker/errors/caller-error.ts'
export class CommunityActionError extends McpCallerError {
	constructor(message: string, options?: { retryAfterSeconds?: number }) {
		super(message, options)
		this.name = 'CommunityActionError'
	}
}

/**
 * User-facing copy when a community fork/install dies on isolate memory,
 * CPU reset, or Artifacts `MEMORY_LIMIT`. The listing is unchanged: no
 * fork row, no increment. Keep internals on the cause / Sentry, not here.
 */
export const communityForkResourceLimitMessage =
	'This package is too large to finish forking. Nothing was copied into your account, and the listing fork count did not change. Try again in a moment.'

export class CommunityForkResourceLimitError extends Error {
	override readonly name = 'CommunityForkResourceLimitError'

	constructor(cause?: unknown) {
		super(
			communityForkResourceLimitMessage,
			cause === undefined ? undefined : { cause },
		)
	}
}

export class CommunityActivityDispatchCancelledError extends Error {
	readonly kind: string
	readonly activityId: string

	constructor(input: { kind: string; activityId: string }) {
		super(
			`Community ${input.kind} activity "${input.activityId}" no longer exists.`,
		)
		this.name = 'CommunityActivityDispatchCancelledError'
		this.kind = input.kind
		this.activityId = input.activityId
	}
}

export class CommunityListingPublishedDispatchCancelledError extends Error {
	readonly listingId: string

	constructor(listingId: string) {
		super(
			`Catalog entry "${listingId}" is no longer active for published-event dispatch.`,
		)
		this.name = 'CommunityListingPublishedDispatchCancelledError'
		this.listingId = listingId
	}
}

const communityForkInProgressRetryAfterSeconds = 15

/**
 * Another request is still creating a fork of this listing for the same
 * account. Nothing new was started; the in-flight fork shows up when it
 * finishes.
 */
export class CommunityForkInProgressError extends CommunityActionError {
	readonly startedAt: string | null
	constructor(startedAt: string | null) {
		super(
			'A fork of this listing into this account is already in progress, so a second fork was not started. It shows up in your packages when it finishes (usually within a minute). Check again shortly instead of forking again.',
			{ retryAfterSeconds: communityForkInProgressRetryAfterSeconds },
		)
		this.name = 'CommunityForkInProgressError'
		this.startedAt = startedAt
	}
}

/**
 * This request's fork claim was taken over (lease expired without renewal, or
 * another holder won). Stop before creating a second fork of the same listing.
 */
export class CommunityForkClaimLostError extends CommunityActionError {
	constructor() {
		super(
			'The fork claim for this listing was lost before the fork finished, so creation stopped to avoid a duplicate. Try forking again.',
		)
		this.name = 'CommunityForkClaimLostError'
	}
}
