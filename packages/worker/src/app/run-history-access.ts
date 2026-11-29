import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	AuthorizationError,
	authorizeOrgWide,
} from '#worker/authorization/authorize.ts'

/**
 * Whether the website may show this org's run history (Activity, Overview
 * run summary, charts, and recent runs): the same org-wide `job:read` that
 * `runList` requires. A grant on one job is not enough.
 */
export const canReadOrgRunHistory = Effect.fn(
	'run-history-access.canReadOrgRunHistory',
)(function* (input: { env: Env; request: RequestContext | null }) {
	return yield* Effect.gen(function* () {
		yield* legacy('authorize.authorizeOrgWide', () =>
			authorizeOrgWide(input, 'job:read'),
		)
		return true
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
				const error = Cause.squash(cause)
				if (error instanceof AuthorizationError) return false
				return yield* Effect.fail(error)
			}),
		),
	)
})
