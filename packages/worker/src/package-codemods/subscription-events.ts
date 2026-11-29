// effect-edge: dynamic worker admission callback and Cloudflare waitUntil
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { runQueueableDynamicWorkerWork } from '#worker/dynamic-worker-evaluation-budget.ts'
import {
	loadMatchingPackageSubscriptions,
	type LoadedPackageSubscription,
	readPreExecutionPackageInvocationInfrastructureCode,
} from '#worker/package-invocations/admin-package-subscriptions.ts'
import { invokePackageSubscription } from '#worker/package-invocations/service.ts'

export const packageCodemodAppliedTopic = 'package.codemod.applied'
export const packageCodemodRevertedTopic = 'package.codemod.reverted'

export type PackageCodemodSubscriptionTopic =
	| typeof packageCodemodAppliedTopic
	| typeof packageCodemodRevertedTopic

export type PackageCodemodSubscriptionEnvelope = {
	event: PackageCodemodSubscriptionTopic
	codemod: {
		id: string
		description: string
	}
	package: {
		package_id: string
		kody_id: string
	}
	run: {
		run_id: string
		item_id: string
	}
	changed_paths: Array<string>
	before_commit: string | null
	after_commit: string | null
}

export type LoadedCodemodSubscription = LoadedPackageSubscription

function buildPackageCodemodEventPayload(input: {
	topic: PackageCodemodSubscriptionTopic
	codemodId: string
	codemodDescription: string
	packageId: string
	kodyId: string
	runId: string
	itemId: string
	changedPaths: Array<string>
	beforeCommit: string | null
	afterCommit: string | null
}): PackageCodemodSubscriptionEnvelope {
	return {
		event: input.topic,
		codemod: {
			id: input.codemodId,
			description: input.codemodDescription,
		},
		package: {
			package_id: input.packageId,
			kody_id: input.kodyId,
		},
		run: {
			run_id: input.runId,
			item_id: input.itemId,
		},
		changed_paths: input.changedPaths,
		before_commit: input.beforeCommit,
		after_commit: input.afterCommit,
	}
}

function buildSubscriptionIdempotencyKey(input: {
	itemId: string
	topic: PackageCodemodSubscriptionTopic
	packageId: string
}) {
	return `package-codemod:${input.itemId}:${input.topic}:${input.packageId}`
}

export const loadMatchingCodemodSubscriptions = Effect.fn(
	'subscription-events.loadMatchingCodemodSubscriptions',
)(function* (input: {
	env: Pick<Env, 'APP_DB' | 'BUNDLE_ARTIFACTS_KV'>
	baseUrl: string
	userId: string
	topic: PackageCodemodSubscriptionTopic
}): Effect.fn.Return<
	{
		subscriptions: Array<LoadedCodemodSubscription>
		discoveryErrors: Array<unknown>
	},
	unknown
> {
	return yield* Effect.gen(function* () {
		return yield* legacy('loadMatchingPackageSubscriptions', () =>
			loadMatchingPackageSubscriptions(input),
		)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.sync(() => {
				const error = Cause.squash(cause)

				return { subscriptions: [], discoveryErrors: [error] }
			}),
		),
	)
})

export function createPackageCodemodSubscriptionCache() {
	const cache = new Map<
		string,
		ReturnType<typeof loadMatchingCodemodSubscriptions>
	>()
	return {
		load(input: Parameters<typeof loadMatchingCodemodSubscriptions>[0]) {
			return Effect.gen(function* () {
				const key = `${input.userId}:${input.topic}`
				const existing = cache.get(key)
				if (existing) return yield* existing
				const pending = yield* Effect.cached(
					loadMatchingCodemodSubscriptions(input),
				)
				cache.set(key, pending)
				return yield* pending
			})
		},
	}
}

const invokeCodemodSubscriptions = Effect.fn(
	'subscription-events.invokeCodemodSubscriptions',
)(function* (input: {
	env: Pick<Env, 'APP_DB' | 'BUNDLE_ARTIFACTS_KV' | 'APP_BASE_URL'>
	baseUrl: string
	topic: PackageCodemodSubscriptionTopic
	itemId: string
	eventPayload: PackageCodemodSubscriptionEnvelope
	subscriptions: Array<LoadedCodemodSubscription>
	discoveryErrors: Array<unknown>
	waitUntil?: (promise: Promise<unknown>) => void
}) {
	const settled = yield* legacy('runQueueableDynamicWorkerWork', () =>
		runQueueableDynamicWorkerWork(() =>
			runEdge(
				Effect.gen(function* () {
					return yield* Effect.forEach(
						input.subscriptions,
						({ savedPackage }) =>
							Effect.gen(function* () {
								const response = yield* legacy(
									'invokePackageSubscription',
									() =>
										invokePackageSubscription({
											env: input.env as Env,
											baseUrl: input.baseUrl,
											savedPackage,
											topic: input.topic,
											params: input.eventPayload as Record<string, unknown>,
											idempotencyKey: buildSubscriptionIdempotencyKey({
												itemId: input.itemId,
												topic: input.topic,
												packageId: savedPackage.id,
											}),
											source: 'package-codemods',
											request: {
												kind: 'platform-event',
												sourceId: 'package-codemods',
											},
											waitUntil: input.waitUntil,
										}),
								)
								const retryableCode =
									readPreExecutionPackageInvocationInfrastructureCode(response)
								if (retryableCode) {
									return yield* Effect.fail(
										new Error(
											`Retryable package invocation infrastructure response: ${retryableCode}.`,
										),
									)
								}
								return response
							}).pipe(
								Effect.exit,
								Effect.map((exit) =>
									Exit.isSuccess(exit)
										? { status: 'fulfilled' as const, value: exit.value }
										: {
												status: 'rejected' as const,
												reason: Cause.squash(exit.cause),
											},
								),
							),
						{ concurrency: 'unbounded' },
					)
				}),
			),
		),
	)
	for (const result of settled) {
		if (result.status === 'rejected') {
			console.warn('package codemod subscription invoke failed', {
				topic: input.topic,
				itemId: input.itemId,
				error: result.reason,
			})
		}
	}
	if (input.discoveryErrors.length > 0) {
		console.warn('package codemod subscription discovery incomplete', {
			topic: input.topic,
			itemId: input.itemId,
			errorCount: input.discoveryErrors.length,
			error: input.discoveryErrors[0],
		})
	}
	return settled.map((result) =>
		result.status === 'fulfilled' ? result.value : null,
	)
})

/**
 * Fan a package codemod apply/revert event out to the owning user's packages
 * that declare the topic. Best-effort: never throws into the codemod engine.
 * When `waitUntil` is provided, the fan-out is scheduled there and this
 * returns immediately.
 */
export const dispatchPackageCodemodSubscriptionEvent = Effect.fn(
	'subscription-events.dispatchPackageCodemodSubscriptionEvent',
)(function* (input: {
	env: Pick<Env, 'APP_DB' | 'BUNDLE_ARTIFACTS_KV' | 'APP_BASE_URL'>
	userId: string
	topic: PackageCodemodSubscriptionTopic
	codemodId: string
	codemodDescription: string
	packageId: string
	kodyId: string
	runId: string
	itemId: string
	changedPaths: Array<string>
	beforeCommit: string | null
	afterCommit: string | null
	waitUntil?: (promise: Promise<unknown>) => void
	subscriptionCache?: ReturnType<typeof createPackageCodemodSubscriptionCache>
}) {
	const run = () =>
		Effect.gen(function* () {
			return yield* Effect.gen(function* () {
				const baseUrl = getAppBaseUrl({ env: input.env })
				const loader =
					input.subscriptionCache?.load.bind(input.subscriptionCache) ??
					loadMatchingCodemodSubscriptions
				const { subscriptions, discoveryErrors } = yield* loader({
					env: input.env,
					baseUrl,
					userId: input.userId,
					topic: input.topic,
				})
				const eventPayload = buildPackageCodemodEventPayload({
					topic: input.topic,
					codemodId: input.codemodId,
					codemodDescription: input.codemodDescription,
					packageId: input.packageId,
					kodyId: input.kodyId,
					runId: input.runId,
					itemId: input.itemId,
					changedPaths: input.changedPaths,
					beforeCommit: input.beforeCommit,
					afterCommit: input.afterCommit,
				})
				return yield* invokeCodemodSubscriptions({
					env: input.env,
					baseUrl,
					topic: input.topic,
					itemId: input.itemId,
					eventPayload,
					subscriptions,
					discoveryErrors,
					waitUntil: input.waitUntil,
				})
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.sync(() => {
						const error = Cause.squash(cause)

						console.warn('package codemod subscription dispatch failed', {
							topic: input.topic,
							itemId: input.itemId,
							error,
						})
						return []
					}),
				),
			)
		})

	if (input.waitUntil) {
		input.waitUntil(runEdge(run()))
		return []
	}
	return yield* run()
})
