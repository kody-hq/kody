// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

const orgSlug = z.string().regex(/^[a-zA-Z0-9_-]+$/)
const credentialId = z
	.string()
	.min(1)
	.max(200)
	.refine((value) => !/[\\/]/.test(value) && value !== '.' && value !== '..')

/** Turns raw RSA signing on or off for one signing credential. Owner only. */
export const saveCredentialRawSigning = createServerFn({ method: 'POST' })
	.validator(z.object({ orgSlug, credentialId, enabled: z.boolean() }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { setCredentialRawSigning } = yield* loadServerModule(
					'#app/credential-raw-signing.ts',
					() => import('#app/credential-raw-signing.ts'),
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
								yield* legacy('setCredentialRawSigning', () =>
									setCredentialRawSigning({
										env,
										user,
										credentialId: data.credentialId,
										enabled: data.enabled,
									}),
								),
							)
						}),
				)
			}),
		),
	)
