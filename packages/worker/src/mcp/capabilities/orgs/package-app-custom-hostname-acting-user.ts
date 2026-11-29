import * as Effect from 'effect/Effect'
import * as Duration from 'effect/Duration'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

/**
 * Require a live person behind custom-hostname management and return their
 * numeric `users.id`. Agent-only callers are refused.
 */
export const resolvePackageAppCustomHostnameActingUserId: (input: {
	db: D1Database
	stableUserId: string | null | undefined
}) => Effect.Effect<number, unknown> = Effect.fn(
	'orgs.package-app-custom-hostname-acting-user.resolvePackageAppCustomHostnameActingUserId',
)(function* (input: {
	db: D1Database
	stableUserId: string | null | undefined
}) {
	const stable = input.stableUserId?.trim()
	if (!stable) {
		return yield* Effect.fail(
			new McpCallerError(
				'Custom hostnames must be managed by a person with org:write.',
			),
		)
	}
	const row = yield* outbound(
		'orgs.package-app-custom-hostname-acting-user.first',
		() =>
			input.db
				.prepare(
					`SELECT id FROM users WHERE stable_user_id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(stable)
				.first<{ id: number }>(),
		{ timeout: Duration.infinity },
	).pipe(Effect.mapError(outboundCause))
	if (!row) {
		return yield* Effect.fail(
			new McpCallerError(
				'Custom hostnames must be managed by a person with org:write.',
			),
		)
	}
	return row.id
})
