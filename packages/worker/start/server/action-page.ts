// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'

function tokenInput(data: {
	token: string | null
	redirectTo?: string | null
}) {
	if (
		!data ||
		(data.token !== null && typeof data.token !== 'string') ||
		(data.redirectTo != null && typeof data.redirectTo !== 'string')
	)
		throw new Error('Invalid token input')
	return { token: data.token, redirectTo: data.redirectTo }
}

const tokenContext = Effect.fn('action-page.tokenContext')(function* () {
	const [{ env }, { getRequest }, { getEnv }] = yield* Effect.all(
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
		],
		{ concurrency: 'unbounded' },
	)
	return { request: getRequest(), env: getEnv(env) }
})

const applyTokenHeaders = Effect.fn('action-page.applyTokenHeaders')(
	function* ({ status, setCookie }: { status?: number; setCookie?: string }) {
		const { setResponseStatus, setResponseHeader } = yield* loadServerModule(
			'@tanstack/react-start/server',
			() => import('@tanstack/react-start/server'),
		)
		setResponseStatus(status ?? 200)
		if (setCookie) setResponseHeader('Set-Cookie', setCookie)
	},
)

export const loadVerifyEmail = createServerFn({ method: 'GET' })
	.validator(tokenInput)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { executeVerifyEmail } = yield* loadServerModule(
					'../../src/app/handlers/verify-email.ts',
					() => import('../../src/app/handlers/verify-email.ts'),
				)
				const { status, setCookie, ...outcome } = yield* Effect.gen(
					function* () {
						const effectValue1 = yield* tokenContext()
						return yield* legacy('executeVerifyEmail', () =>
							executeVerifyEmail({
								...effectValue1,
								...data,
							}),
						)
					},
				)
				yield* applyTokenHeaders({ status, setCookie })
				return outcome
			}),
		),
	)

export const loadVerifyEmailChange = createServerFn({ method: 'GET' })
	.validator(tokenInput)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { executeVerifyEmailChange } = yield* loadServerModule(
					'../../src/app/handlers/verify-email-change.ts',
					() => import('../../src/app/handlers/verify-email-change.ts'),
				)
				const { status, setCookie, ...outcome } = yield* Effect.gen(
					function* () {
						const effectValue2 = yield* tokenContext()
						return yield* legacy('executeVerifyEmailChange', () =>
							executeVerifyEmailChange({
								...effectValue2,
								...data,
							}),
						)
					},
				)
				yield* applyTokenHeaders({ status, setCookie })
				return outcome
			}),
		),
	)

export const loadVerifyEmailClaimRelease = createServerFn({ method: 'GET' })
	.validator(tokenInput)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { executeVerifyEmailClaimRelease } = yield* loadServerModule(
					'../../src/app/handlers/verify-email-claim-release.ts',
					() => import('../../src/app/handlers/verify-email-claim-release.ts'),
				)
				const { status, setCookie, ...outcome } = yield* Effect.gen(
					function* () {
						const effectValue3 = yield* tokenContext()
						return yield* legacy('executeVerifyEmailClaimRelease', () =>
							executeVerifyEmailClaimRelease({
								...effectValue3,
								...data,
							}),
						)
					},
				)
				yield* applyTokenHeaders({ status, setCookie })
				return outcome
			}),
		),
	)

export const loadVerifyEmailDestination = createServerFn({ method: 'GET' })
	.validator(tokenInput)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { executeVerifyEmailDestination } = yield* loadServerModule(
					'../../src/app/handlers/verify-email-destination.ts',
					() => import('../../src/app/handlers/verify-email-destination.ts'),
				)
				const { status, setCookie, ...outcome } = yield* Effect.gen(
					function* () {
						const effectValue4 = yield* tokenContext()
						return yield* legacy('executeVerifyEmailDestination', () =>
							executeVerifyEmailDestination({
								...effectValue4,
								...data,
							}),
						)
					},
				)
				yield* applyTokenHeaders({ status, setCookie })
				return outcome
			}),
		),
	)

export const loadUnsubscribeTips = createServerFn({ method: 'GET' })
	.validator(tokenInput)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { executeUnsubscribeTips } = yield* loadServerModule(
					'../../src/app/handlers/unsubscribe-tips.ts',
					() => import('../../src/app/handlers/unsubscribe-tips.ts'),
				)
				const { status, ...outcome } = yield* Effect.gen(function* () {
					const effectValue5 = yield* tokenContext()
					return yield* legacy('executeUnsubscribeTips', () =>
						executeUnsubscribeTips({
							...effectValue5,
							...data,
						}),
					)
				})
				yield* applyTokenHeaders({ status })
				return outcome
			}),
		),
	)
