import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import { runQueueableDynamicWorkerWork } from '#worker/dynamic-worker-evaluation-budget.ts'
import { listLiveSubscriptionTargetsForEnablers } from '#worker/enablements/repo.ts'
import { listAdminStableUserIds } from '#worker/identity/permissions-db.ts'
import { listPackageSubscriptions } from '#worker/package-registry/manifest.ts'
import {
	listSavedPackagesByIds,
	listSavedPackagesByUserId,
} from '#worker/package-registry/repo.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import {
	readPreExecutionPackageInvocationInfrastructureCode,
	readRetryablePackageInvocationInfrastructureCode,
} from './infrastructure-codes.ts'
import {
	type LoadedManifestForSavedPackage,
	loadManifestsForSavedPackages,
	mapSettledInChunks,
} from './saved-package-manifest-discovery.ts'
import { invokePackageSubscription } from './service.ts'
import {
	fillPackageSubscriptionTopicMapFromWakeScan,
	readPackageSubscriptionTopicGeneration,
	tryReadPackageSubscriptionTopicMap,
} from './subscription-topic-cache.ts'

export {
	readPreExecutionPackageInvocationInfrastructureCode,
	readRetryablePackageInvocationInfrastructureCode,
	mapSettledInChunks,
}

export type LoadedPackageSubscription = {
	savedPackage: SavedPackageRecord
	subscription: ReturnType<typeof listPackageSubscriptions>[number]
}

type AdminDispatchTarget = LoadedPackageSubscription & {
	/** Only these people's enablements run; absent runs every enabler. */
	enablerIds?: ReadonlyArray<string>
}

function isMissingSavedPackagesTableError(error: unknown) {
	return (
		error instanceof Error &&
		error.message.toLowerCase().includes('no such table: saved_packages')
	)
}

function collectLoadedPackageSubscriptions(input: {
	topic: string
	savedPackages: ReadonlyArray<SavedPackageRecord>
	settled: ReadonlyArray<PromiseSettledResult<LoadedManifestForSavedPackage>>
	onFulfilled?: (loaded: LoadedManifestForSavedPackage) => void
}): {
	subscriptions: Array<LoadedPackageSubscription>
	discoveryErrors: Array<unknown>
} {
	const subscriptions: Array<LoadedPackageSubscription> = []
	const discoveryErrors: Array<unknown> = []
	for (const [index, result] of input.settled.entries()) {
		if (result.status === 'fulfilled') {
			input.onFulfilled?.(result.value)
			const subscription = listPackageSubscriptions(result.value.manifest).find(
				(candidate) => candidate.topic === input.topic,
			)
			if (subscription) {
				subscriptions.push({
					savedPackage: result.value.savedPackage,
					subscription,
				})
			}
			continue
		}
		const savedPackage = input.savedPackages[index]
		console.warn('admin-package-subscription-manifest-load-failed', {
			topic: input.topic,
			packageId: savedPackage?.id,
			sourceId: savedPackage?.sourceId,
			error: result.reason,
		})
		discoveryErrors.push(result.reason)
	}
	return { subscriptions, discoveryErrors }
}

/**
 * One user's saved packages that declare `topic`. Prefer the per-user KV
 * topic→package map (one get on hit); on miss, scan manifests once, fill KV,
 * then load only candidate packages. Missing `saved_packages` resolves empty;
 * per-package manifest load failures are collected, not thrown.
 */
export const loadMatchingPackageSubscriptions = Effect.fn(
	'package-invocations.admin-package-subscriptions.loadMatchingPackageSubscriptions',
)(function* (input: {
	env: Pick<Env, 'APP_DB' | 'BUNDLE_ARTIFACTS_KV'>
	baseUrl: string
	userId: string
	topic: string
}): Effect.fn.Return<
	{
		subscriptions: Array<LoadedPackageSubscription>
		discoveryErrors: Array<unknown>
	},
	unknown
> {
	const cached = yield* tryReadPackageSubscriptionTopicMap({
		env: input.env,
		userId: input.userId,
	}).pipe(Effect.catch(() => Effect.succeed(null)))

	if (cached) {
		const packageIds = cached.byTopic[input.topic] ?? []
		if (packageIds.length === 0) {
			return { subscriptions: [], discoveryErrors: [] }
		}
		const savedPackagesAttempt = yield* legacy(
			'package-registry.listSavedPackagesByIds',
			() =>
				listSavedPackagesByIds(input.env.APP_DB, {
					userId: input.userId,
					packageIds,
				}),
		).pipe(
			Effect.map((value) => ({ ok: true as const, value })),
			Effect.catch((error) => {
				if (isMissingSavedPackagesTableError(error)) {
					return Effect.succeed({ ok: false as const })
				}
				return Effect.fail(error)
			}),
		)
		if (!savedPackagesAttempt.ok) {
			return { subscriptions: [], discoveryErrors: [] }
		}
		return yield* loadSubscriptionsForSavedPackages({
			...input,
			savedPackages: savedPackagesAttempt.value,
		})
	}

	// Miss or no usable KV: scan every package once. When KV is available,
	// fill the map from that same scan so a second wake does not rescan.
	const savedPackagesAttempt = yield* legacy(
		'package-registry.listSavedPackagesByUserId',
		() =>
			listSavedPackagesByUserId(input.env.APP_DB, {
				userId: input.userId,
			}),
	).pipe(
		Effect.map((value) => ({ ok: true as const, value })),
		Effect.catch((error) => {
			if (isMissingSavedPackagesTableError(error)) {
				return Effect.succeed({ ok: false as const })
			}
			return Effect.fail(error)
		}),
	)
	if (!savedPackagesAttempt.ok) {
		return { subscriptions: [], discoveryErrors: [] }
	}
	const savedPackages = savedPackagesAttempt.value
	if (savedPackages.length === 0) {
		yield* Effect.gen(function* () {
			const generation = yield* readPackageSubscriptionTopicGeneration({
				env: input.env,
				userId: input.userId,
			})
			yield* fillPackageSubscriptionTopicMapFromWakeScan({
				env: input.env,
				userId: input.userId,
				generation,
				byTopic: {},
				manifestLoadFailures: 0,
			})
		}).pipe(
			Effect.catch((error) =>
				Effect.sync(() => {
					console.warn('package-subscription-topic-map-fill-failed', {
						userId: input.userId,
						error,
					})
				}),
			),
		)
		return { subscriptions: [], discoveryErrors: [] }
	}

	const byTopic = new Map<string, Set<string>>()
	const generation = yield* readPackageSubscriptionTopicGeneration({
		env: input.env,
		userId: input.userId,
	}).pipe(Effect.catch(() => Effect.succeed(0)))
	const settled = yield* loadManifestsForSavedPackages({
		env: input.env,
		userId: input.userId,
		savedPackages,
	})
	const { subscriptions, discoveryErrors } = collectLoadedPackageSubscriptions({
		topic: input.topic,
		savedPackages,
		settled,
		onFulfilled: (loaded) => {
			for (const subscription of listPackageSubscriptions(loaded.manifest)) {
				const packageIds = byTopic.get(subscription.topic) ?? new Set<string>()
				packageIds.add(loaded.savedPackage.id)
				byTopic.set(subscription.topic, packageIds)
			}
		},
	})

	// Incomplete scans must not be cached: a temporary manifest failure would
	// drop that package from every later wake until the next publish.
	if (discoveryErrors.length === 0) {
		yield* Effect.gen(function* () {
			const serialized: Record<string, Array<string>> = {}
			for (const topic of [...byTopic.keys()].sort((left, right) =>
				left.localeCompare(right),
			)) {
				serialized[topic] = [...(byTopic.get(topic) ?? [])].sort(
					(left, right) => left.localeCompare(right),
				)
			}
			yield* fillPackageSubscriptionTopicMapFromWakeScan({
				env: input.env,
				userId: input.userId,
				generation,
				byTopic: serialized,
				manifestLoadFailures: 0,
			})
		}).pipe(
			Effect.catch((error) =>
				Effect.sync(() => {
					console.warn('package-subscription-topic-map-fill-failed', {
						userId: input.userId,
						error,
					})
				}),
			),
		)
	}

	return { subscriptions, discoveryErrors }
})

const loadSubscriptionsForSavedPackages = Effect.fn(
	'package-invocations.admin-package-subscriptions.loadSubscriptionsForSavedPackages',
)(function* (input: {
	env: Pick<Env, 'APP_DB' | 'BUNDLE_ARTIFACTS_KV'>
	userId: string
	topic: string
	savedPackages: Array<SavedPackageRecord>
}) {
	if (input.savedPackages.length === 0) {
		return { subscriptions: [], discoveryErrors: [] }
	}
	const settled = yield* loadManifestsForSavedPackages({
		env: input.env,
		userId: input.userId,
		savedPackages: input.savedPackages,
	})
	return collectLoadedPackageSubscriptions({
		topic: input.topic,
		savedPackages: input.savedPackages,
		settled,
	})
})

/**
 * Packages in any org where a current admin turned on a subscription to
 * `topic`, minus `skipOrgIds`. Per-org load failures are collected.
 */
const loadAdminEnabledPackageSubscriptions = Effect.fn(
	'package-invocations.admin-package-subscriptions.loadAdminEnabledPackageSubscriptions',
)(function* (input: {
	env: Pick<Env, 'APP_DB' | 'BUNDLE_ARTIFACTS_KV'>
	topic: string
	adminUserIds: ReadonlyArray<string>
	skipOrgIds: ReadonlySet<string>
}) {
	const subscriptions: Array<LoadedPackageSubscription> = []
	const discoveryErrors: Array<unknown> = []
	if (input.adminUserIds.length === 0) {
		return { subscriptions, discoveryErrors }
	}
	const targets = yield* legacy(
		'enablements.listLiveSubscriptionTargetsForEnablers',
		() =>
			listLiveSubscriptionTargetsForEnablers({
				db: input.env.APP_DB,
				topic: input.topic,
				enablerUserIds: input.adminUserIds,
			}),
	)
	const packageIdsByOrg = new Map<string, Array<string>>()
	for (const target of targets) {
		if (input.skipOrgIds.has(target.orgId)) continue
		const packageIds = packageIdsByOrg.get(target.orgId) ?? []
		packageIds.push(target.packageId)
		packageIdsByOrg.set(target.orgId, packageIds)
	}
	const orgIds = [...packageIdsByOrg.keys()]
	const loaded = yield* mapSettledInChunks(orgIds, (orgId) =>
		Effect.gen(function* () {
			const savedPackagesAttempt = yield* legacy(
				'package-registry.listSavedPackagesByIds',
				() =>
					listSavedPackagesByIds(input.env.APP_DB, {
						userId: orgId,
						packageIds: packageIdsByOrg.get(orgId) ?? [],
					}),
			).pipe(
				Effect.map((value) => ({ ok: true as const, value })),
				Effect.catch((error) => {
					if (isMissingSavedPackagesTableError(error)) {
						return Effect.succeed({ ok: false as const })
					}
					return Effect.fail(error)
				}),
			)
			if (!savedPackagesAttempt.ok) {
				return { subscriptions: [], discoveryErrors: [] }
			}
			return yield* loadSubscriptionsForSavedPackages({
				env: input.env,
				userId: orgId,
				topic: input.topic,
				savedPackages: savedPackagesAttempt.value,
			})
		}),
	)
	for (const [index, result] of loaded.entries()) {
		if (result.status === 'fulfilled') {
			subscriptions.push(...result.value.subscriptions)
			discoveryErrors.push(...result.value.discoveryErrors)
			continue
		}
		console.warn('admin-package-subscription-discovery-failed', {
			topic: input.topic,
			orgId: orgIds[index],
			error: result.reason,
		})
		discoveryErrors.push(result.reason)
	}
	return { subscriptions, discoveryErrors }
})

/**
 * Fans an admin event out to every package, in any org, where someone who
 * holds the admin role at dispatch time turned on a subscription to `topic`;
 * only those admins' enablements run, and the run gate still checks each
 * one's org and package access. Packages owned by the `additionalOwnerIds`
 * orgs the caller trusts with the payload run for every enabler. Failures
 * warn and skip by default; opt-in retry flags reject after all
 * successfully discovered sibling attempts finish.
 */
export const dispatchAdminPackageSubscriptionEvent = Effect.fn(
	'package-invocations.admin-package-subscriptions.dispatchAdminPackageSubscriptionEvent',
)(function* (input: {
	env: Pick<Env, 'APP_DB' | 'BUNDLE_ARTIFACTS_KV'>
	baseUrl: string
	topic: string
	getParams: () => Record<string, unknown> | Promise<Record<string, unknown>>
	source: string
	buildIdempotencyKey: (savedPackage: SavedPackageRecord) => string
	actorTokenId?: string
	additionalOwnerIds?: ReadonlyArray<string>
	retryDiscoveryFailures?: boolean
	retryInvocationInfrastructureFailures?: boolean
	retryOnlyPreExecutionInfrastructureFailures?: boolean
	waitUntil?: (promise: Promise<unknown>) => void
}) {
	const adminUserIds = yield* legacy('identity.listAdminStableUserIds', () =>
		listAdminStableUserIds(input.env.APP_DB),
	)
	const trustedOrgIds = [...new Set(input.additionalOwnerIds ?? [])]
	if (adminUserIds.length === 0 && trustedOrgIds.length === 0) {
		return []
	}
	const subscriptions: Array<AdminDispatchTarget> = []
	const discoveryErrors: Array<unknown> = []
	const discoveryTasks = [
		loadAdminEnabledPackageSubscriptions({
			env: input.env,
			topic: input.topic,
			adminUserIds,
			skipOrgIds: new Set(trustedOrgIds),
		}),
		...trustedOrgIds.map((orgId) =>
			loadMatchingPackageSubscriptions({
				env: input.env,
				baseUrl: input.baseUrl,
				userId: orgId,
				topic: input.topic,
			}),
		),
	]
	const settledDiscovery = yield* Effect.forEach(
		discoveryTasks,
		(task) =>
			task.pipe(
				Effect.map((value) => ({ status: 'fulfilled' as const, value })),
				Effect.catch((reason) =>
					Effect.succeed({ status: 'rejected' as const, reason }),
				),
			),
		{ concurrency: 'unbounded' },
	)
	for (const [index, result] of settledDiscovery.entries()) {
		if (result.status === 'fulfilled') {
			subscriptions.push(
				...result.value.subscriptions.map((subscription) =>
					index === 0
						? { ...subscription, enablerIds: adminUserIds }
						: subscription,
				),
			)
			discoveryErrors.push(...result.value.discoveryErrors)
			continue
		}
		console.warn('admin-package-subscription-discovery-failed', {
			topic: input.topic,
			...(index === 0 ? {} : { orgId: trustedOrgIds[index - 1] }),
			error: result.reason,
		})
		discoveryErrors.push(result.reason)
	}
	if (subscriptions.length === 0) {
		if (input.retryDiscoveryFailures && discoveryErrors.length > 0) {
			return yield* Effect.fail(
				new Error('Admin package subscription discovery failed.', {
					cause: discoveryErrors[0],
				}),
			)
		}
		return []
	}
	const params = yield* legacy('admin-package-subscriptions.getParams', () =>
		Promise.resolve(input.getParams()),
	)
	const invoked = yield* legacy(
		'dynamic-worker-evaluation-budget.runQueueableDynamicWorkerWork',
		() =>
			runQueueableDynamicWorkerWork(() =>
				runEdge(
					mapSettledInChunks(subscriptions, ({ savedPackage, enablerIds }) =>
						Effect.gen(function* () {
							const response = yield* invokePackageSubscription({
								env: input.env as Env,
								baseUrl: input.baseUrl,
								savedPackage,
								topic: input.topic,
								params,
								idempotencyKey: input.buildIdempotencyKey(savedPackage),
								source: input.source,
								actorTokenId: input.actorTokenId,
								request: { kind: 'platform-event', sourceId: input.source },
								...(enablerIds ? { enablerIds } : {}),
								waitUntil: input.waitUntil,
							})
							if (response.status < 200 || response.status >= 400) {
								console.warn('admin-package-subscription-handler-failed', {
									topic: input.topic,
									packageId: savedPackage.id,
									status: response.status,
								})
							}
							return {
								response,
								retryableInfrastructureCode:
									input.retryInvocationInfrastructureFailures
										? input.retryOnlyPreExecutionInfrastructureFailures
											? readPreExecutionPackageInvocationInfrastructureCode(
													response,
												)
											: readRetryablePackageInvocationInfrastructureCode(
													response,
												)
										: null,
							}
						}),
					),
				),
			),
	)
	const invocationInfrastructureErrors: Array<unknown> = []
	const responses = invoked.map((result, index) => {
		if (result.status === 'fulfilled') {
			if (result.value.retryableInfrastructureCode) {
				invocationInfrastructureErrors.push(
					new Error(
						`Retryable package invocation infrastructure response: ${result.value.retryableInfrastructureCode}.`,
					),
				)
			}
			return result.value.response
		}
		console.warn('admin-package-subscription-invocation-failed', {
			topic: input.topic,
			packageId: subscriptions[index]?.savedPackage.id,
			error: result.reason,
		})
		if (input.retryInvocationInfrastructureFailures) {
			invocationInfrastructureErrors.push(result.reason)
		}
		return null
	})
	if (input.retryDiscoveryFailures && discoveryErrors.length > 0) {
		return yield* Effect.fail(
			new Error('Admin package subscription discovery failed.', {
				cause: discoveryErrors[0],
			}),
		)
	}
	if (invocationInfrastructureErrors.length > 0) {
		return yield* Effect.fail(
			new Error(
				'Admin package subscription dispatch encountered retryable package invocation infrastructure errors.',
				{ cause: invocationInfrastructureErrors[0] },
			),
		)
	}
	return responses
})
