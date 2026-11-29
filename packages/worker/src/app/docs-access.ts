import * as Effect from 'effect/Effect'
import { requestHasSessionCookie } from '#app/anonymous-html-cache.ts'
import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { userHasRole } from '#universal/permissions.ts'

/**
 * Whether this request belongs to a signed-in admin. Anonymous and
 * non-admin sessions are both false. Missing session cookie skips the
 * user lookup so public docs tests and caches stay cheap.
 */
export const requestIsDocsAdmin = Effect.fn('docs-access.requestIsDocsAdmin')(
	function* (request: Request, env: Env): Effect.fn.Return<boolean, unknown> {
		if (!requestHasSessionCookie(request)) return false
		const user = yield* readAuthenticatedAppUser(request, env)
		return Boolean(user && userHasRole(user, 'admin'))
	},
)

export function viewerCanAccessGuide(
	guide: { adminOnly: boolean },
	isAdmin: boolean,
): boolean {
	return !guide.adminOnly || isAdmin
}
