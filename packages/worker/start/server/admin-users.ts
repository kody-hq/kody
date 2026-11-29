// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { softDeletePurgeCutoffIso } from '../../src/soft-delete/window.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { adminUsersReadInput } from './admin-users-input.ts'

export const loadAdminUsers = createServerFn({ method: 'GET' })
	.validator(
		adminUsersReadInput.extend({
			selectedStableUserId: z.string().nullable(),
			detail: z.boolean(),
			returnTo: z
				.string()
				.regex(/^\/admin\/users(?:\/[^/?#\\]+)?(?:\?[^#\\]*)?$/),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ readAdminUsersData },
					{ loadDocumentHead },
					{ readAdminPageContext },
				] = yield* Effect.all(
					[
						loadServerModule(
							'../../src/admin/users-data.ts',
							() => import('../../src/admin/users-data.ts'),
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
				const head = loadDocumentHead(
					data.detail ? 'adminUserDetail' : 'adminUsers',
					data.returnTo,
				)
				if (!user) return { forbidden: true as const, head }
				return {
					forbidden: false as const,
					payload: yield* readAdminUsersData(bindings, {
						query: data.query,
						role: data.role,
						verification: data.verification,
						status: data.status,
						pageSize: data.pageSize,
						selectedStableUserId: data.selectedStableUserId,
						page: 1,
					}),
					restoreCutoff: yield* softDeletePurgeCutoffIso(),
					head,
				}
			}),
		),
	)
