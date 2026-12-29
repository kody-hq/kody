import { loadResolvedRequestAuth } from '#app/request-auth-cache.ts'
import { appendSessionCookies } from '#app/auth-session.ts'
import { sessionGuestClaimPath } from '#universal/guest-claim-link.ts'
import {
	isGuestEmail,
	readGuestAccountByPerson,
	readGuestClaimCode,
} from './guest-accounts.ts'

export async function handleSessionGuestClaim(request: Request, env: Env) {
	const { user, setCookie } = await loadResolvedRequestAuth(request, env)
	const headers = new Headers({
		'Cache-Control': 'private, no-store',
		'Referrer-Policy': 'no-referrer',
	})
	appendSessionCookies(headers, setCookie)
	if (
		user &&
		!user.accountDeleting &&
		!user.accountSuspended &&
		isGuestEmail(user.email)
	) {
		const guest = await readGuestAccountByPerson(
			env.APP_DB,
			user.mcpUser.userId,
		)
		const code =
			guest && !guest.claimedAt && (await readGuestClaimCode(env, guest))
		if (code) {
			headers.set('Location', `${sessionGuestClaimPath}/${code}`)
			return new Response(null, { status: 302, headers })
		}
	}
	return new Response('Not found.', { status: 404, headers })
}
