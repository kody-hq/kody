// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { getStartRequestEnv } from './request-env.ts'
// Top-level `import type` is erased; an inline `{ type X }` would keep a
// side-effect import that drags worker code into the client build.
import type { PackageAppDeviceSignInView } from '../../src/app/package-app-device-sign-in.ts'

export type { PackageAppDeviceSignInView }

export const loadPackageAppDeviceSignIn = createServerFn({ method: 'GET' })
	.validator((search: string) => {
		if (
			typeof search !== 'string' ||
			(search !== '' && !search.startsWith('?'))
		)
			throw new Error('Invalid search')
		return search
	})
	.handler(({ data: search }) =>
		runEdge(
			Effect.gen(function* (): Effect.fn.Return<
				PackageAppDeviceSignInView,
				unknown
			> {
				const [
					{ getRequest, setResponseHeader },
					{ setAuthSessionSecret },
					{ loadPackageAppDeviceSignInView },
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
							'../../src/app/package-app-device-sign-in.ts',
							() => import('../../src/app/package-app-device-sign-in.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const env = getStartRequestEnv()
				setAuthSessionSecret(env.COOKIE_SECRET)
				setResponseHeader('Cache-Control', 'private, no-store')
				return yield* legacy('loadPackageAppDeviceSignInView', () =>
					loadPackageAppDeviceSignInView({
						request: getRequest(),
						env,
						error: new URLSearchParams(search).get('error'),
					}),
				)
			}),
		),
	)
