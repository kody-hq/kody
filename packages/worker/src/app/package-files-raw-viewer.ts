import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { waitUntil } from 'cloudflare:workers'
import type {
	McpCallerContext,
	McpUserContext,
} from '@kody-internal/shared/chat.ts'
import { apiTokenScopeIncludes } from '#worker/api-tokens/scopes.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { authenticateApiRequest } from '#worker/open-api/authenticate.ts'
import { ApiError } from '#worker/open-api/errors.ts'

export type PackageFileRawViewer =
	/** No Authorization header: `loadPackagePage` reads the session cookie. */
	| { kind: 'session' }
	/**
	 * Valid `kody_at_` token; `user` is null when it lacks `package:read`.
	 * `orgId` is set for org-bound tokens, which only act as the user inside
	 * that org. User-bound tokens read across the user's orgs (ADR 0070).
	 */
	| {
			kind: 'token'
			user: McpUserContext | null
			orgId: string | null
			callerContext?: McpCallerContext
	  }
	| { kind: 'invalid'; error: ApiError }

/**
 * Agents fetch raw files with the same scoped `kody_at_` API token they use
 * for the Open API and git. Account gates (verified email, suspension,
 * password change) come from `authenticateApiRequest`. A token without
 * `package:read` reads like an anonymous visitor, matching git clone.
 */
export const resolvePackageFileRawViewer = Effect.fn(
	'package-files-raw-viewer.resolvePackageFileRawViewer',
)(function* (input: {
	env: Env
	request: Request
}): Effect.fn.Return<PackageFileRawViewer, unknown> {
	if (!input.request.headers.get('Authorization')?.trim()) {
		return { kind: 'session' }
	}
	return yield* Effect.gen(function* () {
		const context = yield* legacy('authenticate.authenticateApiRequest', () =>
			authenticateApiRequest({
				request: input.request,
				env: input.env,
				appOrigin: getAppBaseUrl({
					env: input.env,
					requestUrl: input.request.url,
				}),
				waitUntil,
			}),
		)
		if (context.principal.kind !== 'token') {
			return { kind: 'token', user: null, orgId: null } as const
		}
		const { token } = context.principal
		return {
			kind: 'token',
			user: apiTokenScopeIncludes(token.scopes, 'package:read')
				? context.callerContext.user
				: null,
			orgId: token.org_binding === 'user' ? null : token.org_id,
			callerContext: context.callerContext,
		} as const
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
				const error = Cause.squash(cause)
				if (error instanceof ApiError)
					return { kind: 'invalid', error } as const
				return yield* Effect.fail(error)
			}),
		),
	)
})
