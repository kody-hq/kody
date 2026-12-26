import { createServerFn } from '@tanstack/react-start'
import { redirect } from '@tanstack/react-router'
import {
	hasSavedAccountCookie,
	type AccountPickerData,
} from '#universal/account-switching.ts'
import { oauthAuthorizeRequiresFreshAuth } from '#universal/safe-redirect.ts'
import { hasAccountDeviceSignInCookie } from '#universal/oauth-paths.ts'

export const loadAuthPage = createServerFn({ method: 'GET' })
	.validator(
		(input: {
			redirectTo?: string | null
			addAccount?: boolean
			switchAccount?: string | null
		}) => {
			if (
				!input ||
				typeof input !== 'object' ||
				(input.redirectTo != null && typeof input.redirectTo !== 'string')
			)
				throw new Error('Invalid auth return destination')
			return {
				redirectTo: input.redirectTo ?? null,
				addAccount: input.addAccount === true,
				switchAccount:
					typeof input.switchAccount === 'string' ? input.switchAccount : null,
			}
		},
	)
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
			const { browserAccountAddState } =
				await import('#app/browser-account-switch.ts')
			adding = (await browserAccountAddState(request, appEnv)) === 'valid'
			if (user) addExpectedActor = user.mcpUser.userId
			if (!adding) {
				const { clearAddAccountIntent } =
					await import('#app/account-switch-cookies.ts')
				intentCookie = await clearAddAccountIntent(
					request,
					appEnv.COOKIE_SECRET,
				)
			}
		}
		const cookies = [setCookie, intentCookie]
			.flat()
			.filter((value): value is string => !!value)
		if (!user && hasAccountDeviceSignInCookie(request)) {
			const { prepareDeviceSignInRecovery } =
				await import('#app/account-device-sign-in.ts')
			const recovery = await prepareDeviceSignInRecovery(request, appEnv)
			if (recovery) cookies.push(recovery)
		}
		if (!user && !setCookie && request.headers.has('Cookie')) {
			const { retryInterruptedAccountChange } =
				await import('#app/auth-session-revocation.ts')
			const retry = await retryInterruptedAccountChange(request, appEnv)
			if (retry) cookies.push(retry)
		}
		if (cookies.length)
			setResponseHeader(
				'Set-Cookie',
				cookies.length === 1 ? cookies[0]! : cookies,
			)
		let accountLink = null
		if (user && !addExpectedActor) {
			const destination = normalizeRedirectTo(data.redirectTo)
			if (data.switchAccount && destination) {
				const { loadAccountLinkChoice } =
					await import('#app/browser-account-switch.ts')
				accountLink = await loadAccountLinkChoice(
					request,
					appEnv,
					data.switchAccount,
					destination,
				)
			}
			if (!accountLink)
				throw redirect({ href: destination ?? '/account', statusCode: 302 })
		}
		let continueAccounts: AccountPickerData | null = null
		if (
			!user &&
			!oauthAuthorizeRequiresFreshAuth(data.redirectTo) &&
			hasSavedAccountCookie(request.headers.get('Cookie'))
		) {
			const { loadBrowserAccountPicker } =
				await import('#app/browser-account-switch.ts')
			continueAccounts = await loadBrowserAccountPicker(request, appEnv)
			continueAccounts.rows = continueAccounts.rows.filter(
				(row) => row.status === 'ready',
			)
		}
		return {
			adding,
			addExpectedActor,
			accountLink,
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
