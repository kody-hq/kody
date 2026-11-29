/**
 * Workers-unit D1 does not apply migrations. Ensure the internet-visible
 * column exists on hand-rolled saved_packages schemas.
 */
import * as Effect from 'effect/Effect'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
export const ensureSavedPackageInternetVisibleColumn = Effect.fn(
	'internet-visible-column-test-schema.ensureSavedPackageInternetVisibleColumn',
)(function* (db: D1Database) {
	yield* Effect.gen(function* () {
		yield* d1(
			'internet-visible-column-test-schema.ensureSavedPackageInternetVisibleColumn.run',
			() =>
				db
					.prepare(
						`ALTER TABLE saved_packages ADD COLUMN is_internet_visible INTEGER NOT NULL DEFAULT 0`,
					)
					.run(),
		).pipe(Effect.mapError(outboundCause))
	}).pipe(
		Effect.catchCause(() =>
			Effect.sync(() => {
				// Column already present on CREATE TABLE or a prior ensure call.
			}),
		),
	)
})
