import {
	personIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'
import { withoutAccessCacheWrites } from '#worker/authorization/access-compile.ts'
import { mapWithConcurrency } from '#worker/concurrency.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { canReadChatNotice, loadChatNoticeRoom } from './notice-audience.ts'

/** Holds belong to people. A credential expiring, a profile narrowing, opting
 * out of Chat, or losing moderator status must never lift someone's stop.
 * Only a missing account or loss of the person's room read can do that. */
export async function orphanedChatHolds(
	env: Env,
	{ orgId, roomId }: { orgId: OwnerId; roomId: string },
	batch: Array<{ id: number; person: string }>,
) {
	return runOnD1Primary(async () => {
		const db = env.APP_DB
		const room = await loadChatNoticeRoom({ db, orgId, roomId })
		if (!room) return
		const holders = [...new Set(batch.map((row) => row.person))]
		// Keep reversible account deletion distinct from a permanent purge.
		const { results } = await db
			.prepare(`SELECT o.slug, h.value AS person,
			u.stable_user_id, u.username, u.deleted_at IS NULL AS live, m.role
			FROM orgs o CROSS JOIN json_each(?) h
			LEFT JOIN users u ON u.stable_user_id=h.value
			LEFT JOIN org_memberships m ON m.user_id=u.stable_user_id AND m.org_id=o.id AND m.deleted_at IS NULL
			WHERE o.id=? AND o.deleted_at IS NULL AND o.deleting_at IS NULL AND o.suspended_at IS NULL`)
			.bind(JSON.stringify(holders), orgId)
			.all<{
				slug: string
				person: string
				stable_user_id: string | null
				username: string | null
				live: number
				role: OrgRole | null
			}>()
		const orgSlug = results[0]?.slug
		if (!orgSlug || results.length !== holders.length) return
		const lost = new Set(
			await withoutAccessCacheWrites(() =>
				mapWithConcurrency(results, 4, async (row) => {
					if (!row.live) return null
					if (!row.stable_user_id) return row.person
					const request = deriveRequestContext({
						user: {
							userId: personIdFromStored(row.stable_user_id),
							username: row.username ?? undefined,
						},
						source: { kind: 'session' },
						orgBinding: { org: { id: orgId, slug: orgSlug }, role: row.role },
					})
					return (await canReadChatNotice(env, request, room))
						? null
						: row.person
				}),
			),
		)
		const ids = batch.filter((row) => lost.has(row.person)).map((row) => row.id)
		if (!ids.length) return
		return {
			ids,
			publisher: {
				orgId,
				room: { id: roomId, orgSlug },
				userId: null,
				directUserIds: room.userIds,
				actor: {
					id: '00000000000000000000000000000000',
					source: 'system',
					kind: 'agent' as const,
					name: 'Kody Chat',
					username: '',
					profile: null,
				},
			},
		}
	})
}
