import { parseListingOwnerUsername } from '#universal/community-links.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { deliverCommunityForkUpstreamUpdatedAlias } from '#worker/community/fork-upstream-updated-package-subscriptions.ts'
import type { CommunityListingRelease } from '#worker/community/fork-upstream-updated-subscription-event.ts'
import { getCommunityPackageHref } from '#worker/community/package-url.ts'
import {
	getActiveCommunityListingWithPublisherUsername,
	listCommunityForksByListingId,
} from '#worker/community/repo.ts'
import {
	loadMatchingPackageSubscriptions,
	type LoadedPackageSubscription,
} from '#worker/package-invocations/admin-package-subscriptions.ts'
import { packageEventFiltersMatchPayload } from '#worker/package-invocations/subscription-dispatch.ts'
import { invokePackageSubscription } from '#worker/package-invocations/service.ts'
import {
	loadFollowTargetSnapshot,
	resolveFollowDeliveryAccess,
} from './access.ts'
import {
	buildFollowPublishedEvent,
	buildFollowPushedEvent,
	followPublishedEventId,
	followPushedEventId,
} from './events.ts'
import {
	insertFollowRecentUpdate,
	isFollowDeliveryCurrent,
	markFollowDeliverySkip,
	pauseFollow,
	pinFollowPushName,
	saveFollowPushOutcome,
} from './repo.ts'
import type { FollowRecentUpdateDetail } from '#universal/follows.ts'
import {
	followPublishedTopic,
	followPushedTopic,
	followZeroCreditsSkipReason,
	type FollowPushPending,
	type FollowRecord,
} from './types.ts'

const followSubscriptionActorTokenId = 'internal:follow-subscriptions'

export type FollowPublishedDelivery = {
	previousCommit: string | null
	publishedCommit: string
	publishedAt: string
}

export type FollowDeliveryHooks = {
	loadTarget?: typeof loadFollowTargetSnapshot
	resolveAccess?: typeof resolveFollowDeliveryAccess
	loadSubscriptions?: (input: {
		env: Env
		userId: string
		topic: string
		payload: Record<string, unknown>
	}) => Promise<
		| Array<LoadedPackageSubscription>
		| {
				subscriptions: Array<LoadedPackageSubscription>
				discoveryErrors: Array<unknown>
		  }
	>
	invoke?: typeof invokePackageSubscription
}

/**
 * Deliver `follow.published` or `follow.pushed` to active follows that chose
 * that event. Lost create-level access pauses the row. Push without `package:read`
 * (or org-wide `package:read` for a plain repo) is skipped and the follow
 * stays active. A 429 from invocation is recorded as `zero_credits` and
 * does not throw. An event no enabled package subscription handles is stored
 * as a Recent update for the follow (no credits), after the access recheck.
 * A failed Recent update write keeps a pending push window open for retry.
 * The push flusher also tracks discovery and invocation failures per recipient.
 * Finish the other follows first. The window records each recipient's outcome.
 */
export async function deliverFollowRecords(input: {
	env: Env
	follows: ReadonlyArray<FollowRecord>
	now: Date
	published?: FollowPublishedDelivery
	pushed?: FollowPushPending
	hooks?: FollowDeliveryHooks
}): Promise<void | 'retry' | 'handler_failed'> {
	const mode = input.published ? 'published' : input.pushed ? 'pushed' : null
	if (!mode) return
	const nowIso = input.now.toISOString()
	let retry = false
	let handlerFailed = false
	for (const follow of input.follows) {
		if (follow.status !== 'active') continue
		try {
			const result = await deliverOneFollow({
				env: input.env,
				follow,
				nowIso,
				published: input.published,
				pushed: input.pushed,
				hooks: input.hooks,
			})
			if (result === 'retry') retry = true
			if (result === 'handler_failed') handlerFailed = true
		} catch (error) {
			// A target or access lookup can fail before any delivery decision.
			// Subscription skips and handler errors are handled inside invokeFollowTopic.
			if (input.pushed) retry = true
			console.error('follow-delivery-failed', {
				followId: follow.id,
				error,
			})
		}
	}
	if (retry) return 'retry'
	return handlerFailed ? 'handler_failed' : undefined
}

async function deliverOneFollow(input: {
	env: Env
	follow: FollowRecord
	nowIso: string
	published?: FollowPublishedDelivery
	pushed?: FollowPushPending
	hooks?: FollowDeliveryHooks
}) {
	const loadTarget = input.hooks?.loadTarget ?? loadFollowTargetSnapshot
	const resolveAccess =
		input.hooks?.resolveAccess ?? resolveFollowDeliveryAccess
	if (input.pushed && !input.follow.pushedEnabled) return
	if (input.published && !input.follow.publishedEnabled) return
	const target = await loadTarget(input.env.APP_DB, input.follow)
	if (!target) {
		await pauseFollow(input.env.APP_DB, {
			follow: input.follow,
			pausedAt: input.nowIso,
			published: Boolean(input.published),
			deliveryOwner: input.pushed?.deliveryOwner,
			reason: 'target_missing',
		})
		return
	}
	const access = await resolveAccess({
		env: input.env,
		creatorUserId: input.follow.creatorUserId,
		creatorProfileId: input.follow.creatorProfileId,
		target,
	})
	if (!access.canCreate) {
		await pauseFollow(input.env.APP_DB, {
			follow: input.follow,
			pausedAt: input.nowIso,
			published: Boolean(input.published),
			deliveryOwner: input.pushed?.deliveryOwner,
			reason: 'access_lost',
		})
		return
	}
	if (input.pushed) {
		if (!access.canPush) return
		const pushed = input.pushed
		const deliveryKey = `follow-pushed:${input.follow.id}:${pushed.windowStartedAt}:${pushed.afterCommit}`
		const payload = buildFollowPushedEvent({
			eventId: await followPushedEventId(deliveryKey),
			target: {
				...target,
				name: await pinFollowPushName(input.env.APP_DB, pushed, target.name),
			},
			pending: pushed,
		})
		const result =
			pushed.outcome ??
			(await invokeFollowTopic({
				env: input.env,
				follow: input.follow,
				owner: pushed.deliveryOwner,
				topic: followPushedTopic,
				payload,
				hooks: input.hooks,
				idempotencyKey: (packageId) => `${deliveryKey}:${packageId}`,
			}))
		if (result === 'failed') return 'handler_failed' as const
		if (result === 'zero_credits') {
			if (!pushed.outcome) {
				await saveFollowPushOutcome(
					input.env.APP_DB,
					pushed,
					input.follow,
					'zero_credits',
				)
			}
			return await recordZeroCredits(input)
		}
		if (result === 'unhandled' || result === 'recent') {
			if (!pushed.outcome) {
				await saveFollowPushOutcome(
					input.env.APP_DB,
					pushed,
					input.follow,
					'recent',
				)
			}
			return await recordRecentUpdate({
				env: input.env,
				follow: input.follow,
				nowIso: input.nowIso,
				dedupeKey: `pushed:${pushed.windowStartedAt}:${pushed.afterCommit}`,
				deliveryOwner: pushed.deliveryOwner,
				occurredAt: pushed.updatedAt,
				detail: {
					event: 'pushed',
					ref: pushed.ref,
					afterCommit: pushed.afterCommit,
					totalCommits: pushed.totalCommitsCount,
					latestMessage: pushed.commits.at(-1)?.message ?? null,
				},
			})
		}
		return
	}
	if (!input.published) return
	const eventId = followPublishedEventId()
	const payload = buildFollowPublishedEvent({
		eventId,
		targetName: target.name,
		previousCommit: input.published.previousCommit,
		publishedCommit: input.published.publishedCommit,
		publishedAt: input.published.publishedAt,
	})
	const published = input.published
	const result = await invokeFollowTopic({
		env: input.env,
		follow: input.follow,
		topic: followPublishedTopic,
		payload,
		hooks: input.hooks,
		idempotencyKey: (packageId) =>
			`follow-published:${input.follow.id}:${published.publishedCommit}:${packageId}`,
	})
	if (result === 'zero_credits') return await recordZeroCredits(input)
	if (result === 'unhandled') {
		await recordRecentUpdate({
			env: input.env,
			follow: input.follow,
			nowIso: input.nowIso,
			dedupeKey: `published:${published.publishedCommit}`,
			occurredAt: published.publishedAt,
			detail: {
				event: 'published',
				publishedCommit: published.publishedCommit,
				previousCommit: published.previousCommit,
			},
		})
	}
}

function recordZeroCredits(input: {
	env: Env
	follow: FollowRecord
	nowIso: string
	pushed?: FollowPushPending
}) {
	return markFollowDeliverySkip(input.env.APP_DB, {
		follow: input.follow,
		reason: followZeroCreditsSkipReason,
		skippedAt: input.nowIso,
		published: !input.pushed,
		deliveryOwner: input.pushed?.deliveryOwner,
	})
}

async function recordRecentUpdate(input: {
	env: Env
	follow: FollowRecord
	nowIso: string
	dedupeKey: string
	occurredAt: string
	detail: FollowRecentUpdateDetail
	deliveryOwner?: string
}) {
	try {
		await insertFollowRecentUpdate(input.env.APP_DB, {
			id: crypto.randomUUID(),
			followerOrgId: input.follow.followerOrgId,
			followId: input.follow.id,
			followRevision: input.follow.updatedAt,
			deliveryOwner: input.deliveryOwner,
			dedupeKey: input.dedupeKey,
			detail: input.detail,
			occurredAt: input.occurredAt,
			createdAt: input.nowIso,
		})
	} catch (error) {
		console.error('follow-recent-update-failed', {
			followId: input.follow.id,
			error,
		})
		return 'retry' as const
	}
}

/** A declared subscription with no live enablement ran no handler. */
function subscriptionRanNoHandler(response: { status: number; body: unknown }) {
	if (response.status !== 202) return false
	const body = response.body as { skipped?: { reason?: unknown } } | null
	return body?.skipped?.reason === 'no_enablement_on'
}

/**
 * Compatibility alias for every fork still behind a moved listing pin.
 * Walks all forks of the listing, once each, including when the forker's
 * follow is paused or missing. Payload shape matches the historical fork
 * dispatcher. A 429 stays inside the alias helper and does not throw.
 * Remove when: no package subscription listens for the fork upstream-updated alias.
 */
export async function deliverListingForkAliases(input: {
	env: Env
	listingId: string
	previous: CommunityListingRelease
	current: CommunityListingRelease
	publishedAt: string
}): Promise<void> {
	if (input.previous.pinnedCommit === input.current.pinnedCommit) return
	try {
		const projection = await loadListingProjection(input.env, input.listingId)
		if (!projection) return
		const forks = await listCommunityForksByListingId(input.env.APP_DB, {
			listingId: input.listingId,
		})
		for (const fork of forks) {
			if (fork.originCommit === input.current.pinnedCommit) continue
			try {
				await deliverCommunityForkUpstreamUpdatedAlias({
					env: input.env,
					alias: {
						eventId: crypto.randomUUID(),
						listing: projection,
						fork,
						previous: input.previous,
						current: input.current,
						publishedAt: input.publishedAt,
					},
				})
			} catch (error) {
				console.error('follow-fork-alias-failed', {
					forkId: fork.id,
					error,
				})
			}
		}
	} catch (error) {
		console.error('follow-fork-alias-failed', input.listingId, error)
	}
}

async function loadListingProjection(env: Env, listingId: string) {
	const loaded = await getActiveCommunityListingWithPublisherUsername(
		env.APP_DB,
		{ listingId },
	)
	if (!loaded) return null
	const publisherUsername =
		loaded.publisherUsername ?? parseListingOwnerUsername(loaded.listing.name)
	const kodyId = loaded.listing.kodyId
	if (!publisherUsername || !kodyId) return null
	const description = loaded.listing.description.trim()
	return {
		id: loaded.listing.id,
		name: loaded.listing.name,
		kodyId,
		description: description.length > 0 ? description : null,
		publisherUsername,
		publishedAt: loaded.listing.publishedAt,
		publicUrl: `${getAppBaseUrl({ env })}${getCommunityPackageHref({
			username: publisherUsername,
			kodyId,
		})}`,
	}
}

async function invokeFollowTopic(input: {
	env: Env
	follow: FollowRecord
	owner?: string
	topic: string
	payload: object
	hooks?: FollowDeliveryHooks
	idempotencyKey: (packageId: string) => string
}): Promise<
	'delivered' | 'zero_credits' | 'filtered' | 'unhandled' | 'failed'
> {
	const baseUrl = getAppBaseUrl({ env: input.env })
	const payload = input.payload as Record<string, unknown>
	const invoke = input.hooks?.invoke ?? invokePackageSubscription
	let subscriptions: Array<LoadedPackageSubscription> = []
	let filteredOut = false
	let discoveryIncomplete = false
	try {
		const loaded = input.hooks?.loadSubscriptions
			? await input.hooks.loadSubscriptions({
					env: input.env,
					userId: input.follow.followerOrgId,
					topic: input.topic,
					payload,
				})
			: await loadMatchingPackageSubscriptions({
					env: input.env,
					baseUrl,
					userId: input.follow.followerOrgId,
					topic: input.topic,
				})
		const declared = Array.isArray(loaded) ? loaded : loaded.subscriptions
		const discoveryErrors = Array.isArray(loaded) ? [] : loaded.discoveryErrors
		if (discoveryErrors.length > 0) {
			discoveryIncomplete = true
			console.error('follow-subscription-discovery-incomplete', {
				followId: input.follow.id,
				topic: input.topic,
				errors: discoveryErrors.length,
			})
		}
		subscriptions = declared.filter((entry) =>
			packageEventFiltersMatchPayload({
				filters: entry.subscription.filters,
				payload,
			}),
		)
		filteredOut = subscriptions.length < declared.length
	} catch (error) {
		console.error('follow-subscription-discovery-failed', {
			followId: input.follow.id,
			topic: input.topic,
			error,
		})
		return 'failed'
	}
	let delivered = false
	let zeroCredits = false
	let invokeFailed = false
	for (const { savedPackage } of subscriptions) {
		if (
			!(await isFollowDeliveryCurrent(
				input.env.APP_DB,
				input.follow,
				input.topic === followPublishedTopic,
				input.owner,
			))
		) {
			return 'filtered'
		}
		try {
			const response = await invoke({
				env: input.env,
				baseUrl,
				savedPackage,
				topic: input.topic,
				params: payload,
				idempotencyKey: input.idempotencyKey(savedPackage.id),
				source: 'follow',
				...(input.owner && {
					prioritizeRetryableFailures: true,
					deferInProgressInvocations: true,
				}),
				request: { kind: 'platform-event', sourceId: 'follow' },
				actorTokenId: followSubscriptionActorTokenId,
			})
			if (response.status === 429) {
				zeroCredits = true
				continue
			}
			if (input.owner && response.status >= 400) {
				invokeFailed = true
				continue
			}
			if (subscriptionRanNoHandler(response)) continue
			delivered = true
		} catch (error) {
			invokeFailed = true
			console.error('follow-subscription-invoke-failed', {
				followId: input.follow.id,
				packageId: savedPackage.id,
				topic: input.topic,
				error,
			})
		}
	}
	// A successful sibling cannot acknowledge a missing subscriber. Reuse
	// each package's delivery key on the next attempt.
	if (input.owner && (invokeFailed || discoveryIncomplete)) return 'failed'
	if (zeroCredits) return 'zero_credits'
	if (delivered) return 'delivered'
	if (invokeFailed || discoveryIncomplete) return 'failed'
	return filteredOut ? 'filtered' : 'unhandled'
}
