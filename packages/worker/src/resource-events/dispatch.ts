// effect-edge: the evaluation budget scopes a Promise-returning callback
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import { checkPermission } from '#worker/authorization/authorize.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { getOrgCredential } from '#worker/credentials/credential-ids.ts'
import { runQueueableDynamicWorkerWork } from '#worker/dynamic-worker-evaluation-budget.ts'
import { getEnablementById } from '#worker/enablements/repo.ts'
import type { EnablementAudience } from '#worker/enablements/run-gate.ts'
import type { OrgAuditOutboxPayload } from '#worker/orgs/org-audit-outbox.ts'
import { getOrgById } from '#worker/orgs/repo.ts'
import {
	loadMatchingPackageSubscriptions,
	readPreExecutionPackageInvocationInfrastructureCode,
	type LoadedPackageSubscription,
} from '#worker/package-invocations/admin-package-subscriptions.ts'
import { invokePackageSubscription } from '#worker/package-invocations/service.ts'
import { listSavedPackagesByIds } from '#worker/package-registry/repo.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import { recordRunRecord } from '#worker/run-records/service.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	buildResourceChangeEvent,
	maxResourceEventDepth,
	projectResourceChange,
	type ResourceChangeEvent,
	type ResourceChangeProjection,
} from './projection.ts'

const resourceEventsActorTokenId = 'internal:resource-events'
const resourceEventsSource = 'resource-events'

export type ResourceEventDropReason = 'own_change' | 'chain_limit'

export type ResourceEventDispatchHooks = {
	loadSubscriptions?: (input: {
		env: Env
		orgId: string
		topic: string
	}) => Promise<Array<LoadedPackageSubscription>>
	invoke?: typeof invokePackageSubscription
	recordDrop?: (
		input: Parameters<typeof recordDroppedResourceEvent>[0],
	) => Promise<void>
	loadPackage?: (input: {
		env: Env
		orgId: string
		packageId: string
	}) => Promise<SavedPackageRecord | null>
}

/**
 * Deliver the resource change event for one newly inserted, successful org
 * audit row to the org's packages that subscribe to its topic.
 *
 * - Each subscription runs once per on enablement whose enabler can see the
 *   resource, checked at delivery (the enablement audience rule). Memories
 *   reach only Owners, which in a personal org is the memory's owner.
 * - The actor is included only for enablers with `audit:read` in the org,
 *   also checked at delivery.
 * - A package never receives an event about a change it made, and a chain of
 *   events started by package changes stops after
 *   {@link maxResourceEventDepth} hops. Either drop writes a warning in the
 *   causing package's activity.
 * - Kody pays for routing; handler runs count toward the subscriber org's
 *   automation limits and credits, like follows.
 *
 * Best-effort: discovery and invocation failures are logged, never thrown.
 */
export const dispatchResourceChangeEvent = Effect.fn(
	'resource-events.dispatch',
)(function* (input: {
	env: Env
	payload: OrgAuditOutboxPayload
	hooks?: ResourceEventDispatchHooks
}) {
	const { env, payload } = input
	if (payload.result !== 'success') return { delivered: 0, dropped: [] }
	const projection = projectResourceChange(payload)
	if (!projection) return { delivered: 0, dropped: [] }
	if (!input.hooks?.loadSubscriptions && !env.BUNDLE_ARTIFACTS_KV) {
		return { delivered: 0, dropped: [] }
	}
	const subscriptions = yield* loadSubscriptions({
		env,
		orgId: payload.orgId,
		topic: projection.topic,
		hooks: input.hooks,
	})
	if (subscriptions.length === 0) return { delivered: 0, dropped: [] }

	const cause = payload.cause ?? null
	const depth = (cause?.resourceEventDepth ?? 0) + 1
	const recordDropHook = input.hooks?.recordDrop
	const recordDrop = recordDropHook
		? (drop: Parameters<typeof recordDroppedResourceEvent>[0]) =>
				legacy('resource-events.recordDropHook', () => recordDropHook(drop))
		: recordDroppedResourceEvent
	const dropped: Array<{
		packageId: string
		reason: ResourceEventDropReason
	}> = []
	if (depth > maxResourceEventDepth) {
		const causingPackage = cause?.packageId
			? yield* loadCausingPackage({
					env,
					orgId: payload.orgId,
					packageId: cause.packageId,
					hooks: input.hooks,
				})
			: null
		if (causingPackage) {
			yield* recordDrop({
				env,
				savedPackage: causingPackage,
				topic: projection.topic,
				reason: 'chain_limit',
				auditId: payload.id,
			})
			dropped.push({ packageId: causingPackage.id, reason: 'chain_limit' })
		}
		return { delivered: 0, dropped }
	}

	const recipients: Array<LoadedPackageSubscription> = []
	for (const entry of subscriptions) {
		if (cause?.packageId && entry.savedPackage.id === cause.packageId) {
			yield* recordDrop({
				env,
				savedPackage: entry.savedPackage,
				topic: projection.topic,
				reason: 'own_change',
				auditId: payload.id,
			})
			dropped.push({ packageId: entry.savedPackage.id, reason: 'own_change' })
			continue
		}
		recipients.push(entry)
	}
	if (recipients.length === 0) return { delivered: 0, dropped }

	const [name, org, audience] = yield* Effect.all(
		[
			resolveDisplayName(env, payload.orgId, projection),
			legacy('resource-events.getOrgById', () =>
				getOrgById(env.APP_DB, payload.orgId),
			),
			resolveAudience(env, payload.orgId, projection),
		],
		{ concurrency: 'unbounded' },
	)
	const event = buildResourceChangeEvent({
		projection,
		name,
		orgSlug: org?.slug ?? null,
		occurredAt: payload.createdAt,
		eventId: crypto.randomUUID(),
	})
	const actor: NonNullable<ResourceChangeEvent['actor']> = payload.actorUserId
		? { kind: 'person', username: payload.actorUsername ?? null }
		: { kind: 'automation', username: null }
	const baseUrl = getAppBaseUrl({ env })
	const invoke = input.hooks?.invoke ?? invokePackageSubscription
	const invokeRecipient = Effect.fn('resource-events.invokeRecipient')(
		function* ({ savedPackage }: LoadedPackageSubscription) {
			const response = yield* legacy(
				'resource-events.invokePackageSubscription',
				() =>
					invoke({
						env,
						baseUrl,
						savedPackage,
						topic: projection.topic,
						params: event as unknown as Record<string, unknown>,
						paramsForRun: ({ access }) =>
							(access && checkPermission(access, 'audit:read').allowed
								? { ...event, actor }
								: event) as unknown as Record<string, unknown>,
						idempotencyKey: `resource-event:${payload.id}:${savedPackage.id}`,
						source: resourceEventsSource,
						request: { kind: 'platform-event', sourceId: resourceEventsSource },
						actorTokenId: resourceEventsActorTokenId,
						audience,
						resourceEventDepth: depth,
					}),
			)
			const retryableCode =
				readPreExecutionPackageInvocationInfrastructureCode(response)
			if (retryableCode) {
				return yield* Effect.fail(
					new Error(
						`Package invocation infrastructure response: ${retryableCode}.`,
					),
				)
			}
			return response
		},
	)
	const settled = yield* legacy(
		'resource-events.runQueueableDynamicWorkerWork',
		() =>
			runQueueableDynamicWorkerWork(() =>
				runEdge(
					Effect.forEach(
						recipients,
						(recipient) => Effect.result(invokeRecipient(recipient)),
						{ concurrency: 'unbounded' },
					),
				),
			),
	)
	let delivered = 0
	for (const result of settled) {
		if (Result.isSuccess(result)) {
			delivered += 1
			continue
		}
		console.warn('resource-change-event-invoke-failed', {
			topic: projection.topic,
			auditId: payload.id,
			error: result.failure,
		})
	}
	return { delivered, dropped }
})

const loadSubscriptions = Effect.fn('resource-events.loadSubscriptions')(
	function* (input: {
		env: Env
		orgId: string
		topic: string
		hooks?: ResourceEventDispatchHooks
	}) {
		return yield* Effect.gen(function* () {
			const loadHook = input.hooks?.loadSubscriptions
			if (loadHook) {
				return yield* legacy('resource-events.loadSubscriptionsHook', () =>
					loadHook(input),
				)
			}
			const loaded = yield* legacy(
				'resource-events.loadMatchingPackageSubscriptions',
				() =>
					loadMatchingPackageSubscriptions({
						env: input.env,
						baseUrl: getAppBaseUrl({ env: input.env }),
						userId: input.orgId,
						topic: input.topic,
					}),
			)
			if (loaded.discoveryErrors.length > 0) {
				console.warn('resource-change-event-discovery-incomplete', {
					topic: input.topic,
					errorCount: loaded.discoveryErrors.length,
					error: loaded.discoveryErrors[0],
				})
			}
			return loaded.subscriptions
		}).pipe(
			Effect.match({
				onSuccess: (subscriptions) => subscriptions,
				onFailure: (error) => {
					console.warn('resource-change-event-discovery-failed', {
						topic: input.topic,
						error,
					})
					return []
				},
			}),
		)
	},
)

const loadCausingPackage = Effect.fn('resource-events.loadCausingPackage')(
	function* (input: {
		env: Env
		orgId: string
		packageId: string
		hooks?: ResourceEventDispatchHooks
	}) {
		const loadHook = input.hooks?.loadPackage
		if (loadHook)
			return yield* legacy('resource-events.loadPackageHook', () =>
				loadHook(input),
			)
		const [savedPackage] = yield* legacy(
			'resource-events.listCausingPackages',
			() =>
				listSavedPackagesByIds(input.env.APP_DB, {
					userId: input.orgId,
					packageIds: [input.packageId],
				}),
		)
		return savedPackage ?? null
	},
)

/**
 * Who may receive the event: anyone who can see the resource. Membership
 * needs `member:read`; memories and anything unresolvable reach Owners only.
 */
const resolveAudience = Effect.fn('resource-events.resolveAudience')(function* (
	env: Env,
	orgId: string,
	projection: ResourceChangeProjection,
): Effect.fn.Return<EnablementAudience, unknown> {
	const id = projection.resourceId
	switch (projection.kind) {
		case 'credential':
		case 'package':
		case 'job':
			return { resource: id ? { type: projection.kind, id } : null }
		case 'membership':
			return { resource: null, orgPermission: 'member:read' }
		case 'trigger': {
			const enablement = id
				? yield* getEnablementById({ db: env.APP_DB, orgId, id })
				: null
			if (enablement?.triggerKind === 'subscription') {
				return { resource: { type: 'package', id: enablement.instanceId } }
			}
			if (enablement?.triggerKind === 'cron') {
				return { resource: { type: 'job', id: enablement.instanceId } }
			}
			return { resource: null }
		}
		case 'memory':
			return { resource: null }
		default: {
			const exhaustive: never = projection.kind
			return yield* Effect.fail(
				new Error(`Unknown resource kind: ${String(exhaustive)}`),
			)
		}
	}
})

/** The name people know the resource by. Never an internal id. */
const resolveDisplayName = Effect.fn('resource-events.resolveDisplayName')(
	function* (env: Env, orgId: string, projection: ResourceChangeProjection) {
		return yield* Effect.gen(function* () {
			if (projection.kind === 'membership' && projection.targetUserId) {
				const row = yield* d1('resource-events.selectTargetUsername', () =>
					env.APP_DB.prepare(
						`SELECT username FROM users WHERE stable_user_id = ?${andLiveDeletedAtSql()} LIMIT 1`,
					)
						.bind(projection.targetUserId)
						.first<{ username: string | null }>(),
				).pipe(Effect.mapError(outboundCause))
				return row?.username ?? null
			}
			if (projection.name) return projection.name
			if (projection.kind === 'credential' && projection.resourceId) {
				const resourceId = projection.resourceId
				const credential = yield* legacy(
					'resource-events.getOrgCredential',
					() => getOrgCredential(env.APP_DB, orgId, resourceId),
				)
				return credential?.name ?? null
			}
			if (projection.kind === 'package' && projection.resourceId) {
				const resourceId = projection.resourceId
				const [savedPackage] = yield* legacy(
					'resource-events.listDisplayPackages',
					() =>
						listSavedPackagesByIds(env.APP_DB, {
							userId: orgId,
							packageIds: [resourceId],
						}),
				)
				return savedPackage?.kodyId ?? null
			}
			return null
		}).pipe(
			Effect.match({
				onSuccess: (name) => name,
				onFailure: (error) => {
					console.warn('resource-change-event-name-failed', {
						topic: projection.topic,
						error,
					})
					return null
				},
			}),
		)
	},
)

const dropMessages: Record<ResourceEventDropReason, string> = {
	own_change:
		'this package made the change itself, and a package never receives events about its own changes.',
	chain_limit: `it came from a chain of more than ${maxResourceEventDepth} resource change events started by changes packages made, and Kody stops a chain after ${maxResourceEventDepth}.`,
}

/**
 * A warning in the package's activity naming the event Kody dropped and why,
 * so a package author can see why a handler did not run.
 */
export const recordDroppedResourceEvent = Effect.fn(
	'resource-events.recordDrop',
)(function* (input: {
	env: Env
	savedPackage: SavedPackageRecord
	topic: string
	reason: ResourceEventDropReason
	auditId: string
}) {
	yield* legacy('resource-events.recordRunRecord', () =>
		recordRunRecord({
			env: input.env,
			userId: input.savedPackage.userId,
			context: {
				surface: 'subscription',
				name: input.topic,
				packageId: input.savedPackage.id,
				kodyId: input.savedPackage.kodyId,
				sourceId: input.savedPackage.sourceId,
				idempotencyKey: `resource-event-dropped:${input.auditId}:${input.savedPackage.id}`,
				metadata: {
					dropped_event: input.topic,
					drop_reason: input.reason,
				},
			},
			status: 'success',
			logs: [
				{
					level: 'warn',
					message: `Kody did not deliver ${input.topic} to this package: ${dropMessages[input.reason]}`,
					fields: { event: input.topic, reason: input.reason },
				},
			],
		}),
	).pipe(
		Effect.match({
			onSuccess: () => {},
			onFailure: (error) => {
				console.warn('resource-change-event-drop-record-failed', {
					topic: input.topic,
					error,
				})
			},
		}),
	)
})
