import { createServerFn } from '@tanstack/react-start'
import { redirect } from '@tanstack/react-router'
import { oauthAuthorizeRequiresFreshAuth } from '#universal/safe-redirect.ts'

export const loadAuthPage = createServerFn({ method: 'GET' })
	.validator((input: { redirectTo?: string | null; addAccount?: boolean }) => {
		if (
			!input ||
			typeof input !== 'object' ||
			(input.redirectTo != null && typeof input.redirectTo !== 'string')
		)
			throw new Error('Invalid auth return destination')
		return {
			redirectTo: input.redirectTo ?? null,
			addAccount: input.addAccount === true,
		}
	})
	.handler(async ({ data }) => {
		const [
			{ env },
			{ getRequest, setResponseHeader },
			{ loadSessionViewer },
			{ normalizeRedirectTo },
			{ getEnabledOauthProviders, oauthProviderDefinitions },
			{ getTurnstileSiteKey },
			{ getEnv },
			{ setAuthSessionSecret },
		] = await Promise.all([
			import('cloudflare:workers'),
			import('@tanstack/react-start/server'),
			import('../../src/app/session-info.ts'),
			import('../../src/app/auth-redirect.ts'),
			import('../../src/app/oauth-providers.ts'),
			import('../../src/app/public-form-protection.ts'),
			import('../../src/app/env.ts'),
			import('../../src/app/auth-session.ts'),
		])
		const appEnv = getEnv(env)
		setAuthSessionSecret(appEnv.COOKIE_SECRET)
		const request = getRequest()
		const { user, setCookie } = await loadSessionViewer(request, appEnv)
		let intentCookie: string | undefined
		let adding = false
		let addExpectedActor: string | null = null
		if (data.addAccount) {
			const { browserAccountAddState, browserAccountSwitchingEnabled } =
				await import('#app/browser-account-switch.ts')
			adding = (await browserAccountAddState(request, appEnv)) === 'valid'
			if (
				user &&
				(adding || (await browserAccountSwitchingEnabled(appEnv, request)))
			)
				addExpectedActor = user.mcpUser.userId
			if (!adding) {
				const { clearAddAccountIntent } =
					await import('#app/account-switch-cookies.ts')
				intentCookie = await clearAddAccountIntent(
					request,
					appEnv.COOKIE_SECRET,
				)
			}
		}
		if (setCookie && intentCookie) {
			setResponseHeader('Set-Cookie', [setCookie, intentCookie])
		} else {
			const cookie = setCookie ?? intentCookie
			if (cookie) setResponseHeader('Set-Cookie', cookie)
		}
		if (user && !addExpectedActor)
			throw redirect({
				href: normalizeRedirectTo(data.redirectTo) ?? '/account',
				statusCode: 302,
			})
		let continueAccounts:
			| import('#universal/account-switching.ts').AccountPickerData
			| null = null
		if (
			!user &&
			!oauthAuthorizeRequiresFreshAuth(data.redirectTo) &&
			/(?:^|;\s*)(?:__Host-)?kody_accounts=/.test(
				request.headers.get('Cookie') ?? '',
			)
		) {
			const { browserAccountSwitchingEnabled, loadBrowserAccountPicker } =
				await import('#app/browser-account-switch.ts')
			if (await browserAccountSwitchingEnabled(appEnv, request)) {
				continueAccounts = await loadBrowserAccountPicker(request, appEnv)
				continueAccounts.rows = continueAccounts.rows.filter(
					(row) => row.status === 'ready',
				)
			}
		}
		return {
			adding,
			addExpectedActor,
			continueAccounts,
			authConfig: {
				ok: true as const,
				turnstileSiteKey: getTurnstileSiteKey(appEnv),
				providers: getEnabledOauthProviders(appEnv).map((provider) => ({
					id: provider,
					label: oauthProviderDefinitions[provider].label,
				})),
			},
		}
	})
