// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { createServerFn } from '@tanstack/react-start'

export const loadInternalErrorPage = createServerFn({ method: 'GET' }).handler(
	() =>
		runEdge(
			Effect.gen(function* () {
				const [{ setResponseStatus }, { loadDocumentHead }] = yield* Effect.all(
					[
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
						loadServerModule(
							'./document-head.ts',
							() => import('./document-head.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				setResponseStatus(500)
				return { head: loadDocumentHead('internalErrorPage', '/500') }
			}),
		),
)

export const loadNotFoundPage = createServerFn({ method: 'GET' }).handler(() =>
	runEdge(
		Effect.gen(function* () {
			const [{ setResponseStatus }, { loadDocumentHead }] = yield* Effect.all(
				[
					loadServerModule(
						'@tanstack/react-start/server',
						() => import('@tanstack/react-start/server'),
					),
					loadServerModule(
						'./document-head.ts',
						() => import('./document-head.ts'),
					),
				],
				{ concurrency: 'unbounded' },
			)
			setResponseStatus(404)
			return { head: loadDocumentHead('notFoundPage', '/404') }
		}),
	),
)
