import { useServerFn } from '@tanstack/react-start'
import { useCallback } from 'react'
import { startWebsiteOAuth } from '#start/server/auth-mutations'

type AuthProviderInfo = { id: string; label: string }
export type PublicAuthConfig = {
	providers: Array<AuthProviderInfo>
	turnstileSiteKey: string | null
}

function buildProviderStartPath(providerId: string, redirectTo: string | null) {
	const params = new URLSearchParams()
	if (redirectTo) params.set('redirectTo', redirectTo)
	const query = params.toString()
	return query ? `/auth/${providerId}?${query}` : `/auth/${providerId}`
}

/**
 * Start a social sign-in or account connection: fetch the authorize URL from
 * the start endpoint and navigate to it at the top level. The CSP locks
 * `form-action` and `connect-src` to 'self', so neither a form-POST redirect
 * nor a fetch-followed redirect may leave the origin — a top-level JS
 * navigation may. Returns an error message, or null when navigation started.
 */
export function useSocialSignIn() {
	const send = useServerFn(startWebsiteOAuth)
	return useCallback(
		async function startSocialSignIn(
			providerId: string,
			redirectTo: string | null,
			options?: {
				signal?: AbortSignal
				addAccount?: boolean
				reauthIndex?: number
			},
		): Promise<string | null> {
			const { signal, addAccount, reauthIndex } = options ?? {}
			const payload = await send({
				data: {
					provider: providerId,
					search: new URL(
						buildProviderStartPath(providerId, redirectTo),
						'http://localhost',
					).search,
					body: addAccount ? { addAccount, reauthIndex } : {},
				},
				signal,
			})
			if (!payload) return null
			if (
				!payload.successful ||
				payload?.ok !== true ||
				typeof payload.authorizeUrl !== 'string'
			) {
				return typeof payload?.error === 'string'
					? payload.error
					: 'Unable to start sign-in. Please try again.'
			}
			signal?.throwIfAborted()
			window.location.assign(payload.authorizeUrl)
			return null
		},
		[send],
	)
}
