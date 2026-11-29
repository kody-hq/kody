// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { pickWithAgentOrder } from '#universal/with-agents.ts'

export const loadHome = createServerFn({ method: 'GET' }).handler(() =>
	runEdge(
		Effect.gen(function* () {
			const [
				{ env },
				{ loadLandingHeroVideos },
				{ pickWalkthroughHosts },
				{ loadDocumentHead },
			] = yield* Effect.all(
				[
					loadServerModule(
						'cloudflare:workers',
						() => import('cloudflare:workers'),
					),
					loadServerModule(
						'../../src/app/landing-hero-videos.ts',
						() => import('../../src/app/landing-hero-videos.ts'),
					),
					loadServerModule(
						'../../universal/walkthrough-hosts.ts',
						() => import('../../universal/walkthrough-hosts.ts'),
					),
					loadServerModule(
						'./document-head.ts',
						() => import('./document-head.ts'),
					),
				],
				{ concurrency: 'unbounded' },
			)
			const landingHeroVideos = yield* legacy('loadLandingHeroVideos', () =>
				loadLandingHeroVideos({ env }),
			)
			return {
				initialHosts: pickWalkthroughHosts(),
				landingAgentOrder: pickWithAgentOrder(),
				landingHeroVideos,
				head: loadDocumentHead('home', '/'),
			}
		}),
	),
)
