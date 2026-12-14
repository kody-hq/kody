import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import { loadServingPackageManifestBySourceId } from '#worker/package-registry/source.ts'
import { listPackageSubscriptions } from '#worker/package-registry/manifest.ts'
import {
	andActiveOrgSql,
	andLiveDeletedAtSql,
} from '#worker/soft-delete/live-sql.ts'
import { mapSettledInChunks } from './saved-package-manifest-discovery.ts'
import type { LoadedPackageSubscription } from './admin-package-subscriptions.ts'

export type PackageEventSourceOrg = { id: string; slug: string }

export type CrossOrgPackageSubscription = LoadedPackageSubscription & {
	enablerIds: Array<string>
	commit: string
}

const liveEventMemberSql = `
	FROM org_memberships m
	JOIN orgs o ON o.id = m.org_id${andActiveOrgSql('o')} AND o.deleting_at IS NULL
	JOIN users u ON u.stable_user_id = m.user_id${andLiveDeletedAtSql('u')}
		AND u.suspended_at IS NULL AND u.deleting_at IS NULL
	WHERE m.org_id = ? AND o.slug = ?${andLiveDeletedAtSql('m')}`

export async function hasLivePackageEventSourceAccess(input: {
	db: D1Database
	sourceOrg: PackageEventSourceOrg
	personId: string
}) {
	const db = input.db.withSession?.('first-primary') ?? input.db
	const row = await db
		.prepare(`SELECT 1 AS ok ${liveEventMemberSql} AND m.user_id = ?`)
		.bind(input.sourceOrg.id, input.sourceOrg.slug, input.personId)
		.first<{ ok: number }>()
	return row !== null
}

export async function loadCrossOrgPackageSubscriptions(input: {
	env: Env
	baseUrl: string
	sourceOrg: PackageEventSourceOrg
	topic: string
}) {
	const db = input.env.APP_DB.withSession?.('first-primary') ?? input.env.APP_DB
	const result = await db
		.prepare(
			`SELECT DISTINCT e.org_id, e.package_id, e.enabler_user_id
		 FROM enablements e
		 WHERE e.trigger_kind = 'subscription' AND e.state <> 'off'
		   AND e.trigger_name = ? AND e.org_id <> ?
		   AND e.instance_id = e.package_id
		   AND EXISTS (SELECT 1 ${liveEventMemberSql} AND m.user_id = e.enabler_user_id)
		 ORDER BY e.org_id, e.package_id, e.enabler_user_id`,
		)
		.bind(
			input.topic,
			input.sourceOrg.id,
			input.sourceOrg.id,
			input.sourceOrg.slug,
		)
		.all<{ org_id: string; package_id: string; enabler_user_id: string }>()

	const targets = new Map<
		string,
		{
			orgId: string
			packageId: string
			enablerIds: Array<string>
		}
	>()
	for (const row of result.results ?? []) {
		const key = `${row.org_id}\u0000${row.package_id}`
		const target = targets.get(key) ?? {
			orgId: row.org_id,
			packageId: row.package_id,
			enablerIds: [],
		}
		target.enablerIds.push(row.enabler_user_id)
		targets.set(key, target)
	}
	return await mapSettledInChunks([...targets.values()], async (target) => {
		const savedPackage = await getSavedPackageById(input.env.APP_DB, {
			userId: target.orgId,
			packageId: target.packageId,
		})
		if (!savedPackage) return null
		const { manifest, source } = await loadServingPackageManifestBySourceId({
			env: input.env,
			baseUrl: input.baseUrl,
			userId: target.orgId,
			sourceId: savedPackage.sourceId,
		})
		const subscription = listPackageSubscriptions(manifest).find(
			(entry) =>
				entry.topic === input.topic && entry.sourceOrg === input.sourceOrg.slug,
		)
		if (!subscription || !source.published_commit) return null
		return {
			savedPackage,
			subscription,
			enablerIds: target.enablerIds,
			commit: source.published_commit,
		} satisfies CrossOrgPackageSubscription
	})
}
