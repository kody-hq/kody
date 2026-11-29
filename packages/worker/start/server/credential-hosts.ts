// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
export const saveCredentialHosts = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			credentialId: z.string().min(1),
			hosts: z.array(z.string()),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { setCredentialHosts } = yield* loadServerModule(
					'#app/credential-host-mutation.ts',
					() => import('#app/credential-host-mutation.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'#app/operation-result.ts',
					() => import('#app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					({ env, user }) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('setCredentialHosts', () =>
									setCredentialHosts({ env, user, body: data }),
								),
							)
						}),
				)
			}),
		),
	)
