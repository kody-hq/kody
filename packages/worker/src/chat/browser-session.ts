import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	getAuthSessionExpiresAtMs,
	readParsedAuthSession,
} from '#app/auth-session.ts'
import type { ChatSession } from './access.ts'

/** Called inside withWebsiteRead, after it authenticated this same request. */
export async function chatBrowserSession(
	http: Request,
	request: RequestContext,
): Promise<ChatSession> {
	const auth = await readParsedAuthSession(http)
	if (
		!auth?.issuedAt ||
		!auth.sessionId ||
		auth.session.stableUserId !== request.actor?.userId
	)
		throw new Error('Session expired.')
	return {
		request,
		sessionId: auth.sessionId,
		activationId: auth.activationId ?? auth.sessionId,
		issuedAt: auth.issuedAt,
		expiresAt: getAuthSessionExpiresAtMs({
			rememberMe: auth.session.rememberMe,
			issuedAt: auth.issuedAt,
		}),
	}
}
