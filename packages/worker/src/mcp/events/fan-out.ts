import { chunkArray } from '@kody-internal/shared/chunk.ts'
import {
	brandPersonKeyedOwner,
	personIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { mcpEventsExtensionFlagKey } from '#universal/feature-flags/registry.ts'
import {
	AuthorizationError,
	authorizePackageRead,
} from '#worker/authorization/authorize.ts'
import {
	chatNoticeAccess,
	activeChatRecipients,
	loadChatNoticeRoom,
	type ChatNoticeRoom,
} from '#worker/chat/notice-audience.ts'
import type { ChatNoticePayload } from '#worker/chat/notification-delivery.ts'
import { isFeatureEnabled } from '#worker/feature-flags/service.ts'
import { personalOrgIdSql } from '#worker/orgs/personal-org-sql.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import type { PackageEventsDispatchQueueMessage } from '#worker/package-events/dispatch-queue-producer.ts'
import { listPackageEmittedEvents } from '#worker/package-registry/manifest.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import { loadPackageManifestBySourceId } from '#worker/package-registry/source.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import {
	mcpEventDeliveryConcurrency,
	mcpEventTeamCandidateLimit,
} from './constants.ts'
import {
	buildMcpEventId,
	deliverMcpEventOccurrence,
	serializeMcpEventOccurrence,
	type McpEventOccurrence,
} from './deliver.ts'
import {
	decryptMcpEventSubscriptionSigningSecrets,
	listDeliverableMcpEventSubscriptions,
	listLiveMcpEventSubscriptionIds,
	listLiveTeamMcpEventSubscriptions,
	listTeamMcpEventSubscriptionPage,
	recordMcpEventDeliveryOutcome,
	type DeliverableMcpEventSubscription,
} from './subscriptions-repo.ts'

export type McpEventFanOutResult = {
	status:
		| 'skipped_not_mcp'
		| 'no_subscriptions'
		| 'skipped_flag_off'
		| 'fanned_out'
	delivered: number
	failed: number
	/** Subscriptions whose credential or profile can no longer read the source. */
	denied: number
}

type Visibility = 'full' | 'limited' | false
type Recipient = DeliverableMcpEventSubscription & {
	visibility: Exclude<Visibility, false>
}
type PreparedEvent = { occurrence: McpEventOccurrence; body: string }

type McpDelivery = {
	env: Env
	message: Pick<
		PackageEventsDispatchQueueMessage,
		'userId' | 'topic' | 'payload' | 'emittedAt' | 'idempotencyKey'
	>
	sourceId: string
	matchingArguments?: Record<string, unknown>
	subscribedBy?: string
	onlyId?: string
	recipientUserIds?: Array<string>
	/** Keep the ordinary payload as the default. Only full access adds detail. */
	detailedPayload?: Record<string, unknown>
	visibility: (
		request: ReturnType<typeof deriveRequestContext>,
	) => Promise<Visibility>
	currentRecipients?: (
		chunk: Array<Recipient>,
	) => Promise<Array<Recipient> | null>
	now?: Date
}

async function getMcpEventPersonalOrgSubscriber(input: {
	db: D1Database
	orgId: OwnerId
}) {
	return await input.db
		.prepare(
			`SELECT u.id, u.stable_user_id FROM users u
			   WHERE ${personalOrgIdSql} = ?
			     AND u.deleting_at IS NULL
			     AND u.suspended_at IS NULL${andLiveDeletedAtSql('u')}`,
		)
		.bind(input.orgId)
		.first<{ id: number; stable_user_id: string }>()
}

/**
 * Re-check the live package manifest so a topic that withdrew `mcp: true`
 * after enqueue does not still reach webhooks. Fail closed on load errors.
 */
async function loadMcpEventSourcePackage(input: {
	env: Env
	baseUrl: string
	message: PackageEventsDispatchQueueMessage
}): Promise<SavedPackageRecord | null> {
	try {
		const saved = await getSavedPackageById(input.env.APP_DB, {
			userId: input.message.userId,
			packageId: input.message.source.packageId,
		})
		if (!saved) return null
		const loaded = await loadPackageManifestBySourceId({
			env: input.env,
			baseUrl: input.baseUrl,
			userId: input.message.userId,
			sourceId: saved.sourceId,
		})
		const exposesTopic = listPackageEmittedEvents(loaded.manifest).some(
			(event) => event.topic === input.message.topic && event.mcp === true,
		)
		return exposesTopic ? saved : null
	} catch (error) {
		console.warn('mcp-events-live-mcp-check-failed', {
			packageId: input.message.source.packageId,
			topic: input.message.topic,
			error,
		})
		return null
	}
}

async function canReadMcpEventSource(
	env: Env,
	request: ReturnType<typeof deriveRequestContext>,
	pkg: SavedPackageRecord,
): Promise<boolean> {
	try {
		await authorizePackageRead({ env, request }, pkg)
		return true
	} catch (error) {
		if (error instanceof AuthorizationError) return false
		throw error
	}
}

async function* teamDeliveryChunks(
	input: McpDelivery & {
		result: McpEventFanOutResult
	},
): AsyncGenerator<Array<Recipient>> {
	const { env, message, result } = input
	const db = env.APP_DB
	const orgId = message.userId
	let afterId = ''
	let remaining = mcpEventTeamCandidateLimit
	while (true) {
		const limit = Math.min(mcpEventDeliveryConcurrency, remaining)
		const page = await listTeamMcpEventSubscriptionPage({
			db,
			orgId,
			eventName: message.topic,
			matchingArguments: input.matchingArguments,
			subscribedBy: input.subscribedBy,
			onlyId: input.onlyId,
			recipientUserIds: input.recipientUserIds,
			now: input.now ?? new Date(),
			afterId,
			limit: limit + 1,
		})
		if (page.length === 0) return
		if (limit === 0) {
			console.warn('mcp-event-team-fan-out-limit', {
				packageId: input.sourceId,
				limit: mcpEventTeamCandidateLimit,
			})
			return
		}
		result.status = 'fanned_out'
		const flags = new Map<number, Promise<boolean>>()
		const readAllowed = new Map<string, Promise<Visibility>>()
		const candidates = page.slice(0, limit)
		const decisions = await Promise.allSettled(
			candidates.map(async (candidate) => {
				const flagUserId = candidate.featureFlagUserId
				let flag = flags.get(flagUserId)
				if (!flag) {
					flag = isFeatureEnabled(db, mcpEventsExtensionFlagKey, flagUserId, {
						orgId,
					})
					flags.set(flagUserId, flag)
				}
				if (!(await flag)) return false
				const key = JSON.stringify([candidate.userId, candidate.profileId])
				let allowed = readAllowed.get(key)
				if (!allowed) {
					const request = deriveRequestContext({
						user: { userId: candidate.personId },
						source: { kind: 'mcp-oauth' },
						profileId: candidate.profileId,
						orgBinding: {
							org: { id: orgId, slug: candidate.orgSlug },
							role: candidate.role,
						},
					})
					allowed = input.visibility(request)
					readAllowed.set(key, allowed)
				}
				return await allowed
			}),
		)
		const allowed = candidates.flatMap((candidate, i) => {
			const decision = decisions[i]
			if (decision?.status === 'fulfilled' && decision.value)
				return [{ ...candidate, visibility: decision.value }]
			if (decision?.status === 'rejected') {
				console.warn('mcp-event-team-authorization-failed', {
					packageId: input.sourceId,
					subscriptionId: candidate.id,
					error: decision.reason,
				})
			}
			result.denied += 1
			return []
		})
		if (allowed.length > 0) {
			const ids = allowed.map((subscription) => subscription.id)
			try {
				const live = await listLiveTeamMcpEventSubscriptions({
					db,
					orgId,
					eventName: message.topic,
					matchingArguments: input.matchingArguments,
					subscribedBy: input.subscribedBy,
					recipientUserIds: input.recipientUserIds,
					now: input.now ?? new Date(),
					ids,
				})
				const verified = new Map(allowed.map((row) => [row.id, row]))
				const chunk = live.flatMap((row) => {
					const prior = verified.get(row.id)
					if (
						!prior ||
						prior.role !== row.role ||
						prior.profileId !== row.profileId ||
						prior.userId !== row.userId
					)
						return []
					return [{ ...row, visibility: prior.visibility }]
				})
				result.denied += allowed.length - chunk.length
				if (chunk.length > 0) yield chunk
			} catch (error) {
				result.failed += allowed.length
				console.warn('mcp-event-delivery-failed', {
					subscriptionIds: ids,
					topic: message.topic,
					error,
				})
			}
		}
		if (page.length <= limit) return
		afterId = candidates.at(-1)!.id
		remaining -= candidates.length
	}
}

/**
 * MCP Events leg of package event delivery. Runs inside the same
 * `kody-package-events-dispatch` consumer message as package subscribers
 * (`deliverPackageEvent`), so there is one dispatch path.
 *
 * Delivery-time re-checks: the emitter still declares `mcp: true` on the live
 * manifest (not only the enqueue stamp), the user still has the flag, the
 * subscription is live and verified, its OAuth client is not an owned revoked
 * client, and its credential (and profile, when bound) still allows `read` on the emitting
 * package. Per-subscription failures are recorded as `last_error` and never
 * thrown, so a dead callback cannot force a queue redelivery that would
 * replay every other subscriber.
 */
export async function fanOutPackageEventToMcpSubscriptions(input: {
	env: Env
	baseUrl: string
	message: PackageEventsDispatchQueueMessage
	now?: Date
}): Promise<McpEventFanOutResult> {
	const { message } = input
	const skipped: McpEventFanOutResult = {
		status: 'skipped_not_mcp',
		delivered: 0,
		failed: 0,
		denied: 0,
	}
	if (message.mcp !== true) return skipped
	const pkg = await loadMcpEventSourcePackage(input)
	if (!pkg) return skipped
	return await fanOutMcpEvent({
		...input,
		sourceId: pkg.id,
		visibility: async (request) =>
			(await canReadMcpEventSource(input.env, request, pkg)) && 'full',
	})
}

/** Platform topics share the verified OAuth subscriptions and signed delivery path. */
export async function fanOutChatNoticeToMcpSubscriptions(input: {
	env: Env
	room: ChatNoticeRoom
	payload: ChatNoticePayload
	detailedPayload?: ChatNoticePayload
	idempotencyKey: string
	emittedAt: string
}) {
	const { env, room, payload, idempotencyKey, emittedAt } = input
	return await fanOutMcpEvent({
		env,
		sourceId: 'internal:chat',
		message: {
			userId: room.resource.orgId,
			topic: payload.event,
			payload,
			idempotencyKey,
			emittedAt,
		},
		matchingArguments: { room_id: room.resource.id },
		subscribedBy: emittedAt,
		recipientUserIds: room.userIds,
		detailedPayload: input.detailedPayload,
		visibility: (request) => chatNoticeAccess(env, request, room),
		async currentRecipients(chunk) {
			const live = await loadChatNoticeRoom({
				db: env.APP_DB,
				orgId: room.resource.orgId,
				roomId: room.resource.id,
				deleted: payload.event === 'chat.deleted',
			})
			if (!live) return null
			return activeChatRecipients(
				env,
				room,
				payload,
				chunk.filter(
					({ userId }) => !live.userIds || live.userIds.includes(userId),
				),
			)
		},
	})
}

async function* eligibleChunks(
	input: McpDelivery,
	result: McpEventFanOutResult,
) {
	const db = input.env.APP_DB
	const subscriber = await getMcpEventPersonalOrgSubscriber({
		db,
		orgId: input.message.userId,
	})
	const chunks = subscriber
		? personalDeliveryChunks({ ...input, result, subscriber })
		: teamDeliveryChunks({ ...input, result })
	for await (const candidates of chunks) {
		const chunk = input.currentRecipients
			? await input.currentRecipients(candidates)
			: candidates
		result.denied += candidates.length - (chunk?.length ?? 0)
		if (!chunk) break
		if (chunk.length) yield chunk
	}
}

function emptyResult(): McpEventFanOutResult {
	return { status: 'no_subscriptions', delivered: 0, failed: 0, denied: 0 }
}

/** A Chat delivery can sit in backoff while its owner presses Stop. Run
 * the same checks for just this subscription, including the room cutoff,
 * membership, OAuth client and profile. Use its current signing material. */
async function retryChatDelivery(
	input: McpDelivery,
	previous: DeliverableMcpEventSubscription,
	original: ReadonlyArray<string>,
) {
	const now = new Date()
	for await (const chunk of eligibleChunks(
		{ ...input, now, onlyId: previous.id },
		emptyResult(),
	)) {
		const live = chunk.find(
			(row) =>
				row.id === previous.id &&
				row.createdAt === previous.createdAt &&
				row.callbackUrl === previous.callbackUrl,
		)
		if (!live) continue
		// Each refresh writes fresh ciphertext. Reuse the attempt's signer
		// only for an unchanged subscription outside a rotation window.
		const secrets =
			!live.encryptedSecrets.previous &&
			live.encryptedSecrets.current === previous.encryptedSecrets.current
				? original
				: await decryptMcpEventSubscriptionSigningSecrets({
						env: input.env,
						subscription: live,
						now,
					})
		return { secrets, visibility: live.visibility }
	}
	return null
}

async function fanOutMcpEvent(
	input: McpDelivery,
): Promise<McpEventFanOutResult> {
	const { message } = input
	const result = emptyResult()
	const now = input.now ?? new Date()
	let event: PreparedEvent | undefined
	let detailed: PreparedEvent | undefined
	for await (const chunk of eligibleChunks(input, result)) {
		if (!event) {
			const occurrence: McpEventOccurrence = {
				eventId: await buildMcpEventId({
					sourcePackageId: input.sourceId,
					topic: message.topic,
					idempotencyKey: message.idempotencyKey,
				}),
				name: message.topic,
				timestamp: message.emittedAt ?? now.toISOString(),
				data: message.payload,
				cursor: null,
			}
			event = { occurrence, body: serializeMcpEventOccurrence(occurrence) }
			if (input.detailedPayload) {
				const full = { ...occurrence, data: input.detailedPayload }
				detailed = { occurrence: full, body: serializeMcpEventOccurrence(full) }
			}
		}
		await deliverMcpEventChunk({
			...input,
			event,
			detailed,
			chunk,
			now,
			result,
		})
	}
	return result
}

async function* personalDeliveryChunks(
	input: McpDelivery & {
		result: McpEventFanOutResult
		subscriber: { id: number; stable_user_id: string }
	},
): AsyncGenerator<Array<Recipient>> {
	const { subscriber, message, now, result } = input
	const db = input.env.APP_DB
	const subscriberPersonId = personIdFromStored(subscriber.stable_user_id)
	const subscriptionUserId = brandPersonKeyedOwner(subscriberPersonId)

	// Read-only on the hot path: expired rows are filtered here and pruned by
	// events/subscribe, which keeps each principal's row count bounded.
	const subscriptions = await listDeliverableMcpEventSubscriptions({
		db,
		userId: subscriptionUserId,
		eventName: message.topic,
		matchingArguments: input.matchingArguments,
		subscribedBy: input.subscribedBy,
		onlyId: input.onlyId,
		now: now ?? new Date(),
	})
	if (subscriptions.length === 0) {
		return
	}

	if (!(await isFeatureEnabled(db, mcpEventsExtensionFlagKey, subscriber.id))) {
		result.status = 'skipped_flag_off'
		return
	}

	result.status = 'fanned_out'
	// One slow callback can outlive a profile's access. Rebuild credentials
	// for each batch, just like team deliveries.
	for (const page of chunkArray(subscriptions, mcpEventDeliveryConcurrency)) {
		const profileIds = [...new Set(page.map(({ profileId }) => profileId))]
		const readAllowed = new Map(
			await Promise.all(
				profileIds.map(async (profileId) => {
					const request = deriveRequestContext({
						user: { userId: subscriberPersonId, personalOrgId: message.userId },
						source: { kind: 'mcp-oauth' },
						profileId,
					})
					return [profileId, await input.visibility(request)] as const
				}),
			),
		)
		const candidates = page.flatMap((row) => {
			const visibility = readAllowed.get(row.profileId)
			return !row.oauthClientRevoked && visibility
				? [{ ...row, visibility }]
				: []
		})
		result.denied += page.length - candidates.length
		if (!candidates.length) continue
		let liveIds: Set<string>
		try {
			liveIds = await listLiveMcpEventSubscriptionIds({
				db,
				userId: subscriptionUserId,
				subscribedBy: input.subscribedBy,
				now: now ?? new Date(),
				ids: candidates.map((subscription) => subscription.id),
			})
		} catch (error) {
			// One failed read must not drop the chunks after it.
			result.failed += candidates.length
			console.warn('mcp-event-delivery-failed', {
				subscriptionIds: candidates.map((subscription) => subscription.id),
				topic: message.topic,
				error,
			})
			continue
		}
		const chunk = candidates.filter((subscription) =>
			liveIds.has(subscription.id),
		)
		result.denied += candidates.length - chunk.length
		if (chunk.length > 0) yield chunk
	}
}

async function deliverMcpEventChunk(
	input: McpDelivery & {
		now: Date
		result: McpEventFanOutResult
		chunk: Array<Recipient>
		event: PreparedEvent
		detailed?: PreparedEvent
	},
) {
	const { chunk, result, event, detailed, now, message } = input
	const db = input.env.APP_DB
	const settled = await Promise.allSettled(
		chunk.map(async (subscription) => {
			const secrets = await decryptMcpEventSubscriptionSigningSecrets({
				env: input.env,
				subscription,
				now,
			})
			const delivery = await deliverMcpEventOccurrence({
				subscriptionId: subscription.id,
				callbackUrl: subscription.callbackUrl,
				secrets,
				...(subscription.visibility === 'full' && detailed ? detailed : event),
				beforeRetry: input.currentRecipients
					? async () => {
							const live = await retryChatDelivery(input, subscription, secrets)
							if (!live) return null
							// Retrying can drop private detail, never add it.
							return {
								secrets: live.secrets,
								body: live.visibility === 'limited' ? event.body : undefined,
							}
						}
					: undefined,
			})
			if (!delivery) return null
			await recordMcpEventDeliveryOutcome({
				db,
				userId: subscription.userId,
				id: subscription.id,
				now: new Date(),
				outcome: delivery.ok
					? { ok: true }
					: { ok: false, error: delivery.error },
			})
			return delivery
		}),
	)
	for (const [index, settledResult] of settled.entries()) {
		let failure: { error: unknown; attempts?: number }
		if (settledResult.status === 'fulfilled') {
			const delivery = settledResult.value
			if (!delivery) {
				result.denied++
				continue
			}
			if (delivery.ok) {
				result.delivered++
				continue
			}
			failure = { error: delivery.error, attempts: delivery.attempts }
		} else failure = { error: settledResult.reason }
		result.failed += 1
		console.warn('mcp-event-delivery-failed', {
			subscriptionId: chunk[index]?.id,
			topic: message.topic,
			eventId: event.occurrence.eventId,
			...failure,
		})
	}
}
