// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { isWithinSoftDeleteRestoreWindow } from '../../src/soft-delete/window.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

const orgsInput = z.object({
	query: z.string(),
	status: z.enum(['live', 'deleted', 'all']),
	kind: z.enum(['personal', 'team', 'all']),
	page: z.number().int().positive(),
	pageSize: z.number().int().positive().max(100),
	returnTo: z.string().regex(/^\/admin\/orgs(?:\/[^/?#\\]+)?(?:\?[^#\\]*)?$/),
})

export const loadAdminOrgs = createServerFn({ method: 'GET' })
	.validator(orgsInput)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ readAdminOrgsData },
					{ loadDocumentHead },
					{ readAdminPageContext },
				] = yield* Effect.all(
					[
						loadServerModule(
							'../../src/admin/orgs-data.ts',
							() => import('../../src/admin/orgs-data.ts'),
						),
						loadServerModule(
							'./document-head.ts',
							() => import('./document-head.ts'),
						),
						loadServerModule(
							'./admin-page-context.ts',
							() => import('./admin-page-context.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const { bindings, user } = yield* readAdminPageContext(data.returnTo)
				const head = loadDocumentHead('adminOrgs', data.returnTo)
				if (!user) return { forbidden: true as const, head }
				return {
					forbidden: false as const,
					payload: yield* readAdminOrgsData(bindings.APP_DB, data),
					head,
				}
			}),
		),
	)

export const loadAdminOrg = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			slug: z.string().min(1),
			returnTo: z.string().regex(/^\/admin\/orgs\/[^/?#\\]+(?:\?[^#\\]*)?$/),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ loadAdminOrgDetail },
					{ loadDocumentHead },
					{ readAdminPageContext },
				] = yield* Effect.all(
					[
						loadServerModule(
							'../../src/admin/orgs-data.ts',
							() => import('../../src/admin/orgs-data.ts'),
						),
						loadServerModule(
							'./document-head.ts',
							() => import('./document-head.ts'),
						),
						loadServerModule(
							'./admin-page-context.ts',
							() => import('./admin-page-context.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const { bindings, user } = yield* readAdminPageContext(data.returnTo)
				const head = loadDocumentHead('adminOrgDetail', data.returnTo)
				if (!user) return { forbidden: true as const, head }
				const payload = yield* loadAdminOrgDetail(bindings, { slug: data.slug })
				const deletedAt = payload?.softDelete?.deletedAt
				return {
					forbidden: false as const,
					payload,
					restorable:
						deletedAt != null &&
						(yield* isWithinSoftDeleteRestoreWindow(deletedAt)),
					head,
				}
			}),
		),
	)

export const loadAdminOrgSeatQuantityReport = createServerFn({
	method: 'GET',
})
	.validator(
		z.object({
			returnTo: z.string().regex(/^\/admin\/orgs(?:\?[^#\\]*)?$/),
			checkStripe: z.boolean().default(false),
			limit: z.number().int().min(1).max(200).default(100),
			offset: z.number().int().nonnegative().default(0),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [{ readAdminPageContext }, { buildSeatQuantityReport }] =
					yield* Effect.all(
						[
							loadServerModule(
								'./admin-page-context.ts',
								() => import('./admin-page-context.ts'),
							),
							loadServerModule(
								'../../src/billing/seat-quantity-report.ts',
								() => import('../../src/billing/seat-quantity-report.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				const { bindings, user } = yield* readAdminPageContext(data.returnTo)
				if (!user)
					return yield* Effect.fail(new Error('Admin access required.'))
				return yield* Effect.gen(function* () {
					const effectValue1 = yield* Clock.currentTimeMillis
					return yield* buildSeatQuantityReport({
						db: bindings.APP_DB,
						env: bindings,
						since: new Date(
							effectValue1 - 30 * 24 * 60 * 60 * 1000,
						).toISOString(),
						checkStripe: data.checkStripe,
						limit: data.limit,
						offset: data.offset,
					})
				})
			}),
		),
	)
