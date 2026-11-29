// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { getStartRequestEnv } from './request-env.ts'
import { createServerFn } from '@tanstack/react-start'
import { pickOnboardingAgentChooser } from '#universal/onboarding-mcp-clients.ts'

/** Progress belongs to the user, not to a particular wizard URL. */
export const loadOnboarding = createServerFn({ method: 'GET' }).handler(() =>
	runEdge(
		Effect.gen(function* () {
			const [
				{ getRequest },
				{ setAuthSessionSecret },
				{ readOnboardingPageData },
				{ getCanonicalAppBaseUrl },
			] = yield* Effect.all(
				[
					loadServerModule(
						'@tanstack/react-start/server',
						() => import('@tanstack/react-start/server'),
					),
					loadServerModule(
						'../../src/app/auth-session.ts',
						() => import('../../src/app/auth-session.ts'),
					),
					loadServerModule(
						'../../src/app/handlers/onboarding.ts',
						() => import('../../src/app/handlers/onboarding.ts'),
					),
					loadServerModule(
						'../../src/app-base-url.ts',
						() => import('../../src/app-base-url.ts'),
					),
				],
				{ concurrency: 'unbounded' },
			)
			const bindings = getStartRequestEnv()
			setAuthSessionSecret(bindings.COOKIE_SECRET)
			const request = getRequest()
			const { payload } = yield* legacy('readOnboardingPageData', () =>
				readOnboardingPageData(bindings, request),
			)
			return {
				payload,
				onboardingAgentChooser: pickOnboardingAgentChooser(),
				canonicalBaseUrl: getCanonicalAppBaseUrl({
					env: bindings,
					requestUrl: request.url,
				}),
			}
		}),
	),
)
