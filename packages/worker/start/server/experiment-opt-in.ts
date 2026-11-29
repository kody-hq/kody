// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { selfServeExperimentIds } from '#universal/feature-flags/experiments.ts'

export const setExperiment = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			experiment: z.enum(selfServeExperimentIds),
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
				const { setWebsiteExperiment } = yield* loadServerModule(
					'../../src/app/experiment-opt-in.ts',
					() => import('../../src/app/experiment-opt-in.ts'),
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						return yield* legacy('setWebsiteExperiment', () =>
							setWebsiteExperiment({ ...context, ...data }),
						)
					}),
				)
			}),
		),
	)
