// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
export const convertPersonalOrganization = createServerFn({ method: 'POST' })
	.validator(
		z.strictObject({
			newHandle: z.string().trim().min(1),
			confirmation: z.string().trim().min(1),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ convertPersonalOrg, ConvertPersonalOrgError },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/orgs/convert-personal-org.ts',
							() => import('../../src/orgs/convert-personal-org.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation({}, ({ env, user }) =>
					Effect.gen(function* () {
						if (
							data.confirmation.toLowerCase() !==
							`convert @${user.username.trim().toLowerCase()}`
						)
							return yield* Effect.fail(
								new Error(`Type convert @${user.username} to confirm.`),
							)
						return yield* Effect.catchCause(
							Effect.gen(function* () {
								const result = yield* legacy('convertPersonalOrg', () =>
									convertPersonalOrg({
										env,
										personId: user.mcpUser.userId,
										newHandle: data.newHandle,
									}),
								)
								return {
									ok: true as const,
									convertedSlug: result.convertedSlug,
									newUsername: result.newUsername,
									followUpFailures: result.followUpFailures,
								}
							}),
							(cause1) => {
								const error = Cause.squash(cause1)
								return Effect.gen(function* () {
									if (error instanceof ConvertPersonalOrgError)
										return {
											ok: false as const,
											error: error.message,
											code: error.code,
										}
									return yield* Effect.fail(error)
								})
							},
						)
					}),
				)
			}),
		),
	)
