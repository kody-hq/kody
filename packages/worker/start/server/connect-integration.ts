// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
const scope = z.object({ orgSlug: z.string().optional() })
export const readConnectIntegration = createServerFn({ method: 'GET' })
	.validator(
		scope.extend({ name: z.string().min(1), app: z.string().optional() }),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteRead } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				return yield* withWebsiteRead(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					({ env, user }) =>
						Effect.gen(function* () {
							const { loadAccountIntegrationByName } = yield* loadServerModule(
								'../../src/app/account-integrations-data.ts',
								() => import('../../src/app/account-integrations-data.ts'),
							)
							return {
								integration: yield* legacy('loadAccountIntegrationByName', () =>
									loadAccountIntegrationByName(env, user, data.name, {
										appSlug: data.app,
									}),
								),
							}
						}),
				)
			}),
		),
	)
export const readConnectChooser = createServerFn({ method: 'GET' })
	.validator(scope)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteRead } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				return yield* withWebsiteRead(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					({ env, user }) =>
						Effect.gen(function* () {
							const { loadConnectOauthChooser } = yield* loadServerModule(
								'../../src/app/connect-oauth-chooser.ts',
								() => import('../../src/app/connect-oauth-chooser.ts'),
							)
							const { ownerIdFromCaller } = yield* loadServerModule(
								'../../src/request-context/owner-id.ts',
								() => import('../../src/request-context/owner-id.ts'),
							)
							return yield* legacy('loadConnectOauthChooser', () =>
								loadConnectOauthChooser({
									env,
									userId: ownerIdFromCaller({
										request: user.request,
										user: user.mcpUser,
									}),
								}),
							)
						}),
				)
			}),
		),
	)
