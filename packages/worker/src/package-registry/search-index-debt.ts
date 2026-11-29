// effect-edge: Cloudflare waitUntil
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import * as Sentry from '@sentry/cloudflare'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { upsertSavedPackageVector } from './vectorize.ts'
import { PromiseLruCache } from './published-package-cache.ts'

/**
 * Deferred saved-package vector upserts must not fail silently. Before
 * scheduling work on `waitUntil`, mark debt; clear it on success; keep it
 * (with the error) on failure and report to Sentry. Capability reindex also
 * clears debt after a successful upsert so search converges even if the
 * original waitUntil never ran. A full capability reindex that includes the
 * packages phase also clears matching debt after a successful upsert.
 *
 * Each schedule bumps a per-package `generation` and stores the latest
 * `embed_text`. An in-flight reconcile (coalesced per isolate) re-reads the
 * debt row after every upsert so a newer publish wins; stale completions
 * cannot clear newer debt.
 */

type SearchIndexDebtRow = {
	packageId: string
	userId: OwnerId
	generation: number
	embedText: string
}

/**
 * Coalesce concurrent schedules for the same package in one isolate. A slow
 * reconcile is never raced: a second one could clear newer debt and then be
 * overwritten by the slow one's older vector. The owner loops to the newest
 * generation, and a rejected (ended) owner is still taken over.
 */
const inFlightReconciles = new PromiseLruCache<void>({
	retainSettled: false,
	inFlightWaitMs: Number.POSITIVE_INFINITY,
})

export const markSavedPackageSearchIndexDebt = Effect.fn(
	'search-index-debt.markSavedPackageSearchIndexDebt',
)(function* (input: {
	db: D1Database
	packageId: string
	userId: OwnerId
	embedText: string
	lastError?: string | null
}): Effect.fn.Return<number, unknown> {
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	yield* d1('search-index-debt.markSavedPackageSearchIndexDebt.run', () =>
		input.db
			.prepare(
				`INSERT INTO saved_package_search_index_debt (
				package_id, user_id, generation, embed_text, last_error, created_at, updated_at
			) VALUES (?, ?, 1, ?, ?, ?, ?)
			ON CONFLICT(package_id) DO UPDATE SET
				user_id = excluded.user_id,
				generation = saved_package_search_index_debt.generation + 1,
				embed_text = excluded.embed_text,
				last_error = excluded.last_error,
				updated_at = excluded.updated_at`,
			)
			.bind(
				input.packageId,
				input.userId,
				input.embedText,
				input.lastError ?? null,
				now,
				now,
			)
			.run(),
	).pipe(Effect.mapError(outboundCause))
	const row = yield* d1(
		'search-index-debt.markSavedPackageSearchIndexDebt.first',
		() =>
			input.db
				.prepare(
					`SELECT generation FROM saved_package_search_index_debt WHERE package_id = ?`,
				)
				.bind(input.packageId)
				.first<{ generation: number }>(),
	).pipe(Effect.mapError(outboundCause))
	return row?.generation ?? 1
})

export const clearSavedPackageSearchIndexDebt = Effect.fn(
	'search-index-debt.clearSavedPackageSearchIndexDebt',
)(function* (input: { db: D1Database; packageId: string; generation: number }) {
	yield* d1('search-index-debt.clearSavedPackageSearchIndexDebt.run', () =>
		input.db
			.prepare(
				`DELETE FROM saved_package_search_index_debt
			WHERE package_id = ? AND generation = ?`,
			)
			.bind(input.packageId, input.generation)
			.run(),
	).pipe(Effect.mapError(outboundCause))
})

/** Read current debt generation, or null when no debt row exists. */
export const getSavedPackageSearchIndexDebtGeneration = Effect.fn(
	'search-index-debt.getSavedPackageSearchIndexDebtGeneration',
)(function* (input: {
	db: D1Database
	packageId: string
}): Effect.fn.Return<number | null, unknown> {
	const row = yield* d1(
		'search-index-debt.getSavedPackageSearchIndexDebtGeneration.first',
		() =>
			input.db
				.prepare(
					`SELECT generation FROM saved_package_search_index_debt WHERE package_id = ?`,
				)
				.bind(input.packageId)
				.first<{ generation: number }>(),
	).pipe(Effect.mapError(outboundCause))
	return row?.generation ?? null
})

const readSavedPackageSearchIndexDebt = Effect.fn(
	'search-index-debt.readSavedPackageSearchIndexDebt',
)(function* (input: {
	db: D1Database
	packageId: string
}): Effect.fn.Return<SearchIndexDebtRow | null, unknown> {
	const row = yield* d1(
		'search-index-debt.readSavedPackageSearchIndexDebt.first',
		() =>
			input.db
				.prepare(
					`SELECT package_id, user_id, generation, embed_text
			FROM saved_package_search_index_debt
			WHERE package_id = ?`,
				)
				.bind(input.packageId)
				.first<{
					package_id: string
					user_id: OwnerId
					generation: number
					embed_text: string
				}>(),
	).pipe(Effect.mapError(outboundCause))
	if (!row) return null
	return {
		packageId: row.package_id,
		userId: row.user_id,
		generation: row.generation,
		embedText: row.embed_text,
	}
})

const recordSavedPackageSearchIndexDebtFailure = Effect.fn(
	'search-index-debt.recordSavedPackageSearchIndexDebtFailure',
)(function* (input: {
	db: D1Database
	packageId: string
	generation: number
	lastError: string
}) {
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	yield* d1(
		'search-index-debt.recordSavedPackageSearchIndexDebtFailure.run',
		() =>
			input.db
				.prepare(
					`UPDATE saved_package_search_index_debt
			SET last_error = ?, updated_at = ?
			WHERE package_id = ? AND generation = ?`,
				)
				.bind(input.lastError, now, input.packageId, input.generation)
				.run(),
	).pipe(Effect.mapError(outboundCause))
})

export const listSavedPackageSearchIndexDebt = Effect.fn(
	'search-index-debt.listSavedPackageSearchIndexDebt',
)(function* (input: {
	db: D1Database
	limit: number
}): Effect.fn.Return<Array<{ packageId: string; userId: OwnerId }>, unknown> {
	const rows = yield* d1(
		'search-index-debt.listSavedPackageSearchIndexDebt.all',
		() =>
			input.db
				.prepare(
					`SELECT package_id, user_id
			FROM saved_package_search_index_debt
			ORDER BY updated_at ASC
			LIMIT ?`,
				)
				.bind(input.limit)
				.all<{ package_id: string; user_id: OwnerId }>(),
	).pipe(Effect.mapError(outboundCause))
	return (rows.results ?? []).map((row) => ({
		packageId: row.package_id,
		userId: row.user_id,
	}))
})

function logSavedPackageSearchIndexError(input: {
	packageId: string
	userId: string
	error: unknown
}) {
	console.error(
		JSON.stringify({
			message: 'saved package search index upsert failed',
			packageId: input.packageId,
			userId: input.userId,
			error: getErrorMessage(input.error),
		}),
	)
	Sentry.captureException(input.error, {
		tags: {
			scope: 'saved-package-search-index',
			action: 'upsert',
		},
		extra: {
			packageId: input.packageId,
			userId: input.userId,
		},
	})
}

const reconcileSavedPackageSearchIndex = Effect.fn(
	'search-index-debt.reconcileSavedPackageSearchIndex',
)(function* (input: { env: Env; packageId: string }) {
	let failureGeneration: number | null = null
	let failureUserId: string | null = null
	return yield* Effect.gen(function* () {
		for (;;) {
			const row = yield* readSavedPackageSearchIndexDebt({
				db: input.env.APP_DB,
				packageId: input.packageId,
			})
			if (!row) return
			failureGeneration = row.generation
			failureUserId = row.userId
			// Always upsert under the debt row owner — never the scheduling
			// caller's userId — so a coalesced reconcile cannot write one
			// user's embed text into another namespace if ownership changed.
			yield* upsertSavedPackageVector(input.env, {
				packageId: input.packageId,
				userId: row.userId,
				embedText: row.embedText,
			})
			const latest = yield* readSavedPackageSearchIndexDebt({
				db: input.env.APP_DB,
				packageId: input.packageId,
			})
			if (!latest) return
			if (latest.generation !== row.generation) {
				// A newer publish queued fresher embed text; loop.
				continue
			}
			yield* clearSavedPackageSearchIndexDebt({
				db: input.env.APP_DB,
				packageId: input.packageId,
				generation: row.generation,
			})
			const remaining = yield* readSavedPackageSearchIndexDebt({
				db: input.env.APP_DB,
				packageId: input.packageId,
			})
			if (!remaining) return
		}
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				const error = Cause.squash(cause)

				yield* Effect.gen(function* () {
					if (failureGeneration !== null) {
						yield* recordSavedPackageSearchIndexDebtFailure({
							db: input.env.APP_DB,
							packageId: input.packageId,
							generation: failureGeneration,
							lastError: getErrorMessage(error),
						})
					}
				}).pipe(
					Effect.catchCause((cause) =>
						Effect.sync(() => {
							const debtError = Cause.squash(cause)

							console.error(
								JSON.stringify({
									message:
										'failed to persist search index debt after upsert failure',
									packageId: input.packageId,
									error: getErrorMessage(debtError),
								}),
							)
						}),
					),
				)
				logSavedPackageSearchIndexError({
					packageId: input.packageId,
					userId: failureUserId ?? 'unknown',
					error,
				})
			}),
		),
	)
})

/**
 * Upsert the package vector after the response when `waitUntil` is available;
 * otherwise await (same observability either way). Debt is marked before the
 * work starts so a dropped waitUntil still leaves a reconcile target.
 */
export const scheduleSavedPackageSearchIndexUpsert = Effect.fn(
	'search-index-debt.scheduleSavedPackageSearchIndexUpsert',
)(function* (input: {
	env: Env
	packageId: string
	userId: OwnerId
	embedText: string
	waitUntil?: (promise: Promise<unknown>) => void
}) {
	yield* markSavedPackageSearchIndexDebt({
		db: input.env.APP_DB,
		packageId: input.packageId,
		userId: input.userId,
		embedText: input.embedText,
	})

	const task = inFlightReconciles.getOrCreate({
		cacheKey: input.packageId,
		create: () =>
			reconcileSavedPackageSearchIndex({
				env: input.env,
				packageId: input.packageId,
			}),
	})
	if (input.waitUntil) {
		input.waitUntil(runEdge(task))
		return
	}
	yield* task
})
