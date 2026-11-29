import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
/**
 * Invite links a signed-in person opened but has not accepted or declined.
 * They wait on the person's Organizations page next to addressed invites.
 */
import { andActiveOrgSql } from '#worker/soft-delete/live-sql.ts'
import { inviteLinkCreatorStillValid } from './invite-link-redeem.ts'
import {
	linkColumns,
	rowDomainsBlocked,
	rowTarget,
	rowToStored,
	type InviteLinkRow,
	type InviteLinkTarget,
	type StoredInviteLink,
} from './invite-links.ts'

/**
 * Remember that a signed-in person opened a link so it waits on their
 * Organizations page until they accept or decline.
 */
export const recordInviteLinkPending = Effect.fn(
	'orgs/invite-link-pending.recordInviteLinkPending',
)(function* (input: { db: D1Database; linkId: string; userId: string }) {
	yield* Effect.gen(function* () {
		const outboundArg1 = yield* Clock.currentTimeMillis
		return yield* d1(
			'orgs/invite-link-pending.recordInviteLinkPending.run',
			() =>
				input.db
					.prepare(
						`INSERT OR IGNORE INTO org_invite_link_pending (link_id, user_id, created_at)
			 VALUES (?, ?, ?)`,
					)
					.bind(
						input.linkId,
						input.userId,
						new Date(outboundArg1).toISOString(),
					)
					.run(),
		).pipe(Effect.mapError(outboundCause))
	})
})

export const clearInviteLinkPending = Effect.fn(
	'orgs/invite-link-pending.clearInviteLinkPending',
)(function* (input: { db: D1Database; linkId: string; userId: string }) {
	const result = yield* d1(
		'orgs/invite-link-pending.clearInviteLinkPending.run',
		() =>
			input.db
				.prepare(
					`DELETE FROM org_invite_link_pending WHERE link_id = ? AND user_id = ?`,
				)
				.bind(input.linkId, input.userId)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	return (result.meta?.changes ?? 0) > 0
})

/** The link behind one of this person's pending rows, or null. */
export const getPendingInviteLinkForPerson = Effect.fn(
	'orgs/invite-link-pending.getPendingInviteLinkForPerson',
)(function* (input: {
	db: D1Database
	linkId: string
	userId: string
}): Effect.fn.Return<StoredInviteLink | null, unknown> {
	const row = yield* d1(
		'orgs/invite-link-pending.getPendingInviteLinkForPerson.first',
		() =>
			input.db
				.prepare(
					`SELECT ${linkColumns('l')}
			 FROM org_invite_link_pending p
			 INNER JOIN org_invite_links l ON l.id = p.link_id
			 WHERE p.link_id = ? AND p.user_id = ?`,
				)
				.bind(input.linkId, input.userId)
				.first<InviteLinkRow>(),
	).pipe(Effect.mapError(outboundCause))
	if (!row || (yield* rowDomainsBlocked(row)) || !rowTarget(row)) return null
	return yield* rowToStored(row)
})

export type PendingInviteLinkSummary = {
	linkId: string
	orgSlug: string
	orgDisplayName: string | null
	orgPersonal: boolean
	target: InviteLinkTarget
	teamName: string | null
	packageName: string | null
	packageKodyId: string | null
	expiresAt: string
}

/**
 * Links this person opened and has not accepted or declined, while the link
 * can still be used. Rows for links that stopped working are skipped.
 */
export const listPendingInviteLinksForPerson = Effect.fn(
	'orgs/invite-link-pending.listPendingInviteLinksForPerson',
)(function* (
	db: D1Database,
	input: { userId: string; now: string },
): Effect.fn.Return<Array<PendingInviteLinkSummary>, unknown> {
	const rows = yield* d1(
		'orgs/invite-link-pending.listPendingInviteLinksForPerson.all',
		() =>
			db
				.prepare(
					`SELECT l.id AS id, l.org_id AS org_id,
			        l.created_by_user_id AS created_by_user_id, l.kind AS kind, l.role AS role, l.team_id AS team_id,
			        l.resource_type AS resource_type, l.resource_id AS resource_id,
			        l.preset AS preset, l.expires_at AS expires_at,
			        o.slug AS org_slug, o.display_name AS org_display_name,
			        EXISTS (
			          SELECT 1 FROM users owner
			          WHERE COALESCE(NULLIF(TRIM(owner.personal_org_id), ''), owner.stable_user_id) = o.id
			            AND owner.deleted_at IS NULL
			        ) AS org_personal,
			        t.name AS team_name,
			        sp.name AS package_name, sp.kody_id AS package_kody_id
			 FROM org_invite_link_pending p
			 INNER JOIN org_invite_links l ON l.id = p.link_id
			 INNER JOIN orgs o ON o.id = l.org_id
			 LEFT JOIN teams t
			   ON l.kind = 'team' AND t.id = l.team_id AND t.org_id = l.org_id
			  AND t.deleted_at IS NULL
			 LEFT JOIN saved_packages sp
			   ON l.kind = 'resource' AND sp.id = l.resource_id
			  AND sp.user_id = l.org_id AND sp.deleted_at IS NULL
			 WHERE p.user_id = ?
			   AND l.status = 'active'
			   AND l.expires_at > ?
			   AND (l.max_uses IS NULL OR l.use_count < l.max_uses)${andActiveOrgSql('o')}
			 ORDER BY p.created_at DESC`,
				)
				.bind(input.userId, input.now)
				.all<
					Pick<
						InviteLinkRow,
						| 'id'
						| 'org_id'
						| 'created_by_user_id'
						| 'kind'
						| 'role'
						| 'team_id'
						| 'resource_type'
						| 'resource_id'
						| 'preset'
						| 'expires_at'
					> & {
						org_slug: string
						org_display_name: string | null
						org_personal: number | null
						team_name: string | null
						package_name: string | null
						package_kody_id: string | null
					}
				>(),
	).pipe(Effect.mapError(outboundCause))
	const listed = yield* Effect.forEach(
		rows.results ?? [],
		Effect.fnUntraced(function* (row) {
			const target = rowTarget(row)
			if (!target) return null
			if (target.kind === 'team' && !row.team_name) return null
			if (target.kind === 'resource' && !row.package_name) return null
			const creatorValid = yield* inviteLinkCreatorStillValid(db, {
				orgId: row.org_id,
				createdByUserId: row.created_by_user_id,
				target,
			})
			return creatorValid ? { row, target } : null
		}),
		{ concurrency: 'unbounded' },
	)
	return listed.flatMap((entry) => {
		if (!entry) return []
		const { row, target } = entry
		return [
			{
				linkId: row.id,
				orgSlug: row.org_slug,
				orgDisplayName: row.org_display_name,
				orgPersonal: row.org_personal === 1,
				target,
				teamName: row.team_name,
				packageName: row.package_name,
				packageKodyId: row.package_kody_id,
				expiresAt: row.expires_at,
			},
		]
	})
})
