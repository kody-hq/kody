// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'

const stableUserIdSchema = z.object({
	stableUserId: z.string().min(1),
})

const deleteSchema = stableUserIdSchema.extend({
	handleConfirmation: z.string(),
	acknowledge: z.boolean(),
})

const approveSchema = z.object({
	approvalId: z.string().uuid(),
	acknowledge: z.boolean(),
})

function actorFromUser(user: AuthenticatedAppUser) {
	return {
		stableUserId: user.mcpUser.userId,
		email: user.email,
		username: user.username,
		roles: user.roles,
	}
}

export const readAdminAccountDeletionSummary = createServerFn({ method: 'GET' })
	.validator(stableUserIdSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteRead } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { readAdminAccountDeletionSummaryForActor } =
					yield* loadServerModule(
						'../../src/admin/account-hard-delete.ts',
						() => import('../../src/admin/account-hard-delete.ts'),
					)
				return yield* withWebsiteRead({}, ({ env, user }) =>
					Effect.gen(function* () {
						return yield* legacy(
							'readAdminAccountDeletionSummaryForActor',
							() =>
								readAdminAccountDeletionSummaryForActor({
									env,
									actor: actorFromUser(user),
									stableUserId: data.stableUserId,
								}),
						)
					}),
				)
			}),
		),
	)

export const deleteAdminUserAccount = createServerFn({ method: 'POST' })
	.validator(deleteSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { deleteAdminUserAccount } = yield* loadServerModule(
					'../../src/admin/account-hard-delete.ts',
					() => import('../../src/admin/account-hard-delete.ts'),
				)
				return yield* withWebsiteMutation({}, ({ env, user }) =>
					Effect.gen(function* () {
						return yield* legacy('deleteAdminUserAccount', () =>
							deleteAdminUserAccount({
								env,
								actor: actorFromUser(user),
								stableUserId: data.stableUserId,
								handleConfirmation: data.handleConfirmation,
								acknowledge: data.acknowledge,
							}),
						)
					}),
				)
			}),
		),
	)

export const loadAdminAccountDeletionApproval = createServerFn({
	method: 'GET',
})
	.validator(
		z.object({
			approvalId: z.string().uuid(),
			returnTo: z
				.string()
				.regex(/^\/admin\/account-deletions\/[^/?#\\]+(?:\?[^#\\]*)?$/),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [{ readAdminAccountDeletionApproval }, { loadDocumentHead }] =
					yield* Effect.all(
						[
							loadServerModule(
								'../../src/admin/account-hard-delete.ts',
								() => import('../../src/admin/account-hard-delete.ts'),
							),
							loadServerModule(
								'./document-head.ts',
								() => import('./document-head.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				const { readAdminPageContext } = yield* loadServerModule(
					'./admin-page-context.ts',
					() => import('./admin-page-context.ts'),
				)
				const { bindings, url, user } = yield* readAdminPageContext(
					data.returnTo,
				)
				if (!user) {
					return {
						forbidden: true as const,
						head: loadDocumentHead('adminAccountDeletion', data.returnTo),
					}
				}
				const approval = yield* legacy('readAdminAccountDeletionApproval', () =>
					readAdminAccountDeletionApproval({
						env: bindings,
						approvalId: data.approvalId,
					}),
				)
				return {
					forbidden: false as const,
					approval,
					head: loadDocumentHead(
						'adminAccountDeletion',
						url.pathname,
						undefined,
						url.search,
					),
				}
			}),
		),
	)

export const approveAdminAccountDeletion = createServerFn({ method: 'POST' })
	.validator(approveSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { approveAdminAccountDeletionForActor } = yield* loadServerModule(
					'../../src/admin/account-hard-delete.ts',
					() => import('../../src/admin/account-hard-delete.ts'),
				)
				return yield* withWebsiteMutation({}, ({ env, user }) =>
					Effect.gen(function* () {
						return yield* legacy('approveAdminAccountDeletionForActor', () =>
							approveAdminAccountDeletionForActor({
								env,
								actor: actorFromUser(user),
								approvalId: data.approvalId,
								acknowledge: data.acknowledge,
							}),
						)
					}),
				)
			}),
		),
	)
