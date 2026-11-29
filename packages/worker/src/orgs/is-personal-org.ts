import * as Effect from 'effect/Effect'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import { memoizeOrgRequest } from './request-memo.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

/**
 * A personal (signup) organization is the org recorded on a live person's
 * `users.personal_org_id` (fallback: `stable_user_id` when the column is blank).
 *
 * Do not use founding membership (`org_id = user_id`) alone. Migration 0099
 * soft-deletes that row for former platform orgs (for example `@kody`) and
 * deletes the platform `users` row, but leaves the soft-deleted membership.
 * Counting that membership would hide team identity editing on ordinary orgs
 * that used to be platform accounts.
 */
export const isPersonalOrg = Effect.fn('orgs/is-personal-org.isPersonalOrg')(
	function* (db: D1Database, orgId: string) {
		return yield* memoizeOrgRequest({
			readOnly: true,
			key: `org:personal:${orgId}`,
			load: () => readIsPersonalOrg(db, orgId),
		})
	},
)

const readIsPersonalOrg = Effect.fn('orgs/is-personal-org.readIsPersonalOrg')(
	function* (db: D1Database, orgId: string) {
		const row = yield* d1('orgs/is-personal-org.readIsPersonalOrg.first', () =>
			db
				.prepare(
					`SELECT 1 AS ok
			 FROM users
			 WHERE (
			 	(personal_org_id IS NOT NULL AND TRIM(personal_org_id) != '' AND personal_org_id = ?)
			 	OR ((personal_org_id IS NULL OR TRIM(personal_org_id) = '') AND stable_user_id = ?)
			 )${andLiveDeletedAtSql()}`,
				)
				.bind(orgId, orgId)
				.first<{ ok: number }>(),
		).pipe(Effect.mapError(outboundCause))
		return Boolean(row)
	},
)
