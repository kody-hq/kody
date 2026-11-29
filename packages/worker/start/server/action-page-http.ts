import { effectRoute } from '../effect-route.ts'
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
// HEAD validates the link without consuming it or emitting a verification event.
export const verifyEmailDestinationHead = Effect.fn(
	'action-page-http.verifyEmailDestinationHead',
)(function* ({ request }: { request: Request }) {
	const [{ env }, { getEnv }, { verifyEmailDestinationToken }] =
		yield* Effect.all(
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
					'../../src/email/destination-verification.ts',
					() => import('../../src/email/destination-verification.ts'),
				),
			],
			{ concurrency: 'unbounded' },
		)
	const result = yield* verifyEmailDestinationToken({
		db: getEnv(env).APP_DB,
		token: new URL(request.url).searchParams.get('token'),
		consume: false,
	})
	return new Response(null, { status: result.ok ? 200 : 400 })
})

export const verifyEmailDestinationHeadRoute = effectRoute(
	verifyEmailDestinationHead,
)

export const unsubscribeTipsPost = Effect.fn(
	'action-page-http.unsubscribeTipsPost',
)(function* ({ request }: { request: Request }) {
	const [
		{ env },
		{ getEnv },
		{ executeUnsubscribeTips },
		{ tipsUnsubscribeOneClickBody },
	] = yield* Effect.all(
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
				'../../src/app/handlers/unsubscribe-tips.ts',
				() => import('../../src/app/handlers/unsubscribe-tips.ts'),
			),
			loadServerModule(
				'../../src/usage/tips-unsubscribe.ts',
				() => import('../../src/usage/tips-unsubscribe.ts'),
			),
		],
		{ concurrency: 'unbounded' },
	)
	const body = (yield* Effect.mapError(
		outbound('action-page-http.text', () => request.text(), {
			timeout: 'Infinity',
		}),
		outboundCause,
	)).trim()
	if (body && body !== tipsUnsubscribeOneClickBody) {
		const { auditDatabaseFromEnv, getRequestIp, logAuditEvent } =
			yield* loadServerModule(
				'../../src/audit-log.ts',
				() => import('../../src/audit-log.ts'),
			)
		yield* logAuditEvent({
			db: auditDatabaseFromEnv(getEnv(env)),
			category: 'auth',
			action: 'tips_unsubscribe',
			result: 'failure',
			ip: getRequestIp(request) ?? undefined,
			path: '/unsubscribe/tips',
			reason: 'invalid_one_click_body',
		}).pipe(Effect.ignore, Effect.forkDetach({ startImmediately: true }))
		return new Response('Invalid one-click unsubscribe body.', {
			status: 400,
			headers: { 'content-type': 'text/plain; charset=utf-8' },
		})
	}
	const result = yield* executeUnsubscribeTips({
		request,
		env: getEnv(env),
		token: new URL(request.url).searchParams.get('token'),
	})
	return new Response(result.ok ? result.message : result.error, {
		status: result.status ?? 200,
		headers: { 'content-type': 'text/plain; charset=utf-8' },
	})
})

export const unsubscribeTipsPostRoute = effectRoute(unsubscribeTipsPost)
