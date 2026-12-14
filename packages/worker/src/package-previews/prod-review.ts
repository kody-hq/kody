import { isOwnerRole } from '#worker/orgs/admin-role-rules.ts'
import { z } from 'zod'
import {
	isOrgPermission,
	type OrgPermission,
} from '@kody-internal/shared/org-permissions.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	AuthorizationError,
	authorizePackageWrite,
	computeEffectivePermissions,
} from '#worker/authorization/authorize.ts'
import { getActiveStableUserRolesAndPermissions } from '#worker/identity/permissions-db.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import { ApiError, notFound } from '#worker/open-api/errors.ts'
import { getLiveOrgMembership } from '#worker/orgs/org-members-list.ts'
import {
	holdsSiteRoleLive,
	loadPackageAppProfileSiteRole,
	loadPublisherRequest,
	packageAppProfileGrantsMissing,
	resolvePackageAppProfileNeeds,
} from '#worker/package-runtime/package-app-profile.ts'
import { profileGrantResourceTypes } from '#worker/profiles/rules.ts'
import {
	insertProfile,
	loadProfileChain,
	loadProfileGrants,
	revokeProfileRow,
} from '#worker/profiles/store.ts'
import {
	decidePackagePreviewGrantReview,
	getActivePackagePreview,
	type PackagePreviewRow,
} from './repo.ts'

export const prodPreviewReviewDecisionSchema = z
	.object({
		target: z.literal('prod'),
		sourceCommit: z.string().regex(/^[a-f0-9]{40}$/),
		artifactDigest: z.string().regex(/^[a-f0-9]{64}$/),
		decision: z.enum(['approve', 'reject']),
	})
	.strict()

const permission = z.custom<OrgPermission>(isOrgPermission)
const grantReviewSchema = z.object({
	publisherId: z.string().min(1),
	scan: z.discriminatedUnion('status', [
		z.object({ status: z.literal('clean'), capabilities: z.array(z.string()) }),
		z.object({ status: z.literal('uncertain'), reasons: z.array(z.string()) }),
	]),
	needs: z.array(
		z.object({
			orgId: z.string(),
			resourceType: z.enum(profileGrantResourceTypes),
			resourceId: z.string().min(1),
			label: z.string(),
			permissions: z.array(permission).min(1),
			alternatives: z.array(permission).optional(),
		}),
	),
	siteRole: z.literal('admin').nullable(),
})

export function readProdPreviewGrantReview(json: string | null | undefined) {
	if (!json) return null
	try {
		const result = grantReviewSchema.safeParse(JSON.parse(json))
		return result.success ? result.data : null
	} catch {
		return null
	}
}

function previewProfileAppId(
	id: string,
	artifactDigest: string,
	profileId: string,
) {
	return `preview:${id}:${artifactDigest}:${profileId}`
}

function staleReview() {
	return new ApiError({
		status: 409,
		code: 'conflict',
		message: 'This prod preview revision is no longer pending approval.',
	})
}

export type PreviewReviewEnv = Pick<Env, 'APP_DB'> &
	Partial<Pick<Env, 'BUNDLE_ARTIFACTS_KV'>>

export function loadApprovedPreviewProfile(
	env: PreviewReviewEnv,
	row: PackagePreviewRow,
) {
	return runOnD1Primary(() => readApprovedPreviewProfile(env, row))
}

async function readApprovedPreviewProfile(
	env: PreviewReviewEnv,
	row: PackagePreviewRow,
) {
	const db = env.APP_DB
	const profileId = row.preview_profile_id
	const reviewerId = row.grant_reviewed_by
	if (
		row.target !== 'prod' ||
		row.grant_review_status !== 'approved' ||
		!profileId ||
		!reviewerId ||
		!row.grant_reviewed_at ||
		!row.artifact_digest ||
		row.revoked_at ||
		row.expires_at <= new Date().toISOString()
	)
		return null
	const review = readProdPreviewGrantReview(row.grant_review_json)
	if (!review || review.needs.some((need) => need.orgId !== row.org_id))
		return null
	const [
		chain,
		reviewer,
		publisher,
		reviewerIdentity,
		publisherIdentity,
		siteRole,
	] = await Promise.all([
		loadProfileChain(db, { orgId: row.org_id, profileId }),
		loadPublisherRequest({
			db,
			orgId: row.org_id,
			publisherId: reviewerId,
			live: true,
		}),
		loadPublisherRequest({
			db,
			orgId: row.org_id,
			publisherId: review.publisherId,
			live: true,
		}),
		getActiveStableUserRolesAndPermissions(db, reviewerId),
		getActiveStableUserRolesAndPermissions(db, review.publisherId),
		loadPackageAppProfileSiteRole({ db, orgId: row.org_id, profileId }),
	])
	const profile = chain[0]
	if (
		chain.length !== 1 ||
		!profile ||
		profile.parent_profile_id ||
		profile.depth !== 1 ||
		profile.assigned_team_id ||
		profile.created_by_profile_id ||
		profile.owner_kind !== 'person' ||
		profile.acting_user_id !== review.publisherId ||
		profile.created_by_user_id !== reviewerId ||
		profile.package_app_id !==
			previewProfileAppId(row.id, row.artifact_digest, profileId) ||
		profile.revoked_at ||
		!profile.expires_at ||
		profile.expires_at <= new Date().toISOString() ||
		profile.expires_at > row.expires_at ||
		!isOwnerRole(reviewer?.membership?.role) ||
		!publisher?.membership ||
		!reviewerIdentity ||
		!publisherIdentity ||
		siteRole !== review.siteRole ||
		// raw-role-comparison: opt-out (site role, not an org role)
		(siteRole === 'admin' &&
			(!reviewerIdentity.roles.includes(siteRole) ||
				!publisherIdentity.roles.includes(siteRole)))
	)
		return null
	const [publisherAccess, reviewerAccess, liveGrants] = await Promise.all([
		computeEffectivePermissions({ env: env as Env, request: publisher }),
		computeEffectivePermissions({ env: env as Env, request: reviewer }),
		loadProfileGrants(db, { orgId: null, profileIds: [profileId] }),
	])
	const { grants, missing, ungranted } = resolvePackageAppProfileNeeds({
		needs: review.needs,
		publisherAccess,
	})
	const actual = liveGrants.get(profileId) ?? []
	const keys = (
		values: ReadonlyArray<{
			resourceType: string
			resourceId: string
			permissions: ReadonlyArray<string>
		}>,
	) =>
		values
			.flatMap(({ resourceType, resourceId, permissions }) =>
				permissions.map((permission) =>
					JSON.stringify([resourceType, resourceId, permission]),
				),
			)
			.sort()
	if (
		missing.length ||
		ungranted.length ||
		actual.some((grant) => grant.orgId !== row.org_id) ||
		JSON.stringify(keys(grants)) !== JSON.stringify(keys(actual)) ||
		packageAppProfileGrantsMissing({
			orgId: row.org_id,
			grants,
			access: reviewerAccess,
		}).length
	)
		return null
	try {
		await authorizePackageWrite(
			{ env: env as Env, request: publisher },
			{ id: row.source_package_id, userId: row.org_id },
		)
	} catch (error) {
		if (error instanceof AuthorizationError) return null
		throw error
	}
	return { profileId, publisher }
}

export async function isPackagePreviewRunnable(
	env: PreviewReviewEnv,
	row: PackagePreviewRow,
) {
	return (
		row.target === 'mock' || Boolean(await loadApprovedPreviewProfile(env, row))
	)
}

export async function decideProdPreviewReview(input: {
	env: Env
	caller: RequestContext
	id: string
	decision: z.infer<typeof prodPreviewReviewDecisionSchema>
}) {
	const { env, caller, id, decision } = input
	const db = env.APP_DB
	const orgId = caller.org.id
	const ownerId = caller.actor?.userId
	const row = await getActivePackagePreview({ db, id })
	if (!row || row.org_id !== orgId) throw notFound('Preview not found.')
	if (
		!ownerId ||
		caller.credential.profileId ||
		caller.credential.kind !== 'api-token' ||
		!(await computeEffectivePermissions({ env, request: caller })).isOwner ||
		!isOwnerRole((await getLiveOrgMembership(db, orgId, ownerId))?.role)
	) {
		throw new ApiError({
			status: 403,
			code: 'insufficient_scope',
			message: 'Only an organization owner can review prod preview grants.',
		})
	}
	await authorizePackageWrite(
		{ env, request: caller },
		{ id: row.source_package_id, userId: orgId },
		'package:publish',
	)
	if (
		row.target !== decision.target ||
		row.source_commit !== decision.sourceCommit ||
		row.artifact_digest !== decision.artifactDigest ||
		row.grant_review_status !== 'pending'
	)
		throw staleReview()
	const review = readProdPreviewGrantReview(row.grant_review_json)
	if (!review || review.needs.some((need) => need.orgId !== orgId))
		throw staleReview()
	const mutation = {
		db,
		id,
		orgId,
		ownerId,
		sourceCommit: decision.sourceCommit,
		artifactDigest: decision.artifactDigest,
	}
	if (decision.decision === 'reject') {
		const rejected = await decidePackagePreviewGrantReview({
			...mutation,
			profileId: null,
		})
		if (!rejected) throw staleReview()
		return rejected
	}
	const [publisher, publisherIdentity] = await Promise.all([
		loadPublisherRequest({
			db,
			orgId,
			publisherId: review.publisherId,
			live: true,
		}),
		getActiveStableUserRolesAndPermissions(db, review.publisherId),
	])
	if (!publisher?.actor || !publisherIdentity) throw staleReview()
	await authorizePackageWrite(
		{ env, request: publisher },
		{ id: row.source_package_id, userId: orgId },
		'package:write',
	)
	const [publisherAccess, ownerAccess] = await Promise.all([
		computeEffectivePermissions({ env, request: publisher }),
		computeEffectivePermissions({ env, request: caller }),
	])
	const { grants, missing, ungranted } = resolvePackageAppProfileNeeds({
		needs: review.needs,
		publisherAccess,
	})
	missing.push(
		...packageAppProfileGrantsMissing({
			orgId,
			grants,
			access: ownerAccess,
			labelPrefix: 'approver: ',
		}),
	)
	if (review.siteRole) {
		const role = review.siteRole
		const [publisherHasRole, ownerHasRole] = await Promise.all([
			holdsSiteRoleLive(db, review.publisherId, role),
			holdsSiteRoleLive(db, ownerId, role),
		])
		if (!publisherHasRole)
			missing.push({ label: 'publisher', permission: `${role} site role` })
		if (!ownerHasRole)
			missing.push({ label: 'approver', permission: `${role} site role` })
	}
	if (missing.length || ungranted.length)
		throw new ApiError({
			status: 403,
			code: 'insufficient_scope',
			message:
				'The publisher or approver cannot grant this preview the requested access.',
			details: { missing, ungranted },
		})
	const profileId = `prf_${crypto.randomUUID().replaceAll('-', '')}`
	const now = new Date().toISOString()
	await insertProfile(db, {
		grants,
		siteRole: review.siteRole,
		row: {
			id: profileId,
			org_id: orgId,
			owner_kind: 'person',
			acting_user_id: review.publisherId,
			parent_profile_id: null,
			name: profileId,
			depth: 1,
			expires_at: row.expires_at,
			revoked_at: null,
			revoked_by_user_id: null,
			created_by_user_id: ownerId,
			created_by_profile_id: null,
			created_at: now,
			updated_at: now,
			package_app_id: previewProfileAppId(
				id,
				decision.artifactDigest,
				profileId,
			),
		},
	})
	const approved = await decidePackagePreviewGrantReview({
		...mutation,
		profileId,
	})
	if (!approved) {
		await revokeProfileRow(db, {
			orgId,
			profileId,
			revokedByUserId: ownerId,
			now,
		})
		throw staleReview()
	}
	return approved
}
