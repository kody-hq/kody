import { deferWork } from '#worker/deferred-work.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	recordRecapEvent,
	type RecapEventEnv,
} from '#worker/usage/record-recap-event.ts'

/** Most opened apps one viewer can have ranked on the Overview Apps rail. */
const lastOpenedReadLimit = 200

/**
 * A signed-in person launched an app. Records the recap `app_open` event and,
 * when the app is known, their last-opened time for the Overview Apps rail.
 * The D1 write runs after the response and never fails the launch.
 */
export function recordPackageAppOpen(
	env: RecapEventEnv & { APP_DB: D1Database },
	open: { orgId: string; personId: string; packageId: string | null },
) {
	recordRecapEvent(env, {
		orgId: open.orgId,
		actorUserId: open.personId,
		eventType: 'app_open',
		entityId: open.packageId,
	})
	const { packageId } = open
	if (!packageId || !open.orgId || !open.personId) return
	void deferWork('package-app-last-opened-write-failed', () =>
		env.APP_DB.prepare(
			`INSERT INTO package_app_last_opened (package_id, org_id, person_id, opened_at)
			 VALUES (?, ?, ?, ?)
			 ON CONFLICT (package_id, org_id, person_id)
			 DO UPDATE SET opened_at = excluded.opened_at`,
		)
			.bind(packageId, open.orgId, open.personId, new Date().toISOString())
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
