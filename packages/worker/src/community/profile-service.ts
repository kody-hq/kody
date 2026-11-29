import * as Effect from 'effect/Effect'
import { durableObject } from '@kody-internal/shared/effect/outbound.ts'
import {
	ownerIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { invalidateCommunityPublicCache } from '#app/data-cache.ts'
import { jobsData, jobsService } from '#worker/jobs/jobs-data.ts'
import { personalOrgIdFromUserRow } from '#worker/orgs/personal-org-id.ts'
import { loadTeamOrgProfileBySlug } from '#worker/orgs/org-public-profile.ts'
import { CommunityActionError } from './errors.ts'
import {
	countActiveListingsForOwner,
	countPublicSavedPackagesForUser,
	countWebhooksByPackageId,
	getUserSocialRowByStableId,
	getUserSocialRowByUsername,
	listCommunityActivityForActors,
	listPublicProfilePackages as listPublicProfilePackagesFromDb,
	listPublicProfileRepos as listPublicProfileReposFromDb,
	resolveCommunityDisplayName,
	updateUserProfileFields,
	type UserSocialRow,
} from './profile-repo.ts'
import type {
	CommunityProfileRecord,
	ProfileVisibility,
	PublicProfilePackage,
	PublicProfilePackageListRow,
} from './types.ts'

const maxDisplayNameLength = 50
const maxBioLength = 500

function resolveStableUserIdFromRow(row: UserSocialRow): OwnerId {
	return ownerIdFromStored(row.stable_user_id)
}

function toCommunityProfileRecord(input: {
	row: UserSocialRow
	stableUserId: string
	publicPackageCount: number
	listingCount: number
}): CommunityProfileRecord {
	return {
		userId: input.stableUserId,
		username: input.row.username,
		displayName: resolveCommunityDisplayName({
			displayName: input.row.display_name,
			username: input.row.username,
		}),
		bio: input.row.bio,
		avatarKey: input.row.avatar_key,
		visibility: input.row.profile_visibility,
		joinedAt: input.row.created_at,
		publicPackageCount: input.publicPackageCount,
		listingCount: input.listingCount,
	}
}

const loadCommunityProfileFromRow = Effect.fn(
	'community.profile-service.loadCommunityProfileFromRow',
)(function* (input: { env: Env; row: UserSocialRow; includePrivate: boolean }) {
	if (input.row.profile_visibility === 'private' && !input.includePrivate) {
		return null
	}
	const stableUserId = resolveStableUserIdFromRow(input.row)
	// Inventory is keyed by personal org id, not person id (ADR 0063 / #3053).
	const ownerOrgId = personalOrgIdFromUserRow(input.row)
	const [publicPackageCount, listingCount] = yield* Effect.all(
		[
			countPublicSavedPackagesForUser(input.env.APP_DB, ownerOrgId),
			countActiveListingsForOwner(input.env.APP_DB, ownerOrgId),
		],
		{ concurrency: 'unbounded' },
	)
	return toCommunityProfileRecord({
		row: input.row,
		stableUserId,
		publicPackageCount,
		listingCount,
	})
})

export const getCommunityProfileByUsername = Effect.fn(
	'community.profile-service.getCommunityProfileByUsername',
)(function* (input: { env: Env; username: string; includePrivate?: boolean }) {
	const row = yield* getUserSocialRowByUsername(
		input.env.APP_DB,
		input.username,
	)
	if (!row) return null
	return yield* loadCommunityProfileFromRow({
		env: input.env,
		row,
		includePrivate: input.includePrivate ?? false,
	})
})

export const getCommunityProfileByStableId = Effect.fn(
	'community.profile-service.getCommunityProfileByStableId',
)(function* (input: {
	env: Env
	stableUserId: string
	includePrivate?: boolean
}) {
	const row = yield* getUserSocialRowByStableId(
		input.env.APP_DB,
		input.stableUserId,
	)
	if (!row) return null
	return yield* loadCommunityProfileFromRow({
		env: input.env,
		row,
		includePrivate: input.includePrivate ?? false,
	})
})

export type CommunityTeamOrgProfileRecord = {
	orgId: OwnerId
	slug: string
	displayName: string
	bio: string | null
	avatarKey: string | null
	visibility: ProfileVisibility
	joinedAt: string
	publicPackageCount: number
	listingCount: number
}

/**
 * A team org's public identity at `/@slug`. Null for unknown, soft-deleted,
 * suspended, and personal orgs. Private orgs come back with `visibility:
 * 'private'` so callers decide (members still reach the org home).
 */
export const getCommunityTeamOrgProfileBySlug = Effect.fn(
	'community.profile-service.getCommunityTeamOrgProfileBySlug',
)(function* (input: { env: Env; slug: string }) {
	const org = yield* loadTeamOrgProfileBySlug(input.env.APP_DB, input.slug)
	if (!org) return null
	const base = {
		orgId: ownerIdFromStored(org.id),
		slug: org.slug,
		displayName: resolveCommunityDisplayName({
			displayName: org.display_name,
			username: org.slug,
		}),
		bio: org.bio?.trim() || null,
		avatarKey: org.avatar_key,
		visibility: org.profile_visibility,
		joinedAt: org.created_at,
	}
	if (org.profile_visibility === 'private')
		return {
			...base,
			publicPackageCount: 0,
			listingCount: 0,
		} satisfies CommunityTeamOrgProfileRecord | null
	const [publicPackageCount, listingCount] = yield* Effect.all(
		[
			countPublicSavedPackagesForUser(input.env.APP_DB, org.id),
			countActiveListingsForOwner(input.env.APP_DB, org.id),
		],
		{ concurrency: 'unbounded' },
	)
	return {
		...base,
		publicPackageCount,
		listingCount,
	} satisfies CommunityTeamOrgProfileRecord | null
})

export const updateCommunityProfile = Effect.fn(
	'community.profile-service.updateCommunityProfile',
)(function* (input: {
	env: Env
	numericUserId: number
	displayName?: string
	bio?: string
	visibility?: ProfileVisibility
}) {
	const patch: {
		displayName?: string | null
		bio?: string | null
		visibility?: ProfileVisibility
	} = {}

	if (input.displayName !== undefined) {
		const trimmed = input.displayName.trim()
		if (trimmed.length > maxDisplayNameLength) {
			return yield* Effect.fail(
				new CommunityActionError(
					`Display name must be at most ${maxDisplayNameLength} characters.`,
				),
			)
		}
		patch.displayName = trimmed.length === 0 ? null : trimmed
	}
	if (input.bio !== undefined) {
		const trimmed = input.bio.trim()
		if (trimmed.length > maxBioLength) {
			return yield* Effect.fail(
				new CommunityActionError(
					`Bio must be at most ${maxBioLength} characters.`,
				),
			)
		}
		patch.bio = trimmed.length === 0 ? null : trimmed
	}
	if (input.visibility !== undefined) {
		if (input.visibility !== 'public' && input.visibility !== 'private') {
			return yield* Effect.fail(
				new CommunityActionError('Profile visibility is invalid.'),
			)
		}
		patch.visibility = input.visibility
	}

	if (
		patch.displayName === undefined &&
		patch.bio === undefined &&
		patch.visibility === undefined
	) {
		return undefined
	}

	yield* updateUserProfileFields(input.env.APP_DB, {
		numericUserId: input.numericUserId,
		...patch,
	})
	if (patch.visibility !== undefined) {
		invalidateCommunityPublicCache()
	}
})

export const getProfileActivity = Effect.fn(
	'community.profile-service.getProfileActivity',
)(function* (input: {
	env: Env
	actorUserId: string
	limit: number
	isSelf: boolean
}) {
	return yield* listCommunityActivityForActors(input.env.APP_DB, {
		actorUserIds: [input.actorUserId],
		limit: input.limit,
		requirePublicActorProfile: !input.isSelf,
	})
})

export const listPublicProfilePackages = Effect.fn(
	'community.profile-service.listPublicProfilePackages',
)(function* (input: {
	env: Env
	ownerStableUserId: string
	query?: string
	limit?: number
	includePrivate?: boolean
}) {
	const packages = yield* listPublicProfilePackagesFromDb(input.env.APP_DB, {
		ownerStableUserId: input.ownerStableUserId,
		query: input.query,
		limit: input.limit,
		includePrivate: input.includePrivate,
	})
	return yield* attachProfilePackageSignifierCounts({
		env: input.env,
		ownerStableUserId: input.ownerStableUserId,
		packages,
	})
})

function compareProfileRepositoryUpdatedDesc(
	left: PublicProfilePackage,
	right: PublicProfilePackage,
) {
	const byUpdated = right.updatedAt.localeCompare(left.updatedAt)
	if (byUpdated !== 0) return byUpdated
	return left.kodyId.localeCompare(right.kodyId)
}

/**
 * Saved packages plus plain repos for `/@slug/-/repositories` and the public
 * profile list. MCP `communityProfileGet` keeps packages-only via
 * {@link listPublicProfilePackages}; plain repos stay on `repoList`.
 */
export const listProfileRepositories = Effect.fn(
	'community.profile-service.listProfileRepositories',
)(function* (input: {
	env: Env
	ownerStableUserId: string
	ownerUsername: string
	query?: string
	limit?: number
	includePrivate?: boolean
}) {
	// Fetch both uncapped, then merge and apply `limit` so a full package
	// page cannot crowd out plain repos (and the reverse).
	const [packages, repos] = yield* Effect.all(
		[
			listPublicProfilePackages({
				env: input.env,
				ownerStableUserId: input.ownerStableUserId,
				...(input.query ? { query: input.query } : {}),
				includePrivate: input.includePrivate,
			}),
			listPublicProfileReposFromDb(input.env.APP_DB, {
				ownerStableUserId: input.ownerStableUserId,
				ownerUsername: input.ownerUsername,
				...(input.query ? { query: input.query } : {}),
				includePrivate: input.includePrivate,
			}),
		],
		{ concurrency: 'unbounded' },
	)
	// One URL namespace (`/@owner/leaf`): when a saved package and plain repo
	// share a leaf, keep the package — the page resolver already prefers it.
	const byLeaf = new Map<string, (typeof packages)[number]>()
	for (const item of [...packages, ...repos]) {
		const key = item.kodyId.toLowerCase()
		const existing = byLeaf.get(key)
		if (!existing || (item.hasPackage && !existing.hasPackage)) {
			byLeaf.set(key, item)
		}
	}
	const merged = [...byLeaf.values()].sort(compareProfileRepositoryUpdatedDesc)
	return input.limit == null ? merged : merged.slice(0, input.limit)
})

const attachProfilePackageSignifierCounts = Effect.fn(
	'community.profile-service.attachProfilePackageSignifierCounts',
)(function* (input: {
	env: Env
	ownerStableUserId: string
	packages: Array<PublicProfilePackageListRow>
}) {
	if (input.packages.length === 0) return []
	const jobs = jobsService(input.env)
	const jobQuery = { userId: input.ownerStableUserId }
	// effect-migration: needs jobs/jobs-data.ts:jobsData wrap the JOBS service binding as an Effect store
	const jobCountsEffect = jobs
		? durableObject('community.profile.jobs.countJobsBySourceId', () =>
				jobs.countJobsBySourceId(jobQuery),
			)
		: jobsData(input.env).countJobsBySourceId(jobQuery)
	const [webhookCounts, jobCountRows] = yield* Effect.all(
		[
			countWebhooksByPackageId(input.env.APP_DB, {
				ownerStableUserId: input.ownerStableUserId,
				packageIds: input.packages.map((pkg) => pkg.packageId),
			}).pipe(
				Effect.catchCause(() => Effect.succeed(new Map<string, number>())),
			),
			jobCountsEffect.pipe(Effect.catchCause(() => Effect.succeed([]))),
		],
		{ concurrency: 'unbounded' },
	)
	const jobCounts = new Map(
		jobCountRows.map((row) => [row.sourceId, row.count] as const),
	)
	return input.packages.map(({ sourceId, ...pkg }) => ({
		...pkg,
		webhookCount: webhookCounts.get(pkg.packageId) ?? 0,
		jobCount: jobCounts.get(sourceId) ?? 0,
	}))
})
