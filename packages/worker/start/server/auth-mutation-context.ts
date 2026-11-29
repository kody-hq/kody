import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { getRequest, setResponseHeader } from '@tanstack/react-start/server'
import { getStartRequestEnv } from './request-env.ts'
import { setAuthSessionSecret } from '#app/auth-session.ts'
import { checkAuthRateLimit } from '#app/rate-limit.ts'
import { getRequestIp } from '#worker/audit-log.ts'

export const publicAuthContext = Effect.fn(
	'auth-mutation-context.publicAuthContext',
)(function* () {
	const request = getRequest()
	const env = getStartRequestEnv()
	setAuthSessionSecret(env.COOKIE_SECRET)
	setResponseHeader('Cache-Control', 'private, no-store')
	const limit = yield* legacy('checkAuthRateLimit', () =>
		checkAuthRateLimit(env, `auth:ip:${getRequestIp(request) ?? 'unknown'}`),
	)
	if (!limit.allowed) {
		setResponseHeader('Retry-After', String(limit.retryAfterSeconds ?? 60))
		return yield* Effect.fail(
			new Error('Too many attempts. Please try again later.'),
		)
	}
	return { request, env }
})

/**
 * Username availability checks while typing need a higher per-IP budget than
 * auth POSTs. The operation applies its own dedicated rate limit.
 */
export const publicUsernameCheckContext = () =>
	Effect.sync(() => {
		const request = getRequest()
		const env = getStartRequestEnv()
		setAuthSessionSecret(env.COOKIE_SECRET)
		setResponseHeader('Cache-Control', 'private, no-store')
		return { request, env }
	}).pipe(Effect.withSpan('auth-mutation-context.publicUsernameCheckContext'))

type UnionKeys<T> = T extends T ? keyof T : never
type ResultFields<T> = {
	[K in UnionKeys<T>]?: T extends Record<K, infer V> ? V : never
}

export function publishAuthResult<
	T extends { data: unknown; status: number; headers: Headers },
>(result: T) {
	const cookies = result.headers.getSetCookie()
	if (cookies.length) setResponseHeader('Set-Cookie', cookies)
	const retry = result.headers.get('Retry-After')
	if (retry) setResponseHeader('Retry-After', retry)
	return {
		...(result.data as object),
		successful: result.status < 400,
	} as ResultFields<T['data']> & {
		successful: boolean
		ok?: boolean
		error?: string
		code?: string
		message?: string
		requiresTwoFactor?: boolean
		accountRestoreRequired?: boolean
		emailVerificationRequired?: boolean
	}
}
