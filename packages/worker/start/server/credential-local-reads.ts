// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { routes } from '#universal/routes.ts'
import { parseRouteInput } from './route-input.ts'

const orgSlug = z.string().regex(/^[a-zA-Z0-9_-]+$/)
const credentialId = z
	.string()
	.min(1)
	.max(200)
	.refine((value) => !/[\\/]/.test(value) && value !== '.' && value !== '..')

const approvalPageInput = z.object({ orgSlug, credentialId })

/** The one-step page a refused CLI read links to. Reading it changes nothing. */
export const loadLocalReadsApprovalPage = createServerFn({ method: 'GET' })
	.validator((data: z.input<typeof approvalPageInput>) =>
		parseRouteInput(approvalPageInput, data),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ loadScopedCollection },
					{ loadLocalReadsApproval },
					{ loadDocumentHead },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./collection-context.ts',
							() => import('./collection-context.ts'),
						),
						loadServerModule(
							'../../src/app/credential-local-reads',
							() => import('../../src/app/credential-local-reads'),
						),
						loadServerModule(
							'./document-head',
							() => import('./document-head'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const pathname = `${routes.orgCredentials.href({
					orgSlug: data.orgSlug,
				})}/${encodeURIComponent(data.credentialId)}/local-reads`
				const { bindings, user } = yield* loadScopedCollection({
					orgSlug: data.orgSlug,
					section: 'credentials',
					returnTo: pathname,
				})
				const approval = yield* legacy('loadLocalReadsApproval', () =>
					loadLocalReadsApproval({
						env: bindings,
						user,
						orgSlug: data.orgSlug,
						credentialId: data.credentialId,
					}),
				)
				return {
					approval,
					orgSlug: data.orgSlug,
					head: loadDocumentHead('orgCredentialLocalReads', pathname),
				}
			}),
		),
	)

/** Turns local reads on or off for one secret. Website sessions only. */
export const saveCredentialLocalReads = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug,
			credentialId,
			enabled: z.boolean(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { setCredentialLocalReads } = yield* loadServerModule(
					'#app/credential-local-reads.ts',
					() => import('#app/credential-local-reads.ts'),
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
								yield* legacy('setCredentialLocalReads', () =>
									setCredentialLocalReads({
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
