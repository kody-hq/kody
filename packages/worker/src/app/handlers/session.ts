import { jsonResponse } from '#worker/json-response.ts'
import {
	destroyAuthCookie,
	isSecureRequest,
	readAuthSessionResult,
} from '#app/auth-session.ts'
import { loadSessionInfo } from '#app/session-info.ts'
import {
	browserAccountSwitchingEnabled,
	loadBrowserAccountPicker,
} from '#app/browser-account-switch.ts'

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
		if (!loaded.session) {
			return jsonResponse(
				{ ok: false },
				{
					headers: {
						'Set-Cookie':
							loaded.setCookie ??
							(await destroyAuthCookie(isSecureRequest(request))),
					},
				},
			)
		}

		const includeAccounts = new URL(request.url).searchParams.has('accounts')
		const backgroundAccounts =
			includeAccounts && (await browserAccountSwitchingEnabled(env, request))
				? (await loadBrowserAccountPicker(request, env)).rows
						.filter((row) => row.status === 'ready')
						.map((row) => row.username)
				: []
		const headers = new Headers()
		if (includeAccounts) headers.set('Cache-Control', 'private, no-store')
		const cookie = setCookie ?? loaded.setCookie
		if (cookie) headers.set('Set-Cookie', cookie)
		return jsonResponse(
			{
				ok: true,
				session: loaded.session,
				...(includeAccounts
					? { activeAccountId: session.stableUserId, backgroundAccounts }
					: {}),
			},
			{ headers },
		)
	}
}

/**
 * `?org=<slug>` evaluates feature flags with that org as the page org, the
 * same as a page under `/@<slug>`. The desktop shell uses it to check a
 * package owner's flags before installing that owner's app.
 */
function sessionOrgPathname(request: Request) {
	const org = new URL(request.url).searchParams.get('org')
	return org && /^[a-zA-Z0-9_-]+$/.test(org) ? `/@${org}` : undefined
}
