import { createServerFn } from '@tanstack/react-start'
import { redirect } from '@tanstack/react-router'
import { parseDesktopAuthRequest } from '#app/desktop-auth-request.ts'
import { mintDesktopLoginGrant } from '#app/desktop-login-grant.ts'
import { getRequest } from '@tanstack/react-start/server'
import { getStartRequestEnv } from './request-env.ts'
import { withWebsiteRead, withWebsiteMutation } from './mutation-context.ts'
import { publicAuthContext } from './auth-mutation-context.ts'
import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { browserAccountSwitchingEnabled } from '#app/browser-account-switch.ts'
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
			canChooseAccount:
				data.adding === '1' &&
				(await browserAccountSwitchingEnabled(env, request)),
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
			if (!parsed?.issuedAt || parsed.desktopPackageApp)
				throw new Error('Please sign in again.')
			const code = await mintDesktopLoginGrant({
				db: env.APP_DB,
				challenge: data.challenge,
				personId: user.sessionUserId,
				issuedAt: parsed.issuedAt,
				sessionExpiresAt: getAuthSessionExpiresAtMs({
					rememberMe: parsed.session.rememberMe,
					issuedAt: parsed.issuedAt,
				}),
				rememberMe: parsed.session.rememberMe,
			})
			const callback = new URL(data.callback)
			callback.searchParams.set('code', code)
			callback.searchParams.set('state', data.state)
			return { callback: callback.href }
		})
	})
