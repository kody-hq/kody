import { createServerFn } from '@tanstack/react-start'
import { redirect } from '@tanstack/react-router'
import {
	parseDesktopAuthRequest,
	desktopAuthHash,
	desktopAuthSecret,
} from '#app/desktop-auth-request.ts'
import { getRequest } from '@tanstack/react-start/server'
import { getStartRequestEnv } from './request-env.ts'
import { withWebsiteRead, withWebsiteMutation } from './mutation-context.ts'
import { publicAuthContext } from './auth-mutation-context.ts'
import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	readParsedAuthSession,
	getAuthSessionExpiresAtMs,
	setAuthSessionSecret,
} from '#app/auth-session.ts'

export const loadDesktopLogin = createServerFn({ method: 'GET' })
	.validator(parseDesktopAuthRequest)
	.handler(async ({ data }) => {
		const env = getStartRequestEnv()
		const request = getRequest()
		setAuthSessionSecret(env.COOKIE_SECRET)
		if (!(await readAuthenticatedAppUser(request, env))) {
			const returnTo = `/desktop/login?${new URLSearchParams(data)}`
			throw redirect({
				href: `/${data.mode}?redirectTo=${encodeURIComponent(returnTo)}`,
				statusCode: 302,
			})
		}
		return withWebsiteRead({}, async ({ user }) => ({
			email: user.email,
			personId: user.sessionUserId,
		}))
	})
export const approveDesktopLogin = createServerFn({ method: 'POST' })
	.validator((input: unknown) => {
		const request = parseDesktopAuthRequest(input)
		const personId = (input as { personId?: unknown }).personId
		if (typeof personId !== 'string' || !/^[a-f0-9]{64}$/.test(personId))
			throw new Error('Please refresh this page and try again.')
		return { ...request, personId }
	})
	.handler(async ({ data }) => {
		await publicAuthContext()
		return withWebsiteMutation({}, async ({ request, env, user }) => {
			if (data.personId !== user.sessionUserId)
				throw new Error(
					'Your browser account changed. Please refresh this page and try again.',
				)
			const parsed = await readParsedAuthSession(request)
			if (!parsed?.issuedAt) throw new Error('Please sign in again.')
			const code = desktopAuthSecret()
			const now = Date.now()
			await env.APP_DB.prepare(
				'DELETE FROM desktop_login_grants WHERE expires_at < ?',
			)
				.bind(now)
				.run()
			await env.APP_DB.prepare(
				'INSERT INTO desktop_login_grants (code_hash, challenge, person_id, session_issued_at, session_expires_at, remember_me, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
			)
				.bind(
					await desktopAuthHash(code),
					data.challenge,
					user.sessionUserId,
					parsed.issuedAt,
					getAuthSessionExpiresAtMs({
						rememberMe: parsed.session.rememberMe,
						issuedAt: parsed.issuedAt,
					}),
					parsed.session.rememberMe ? 1 : 0,
					now + 90_000,
				)
				.run()
			const callback = new URL(data.callback)
			callback.searchParams.set('code', code)
			callback.searchParams.set('state', data.state)
			return { callback: callback.href }
		})
	})
