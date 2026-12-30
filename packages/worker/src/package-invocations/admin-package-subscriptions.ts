import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { runQueueableDynamicWorkerWork } from '#worker/dynamic-worker-evaluation-budget.ts'
import { listAdminSubscriptionTargets } from '#worker/enablements/repo.ts'
import { listPackageSubscriptions } from '#worker/package-registry/manifest.ts'
import {
	listSavedPackagesByIds,
	listSavedPackagesByUserId,
} from '#worker/package-registry/repo.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import {
	isPreExecutionPackageInvocationInfrastructureCode,
	PreExecutionPackageInvocationInfrastructureError,
	readPreExecutionPackageInvocationInfrastructureCode,
	readPreExecutionPackageInvocationInfrastructureErrorCode,
	readRetryablePackageInvocationInfrastructureCode,
} from './infrastructure-codes.ts'
import {
	InvocationReclaimDeferred,
	latestInvocationReclaimDeferral,
	readInvocationReclaimDeferral,
} from './queue-deferral.ts'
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
export async function loadMatchingPackageSubscriptions(input: {
	env: Pick<Env, 'APP_DB' | 'BUNDLE_ARTIFACTS_KV'>
	baseUrl: string
	userId: string
	topic: string
}) {
	const cached = await tryReadPackageSubscriptionTopicMap({
		env: input.env,
		userId: input.userId,
	}).catch((error: unknown) => {
		reportHandledError('read-package-subscription-topic-cache', error)
		return null
	})

	if (cached) {
		const packageIds = cached.byTopic[input.topic] ?? []
		if (packageIds.length === 0) {
			return { subscriptions: [], discoveryErrors: [] }
		}
		let savedPackages: Array<SavedPackageRecord>
		try {
			savedPackages = await listSavedPackagesByIds(input.env.APP_DB, {
				userId: input.userId,
				packageIds,
			})
		} catch (error) {
			if (isMissingSavedPackagesTableError(error)) {
				return { subscriptions: [], discoveryErrors: [] }
			}
			throw error
		}
		return await loadSubscriptionsForSavedPackages({
			...input,
			savedPackages,
		})
	}

	// Miss or no usable KV: scan every package once. When KV is available,
	// fill the map from that same scan so a second wake does not rescan.
	let savedPackages: Array<SavedPackageRecord>
	try {
		savedPackages = await listSavedPackagesByUserId(input.env.APP_DB, {
			userId: input.userId,
		})
	} catch (error) {
		if (isMissingSavedPackagesTableError(error)) {
			return { subscriptions: [], discoveryErrors: [] }
		}
		throw error
	}
	if (savedPackages.length === 0) {
		try {
			const generation = await readPackageSubscriptionTopicGeneration({
				env: input.env,
				userId: input.userId,
			})
			await fillPackageSubscriptionTopicMapFromWakeScan({
				env: input.env,
				userId: input.userId,
				generation,
				byTopic: {},
				manifestLoadFailures: 0,
			})
		} catch (error) {
			console.warn('package-subscription-topic-map-fill-failed', {
				userId: input.userId,
				error,
			})
		}
		return { subscriptions: [], discoveryErrors: [] }
	}

	const byTopic = new Map<string, Set<string>>()
	const generation = await readPackageSubscriptionTopicGeneration({
		env: input.env,
		userId: input.userId,
	}).catch((error: unknown) => {
		reportHandledError('read-package-subscription-topic-generation', error)
		return 0
	})
	const settled = await loadManifestsForSavedPackages({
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
		try {
			const serialized: Record<string, Array<string>> = {}
			for (const topic of [...byTopic.keys()].sort((left, right) =>
				left.localeCompare(right),
			)) {
				serialized[topic] = [...(byTopic.get(topic) ?? [])].sort(
					(left, right) => left.localeCompare(right),
				)
			}
			await fillPackageSubscriptionTopicMapFromWakeScan({
				env: input.env,
				userId: input.userId,
				generation,
				byTopic: serialized,
				manifestLoadFailures: 0,
			})
		} catch (error) {
			console.warn('package-subscription-topic-map-fill-failed', {
				userId: input.userId,
				error,
			})
		}
	}

	return { subscriptions, discoveryErrors }
}

async function loadSubscriptionsForSavedPackages(input: {
	env: Pick<Env, 'APP_DB' | 'BUNDLE_ARTIFACTS_KV'>
	userId: string
	topic: string
	savedPackages: Array<SavedPackageRecord>
}) {
	if (input.savedPackages.length === 0) {
		return { subscriptions: [], discoveryErrors: [] }
	}
	const settled = await loadManifestsForSavedPackages({
		env: input.env,
		userId: input.userId,
		savedPackages: input.savedPackages,
	})
	return collectLoadedPackageSubscriptions({
		topic: input.topic,
		savedPackages: input.savedPackages,
		settled,
	})
}

/**
 * Packages in any org where a current admin turned on a subscription to
 * `topic`, minus `skipOrgIds`. Per-org load failures are collected.
 */
async function loadAdminEnabledPackageSubscriptions(input: {
	env: Pick<Env, 'APP_DB' | 'BUNDLE_ARTIFACTS_KV'>
	topic: string
	skipOrgIds: ReadonlySet<string>
}) {
	const subscriptions: Array<AdminDispatchTarget> = []
	const discoveryErrors: Array<unknown> = []
	const targets = await listAdminSubscriptionTargets({
		db: input.env.APP_DB,
		topic: input.topic,
	})
	const adminUserIds = [
		...new Set(targets.map((target) => target.enablerUserId)),
	]
	const packageIdsByOrg = new Map<string, Set<string>>()
	for (const target of targets) {
		if (input.skipOrgIds.has(target.orgId)) continue
		const packageIds = packageIdsByOrg.get(target.orgId) ?? new Set<string>()
		packageIds.add(target.packageId)
		packageIdsByOrg.set(target.orgId, packageIds)
	}
	const orgIds = [...packageIdsByOrg.keys()]
	const loaded = await mapSettledInChunks(orgIds, async (orgId) => {
		let savedPackages: Array<SavedPackageRecord>
		try {
			savedPackages = await listSavedPackagesByIds(input.env.APP_DB, {
				userId: orgId,
				packageIds: [...(packageIdsByOrg.get(orgId) ?? [])],
			})
		} catch (error) {
			if (isMissingSavedPackagesTableError(error)) {
				return { subscriptions: [], discoveryErrors: [] }
			}
			throw error
		}
		return await loadSubscriptionsForSavedPackages({
			env: input.env,
			userId: orgId,
			topic: input.topic,
			savedPackages,
		})
	})
	for (const [index, result] of loaded.entries()) {
		if (result.status === 'fulfilled') {
			subscriptions.push(
				...result.value.subscriptions.map((subscription) => ({
					...subscription,
					enablerIds: adminUserIds,
				})),
			)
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
}

/**
 * Fans an admin event out to every package, in any org, where someone who
 * holds the admin role at dispatch time turned on a subscription to `topic`;
 * only those admins' enablements run, and the run gate still checks each
 * one's org and package access. Packages owned by the `additionalOwnerIds`
 * orgs the caller trusts with the payload run for every enabler. Failures
 * warn and skip by default; opt-in retry flags reject after all
 * successfully discovered sibling attempts finish.
 */
export async function dispatchAdminPackageSubscriptionEvent(input: {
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
	deferInProgressInvocations?: boolean
	waitUntil?: (promise: Promise<unknown>) => void
}) {
	const trustedOrgIds = [...new Set(input.additionalOwnerIds ?? [])]
	const subscriptions: Array<AdminDispatchTarget> = []
	const discoveryErrors: Array<unknown> = []
	const [adminEnabled, ...trusted] = await Promise.allSettled([
		loadAdminEnabledPackageSubscriptions({
			env: input.env,
			topic: input.topic,
			skipOrgIds: new Set(trustedOrgIds),
		}),
		...trustedOrgIds.map(
			async (orgId) =>
				await loadMatchingPackageSubscriptions({
					env: input.env,
					baseUrl: input.baseUrl,
					userId: orgId,
					topic: input.topic,
				}),
		),
	])
	for (const [index, result] of [adminEnabled!, ...trusted].entries()) {
		if (result.status === 'fulfilled') {
			subscriptions.push(...result.value.subscriptions)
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
			throw new Error('Admin package subscription discovery failed.', {
				cause: discoveryErrors[0],
			})
		}
		return []
	}
	const params = await input.getParams()
	const invoked = await runQueueableDynamicWorkerWork(
		async () =>
			await mapSettledInChunks(
				subscriptions,
				async ({ savedPackage, enablerIds }) => {
					const response = await invokePackageSubscription({
						env: input.env as Env,
						baseUrl: input.baseUrl,
						savedPackage,
						topic: input.topic,
						params,
						idempotencyKey: input.buildIdempotencyKey(savedPackage),
						source: input.source,
						actorTokenId: input.actorTokenId,
						request: { kind: 'platform-event', sourceId: input.source },
						deferInProgressInvocations: input.deferInProgressInvocations,
						// A revoked enabler must not mask a sibling that needs redelivery.
						prioritizeRetryableFailures:
							input.retryInvocationInfrastructureFailures &&
							(input.retryOnlyPreExecutionInfrastructureFailures
								? true
								: 'all-infrastructure'),
						// An admin can lose the role during manifest or payload loading.
						// Trusted owners use their normal subscription audience instead.
						...(enablerIds
							? {
									enablerIds,
									requireSiteAdmin: true as const,
								}
							: {}),
						waitUntil: input.waitUntil,
					})
					const deferral = input.deferInProgressInvocations
						? readInvocationReclaimDeferral(response)
						: null
					if (deferral) throw deferral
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
									: readRetryablePackageInvocationInfrastructureCode(response)
								: null,
					}
				},
			),
	)
	const invocationInfrastructureErrors: Array<unknown> = []
	const reclaimDeferrals: Array<InvocationReclaimDeferred> = []
	const responses = invoked.map((result, index) => {
		if (result.status === 'fulfilled') {
			if (result.value.retryableInfrastructureCode) {
				const code = result.value.retryableInfrastructureCode
				invocationInfrastructureErrors.push(
					isPreExecutionPackageInvocationInfrastructureCode(code)
						? new PreExecutionPackageInvocationInfrastructureError(code)
						: new Error(
								`Retryable package invocation infrastructure response: ${code}.`,
							),
				)
			}
			return result.value.response
		}
		if (result.reason instanceof InvocationReclaimDeferred) {
			reclaimDeferrals.push(result.reason)
			return null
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
	const reclaimDeferral = latestInvocationReclaimDeferral(reclaimDeferrals)
	if (reclaimDeferral) throw reclaimDeferral
	if (input.retryDiscoveryFailures && discoveryErrors.length > 0) {
		throw new Error('Admin package subscription discovery failed.', {
			cause: discoveryErrors[0],
		})
	}
	if (invocationInfrastructureErrors.length > 0) {
		const nonPreExecutionError = invocationInfrastructureErrors.find(
			(error) =>
				!readPreExecutionPackageInvocationInfrastructureErrorCode(error),
		)
		throw new Error(
			'Admin package subscription dispatch encountered retryable package invocation infrastructure errors.',
			{ cause: nonPreExecutionError ?? invocationInfrastructureErrors[0] },
		)
	}
	return responses
}
