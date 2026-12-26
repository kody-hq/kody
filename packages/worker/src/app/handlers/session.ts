import { jsonResponse } from '#worker/json-response.ts'
import {
	appendSessionCookies,
	readAuthSessionResult,
} from '#app/auth-session.ts'
import { loadSessionInfo } from '#app/session-info.ts'
import { loadBrowserAccountPicker } from '#app/browser-account-switch.ts'

export function createSessionHandler(env: Env) {
	return async ({ request }: { request: Request }) => {
		const { session, setCookie } = await readAuthSessionResult(request)
		if (!session) {
			return jsonResponse({ ok: false })
		}

		const loaded = await loadSessionInfo(
			request,
			env,
			sessionOrgPathname(request),
			{ includeInvites: true },
		)
		const headers = appendSessionCookies(new Headers(), loaded.setCookie)
		if (!loaded.session) return jsonResponse({ ok: false }, { headers })

		const includeAccounts = new URL(request.url).searchParams.has('accounts')
		const backgroundAccounts = includeAccounts
			? (await loadBrowserAccountPicker(request, env)).rows
					.filter((row) => row.status === 'ready')
					.map((row) => row.username)
			: []
		if (includeAccounts) headers.set('Cache-Control', 'private, no-store')
		if (!loaded.setCookie) appendSessionCookies(headers, setCookie)
		return jsonResponse(
			{
				ok: true,
				session: {
					...loaded.session,
					featureFlags: {
						...loaded.session.featureFlags,
						// Only for older published desktop builds. Remove once they are retired.
						'desktop-install-package-apps': true,
					},
				},
				...(includeAccounts
					? { activeAccountId: session.stableUserId, backgroundAccounts }
					: {}),
			},
			{ headers },
		)
	}
}

/** Evaluate session flags in the same org context as a page under /@<slug>. */
function sessionOrgPathname(request: Request) {
	const org = new URL(request.url).searchParams.get('org')
	return org && /^[a-zA-Z0-9_-]+$/.test(org) ? `/@${org}` : undefined
}
