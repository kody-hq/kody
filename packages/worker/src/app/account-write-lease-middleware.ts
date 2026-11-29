import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import {
	AccountDeletionInProgressError,
	AccountWriteLeaseLostError,
	withAccountWriteLease,
} from '#worker/account/deletion-state.ts'
import { guestHoldWriteError } from '#worker/guest/guest-policy.ts'
import { createGuestErrorResponse } from '#worker/guest/guest-errors.ts'
import { loadResolvedRequestAuth } from './request-auth-cache.ts'

const unsafeMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const mutatingGetPaths = new Set(['/account/mcp-servers/oauth/callback'])

function accountDeletingResponse(status: number) {
	return Response.json(
		{
			error: {
				code: 'account_deleting',
				message:
					'Account deletion is in progress; user-owned writes are disabled.',
			},
		},
		{ status },
	)
}

/** Called only for protocol requests. Native server functions own their write leases. */
export const withProtocolAccountWriteLease = Effect.fn(
	'account-write-lease-middleware.withProtocolAccountWriteLease',
)(function* <T>(
	request: Request,
	env: Env,
	next: () => Promise<T>,
): Effect.fn.Return<T | Response, unknown> {
	const url = new URL(request.url)
	const mutating =
		unsafeMethods.has(request.method) || mutatingGetPaths.has(url.pathname)
	if (!mutating) {
		return yield* legacy('account-write-lease-middleware.next', () => next())
	}
	return yield* withAccountRequestWriteLease(request, env, next)
})

/** Share deletion fencing between explicit native writes and HTTP protocols. */
export const withAccountRequestWriteLease = Effect.fn(
	'account-write-lease-middleware.withAccountRequestWriteLease',
)(function* <T>(
	request: Request,
	env: Env,
	write: () => Promise<T>,
): Effect.fn.Return<T | Response, unknown> {
	const url = new URL(request.url)
	const auth = yield* legacy(
		'account-write-lease-middleware.loadResolvedRequestAuth',
		() => loadResolvedRequestAuth(request, env),
	)
	const { user } = auth
	if (!user)
		return yield* legacy('account-write-lease-middleware.write', () => write())
	if (user.accountDeleting) return accountDeletingResponse(409)
	if (url.pathname.startsWith('/account/')) {
		const held = yield* legacy(
			'account-write-lease-middleware.guestHoldWriteError',
			() =>
				guestHoldWriteError({
					env,
					baseUrl: url.origin,
					email: user.email,
					personId: user.mcpUser.userId,
				}),
		)
		if (held) return createGuestErrorResponse(held.payload)
	}
	return yield* Effect.gen(function* () {
		return yield* legacy(
			'account-write-lease-middleware.withAccountWriteLease',
			() =>
				withAccountWriteLease({
					db: env.APP_DB,
					stableUserId: personalOrgIdForPerson(user.mcpUser),
					holder: `web:${request.method} ${url.pathname}`,
					env,
					write,
				}),
		)
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.gen(function* () {
				const error = Cause.squash(caughtCause)

				if (error instanceof AccountDeletionInProgressError) {
					return accountDeletingResponse(409)
				}
				if (error instanceof AccountWriteLeaseLostError) {
					return accountDeletingResponse(503)
				}
				return yield* Effect.fail(error)
			}),
		),
	)
})
