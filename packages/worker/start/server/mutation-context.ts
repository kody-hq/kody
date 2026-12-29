import {
	getRequest,
	removeResponseHeader,
	setResponseHeader,
} from '@tanstack/react-start/server'
import { getStartRequestEnv } from './request-env.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { loadResolvedRequestAuth } from '#app/request-auth-cache.ts'
import { loadRequestOrgResolution } from '#app/org-request-binding.ts'
import { loadOrgBindingForSlug } from '#worker/orgs/repo.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { withAccountWriteLease } from '#worker/account/deletion-state.ts'
import { guestWebsiteWriteError } from '#worker/guest/guest-policy.ts'

type WebsiteScope = {
	scope?: { orgSlug: string; requireMembership?: boolean }
	/** A mutation that replaces the session owns the response cookies. */
	renewSession?: false
}
type WebsiteContext = {
	request: Request
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
}

export class WebsiteAuthenticationError extends Error {
	constructor() {
		super('Please sign in again.')
		this.name = 'WebsiteAuthenticationError'
	}
}

/** Explicit scope is checked against the session principal, never the Referer. */
async function websiteContext(options: WebsiteScope): Promise<WebsiteContext> {
	const request = getRequest()
	const env = getStartRequestEnv()
	setResponseHeader('Cache-Control', 'private, no-store')
	const authenticated = await readAuthenticatedAppUser(request, env)
	const resolved = await loadResolvedRequestAuth(request, env)
	if (resolved.setCookie && (!authenticated || options.renewSession !== false))
		setResponseHeader('Set-Cookie', resolved.setCookie)
	if (!authenticated) {
		// A live session denied only by an explicit `?org=` is a missing org, not a
		// sign-out; redirecting to /login would bounce straight back here.
		const sessionUser = resolved.user
		if (
			options.scope &&
			sessionUser &&
			resolved.sessionUserId &&
			!sessionUser.accountSuspended &&
			!sessionUser.accountDeleting &&
			(await loadRequestOrgResolution(
				request,
				env,
				sessionUser.mcpUser.userId,
			)) === 'denied'
		)
			throw new Error('Organization not found.')
		throw new WebsiteAuthenticationError()
	}
	// Request auth is cached. Never mutate it while binding an independent operation.
	const user = { ...authenticated }
	if (options.scope) {
		const { orgSlug, requireMembership = true } = options.scope
		if (!/^[a-zA-Z0-9_-]+$/.test(orgSlug))
			throw new Error('Organization not found.')
		const binding = await loadOrgBindingForSlug(
			env.APP_DB,
			user.mcpUser.userId,
			orgSlug,
		)
		if (!binding || (requireMembership && binding.role == null))
			throw new Error('Organization not found.')
		user.request = deriveRequestContext({
			user: user.mcpUser,
			source: { kind: 'session' },
			orgBinding: binding,
		})
	}
	return { request, env, user }
}
export async function withWebsiteRead<T>(
	options: WebsiteScope,
	read: (context: WebsiteContext) => Promise<T>,
): Promise<T> {
	const result = await read(await websiteContext(options))
	// Start copies event headers over a successful Response, so the private
	// default would replace the cache policy that Response chose.
	if (result instanceof Response && result.headers.has('Cache-Control'))
		removeResponseHeader('Cache-Control')
	return result
}
export async function withWebsiteMutation<T>(
	options: WebsiteScope & {
		guestCapability?: { name: string; args?: unknown }
	},
	write: (context: WebsiteContext) => Promise<T>,
): Promise<T> {
	const context = await websiteContext(options)
	const { request, env, user } = context
	const auth = await loadResolvedRequestAuth(request, env)
	if (auth.user?.accountDeleting)
		throw new Error('Account deletion is in progress.')
	const guestError = await guestWebsiteWriteError({
		env,
		baseUrl: new URL(request.url).origin,
		email: user.email,
		personId: user.mcpUser.userId,
		capability: options.guestCapability,
	})
	if (guestError) throw guestError
	return withAccountWriteLease({
		db: env.APP_DB,
		ownerId: personalOrgIdForPerson(user.mcpUser),
		holder: 'website:server-function',
		env,
		write: () => write(context),
	})
}
