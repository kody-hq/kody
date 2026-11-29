// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { redirect, notFound } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { getRequest, setResponseHeader } from '@tanstack/react-start/server'
import { getStartRequestEnv } from './request-env.ts'
import { z } from 'zod'

export const loadPackageAppRunConsent = createServerFn({ method: 'GET' })
	.validator(
		z.string().refine((search) => search === '' || search.startsWith('?')),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [{ loadPackageAppRunConsentView }, { packageAppRunConsentPath }] =
					yield* Effect.all(
						[
							loadServerModule(
								'./package-app-run-consent-protocol.ts',
								() => import('./package-app-run-consent-protocol.ts'),
							),
							loadServerModule(
								'../../src/app-visit/run-consent-url.ts',
								() => import('../../src/app-visit/run-consent-url.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				const request = getRequest()
				const url = new URL(packageAppRunConsentPath, request.url)
				url.search = data
				setResponseHeader('Cache-Control', 'private, no-store')
				setResponseHeader('Referrer-Policy', 'same-origin')
				const view = yield* loadPackageAppRunConsentView(
					new Request(url, { headers: request.headers }),
					getStartRequestEnv(),
				)
				if (view instanceof Response) {
					const location = view.headers.get('Location')
					if (location)
						return yield* Effect.fail(
							redirect({ href: location, reloadDocument: true }),
						)
					return yield* Effect.fail(notFound())
				}
				if (!view.declined && !view.needsConsent) {
					return yield* Effect.fail(
						redirect({ href: view.destination, reloadDocument: true }),
					)
				}
				return {
					appName: view.appName,
					publisherName: view.publisherName,
					publisherUsername: view.publisherUsername,
					viewerName: view.viewerName,
					declined: view.declined,
					packageId: view.packageId,
					publisherId: view.publisherId,
					personId: view.personId,
					formAction: `${url.pathname}${url.search}`,
				}
			}),
		),
	)
