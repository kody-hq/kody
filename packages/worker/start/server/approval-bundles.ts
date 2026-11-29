// effect-edge: TanStack Start server functions and Cloudflare waitUntil
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import * as Deferred from 'effect/Deferred'
import * as Queue from 'effect/Queue'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { notFound, redirect } from '@tanstack/react-router'
import { z } from 'zod'
import {
	approvalBundleMaxItems,
	type ApprovalBundleApproveAllEvent,
} from '#universal/approval-bundles.ts'

const bundleInput = z.strictObject({
	orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
	bundleId: z.string().trim().min(1),
})

export const loadApprovalBundle = createServerFn({ method: 'GET' })
	.validator(bundleInput)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteRead, WebsiteAuthenticationError },
					{ loadApprovalViewerForSlug },
					{ loadApprovalBundleView },
					{ setResponseStatus, setResponseHeader },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/approval-bundle-decisions.ts',
							() => import('../../src/app/approval-bundle-decisions.ts'),
						),
						loadServerModule(
							'../../src/approval-bundles/service.ts',
							() => import('../../src/approval-bundles/service.ts'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* Effect.catchCause(
					Effect.suspend(() =>
						withWebsiteRead({}, ({ request, env, user }) =>
							Effect.gen(function* () {
								const viewer = yield* legacy('loadApprovalViewerForSlug', () =>
									loadApprovalViewerForSlug({
										request,
										env,
										user,
										orgSlug: data.orgSlug,
									}),
								)
								if (!viewer) return yield* Effect.fail(notFound())
								const result = yield* legacy('loadApprovalBundleView', () =>
									loadApprovalBundleView({
										viewer,
										bundleId: data.bundleId,
									}),
								)
								if ('href' in result)
									return yield* Effect.fail(redirect({ href: result.href }))
								setResponseHeader('X-Robots-Tag', 'noindex, nofollow')
								if (!result.ok) {
									setResponseStatus(result.reason === 'expired' ? 410 : 404)
								}
								return result
							}),
						),
					),
					(cause1) => {
						const error = Cause.squash(cause1)
						if (!(error instanceof WebsiteAuthenticationError))
							return Effect.fail(error)
						const href = `/@${encodeURIComponent(data.orgSlug)}/-/approvals/${encodeURIComponent(data.bundleId)}`
						return Effect.fail(
							redirect({
								href: `/login?redirectTo=${encodeURIComponent(href)}`,
							}),
						)
					},
				)
			}),
		),
	)

export const decideApprovalBundle = createServerFn({ method: 'POST' })
	.validator(
		bundleInput.extend({
			action: z.enum(['approve', 'deny']),
			item: z.string().trim().min(1),
			fingerprint: z.string().trim().min(1),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ loadApprovalViewerForSlug, decideApprovalBundleItem },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/approval-bundle-decisions.ts',
							() => import('../../src/app/approval-bundle-decisions.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation({}, ({ request, env, user }) =>
					Effect.gen(function* () {
						const viewer = yield* legacy('loadApprovalViewerForSlug', () =>
							loadApprovalViewerForSlug({
								request,
								env,
								user,
								orgSlug: data.orgSlug,
							}),
						)
						if (!viewer)
							return {
								ok: false as const,
								error: 'Approval bundle not found.',
								item: null,
							}
						const result = yield* legacy('decideApprovalBundleItem', () =>
							decideApprovalBundleItem({
								viewer,
								request,
								user: { ...user, request: viewer.request },
								bundleId: data.bundleId,
								decision: {
									action: data.action,
									item: data.item,
									fingerprint: data.fingerprint,
								},
							}),
						)
						return result.body
					}),
				)
			}),
		),
	)

/**
 * Approve all in one request. Items stream back as each starts and finishes.
 * The batch runs under `waitUntil`, so closing the tab does not cancel the
 * approvals already running.
 */
export const approveAllApprovalBundle = createServerFn({ method: 'POST' })
	.validator(
		bundleInput.extend({
			items: z
				.array(
					z.strictObject({
						item: z.string().trim().min(1),
						fingerprint: z.string().trim().min(1),
					}),
				)
				.min(1)
				.max(approvalBundleMaxItems),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ loadApprovalViewerForSlug, approveApprovalBundleItems },
					{ waitUntil },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/approval-bundle-decisions.ts',
							() => import('../../src/app/approval-bundle-decisions.ts'),
						),
						loadServerModule(
							'cloudflare:workers',
							() => import('cloudflare:workers'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const events = yield* Queue.unbounded<
					ApprovalBundleApproveAllEvent,
					Cause.Done
				>()
				const ready = yield* Deferred.make<boolean, unknown>()
				const run = withWebsiteMutation({}, ({ request, env, user }) =>
					Effect.gen(function* () {
						const viewer = yield* legacy('loadApprovalViewerForSlug', () =>
							loadApprovalViewerForSlug({
								request,
								env,
								user,
								orgSlug: data.orgSlug,
							}),
						)
						yield* Deferred.succeed(ready, viewer !== null)
						if (!viewer) return
						yield* legacy('approveApprovalBundleItems', () =>
							approveApprovalBundleItems({
								viewer,
								request,
								user: { ...user, request: viewer.request },
								bundleId: data.bundleId,
								items: data.items,
								onEvent: (event) => {
									Queue.offerUnsafe(events, event)
								},
							}),
						)
					}),
				).pipe(
					Effect.catchCause((cause) =>
						Effect.gen(function* () {
							const error = Cause.squash(cause)
							yield* Deferred.fail(ready, error)
							console.error('Approve all failed:', {
								bundleId: data.bundleId,
								error,
							})
						}),
					),
					Effect.ensuring(Queue.end(events)),
				)
				waitUntil(runEdge(run))
				if (!(yield* Deferred.await(ready)))
					return { ok: false as const, error: 'Approval bundle not found.' }
				return { ok: true as const, events: streamEvents() }

				async function* streamEvents() {
					const take = Queue.take(events).pipe(
						Effect.catch(() => Effect.succeed(null)),
					)
					for (;;) {
						const event = await runEdge(take)
						if (event === null) return
						yield event
					}
				}
			}),
		),
	)
