// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
const tokenSchema = z.object({ token: z.string().min(1).max(300) })
export const loadFileInvitation = createServerFn({ method: 'GET' })
	.validator(tokenSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ loadPersonalCollection },
					{ fileInvitationOffer },
					{ websiteCapabilityContext },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./collection-context.ts',
							() => import('./collection-context.ts'),
						),
						loadServerModule(
							'../../src/files/invitations.ts',
							() => import('../../src/files/invitations.ts'),
						),
						loadServerModule(
							'../../src/app/website-capability.ts',
							() => import('../../src/app/website-capability.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const {
					bindings: env,
					request,
					user,
				} = yield* loadPersonalCollection(
					`/files/invites/${encodeURIComponent(data.token)}`,
				)
				return yield* legacy('fileInvitationOffer', () =>
					fileInvitationOffer(
						websiteCapabilityContext({ env, request, user }),
						data.token,
					),
				)
			}),
		),
	)
export const acceptFileInvitation = createServerFn({ method: 'POST' })
	.validator(tokenSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ acceptFileInvitation },
					{ websiteCapabilityContext },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/files/invitations.ts',
							() => import('../../src/files/invitations.ts'),
						),
						loadServerModule(
							'../../src/app/website-capability.ts',
							() => import('../../src/app/website-capability.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						return yield* Effect.catchCause(
							Effect.gen(function* () {
								return {
									ok: true as const,
									...(yield* legacy('acceptFileInvitation', () =>
										acceptFileInvitation(
											websiteCapabilityContext(context),
											data.token,
										),
									)),
								}
							}),
							(cause1) => {
								const error = Cause.squash(cause1)
								return Effect.sync(() => {
									return {
										ok: false as const,
										message:
											error instanceof Error
												? error.message
												: 'Could not accept this invitation.',
									}
								})
							},
						)
					}),
				)
			}),
		),
	)
