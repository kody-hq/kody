import { createServerFn } from '@tanstack/react-start'
import { redirect } from '@tanstack/react-router'

export const loadVerifyPage = createServerFn({ method: 'GET' })
	.validator((search: string) => {
		if (
			typeof search !== 'string' ||
			(search !== '' && !search.startsWith('?'))
		)
			throw new Error('Invalid search')
		return search
	})
	.handler(async ({ data: search }) => {
		const [
			{ env },
			{ getRequest },
			{ getEnv },
			{ readVerifySession, setVerifySessionSecret },
			{ normalizeRedirectTo },
			{ getTurnstileSiteKey },
		] = await Promise.all([
			import('cloudflare:workers'),
			import('@tanstack/react-start/server'),
			import('../../src/app/env.ts'),
			import('../../src/app/verify-session.ts'),
			import('../../universal/safe-redirect.ts'),
			import('#app/public-form-protection.ts'),
		])
		const appEnv = getEnv(env)
		const request = getRequest()
		setVerifySessionSecret(appEnv.COOKIE_SECRET)
		const pending = await readVerifySession(request)
		if (!pending) {
			const target = normalizeRedirectTo(
				new URLSearchParams(search).get('redirectTo'),
			)
			throw redirect({
				href: target
					? `/login?redirectTo=${encodeURIComponent(target)}`
					: '/login',
				statusCode: 302,
			})
		}
		const turnstileSiteKey = getTurnstileSiteKey(appEnv)
		if (!pending.addAccount) return { addExpectedActor: null, turnstileSiteKey }
		const { readLiveAuthSession } = await import('#app/request-auth-cache.ts')
		const { setAuthSessionSecret } = await import('#app/auth-session.ts')
		setAuthSessionSecret(appEnv.COOKIE_SECRET)
		const active = await readLiveAuthSession(request, appEnv)
		return {
			addExpectedActor: active.parsed?.session.stableUserId ?? null,
			turnstileSiteKey,
		}
	})
