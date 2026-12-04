import { deferWork } from '#worker/deferred-work.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

/** Most opened apps one viewer can have ranked on the Overview Apps rail. */
const lastOpenedReadLimit = 200

/**
 * A signed-in person opened a page of an app they may run. Upserts their
 * last-opened time for the Overview Apps rail after the response; a failed
 * write is logged and never fails the page.
 */
export function recordPackageAppLastOpened(
	db: D1Database,
	open: { packageId: string; orgId: string; personId: string },
) {
	void deferWork('package-app-last-opened-write-failed', () =>
		db
			.prepare(
				`INSERT INTO package_app_last_opened (package_id, org_id, person_id, opened_at)
			 VALUES (?, ?, ?, ?)
			 ON CONFLICT (package_id, org_id, person_id)
			 DO UPDATE SET opened_at = excluded.opened_at`,
			)
			.bind(open.packageId, open.orgId, open.personId, new Date().toISOString())
			.run(),
	)
}

/**
 * When the viewer last opened each app in the org, keyed by `kody_id`. Only
 * packages the org still owns match; callers keep their own access filter.
 */
export async function loadPackageAppLastOpened(
	db: D1Database,
	input: { orgId: string; personId: string },
) {
	const { results } = await db
		.prepare(
			`SELECT p.kody_id AS kodyId, l.opened_at AS openedAt
			 FROM package_app_last_opened l
			 JOIN saved_packages p ON p.id = l.package_id AND p.user_id = l.org_id${andLiveDeletedAtSql('p')}
			 WHERE l.org_id = ? AND l.person_id = ?
			 ORDER BY l.opened_at DESC
			 LIMIT ?`,
		)
		.bind(input.orgId, input.personId, lastOpenedReadLimit)
		.all<{ kodyId: string; openedAt: string }>()
	return new Map(results.map((row) => [row.kodyId, row.openedAt]))
}
