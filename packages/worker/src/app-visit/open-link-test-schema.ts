import { d1 } from '@kody-internal/shared/effect/outbound.ts'
import * as Effect from 'effect/Effect'

/** The `appOpenLink` redemption table for tests that start from an empty D1. */
export const ensureOpenLinkTestSchema = Effect.fn(
	'app-visit.open-link-test-schema.ensureOpenLinkTestSchema',
)(function* (db: D1Database) {
	yield* d1('open-link.ensure-test-schema', () =>
		db
			.prepare(
				`CREATE TABLE IF NOT EXISTS package_app_open_link_redemptions (
				jti TEXT PRIMARY KEY NOT NULL,
				expires_at TEXT NOT NULL
			)`,
			)
			.run(),
	)
})
