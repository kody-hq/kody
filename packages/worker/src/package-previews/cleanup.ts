import { runD1WithRetry } from '#worker/d1-retry.ts'
import { purgeExpiredPublishBuilds } from '#worker/publish-offload/store.ts'

export async function cleanupPackagePreviews(input: {
	env: Pick<Env, 'APP_DB' | 'REPO_SESSION_BLOBS'>
	now: Date
}) {
	const db = input.env.APP_DB
	const now = input.now.toISOString()
	const previews = await runD1WithRetry(() =>
		db
			.prepare(`DELETE FROM package_previews
			WHERE id IN (
				SELECT id FROM package_previews
				WHERE revoked_at IS NOT NULL OR expires_at <= ?
				ORDER BY COALESCE(revoked_at, expires_at), id LIMIT 100
			)`)
			.bind(now)
			.run(),
	)
	const builds = await purgeExpiredPublishBuilds({
		db,
		bucket: input.env.REPO_SESSION_BLOBS,
		now: input.now.getTime(),
		purpose: 'direct_assets',
		limit: 5,
	})
	return { previews: previews.meta.changes ?? 0, builds }
}
