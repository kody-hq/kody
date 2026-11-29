import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import type { OrgResourceType } from '@kody-internal/shared/org-permissions.ts'
import { type GrantResourceType, upsertGrant } from './access-writes.ts'
import { grantProfileCreatorAccess } from '#worker/profiles/creator-grants.ts'
import { orgAuditWriterForPerson, type OrgAuditWriter } from './org-audit.ts'

export type CreatedResource = {
	resourceType: Exclude<GrantResourceType, 'org'>
	resourceId: string
	/** A credential's permission family (`secret` or `integration`). */
	family?: OrgResourceType
}

/** A package and its app share one id; both get a creator grant. */
export function createdPackageResources(
	packageId: string,
): Array<CreatedResource> {
	return [
		{ resourceType: 'package', resourceId: packageId },
		{ resourceType: 'app', resourceId: packageId },
	]
}

/** `revoked` means only soft-deleted grants exist for this person. */
export type UserGrantState = 'live' | 'revoked' | 'none'

/**
 * Give a non-owner member `manage` on what they just created, so a member
 * with `package:create` (or `secret:create`, `integration:create`) can keep
 * using it. Owners already hold everything. An existing grant for the creator
 * is left alone. Idempotent: the backfill reuses it.
 */
export const grantCreatorAccess = Effect.fn(
	'orgs/creator-access.grantCreatorAccess',
)(function* (input: {
	env: Pick<Env, 'APP_DB'> & Partial<Env>
	orgId: string
	creatorUserId: string | null | undefined
	resources: ReadonlyArray<CreatedResource>
	/** The create's own audit writer; defaults to one for the creator. */
	audit?: OrgAuditWriter | null
	/** Also skip a resource whose grant for the creator was revoked (backfill). */
	neverRegrant?: boolean
	/**
	 * The profile the creator acted as (ADR 0092). It gets its own `manage`
	 * grant, even under an owner, since owner status does not reach a profile.
	 */
	creatorProfileId?: string | null
}): Effect.fn.Return<{ granted: number }, unknown> {
	const creatorUserId = input.creatorUserId
	if (!creatorUserId || input.resources.length === 0) return { granted: 0 }
	const profileGranted = input.creatorProfileId
		? (yield* grantProfileCreatorAccess({
				db: input.env.APP_DB,
				orgId: input.orgId,
				profileId: input.creatorProfileId,
				createdByUserId: creatorUserId,
				resources: input.resources,
				neverRegrant: input.neverRegrant,
			})).granted
		: 0
	const person = yield* grantPersonCreatorAccess({ ...input, creatorUserId })
	return { granted: person.granted + profileGranted }
})

const grantPersonCreatorAccess = Effect.fn(
	'orgs/creator-access.grantPersonCreatorAccess',
)(function* (input: {
	env: Pick<Env, 'APP_DB'> & Partial<Env>
	orgId: string
	creatorUserId: string
	resources: ReadonlyArray<CreatedResource>
	audit?: OrgAuditWriter | null
	neverRegrant?: boolean
}): Effect.fn.Return<{ granted: number }, unknown> {
	const creatorUserId = input.creatorUserId
	const role = yield* findMemberRole(input.env.APP_DB, {
		orgId: input.orgId,
		userId: creatorUserId,
	})
	if (role == null || role === 'owner' || role === 'admin') {
		return { granted: 0 }
	}
	const audit =
		input.audit ??
		orgAuditWriterForPerson(input.env as Env, { userId: creatorUserId })
	let granted = 0
	for (const resource of input.resources) {
		const state = yield* findUserGrantState(input.env.APP_DB, {
			orgId: input.orgId,
			resource,
			userId: creatorUserId,
		})
		if (state === 'live' || (state === 'revoked' && input.neverRegrant)) {
			continue
		}
		{
			const outcome1 = yield* Effect.gen(function* () {
				yield* upsertGrant({
					db: input.env.APP_DB,
					orgId: input.orgId,
					resourceType: resource.resourceType,
					resourceId: resource.resourceId,
					...(resource.family ? { family: resource.family } : {}),
					subject: { type: 'user', id: creatorUserId },
					preset: 'manage',
					permissions: null,
					createdByUserId: creatorUserId,
					origin: 'created',
					audit,
				})
				granted += 1
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.gen(function* () {
						const error = Cause.squash(cause)

						// A concurrent write claimed the live (resource, subject) slot first.
						if (String(error).includes('UNIQUE constraint failed'))
							return { kind: 'continue' as const }
						return yield* Effect.fail(error)
					}),
				),
			)
			if (outcome1?.kind === 'continue') continue
		}
	}
	return { granted }
})

export const findMemberRole = Effect.fn('orgs/creator-access.findMemberRole')(
	function* (db: D1Database, input: { orgId: string; userId: string }) {
		const row = yield* d1('orgs/creator-access.findMemberRole.first', () =>
			db
				.prepare(
					`SELECT role FROM org_memberships
			 WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL`,
				)
				.bind(input.orgId, input.userId)
				.first<{ role: string }>(),
		).pipe(Effect.mapError(outboundCause))
		return row?.role ?? null
	},
)

export const findUserGrantState = Effect.fn(
	'orgs/creator-access.findUserGrantState',
)(function* (
	db: D1Database,
	input: { orgId: string; resource: CreatedResource; userId: string },
): Effect.fn.Return<UserGrantState, unknown> {
	const row = yield* d1('orgs/creator-access.findUserGrantState.first', () =>
		db
			.prepare(
				`SELECT MAX(deleted_at IS NULL) AS live FROM grants
			 WHERE org_id = ? AND resource_type = ? AND resource_id = ?
			   AND subject_type = 'user' AND subject_id = ?`,
			)
			.bind(
				input.orgId,
				input.resource.resourceType,
				input.resource.resourceId,
				input.userId,
			)
			.first<{ live: number | null }>(),
	).pipe(Effect.mapError(outboundCause))
	if (row?.live == null) return 'none'
	return row.live === 1 ? 'live' : 'revoked'
})
