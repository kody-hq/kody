// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { adminUsersReadInput } from './admin-users-input.ts'
import { planNames } from '#universal/plans.ts'

const adminContext = Effect.fn('admin-controls.adminContext')(function* (
	permission?: 'read:user:any' | 'update:user:any',
) {
	const [
		{ env },
		{ getRequest, setResponseHeader },
		{ getEnv },
		{ setAuthSessionSecret },
		auth,
	] = yield* Effect.all(
		[
			loadServerModule(
				'cloudflare:workers',
				() => import('cloudflare:workers'),
			),
			loadServerModule(
				'@tanstack/react-start/server',
				() => import('@tanstack/react-start/server'),
			),
			loadServerModule(
				'../../src/app/env.ts',
				() => import('../../src/app/env.ts'),
			),
			loadServerModule(
				'../../src/app/auth-session.ts',
				() => import('../../src/app/auth-session.ts'),
			),
			loadServerModule(
				'../../src/app/permissions-server.ts',
				() => import('../../src/app/permissions-server.ts'),
			),
		],
		{ concurrency: 'unbounded' },
	)
	const bindings = getEnv(env)
	setAuthSessionSecret(bindings.COOKIE_SECRET)
	const request = getRequest()
	setResponseHeader('Cache-Control', 'private, no-store')
	const actor = permission
		? yield* legacy('requireUserWithPermission', () =>
				auth.requireUserWithPermission(request, bindings, permission),
			)
		: yield* legacy('requireUserWithRole', () =>
				auth.requireUserWithRole(request, bindings, 'admin'),
			)
	return { env: bindings, request, actor }
})

export const readAdminOrgLimits = createServerFn({ method: 'GET' })
	.validator(z.object({ orgId: z.string().min(1) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { env } = yield* adminContext()
				const { loadAdminOrgLimits } = yield* loadServerModule(
					'../../src/admin/org-limit-overrides.ts',
					() => import('../../src/admin/org-limit-overrides.ts'),
				)
				return yield* legacy('loadAdminOrgLimits', () =>
					loadAdminOrgLimits({ db: env.APP_DB, target: data }),
				)
			}),
		),
	)

export const updateAdminOrgLimits = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgId: z.string().min(1),
			changes: z.array(
				z.object({
					key: z.string(),
					value: z.union([z.number(), z.literal('unlimited'), z.null()]),
					expiresAt: z.string().nullable().optional(),
				}),
			),
			reason: z.string(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				return yield* withWebsiteMutation({}, () =>
					Effect.gen(function* () {
						const { env, actor } = yield* adminContext()
						const [
							{ applyAdminOrgLimitOverrideChanges },
							{ orgAuditWriterFromRequest },
							{ parseLimitOverrideKey },
						] = yield* Effect.all(
							[
								loadServerModule(
									'../../src/admin/org-limit-overrides.ts',
									() => import('../../src/admin/org-limit-overrides.ts'),
								),
								loadServerModule(
									'../../src/orgs/org-audit.ts',
									() => import('../../src/orgs/org-audit.ts'),
								),
								loadServerModule(
									'../../universal/plans.ts',
									() => import('../../universal/plans.ts'),
								),
							],
							{ concurrency: 'unbounded' },
						)
						const changes = data.changes.map((change) => {
							const key = parseLimitOverrideKey(change.key)
							if (!key) throw new Error('Unknown limit key.')
							return { ...change, key }
						})
						return {
							...(yield* legacy('applyAdminOrgLimitOverrideChanges', () =>
								applyAdminOrgLimitOverrideChanges({
									db: env.APP_DB,
									audit: orgAuditWriterFromRequest(env, actor.request),
									target: { orgId: data.orgId },
									changes,
									reason: data.reason,
								}),
							)),
						}
					}),
				)
			}),
		),
	)

export const setAdminOrgPlan = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgId: z.string().min(1),
			plan: z.enum(planNames),
			reason: z.string(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				return yield* withWebsiteMutation({}, () =>
					Effect.gen(function* () {
						const { env, actor, request } = yield* adminContext()
						const [
							{ setAdminOrgPlan },
							{ orgAuditWriterFromRequest },
							{ getRequestIp },
						] = yield* Effect.all(
							[
								loadServerModule(
									'../../src/admin/org-billing-mutations.ts',
									() => import('../../src/admin/org-billing-mutations.ts'),
								),
								loadServerModule(
									'../../src/orgs/org-audit.ts',
									() => import('../../src/orgs/org-audit.ts'),
								),
								loadServerModule(
									'../../src/audit-log.ts',
									() => import('../../src/audit-log.ts'),
								),
							],
							{ concurrency: 'unbounded' },
						)
						return yield* legacy('setAdminOrgPlan', () =>
							setAdminOrgPlan({
								env,
								audit: orgAuditWriterFromRequest(env, actor.request),
								target: { orgId: data.orgId },
								plan: data.plan,
								reason: data.reason,
								platformAudit: {
									email: actor.email,
									ip: getRequestIp(request) ?? undefined,
									path: '/admin/orgs',
								},
							}),
						)
					}),
				)
			}),
		),
	)

export const grantAdminCreditsToOrg = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgId: z.string().min(1),
			amountCents: z.number(),
			reason: z.string(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				return yield* withWebsiteMutation({}, () =>
					Effect.gen(function* () {
						const { env, actor, request } = yield* adminContext()
						const [
							{ grantAdminCreditsToOrg },
							{ orgAuditWriterFromRequest },
							{ getRequestIp },
						] = yield* Effect.all(
							[
								loadServerModule(
									'../../src/admin/org-billing-mutations.ts',
									() => import('../../src/admin/org-billing-mutations.ts'),
								),
								loadServerModule(
									'../../src/orgs/org-audit.ts',
									() => import('../../src/orgs/org-audit.ts'),
								),
								loadServerModule(
									'../../src/audit-log.ts',
									() => import('../../src/audit-log.ts'),
								),
							],
							{ concurrency: 'unbounded' },
						)
						return yield* legacy('grantAdminCreditsToOrg', () =>
							grantAdminCreditsToOrg({
								env,
								audit: orgAuditWriterFromRequest(env, actor.request),
								target: { orgId: data.orgId },
								grantedBy: {
									stableUserId: actor.mcpUser.userId,
									email: actor.email,
								},
								amountCents: data.amountCents,
								reason: data.reason,
								platformAudit: {
									email: actor.email,
									ip: getRequestIp(request) ?? undefined,
									path: '/admin/orgs',
								},
							}),
						)
					}),
				)
			}),
		),
	)

export const setAdminOrgCreditEligibility = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgId: z.string().min(1),
			creditsEligible: z.boolean(),
			reason: z.string(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				return yield* withWebsiteMutation({}, () =>
					Effect.gen(function* () {
						const { env, actor, request } = yield* adminContext()
						const [
							{ setAdminOrgCreditEligibility },
							{ orgAuditWriterFromRequest },
							{ getRequestIp },
						] = yield* Effect.all(
							[
								loadServerModule(
									'../../src/admin/org-billing-mutations.ts',
									() => import('../../src/admin/org-billing-mutations.ts'),
								),
								loadServerModule(
									'../../src/orgs/org-audit.ts',
									() => import('../../src/orgs/org-audit.ts'),
								),
								loadServerModule(
									'../../src/audit-log.ts',
									() => import('../../src/audit-log.ts'),
								),
							],
							{ concurrency: 'unbounded' },
						)
						return yield* legacy('setAdminOrgCreditEligibility', () =>
							setAdminOrgCreditEligibility({
								env,
								audit: orgAuditWriterFromRequest(env, actor.request),
								target: { orgId: data.orgId },
								creditsEligible: data.creditsEligible,
								reason: data.reason,
								platformAudit: {
									email: actor.email,
									ip: getRequestIp(request) ?? undefined,
									path: '/admin/orgs',
								},
							}),
						)
					}),
				)
			}),
		),
	)

export const setAdminOrgCompedSeats = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgId: z.string().min(1),
			compedSeats: z.number().int().positive().nullable(),
			reason: z.string(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				return yield* withWebsiteMutation({}, () =>
					Effect.gen(function* () {
						const { env, actor, request } = yield* adminContext()
						const [
							{ setAdminOrgCompedSeats },
							{ orgAuditWriterFromRequest },
							{ getRequestIp },
						] = yield* Effect.all(
							[
								loadServerModule(
									'../../src/admin/org-billing-mutations.ts',
									() => import('../../src/admin/org-billing-mutations.ts'),
								),
								loadServerModule(
									'../../src/orgs/org-audit.ts',
									() => import('../../src/orgs/org-audit.ts'),
								),
								loadServerModule(
									'../../src/audit-log.ts',
									() => import('../../src/audit-log.ts'),
								),
							],
							{ concurrency: 'unbounded' },
						)
						return yield* legacy('setAdminOrgCompedSeats', () =>
							setAdminOrgCompedSeats({
								env,
								audit: orgAuditWriterFromRequest(env, actor.request),
								target: { orgId: data.orgId },
								compedSeats: data.compedSeats,
								reason: data.reason,
								platformAudit: {
									email: actor.email,
									ip: getRequestIp(request) ?? undefined,
									path: '/admin/orgs',
								},
							}),
						)
					}),
				)
			}),
		),
	)

export const readAdminUsersPage = createServerFn({ method: 'GET' })
	.validator(adminUsersReadInput.extend({ page: z.number().int().positive() }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { env } = yield* adminContext('read:user:any')
				const { readAdminUsersData } = yield* loadServerModule(
					'../../src/admin/users-data.ts',
					() => import('../../src/admin/users-data.ts'),
				)
				return yield* legacy('readAdminUsersData', () =>
					readAdminUsersData(env, data),
				)
			}),
		),
	)

export const readAdminUserUsage = createServerFn({ method: 'GET' })
	.validator(z.object({ stableUserId: z.string().min(1) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { env } = yield* adminContext('read:user:any')
				const [{ loadAdminUserUsageData }, { parsePersonId }] =
					yield* Effect.all(
						[
							loadServerModule(
								'../../src/admin/user-usage-data.ts',
								() => import('../../src/admin/user-usage-data.ts'),
							),
							loadServerModule(
								'@kody-internal/shared/owner-person-ids.ts',
								() => import('@kody-internal/shared/owner-person-ids.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				const stableUserId = parsePersonId(data.stableUserId)
				if (!stableUserId)
					return yield* Effect.fail(new Error('stableUserId is required.'))
				const payload = yield* legacy('loadAdminUserUsageData', () =>
					loadAdminUserUsageData(env, stableUserId),
				)
				if (!payload) return yield* Effect.fail(new Error('User not found.'))
				return payload
			}),
		),
	)

export const readAdminCodemodItems = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			runId: z.string().min(1),
			afterId: z.string().nullable().optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { env } = yield* adminContext()
				const { readAdminCodemodRunItems } = yield* loadServerModule(
					'../../src/admin/codemods-operations.ts',
					() => import('../../src/admin/codemods-operations.ts'),
				)
				return yield* legacy('readAdminCodemodRunItems', () =>
					readAdminCodemodRunItems(env, data),
				)
			}),
		),
	)

const fileQuotaTarget = z.object({ orgId: z.string().min(1).optional() })

export const readAdminFileStorageQuota = createServerFn({ method: 'GET' })
	.validator(fileQuotaTarget)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { env } = yield* adminContext()
				const { readAdminFileQuota } = yield* loadServerModule(
					'../../src/admin/file-storage-quotas.ts',
					() => import('../../src/admin/file-storage-quotas.ts'),
				)
				return yield* legacy('readAdminFileQuota', () =>
					readAdminFileQuota(env, data.orgId),
				)
			}),
		),
	)

export const updateAdminFileStorageQuota = createServerFn({ method: 'POST' })
	.validator(
		fileQuotaTarget.extend({
			bytes: z.number().int().nonnegative().nullable(),
			reason: z.string(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				return yield* withWebsiteMutation({}, () =>
					Effect.gen(function* () {
						const { env, actor } = yield* adminContext()
						const { updateAdminFileQuota } = yield* loadServerModule(
							'../../src/admin/file-storage-quotas.ts',
							() => import('../../src/admin/file-storage-quotas.ts'),
						)
						return yield* legacy('updateAdminFileQuota', () =>
							updateAdminFileQuota({ env, actor, ...data }),
						)
					}),
				)
			}),
		),
	)
