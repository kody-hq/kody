import type { CloudflareArtifactsRepoEvent } from '#worker/repo/artifacts-events.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import { mergeFollowPushWindow, type FollowPushIngress } from './coalesce.ts'
import { deliverFollowRecords } from './deliver.ts'
import {
	getFollowPushPending,
	hasAppDb,
	hasActivePushFollow,
	listFollowPushRecipients,
	recordFollowPushFailure,
	saveFollowPushOutcome,
	settleFollowPushWindow,
	upsertFollowPushPending,
} from './repo.ts'
import type { FollowPushPending, FollowTargetKind } from './types.ts'

const followPushCoalesceAttempts = 5

/**
 * Record a default-branch push into the target's five-minute window.
 * No follows means no row. Save the new push before flushing an expired
 * window so a failed or interrupted delivery leaves both windows recoverable.
 * A compare-and-swap miss before saving re-reads and merges the new push.
 */
export async function recordFollowDefaultBranchPush(input: {
	env: Env
	source: EntitySourceRow
	event: Extract<
		CloudflareArtifactsRepoEvent,
		{ type: 'cf.artifacts.repo.pushed' }
	>
	/** Wall clock for window open/close. Tests may pin this. */
	now?: Date
}): Promise<void> {
	if (!hasAppDb(input.env.APP_DB)) return
	const targetKind = followTargetKindForEntity(input.source.entity_kind)
	if (!targetKind) return
	if (
		!(await hasActivePushFollow(
			input.env.APP_DB,
			targetKind,
			input.source.entity_id,
		))
	)
		return
	const incoming = ingressFromEvent(input.event)
	for (let attempt = 0; attempt < followPushCoalesceAttempts; attempt += 1) {
		const wrote = await coalesceOneFollowPush({
			env: input.env,
			targetKind,
			targetId: input.source.entity_id,
			incoming,
			now: input.now ?? new Date(),
		})
		if (wrote) return
	}
	console.error('follow-push-coalesce-contended', input.source.entity_id)
}

async function coalesceOneFollowPush(input: {
	env: Env
	targetKind: FollowTargetKind
	targetId: string
	incoming: ReturnType<typeof ingressFromEvent>
	now: Date
}): Promise<boolean> {
	const existing = await getFollowPushPending(input.env.APP_DB, {
		targetKind: input.targetKind,
		targetId: input.targetId,
	})
	const merged = mergeFollowPushWindow({
		targetKind: input.targetKind,
		targetId: input.targetId,
		existing,
		incoming: input.incoming,
		// Wall clock: delayed webhooks must not reopen a flushed window.
		now: input.now,
	})
	const expected = existing
		? { revision: existing.revision, generation: existing.generation }
		: null
	switch (merged.action) {
		case 'unchanged':
			return true
		case 'merge':
			return await upsertFollowPushPending(
				input.env.APP_DB,
				merged.pending,
				expected,
				input.incoming,
			)
		case 'replace': {
			const db = input.env.APP_DB
			if (
				!(await upsertFollowPushPending(
					db,
					merged.deferred,
					merged.expired,
					input.incoming,
				))
			) {
				return false
			}
			await settleFollowPushWindow(
				db,
				{
					...merged.deferred,
					revision: merged.expired.revision + 1,
					deliveryStarted: true,
					audienceCaptured: true,
				},
				(pending) => flushPendingWindow({ env: input.env, pending }),
			)
			return true
		}
		default: {
			const exhaustive: never = merged
			throw new Error(`Unhandled follow push merge: ${String(exhaustive)}`)
		}
	}
}

export async function flushPendingWindow(input: {
	env: Env
	pending: FollowPushPending
}): Promise<boolean> {
	try {
		const db = input.env.APP_DB
		const now = new Date()
		const pageSize = 20
		let after = ''
		let complete = true
		while (true) {
			const page = await listFollowPushRecipients(
				db,
				input.pending,
				after,
				pageSize,
			)
			for (const { follow, pushed } of page) {
				after = follow.id
				const result = await deliverFollowRecords({
					env: input.env,
					follows: [follow],
					now,
					pushed,
				})
				if (result === 'handler_failed') {
					if (!(await recordFollowPushFailure(db, pushed, follow)))
						complete = false
				} else if (result === 'retry') complete = false
				else await saveFollowPushOutcome(db, pushed, follow, 'done')
			}
			if (page.length < pageSize) return complete
		}
	} catch (error) {
		console.error('follow-push-flush-failed', input.pending.targetId, error)
		return false
	}
}

function followTargetKindForEntity(
	kind: EntitySourceRow['entity_kind'],
): FollowTargetKind | null {
	switch (kind) {
		case 'package':
		case 'repo':
			return kind
		default: {
			const exhaustive: never = kind
			throw new Error(`Unsupported entity kind: ${exhaustive}`)
		}
	}
}

function ingressFromEvent(
	event: Extract<
		CloudflareArtifactsRepoEvent,
		{ type: 'cf.artifacts.repo.pushed' }
	>,
): FollowPushIngress {
	return {
		before: event.payload.before,
		after: event.payload.after,
		ref: event.payload.ref,
		totalCommitsCount: event.payload.totalCommitsCount,
		at: event.metadata.eventTimestamp,
		commits: event.payload.commits.map((commit) => ({
			id: commit.id,
			message: commit.message,
			message_truncated: commit.messageTruncated,
			timestamp: commit.timestamp,
			author: commit.author,
			committer: commit.committer,
			parents: commit.parents,
		})),
	}
}
