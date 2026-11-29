// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

export const lockPackage = createServerFn({ method: 'POST' })
	.validator(z.object({ packageId: z.string().trim().min(1) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ lockAccountPackage },
					{ setResponseStatus },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/account-package-publish-lock.ts',
							() => import('../../src/app/account-package-publish-lock.ts'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						const result = yield* legacy('lockAccountPackage', () =>
							lockAccountPackage({ ...context, ...data }),
						)
						setResponseStatus(result.status)
						return result.data
					}),
				)
			}),
		),
	)

export const unlockPackage = createServerFn({ method: 'POST' })
	.validator(z.object({ packageId: z.string().trim().min(1) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ unlockAccountPackage },
					{ setResponseStatus },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/account-package-publish-lock.ts',
							() => import('../../src/app/account-package-publish-lock.ts'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						const result = yield* legacy('unlockAccountPackage', () =>
							unlockAccountPackage({ ...context, ...data }),
						)
						setResponseStatus(result.status)
						return result.data
					}),
				)
			}),
		),
	)

export const approvePackagePublish = createServerFn({ method: 'POST' })
	.validator(
		z.object({ packageId: z.string().trim().min(1), commit: z.string() }),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ approveAccountPackagePublish },
					{ setResponseStatus },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/account-package-publish-lock.ts',
							() => import('../../src/app/account-package-publish-lock.ts'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						const result = yield* legacy('approveAccountPackagePublish', () =>
							approveAccountPackagePublish({ ...context, ...data }),
						)
						setResponseStatus(result.status)
						return result.data
					}),
				)
			}),
		),
	)

/**
 * Read-only: authoring publish checks for the commit the approve-publish page
 * would promote. The page calls this before it enables Promote.
 */
export const checkPackagePublishCommit = createServerFn({ method: 'POST' })
	.validator(
		z.object({ packageId: z.string().trim().min(1), commit: z.string() }),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteRead },
					{ checkAccountPackagePublishCommit },
					{ setResponseStatus },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/account-package-publish-lock.ts',
							() => import('../../src/app/account-package-publish-lock.ts'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteRead({}, (context) =>
					Effect.gen(function* () {
						const result = yield* legacy(
							'checkAccountPackagePublishCommit',
							() =>
								checkAccountPackagePublishCommit({
									...context,
									...data,
								}),
						)
						setResponseStatus(result.status)
						return result.data
					}),
				)
			}),
		),
	)

export const setPackageVisibility = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			packageId: z.string().trim().min(1),
			visibility: z.enum(['public', 'private']),
			confirmName: z.string(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ setAccountPackageVisibility },
					{ setResponseStatus },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/account-package-visibility.ts',
							() => import('../../src/app/account-package-visibility.ts'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						const result = yield* legacy('setAccountPackageVisibility', () =>
							setAccountPackageVisibility({ ...context, ...data }),
						)
						setResponseStatus(result.status)
						return result.data
					}),
				)
			}),
		),
	)

export const setPackageInternetVisible = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			packageId: z.string().trim().min(1),
			internetVisible: z.boolean(),
			confirmName: z.string(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ setAccountPackageInternetVisible },
					{ setResponseStatus },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/account-package-capability-approval.ts',
							() =>
								import('../../src/app/account-package-capability-approval.ts'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						const result = yield* legacy(
							'setAccountPackageInternetVisible',
							() =>
								setAccountPackageInternetVisible({
									...context,
									...data,
								}),
						)
						setResponseStatus(result.status)
						return result.data
					}),
				)
			}),
		),
	)

export const approvePackageCapabilities = createServerFn({ method: 'POST' })
	.validator(
		z.strictObject({
			packageId: z.string().trim().min(1),
			fingerprint: z.string(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ approveAccountPackageCapabilities },
					{ setResponseStatus },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/account-package-capability-approval.ts',
							() =>
								import('../../src/app/account-package-capability-approval.ts'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						const result = yield* legacy(
							'approveAccountPackageCapabilities',
							() =>
								approveAccountPackageCapabilities({
									...context,
									...data,
								}),
						)
						setResponseStatus(result.status)
						return result.data
					}),
				)
			}),
		),
	)

export const approvePackageCapabilitiesAndGoPublic = createServerFn({
	method: 'POST',
})
	.validator(
		z.strictObject({
			packageId: z.string().trim().min(1),
			fingerprint: z.string(),
			requestId: z.string().trim().min(1),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ approveAccountPackageCapabilitiesAndGoPublic },
					{ setResponseStatus },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/account-package-capability-approval.ts',
							() =>
								import('../../src/app/account-package-capability-approval.ts'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						const result = yield* legacy(
							'approveAccountPackageCapabilitiesAndGoPublic',
							() =>
								approveAccountPackageCapabilitiesAndGoPublic({
									...context,
									...data,
								}),
						)
						setResponseStatus(result.status)
						return result.data
					}),
				)
			}),
		),
	)

export const approvePackageCredentialNeeds = createServerFn({ method: 'POST' })
	.validator(
		z.strictObject({
			packageId: z.string().trim().min(1),
			requestId: z.string(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ approveAccountPackageCredentialNeeds },
					{ setResponseStatus },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/account-package-capability-approval.ts',
							() =>
								import('../../src/app/account-package-capability-approval.ts'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						const result = yield* legacy(
							'approveAccountPackageCredentialNeeds',
							() =>
								approveAccountPackageCredentialNeeds({
									...context,
									...data,
								}),
						)
						setResponseStatus(result.status)
						return result.data
					}),
				)
			}),
		),
	)

export const approvePackageWentPublic = createServerFn({ method: 'POST' })
	.validator(
		z.strictObject({
			packageId: z.string().trim().min(1),
			requestId: z.string(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ approveAccountPackageWentPublic },
					{ setResponseStatus },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/account-package-capability-approval.ts',
							() =>
								import('../../src/app/account-package-capability-approval.ts'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						const result = yield* legacy(
							'approveAccountPackageWentPublic',
							() =>
								approveAccountPackageWentPublic({
									...context,
									...data,
								}),
						)
						setResponseStatus(result.status)
						return result.data
					}),
				)
			}),
		),
	)

export const deletePackage = createServerFn({ method: 'POST' })
	.validator(
		z.object({ packageId: z.string().trim().min(1), confirmName: z.string() }),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ deleteAccountPackage },
					{ setResponseStatus },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/account-package-delete.ts',
							() => import('../../src/app/account-package-delete.ts'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						const result = yield* legacy('deleteAccountPackage', () =>
							deleteAccountPackage({ ...context, ...data }),
						)
						setResponseStatus(result.status)
						return result.data
					}),
				)
			}),
		),
	)

export const adoptPackageFork = createServerFn({ method: 'POST' })
	.validator(
		z.object({ packageId: z.string().trim().min(1), reviewNote: z.string() }),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ adoptAccountPackageFork },
					{ setResponseStatus },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/account-package-adopt.ts',
							() => import('../../src/app/account-package-adopt.ts'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						const result = yield* legacy('adoptAccountPackageFork', () =>
							adoptAccountPackageFork({ ...context, ...data }),
						)
						setResponseStatus(result.status)
						return result.data
					}),
				)
			}),
		),
	)
