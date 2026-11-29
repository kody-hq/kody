// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
export const loadLandingLoopHighlights = createServerFn({
	method: 'GET',
}).handler(() =>
	runEdge(
		Effect.gen(function* () {
			const [{ env }, { getEnv }, { highlightWalkthrough }] = yield* Effect.all(
				[
					loadServerModule(
						'cloudflare:workers',
						() => import('cloudflare:workers'),
					),
					loadServerModule(
						'../../src/app/env.ts',
						() => import('../../src/app/env.ts'),
					),
					loadServerModule(
						'../../src/app/handlers/docs.ts',
						() => import('../../src/app/handlers/docs.ts'),
					),
				],
				{ concurrency: 'unbounded' },
			)
			return (
				(yield* legacy('highlightWalkthrough', () =>
					highlightWalkthrough(getEnv(env), 'how-kody-works'),
				)) ?? {}
			)
		}),
	),
)
