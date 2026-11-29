import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { env } from 'cloudflare:workers'
import { getEnv } from '#app/env.ts'
import { applyReferralCookie } from '#app/referral-cookie-middleware.ts'
import { withProtocolAccountWriteLease } from '#app/account-write-lease-middleware.ts'

/** Document/protocol policies. Native server functions authorize their own writes. */
export const applyDocumentPolicies = Effect.fn(
	'document-policy.applyDocumentPolicies',
)(function* <T extends { response: Response }>(
	request: Request,
	next: () => Promise<T>,
): Effect.fn.Return<T | Response, unknown> {
	const bindings = getEnv(env)
	const result = yield* legacy('withProtocolAccountWriteLease', () =>
		withProtocolAccountWriteLease(request, bindings, () => next()),
	)
	if (result instanceof Response) return applyReferralCookie(request, result)
	return { ...result, response: applyReferralCookie(request, result.response) }
})
