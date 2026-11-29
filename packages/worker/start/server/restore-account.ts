// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { redirect } from '@tanstack/react-router'

export const loadRestoreAccountPage = createServerFn({ method: 'GET' }).handler(
	() =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ env },
					{ getRequest, setResponseHeader },
					{ getEnv },
					{ setAuthSessionSecret },
					{ loadAccountRecoveryPage },
				] = yield* Effect.all(
					[
						loadServerModule(
							'cloudflare:workers',
							() => import('cloudflare:workers'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
						loadServerModule(
							'../../src/app/env.ts',
							() => import('../../src/app/env.ts'),
						),
						loadServerModule(
							'../../src/app/auth-session.ts',
							() => import('../../src/app/auth-session.ts'),
						),
						loadServerModule(
							'../../src/identity/account-recovery-operations.ts',
							() => import('../../src/identity/account-recovery-operations.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const appEnv = getEnv(env)
				setAuthSessionSecret(appEnv.COOKIE_SECRET)
				const result = yield* legacy('loadAccountRecoveryPage', () =>
					loadAccountRecoveryPage({
						env: appEnv,
						request: getRequest(),
					}),
				)
				if (!result.ok) {
					setResponseHeader('Set-Cookie', result.clearCookie)
					return yield* Effect.fail(
						redirect({ href: result.redirectTo, statusCode: 302 }),
					)
				}
				setResponseHeader('Cache-Control', 'private, no-store')
				return {
					csrf: result.csrf,
					email: result.email,
					username: result.username,
					deletionDate: result.deletionDate,
					canStartNewAccount: result.canStartNewAccount,
				}
			}),
		),
)
