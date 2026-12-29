import { getRequest, setResponseHeader } from '@tanstack/react-start/server'
import { env } from 'cloudflare:workers'
import { loadResolvedRequestAuth } from '../../src/app/request-auth-cache.ts'
import { setAuthSessionSecret } from '../../src/app/auth-session.ts'
import { getEnv } from '../../src/app/env.ts'
import { pinD1ReadsToPrimary } from '../../src/d1-replica-reads.ts'
import {
	documentActorHeader,
	verifyDocumentActor,
} from '../session-identity.ts'

export function markRpcResponsePrivate() {
	setResponseHeader('Cache-Control', 'private, no-store')
}

type ServerFunction = { name: string; filename: string }

function isBrowserSignOut(fn?: ServerFunction) {
	return (
		(fn?.name === 'signOut' &&
			fn.filename === 'packages/worker/start/server/security-mutations.ts') ||
		(fn?.name === 'signOutAllAccounts' &&
			fn.filename === 'packages/worker/start/server/browser-account-switch.ts')
	)
}

export async function verifyBrowserDocument(serverFn?: ServerFunction) {
	if (
		serverFn?.name === 'loadBillingPage' &&
		serverFn.filename === 'packages/worker/start/server/account-collections.ts'
	) {
		pinD1ReadsToPrimary()
	}
	const request = getRequest()
	if (!request.headers.has(documentActorHeader)) return
	setAuthSessionSecret(getEnv(env).COOKIE_SECRET)
	const { user, visitEnded, sessionUserId } = await loadResolvedRequestAuth(
		request,
		env,
	)
	verifyDocumentActor({
		headers: request.headers,
		requestUrl: request.url,
		// A switch can commit while the tab still has the old signed cookie.
		// Only sign-out can accept that tab. Its handler checks the actor again.
		signOutActor:
			visitEnded && isBrowserSignOut(serverFn) ? sessionUserId : null,
		actor:
			user && !user.accountSuspended && !user.accountDeleting
				? user.mcpUser.userId
				: null,
	})
}
