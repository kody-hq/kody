import * as Effect from 'effect/Effect'
import { getRequest, setResponseHeader } from '@tanstack/react-start/server'
import { getStartRequestEnv } from './request-env.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { loadResolvedRequestAuth } from '#app/request-auth-cache.ts'
import { loadRequestOrgResolution } from '#app/org-request-binding.ts'
import { loadOrgBindingForSlug } from '#worker/orgs/repo.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { withAccountWriteLease } from '#worker/account/deletion-state.ts'
import { guestHoldWriteError } from '#worker/guest/guest-policy.ts'

type WebsiteScope = { scope?: { orgSlug: string; requireMembership?: boolean } }
// effect-migration: needs packages/worker/src/app/website-capability.ts:WebsiteCapabilityCaller and src/app/handlers/*.ts contexts type user as Awaited<ReturnType<typeof readAuthenticatedAppUser>> (an Effect); use Effect.Success
type WebsiteContext = {
	request: Request
	env: Env
	user: NonNullable<Effect.Success<ReturnType<typeof readAuthenticatedAppUser>>>
}

export class WebsiteAuthenticationError extends Error {
	constructor() {
		super('Please sign in again.')
		this.name = 'WebsiteAuthenticationError'
	}
}

/** Explicit scope is checked against the session principal, never the Referer. */
const websiteContext = Effect.fn('mutation-context.websiteContext')(function* (
	options: WebsiteScope,
): Effect.fn.Return<WebsiteContext, unknown> {
	const request = getRequest()
	const env = getStartRequestEnv()
	setResponseHeader('Cache-Control', 'private, no-store')
	const authenticated = yield* readAuthenticatedAppUser(request, env)
	const resolved = yield* loadResolvedRequestAuth(request, env)
	if (resolved.setCookie) setResponseHeader('Set-Cookie', resolved.setCookie)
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
			(yield* loadRequestOrgResolution(
				request,
				env,
				sessionUser.mcpUser.userId,
			)) === 'denied'
		)
			return yield* Effect.fail(new Error('Organization not found.'))
		return yield* Effect.fail(new WebsiteAuthenticationError())
	}
	// Request auth is cached. Never mutate it while binding an independent operation.
	const user = { ...authenticated }
	if (options.scope) {
		const { orgSlug, requireMembership = true } = options.scope
		if (!/^[a-zA-Z0-9_-]+$/.test(orgSlug))
			return yield* Effect.fail(new Error('Organization not found.'))
		const binding = yield* loadOrgBindingForSlug(
			env.APP_DB,
			user.mcpUser.userId,
			orgSlug,
		)
		if (!binding || (requireMembership && binding.role == null))
			return yield* Effect.fail(new Error('Organization not found.'))
		user.request = deriveRequestContext({
			user: user.mcpUser,
			source: { kind: 'session' },
			orgBinding: binding,
		})
	}
	return { request, env, user }
})
export const withWebsiteRead = Effect.fn('mutation-context.withWebsiteRead')(
	function* <T>(
		options: WebsiteScope,
		read: (context: WebsiteContext) => Effect.Effect<T, unknown>,
	): Effect.fn.Return<T, unknown> {
		return yield* read(yield* websiteContext(options))
	},
)
export const withWebsiteMutation = Effect.fn(
	'mutation-context.withWebsiteMutation',
)(function* <T>(
	options: WebsiteScope,
	write: (context: WebsiteContext) => Effect.Effect<T, unknown>,
): Effect.fn.Return<T, unknown> {
	const context = yield* websiteContext(options)
	const { request, env, user } = context
	const auth = yield* loadResolvedRequestAuth(request, env)
	if (auth.user?.accountDeleting)
		return yield* Effect.fail(new Error('Account deletion is in progress.'))
	const held = yield* guestHoldWriteError({
		env,
		baseUrl: new URL(request.url).origin,
		email: user.email,
		personId: user.mcpUser.userId,
	})
	if (held) return yield* Effect.fail(held)
	return yield* withAccountWriteLease({
		db: env.APP_DB,
		stableUserId: personalOrgIdForPerson(user.mcpUser),
		holder: 'website:server-function',
		env,
		write: () => write(context),
	})
})
