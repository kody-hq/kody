import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1 } from '@kody-internal/shared/effect/outbound.ts'
import {
	personIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { mcpEventsExtensionFlagKey } from '#universal/feature-flags/registry.ts'
import {
	checkPermission,
	computeEffectivePermissions,
	packageResource,
	type EffectivePermissions,
} from '#worker/authorization/authorize.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { isFeatureEnabled } from '#worker/feature-flags/service.ts'
import type { PackageEventsDispatchQueueMessage } from '#worker/package-events/dispatch-queue-producer.ts'
import { listPackageEmittedEvents } from '#worker/package-registry/manifest.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import { loadPackageManifestBySourceId } from '#worker/package-registry/source.ts'
import { mcpEventDeliveryConcurrency } from './constants.ts'
import {
	buildMcpEventId,
	deliverMcpEventOccurrence,
	serializeMcpEventOccurrence,
	type McpEventOccurrence,
} from './deliver.ts'
import {
	listDeliverableMcpEventSubscriptions,
	readMcpEventSubscriptionSigningSecrets,
	recordMcpEventDeliveryOutcome,
	type McpEventSubscriptionRecord,
} from './subscriptions-repo.ts'

import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
export type McpEventFanOutResult = {
	status:
		| 'skipped_not_mcp'
		| 'no_subscriptions'
		| 'skipped_flag_off'
		| 'fanned_out'
	delivered: number
	failed: number
	/** Subscriptions whose credential or profile can no longer read the source package. */
	denied: number
}

const isMcpEventsExtensionEnabledForUser = Effect.fn(
	'events-fan-out.isMcpEventsExtensionEnabledForUser',
)(function* (input: { db: D1Database; userId: OwnerId }) {
	const row = yield* d1('events-fan-out.loadUserRow', () =>
		input.db
			.prepare(
				`SELECT id FROM users WHERE stable_user_id = ?${andLiveDeletedAtSql()}`,
			)
			.bind(input.userId)
			.first<{ id: number }>(),
	)
	if (!row) return false
	return yield* legacy('feature-flags.isFeatureEnabled', () =>
		isFeatureEnabled(input.db, mcpEventsExtensionFlagKey, row.id),
	)
})

/**
 * Re-check the live package manifest so a topic that withdrew `mcp: true`
 * after enqueue does not still reach webhooks. Fail closed on load errors.
 */
const sourcePackageStillExposesTopicOverMcp = Effect.fn(
	'events-fan-out.sourcePackageStillExposesTopicOverMcp',
)(function* (input: {
	env: Env
	baseUrl: string
	message: PackageEventsDispatchQueueMessage
}) {
	return yield* Effect.gen(function* () {
		const saved = yield* legacy('package-registry.getSavedPackageById', () =>
			getSavedPackageById(input.env.APP_DB, {
				userId: input.message.userId,
				packageId: input.message.source.packageId,
			}),
		)
		if (!saved) return false
		const loaded = yield* legacy(
			'package-registry.loadPackageManifestBySourceId',
			() =>
				loadPackageManifestBySourceId({
					env: input.env,
					baseUrl: input.baseUrl,
					userId: input.message.userId,
					sourceId: saved.sourceId,
				}),
		)
		return listPackageEmittedEvents(loaded.manifest).some(
			(event) => event.topic === input.message.topic && event.mcp === true,
		)
	}).pipe(
		Effect.catch((error) => {
			console.warn('mcp-events-live-mcp-check-failed', {
				packageId: input.message.source.packageId,
				topic: input.message.topic,
				error,
			})
			return Effect.succeed(false)
		}),
	)
})

/**
 * Owned OAuth clients that were revoked must not receive deliveries even when
 * subscription cleanup lagged. Third-party clients (no ownership row) stay
 * eligible; revoke paths delete those rows and retry on already-revoked.
 */
const isOwnedOauthClientRevoked = Effect.fn(
	'events-fan-out.isOwnedOauthClientRevoked',
)(function* (input: { db: D1Database; oauthClientId: string }) {
	const row = yield* d1('events-fan-out.isOwnedOauthClientRevoked', () =>
		input.db
			.prepare(
				`SELECT revoked_at FROM user_mcp_oauth_clients WHERE client_id = ?`,
			)
			.bind(input.oauthClientId)
			.first<{ revoked_at: string | null }>(),
	)
	return Boolean(row?.revoked_at)
})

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
export const fanOutPackageEventToMcpSubscriptions = Effect.fn(
	'events-fan-out.fanOutPackageEventToMcpSubscriptions',
)(function* (input: {
	env: Env
	baseUrl: string
	message: PackageEventsDispatchQueueMessage
	now?: Date
}) {
	const { message } = input
	const result: McpEventFanOutResult = {
		status: 'skipped_not_mcp',
		delivered: 0,
		failed: 0,
		denied: 0,
	}
	if (message.mcp !== true) return result
	if (
		!(yield* sourcePackageStillExposesTopicOverMcp({
			env: input.env,
			baseUrl: input.baseUrl,
			message,
		}))
	) {
		return result
	}

	const db = input.env.APP_DB
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	// Read-only on the hot path: expired rows are filtered here and pruned by
	// events/subscribe, which keeps each principal's row count bounded.
	const subscriptions = yield* listDeliverableMcpEventSubscriptions({
		db,
		userId: message.userId,
		eventName: message.topic,
		now,
	})
	if (subscriptions.length === 0) {
		result.status = 'no_subscriptions'
		return result
	}

	if (
		!(yield* isMcpEventsExtensionEnabledForUser({ db, userId: message.userId }))
	) {
		result.status = 'skipped_flag_off'
		return result
	}

	const accessByProfile = new Map<string, EffectivePermissions>()
	const revokedClientCache = new Map<string, boolean>()
	const allowed: Array<McpEventSubscriptionRecord> = []
	for (const subscription of subscriptions) {
		let revoked = revokedClientCache.get(subscription.oauthClientId)
		if (revoked === undefined) {
			revoked = yield* isOwnedOauthClientRevoked({
				db,
				oauthClientId: subscription.oauthClientId,
			})
			revokedClientCache.set(subscription.oauthClientId, revoked)
		}
		if (revoked) {
			result.denied += 1
			continue
		}
		const profileKey = subscription.profileId ?? ''
		let access = accessByProfile.get(profileKey)
		if (!access) {
			access = yield* legacy('authorization.computeEffectivePermissions', () =>
				computeEffectivePermissions({
					env: input.env,
					request: deriveRequestContext({
						user: { userId: personIdFromStored(message.userId as string) },
						source: { kind: 'mcp-oauth' },
						profileId: subscription.profileId,
					}),
				}),
			)
			accessByProfile.set(profileKey, access)
		}
		const decision = checkPermission(
			access,
			'package:read',
			packageResource({
				id: message.source.packageId,
				userId: message.userId,
			}),
		)
		if (decision.allowed) {
			allowed.push(subscription)
		} else {
			result.denied += 1
		}
	}

	result.status = 'fanned_out'
	const occurrence: McpEventOccurrence = {
		eventId: yield* buildMcpEventId({
			sourcePackageId: message.source.packageId,
			topic: message.topic,
			idempotencyKey: message.idempotencyKey,
		}),
		name: message.topic,
		timestamp: message.emittedAt ?? now.toISOString(),
		data: message.payload,
		cursor: null,
	}
	const body = yield* Effect.try({
		try: () => serializeMcpEventOccurrence(occurrence),
		catch: (cause) =>
			cause instanceof Error ? cause : new Error(String(cause)),
	})

	const outcomes = yield* Effect.forEach(
		allowed,
		(subscription) =>
			Effect.gen(function* () {
				const secrets = yield* readMcpEventSubscriptionSigningSecrets({
					db,
					env: input.env,
					userId: message.userId,
					id: subscription.id,
					now,
				})
				const delivery = yield* deliverMcpEventOccurrence({
					subscriptionId: subscription.id,
					callbackUrl: subscription.callbackUrl,
					secrets,
					occurrence,
					body,
				})
				const deliveredAt = new Date(yield* Clock.currentTimeMillis)
				yield* recordMcpEventDeliveryOutcome({
					db,
					userId: message.userId,
					id: subscription.id,
					now: deliveredAt,
					outcome: delivery.ok
						? { ok: true }
						: { ok: false, error: delivery.error },
				})
				return { ok: true as const, subscription, delivery }
			}).pipe(
				Effect.catch((error) =>
					Effect.succeed({ ok: false as const, subscription, error }),
				),
			),
		{ concurrency: mcpEventDeliveryConcurrency },
	)

	for (const outcome of outcomes) {
		if (outcome.ok && outcome.delivery.ok) {
			result.delivered += 1
			continue
		}
		result.failed += 1
		console.warn('mcp-event-delivery-failed', {
			subscriptionId: outcome.subscription.id,
			topic: message.topic,
			eventId: occurrence.eventId,
			...(outcome.ok
				? {
						error: outcome.delivery.ok ? null : outcome.delivery.error,
						attempts: outcome.delivery.attempts,
					}
				: { error: outcome.error }),
		})
	}
	return result
})
