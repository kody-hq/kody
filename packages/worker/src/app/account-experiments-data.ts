import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { listSelfServeExperimentsForUser } from '#worker/feature-flags/self-serve-experiments.ts'
import type { AccountExperimentsLoaderData } from '#universal/loader-data.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

export const readExperimentsOptIn = Effect.fn(
	'account-experiments-data.readExperimentsOptIn',
)(function* (
	db: D1Database,
	userId: number,
): Effect.fn.Return<boolean, unknown> {
	const row = yield* d1('account-experiments-data.first', () =>
		db
			.prepare(
				`SELECT experiments_opt_in FROM users WHERE id = ?${andLiveDeletedAtSql()}`,
			)
			.bind(userId)
			.first<{ experiments_opt_in: number }>(),
	).pipe(Effect.mapError(outboundCause))
	return row?.experiments_opt_in === 1
})

export const setExperimentsOptIn = Effect.fn(
	'account-experiments-data.setExperimentsOptIn',
)(function* (
	db: D1Database,
	input: { userId: number; enabled: boolean },
): Effect.fn.Return<void, unknown> {
	yield* d1('account-experiments-data.run', () =>
		db
			.prepare(
				`UPDATE users
			 SET experiments_opt_in = ?, updated_at = CURRENT_TIMESTAMP
			 WHERE id = ?${andLiveDeletedAtSql()}`,
			)
			.bind(input.enabled ? 1 : 0, input.userId)
			.run(),
	).pipe(Effect.mapError(outboundCause))
})

export const loadAccountExperimentsData = Effect.fn(
	'account-experiments-data.loadAccountExperimentsData',
)(function* (input: {
	db: D1Database
	userId: number
}): Effect.fn.Return<AccountExperimentsLoaderData, unknown> {
	const [experimentsOptIn, experiments] = yield* Effect.all(
		[
			readExperimentsOptIn(input.db, input.userId),
			legacy('account-experiments-data.listSelfServeExperimentsForUser', () =>
				listSelfServeExperimentsForUser(input.db, input.userId),
			),
		],
		{ concurrency: 'unbounded' },
	)
	return { ok: true, experimentsOptIn, experiments }
})
