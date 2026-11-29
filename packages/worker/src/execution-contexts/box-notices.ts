import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Cause from 'effect/Cause'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'

import {
	boxExcess,
	boxPrincipal,
	compileFor,
	loadBoxAccess,
	type BoxAccess,
	type BoxAccessEntry,
} from './box-access.ts'
import {
	pruneElevations,
	recordElevation,
	recordMisconfigurations,
	recordOpenShell,
} from './notices.ts'
import { parseGrant, type ExecutionContextRow } from './store.ts'

/** Grantees whose excess Kody tracks; larger orgs are computed on read. */
export const maxTrackedGrantees = 200

/** Every person who can run on the context in `orgId` (user, team, all members). */
export const contextGranteeIds = Effect.fn('box-notices.contextGranteeIds')(
	function* (
		db: D1Database,
		row: ExecutionContextRow,
		orgId: string,
	): Effect.fn.Return<Array<string>, unknown> {
		const now = new Date(yield* Clock.currentTimeMillis).toISOString()
		const result = yield* d1('box-notices.contextGranteeIds.all', () =>
			db
				.prepare(
					`SELECT g.subject_id AS user_id FROM grants g
			 WHERE g.resource_type = 'execution_context' AND g.resource_id = ? AND g.org_id = ?
			   AND g.deleted_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > ?)
			   AND g.subject_type = 'user'
			 UNION
			 SELECT tm.user_id FROM grants g
			 JOIN teams t ON t.id = g.subject_id AND t.org_id = g.org_id AND t.deleted_at IS NULL
			 JOIN team_members tm ON tm.team_id = t.id AND tm.deleted_at IS NULL
			 WHERE g.resource_type = 'execution_context' AND g.resource_id = ? AND g.org_id = ?
			   AND g.deleted_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > ?)
			   AND g.subject_type = 'team'
			 UNION
			 SELECT m.user_id FROM org_memberships m
			 WHERE m.org_id = ? AND m.deleted_at IS NULL
			   AND EXISTS (
			     SELECT 1 FROM execution_contexts c WHERE c.id = ? AND c.org_id = ? AND c.all_members = 1
			     UNION SELECT 1 FROM execution_context_org_attachments a
			     WHERE a.context_id = ? AND a.org_id = ? AND a.all_members = 1)
			 LIMIT ${maxTrackedGrantees + 1}`,
				)
				.bind(
					row.id,
					orgId,
					now,
					row.id,
					orgId,
					now,
					orgId,
					row.id,
					orgId,
					row.id,
					orgId,
				)
				.all<{ user_id: string }>(),
		).pipe(Effect.mapError(outboundCause))
		return result.results
			.map((entry) => entry.user_id)
			.filter((id) => id !== row.operator_user_id)
	},
)

/** What the box can do that `userId` cannot do personally in `orgId`. */
export const excessForUser = Effect.fn('box-notices.excessForUser')(function* (
	db: D1Database,
	box: BoxAccess,
	orgId: string,
	userId: string,
): Effect.fn.Return<Array<BoxAccessEntry>, unknown> {
	if (box.principal.userId === userId && !box.principal.profileId) return []
	return boxExcess(box.entries, yield* compileFor(db, orgId, userId))
})

/** Misconfiguration codes for the box login and the team it is for. */
export const contextMisconfigurations = Effect.fn(
	'box-notices.contextMisconfigurations',
)(function* (
	db: D1Database,
	row: ExecutionContextRow,
	box: BoxAccess | null,
): Effect.fn.Return<Array<string>, unknown> {
	const codes: Array<string> = []
	const principal = boxPrincipal(row)
	const [operator, token, team, profile] = yield* Effect.all(
		[
			d1('box-notices.contextMisconfigurations.first', () =>
				db
					.prepare(
						`SELECT 1 AS ok FROM org_memberships WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL`,
					)
					.bind(row.org_id, row.operator_user_id)
					.first(),
			).pipe(Effect.mapError(outboundCause)),
			row.login_token_id
				? d1('box-notices.contextMisconfigurations.first', () =>
						db
							.prepare(
								`SELECT revoked_at, expires_at FROM api_tokens WHERE id = ? AND deleted_at IS NULL`,
							)
							.bind(row.login_token_id)
							.first<{
								revoked_at: string | null
								expires_at: string | null
							}>(),
					).pipe(Effect.mapError(outboundCause))
				: Effect.succeed(null),
			row.team_id
				? d1('box-notices.contextMisconfigurations.first', () =>
						db
							.prepare(
								`SELECT 1 AS ok FROM teams WHERE id = ? AND deleted_at IS NULL`,
							)
							.bind(row.team_id)
							.first<{ ok: number }>(),
					).pipe(Effect.mapError(outboundCause))
				: Effect.succeed(null),
			principal.profileId
				? d1('box-notices.contextMisconfigurations.first', () =>
						db
							.prepare(`SELECT assigned_team_id FROM profiles WHERE id = ?`)
							.bind(principal.profileId)
							.first<{ assigned_team_id: string | null }>(),
					).pipe(Effect.mapError(outboundCause))
				: Effect.succeed(null),
		],
		{ concurrency: 'unbounded' },
	)
	if (!operator) codes.push('operator_left')
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	if (
		row.login_token_id &&
		(!token ||
			token.revoked_at ||
			(token.expires_at && token.expires_at <= now))
	) {
		codes.push('login_stale')
	}
	if (box?.profileInactive) codes.push('profile_inactive')
	if (row.team_id) {
		if (!team) codes.push('team_deleted')
		else if (!principal.profileId) codes.push('personal_login_on_team_context')
		else if (profile?.assigned_team_id !== row.team_id) {
			codes.push('profile_not_assigned_to_team')
		}
	}
	return codes
})

/**
 * Raises the operator's open shell notice while host commands are on and the
 * shell has no package list, and clears it otherwise. Never throws.
 */
export const refreshOpenShellNotice = Effect.fn(
	'box-notices.refreshOpenShellNotice',
)(function* (
	db: D1Database,
	row: Pick<
		ExecutionContextRow,
		'id' | 'org_id' | 'operator_user_id' | 'grant_json' | 'revoked_at'
	>,
) {
	{
		const attempt1 = yield* Effect.exit(
			Effect.gen(function* () {
				const on = !row.revoked_at && parseGrant(row).commands?.enabled
				const limited = on
					? yield* d1('box-notices.refreshOpenShellNotice.first', () =>
							db
								.prepare(
									`SELECT 1 AS ok FROM machine_capabilities
						 WHERE context_id = ? AND kind = 'shell' AND name = 'shell'
						   AND removed_at IS NULL AND allowed_packages_json != '[]'`,
								)
								.bind(row.id)
								.first(),
						).pipe(Effect.mapError(outboundCause))
					: null
				yield* recordOpenShell(db, {
					contextId: row.id,
					orgId: row.org_id,
					operatorId: row.operator_user_id,
					open: Boolean(on) && !limited,
				})
			}),
		)
		if (Exit.isFailure(attempt1)) {
			const error = Cause.squash(attempt1.cause)

			console.error('execution-context-open-shell-notice-failed', error)
		}
	}
})

/**
 * Recomputes every tracked grantee's excess and the context's
 * misconfigurations in `orgId`. Never throws: notices must not break the
 * share, opt-in, or update that triggered them.
 */
export const refreshContextNotices = Effect.fn(
	'box-notices.refreshContextNotices',
)(function* (
	db: D1Database,
	row: ExecutionContextRow,
	orgId: string,
	options: { userIds?: ReadonlyArray<string> } = {},
) {
	{
		const attempt2 = yield* Effect.exit(
			Effect.gen(function* () {
				const box = yield* loadBoxAccess(db, row, orgId)
				const userIds =
					options.userIds ?? (yield* contextGranteeIds(db, row, orgId))
				for (const userId of userIds.slice(0, maxTrackedGrantees)) {
					if (userId === row.operator_user_id) continue
					yield* Effect.gen(function* () {
						const argument3 = {
							contextId: row.id,
							orgId,
							userId,
							principal: box.principal,
							entries: yield* excessForUser(db, box, orgId, userId),
						}
						return yield* recordElevation(db, argument3)
					})
				}
				if (!options.userIds && userIds.length < maxTrackedGrantees) {
					yield* pruneElevations(db, {
						contextId: row.id,
						orgId,
						keep: userIds,
					})
				}
				const owning =
					orgId === row.org_id ? box : yield* loadBoxAccess(db, row, row.org_id)
				yield* Effect.gen(function* () {
					const argument4 = {
						contextId: row.id,
						orgId: row.org_id,
						codes: yield* contextMisconfigurations(db, row, owning),
					}
					return yield* recordMisconfigurations(db, argument4)
				})
				yield* refreshOpenShellNotice(db, row)
				return box
			}),
		)
		if (Exit.isFailure(attempt2)) {
			const error = Cause.squash(attempt2.cause)

			console.error('execution-context-notices-refresh-failed', error)
			return null
		}
		return attempt2.value
	}
})
