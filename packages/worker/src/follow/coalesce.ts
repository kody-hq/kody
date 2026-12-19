import {
	followPushMaxCommits,
	followPushWindowMs,
	type FollowPushCommit,
	type FollowPushPending,
	type FollowPushWindow,
	type FollowTargetKind,
} from './types.ts'

export type FollowPushIngress = {
	before: string
	after: string
	ref: string
	commits: Array<FollowPushCommit>
	totalCommitsCount: number
	at: string
}

export type FollowPushMerge =
	| { action: 'unchanged'; pending: FollowPushPending }
	| { action: 'merge'; pending: FollowPushPending }
	| {
			action: 'replace'
			expired: FollowPushPending
			pending: FollowPushPending
			deferred: FollowPushPending
	  }

function followPushWindowOpen(windowStartedAt: string, now: Date) {
	const started = Date.parse(windowStartedAt)
	if (!Number.isFinite(started)) return false
	return now.getTime() - started < followPushWindowMs
}

/**
 * One pending row per target. Pushes inside the open five-minute window
 * collapse: `before` stays the first parent, `after` moves to the newest
 * tip by ingress time, and at most {@link followPushMaxCommits} commits are
 * kept (newest). A stale webhook still appends its commits and bumps
 * `total_commits_count`, but it does not move `after` backward. A push
 * after the window expires starts a new row; the caller flushes the expired
 * snapshot first. After a partial delivery, freeze that snapshot and merge
 * new arrivals into one bounded successor until maintenance promotes it.
 */
export function mergeFollowPushWindow(input: {
	targetKind: FollowTargetKind
	targetId: string
	existing: FollowPushPending | null
	incoming: FollowPushIngress
	/**
	 * Wall clock for open/close and for `windowStartedAt` on a fresh window.
	 * Tip ordering and stored `updatedAt` still use webhook event time so a
	 * late older push does not move `after` backward. Compare-and-swap uses
	 * `revision`, which the DB increments on every successful write.
	 */
	now: Date
}): FollowPushMerge {
	const { existing, incoming } = input
	if (
		existing &&
		existing.afterCommit === incoming.after &&
		existing.ref === incoming.ref &&
		existing.updatedAt === incoming.at
	) {
		// A redelivery of the last push must not start the successor.
		return { action: 'unchanged', pending: existing }
	}
	if (
		existing &&
		(existing.successor ||
			(!existing.deliveryStarted &&
				followPushWindowOpen(existing.windowStartedAt, input.now)))
	) {
		const window = existing.successor ?? existing
		if (window.afterCommit === incoming.after && window.ref === incoming.ref) {
			return { action: 'unchanged', pending: existing }
		}
		const next = appendPush(window, incoming)
		return {
			action: 'merge',
			pending: existing.successor
				? { ...existing, successor: next }
				: { ...existing, ...next },
		}
	}
	// A webhook started before maintenance can carry a stale receipt time.
	// Keep the successor distinct from the window already being delivered.
	const earliest = existing?.deliveryStarted
		? Date.parse(existing.windowStartedAt) + followPushWindowMs
		: Number.NaN
	const fresh: FollowPushWindow = {
		// Wall clock: a delayed burst must still coalesce for five minutes from
		// first receipt, not from the webhook's older event timestamp.
		windowStartedAt: (earliest > input.now.getTime()
			? new Date(earliest)
			: input.now
		).toISOString(),
		beforeCommit: incoming.before,
		afterCommit: incoming.after,
		ref: incoming.ref,
		commits: capCommits(incoming.commits),
		totalCommitsCount: incoming.totalCommitsCount,
		updatedAt: incoming.at,
	}
	const pending = {
		...fresh,
		targetKind: input.targetKind,
		targetId: input.targetId,
		// Insert starts at 0; upsert increments on later conflict updates.
		revision: 0,
		// Assigned by the DB insert; a fresh window has no identity yet.
		generation: '',
	}
	if (!existing) return { action: 'merge', pending }
	return {
		action: 'replace',
		expired: existing,
		pending,
		deferred: { ...existing, successor: fresh },
	}
}

function appendPush(
	window: FollowPushWindow,
	incoming: FollowPushIngress,
): FollowPushWindow {
	const incomingIsCurrent = incoming.at >= window.updatedAt
	return {
		...window,
		afterCommit: incomingIsCurrent ? incoming.after : window.afterCommit,
		ref: incomingIsCurrent ? incoming.ref : window.ref,
		commits: capCommits([...window.commits, ...incoming.commits]),
		totalCommitsCount: window.totalCommitsCount + incoming.totalCommitsCount,
		updatedAt: incomingIsCurrent ? incoming.at : window.updatedAt,
	}
}

function capCommits(commits: Array<FollowPushCommit>) {
	if (commits.length <= followPushMaxCommits) return commits
	return commits.slice(commits.length - followPushMaxCommits)
}

export function followPushCommitsTruncated(pending: FollowPushPending) {
	return pending.totalCommitsCount > pending.commits.length
}
