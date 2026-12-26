import { retryAuthorizationRead } from '#worker/authorization/d1-read-retry.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

/** Live org `access_epoch`, or null when the org is gone. */
export async function readOrgAccessEpoch(db: D1Database, orgId: string) {
	const row = await retryAuthorizationRead(() =>
		db
			.prepare(
				`SELECT access_epoch FROM orgs WHERE id = ?${andLiveDeletedAtSql()}`,
			)
			.bind(orgId)
			.first<{ access_epoch: number }>(),
	)
	return row ? Number(row.access_epoch) || 0 : null
}
