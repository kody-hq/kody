import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { checkRateLimit, releaseRateLimit } from '#worker/app/rate-limit.ts'
import { getOrgBySlug } from '#worker/orgs/repo.ts'
import {
	getPackageNameLeaf,
	getPackageNameScope,
	isScopedPackageName,
} from '#worker/package-registry/package-name.ts'
import { getSavedPackageByName } from '#worker/package-registry/repo.ts'
import { getUserRepoByName } from '#worker/repo/user-repos.ts'
import {
	followAccessFromPermissions,
	loadFollowTargetPermissions,
} from './access.ts'
import {
	followEventCopy,
	followEventsForKind,
	normalizeFollowEvents,
} from '#universal/follows.ts'
import {
	deleteFollowForOrg,
	getFollowByTarget,
	insertFollow,
	listFollowsByFollower,
	resumeFollow,
	retargetFollowCreator,
	setFollowEvents,
} from './repo.ts'
import {
	followCreateMaxPerHour,
	followCreateWindowSeconds,
	followView,
	type FollowEvent,
	type FollowRecord,
	type FollowTargetKind,
	type FollowTargetSnapshot,
	type FollowView,
} from './types.ts'

const followCreateRateLimit = {
	maxRequests: followCreateMaxPerHour,
	windowSeconds: followCreateWindowSeconds,
}

function followCreateRateLimitKey(followerOrgId: string) {
	return `follow-create:${followerOrgId}`
}

/** A missing target and one the caller cannot read look the same. */
export class FollowTargetNotFoundError extends McpCallerError {
	constructor(name: string) {
		super(`Follow target ${JSON.stringify(name.trim())} was not found.`)
		this.name = 'FollowTargetNotFoundError'
	}
}

function followTargetNotFound(name: string) {
	return new FollowTargetNotFoundError(name)
}

export class FollowRateLimitError extends McpCallerError {
	constructor() {
		super(
			`Follow limit reached for this org (${followCreateMaxPerHour} new follows per hour). Try again in about an hour.`,
		)
		this.name = 'FollowRateLimitError'
	}
}

/** Counts one new follow. Deliveries and fork auto-follows do not call this. */
export const consumeFollowCreateSlot = Effect.fn(
	'follow/service.consumeFollowCreateSlot',
)(function* (db: D1Database, followerOrgId: string) {
	const result = yield* legacy(
		'follow/service.consumeFollowCreateSlot.checkRateLimit',
		() =>
			checkRateLimit(
				db,
				followCreateRateLimitKey(followerOrgId),
				followCreateRateLimit,
			),
	)
	if (!result.allowed) return yield* Effect.fail(new FollowRateLimitError())
})

/**
 * Validates an explicit event choice for this target and caller. Omitted
 * events keep the stored choice (both events for a new follow).
 */
function resolveRequestedEvents(input: {
	target: FollowTargetSnapshot
	events: ReadonlyArray<FollowEvent> | undefined
	canPush: boolean
}): Array<FollowEvent> | null {
	if (input.events === undefined) return null
	const events = normalizeFollowEvents(input.events)
	if (events.length === 0) {
		throw new McpCallerError('Choose at least one event to follow.')
	}
	const available = followEventsForKind(input.target.kind)
	for (const event of events) {
		if (!available.includes(event)) {
			throw new McpCallerError(
				`Plain repos are never published, so ${input.target.name} can only be followed for pushes.`,
			)
		}
	}
	if (events.includes('pushed') && !input.canPush) {
		throw new McpCallerError(
			`${followEventCopy.pushed.label} from ${input.target.name} need read access to it. A Use grant includes read; run-only access does not.`,
		)
	}
	return events
}

function eventFlags(events: ReadonlyArray<FollowEvent>) {
	return {
		publishedEnabled: events.includes('published'),
		pushedEnabled: events.includes('pushed'),
	}
}

export const addFollow = Effect.fn('follow/service.addFollow')(
	function* (input: {
		env: Env
		followerOrgId: string
		creatorUserId: string
		creatorProfileId?: string | null
		name: string
		kind?: FollowTargetKind
		/** `published` and/or `pushed`. Omit to keep the current choice. */
		events?: ReadonlyArray<FollowEvent>
	}): Effect.fn.Return<FollowView, unknown> {
		const requested = input.name.trim()
		if (!isScopedPackageName(requested)) {
			return yield* Effect.fail(
				new McpCallerError(
					'Follow target must be an @handle/name, for example "@ada/notes".',
				),
			)
		}
		const target = yield* resolveFollowTarget(input.env.APP_DB, {
			name: requested,
			kind: input.kind,
		})
		if (!target) return yield* Effect.fail(followTargetNotFound(requested))
		const access = yield* loadFollowTargetPermissions({
			env: input.env,
			creatorUserId: input.creatorUserId,
			creatorProfileId: input.creatorProfileId ?? null,
			ownerId: target.ownerId,
		})
		const decision = followAccessFromPermissions({
			targetKind: target.kind,
			isPrivate: target.isPrivate,
			access,
			packageId: target.kind === 'package' ? target.id : null,
			ownerId: target.ownerId,
		})
		if (!decision.canCreate)
			return yield* Effect.fail(followTargetNotFound(requested))
		const events = resolveRequestedEvents({
			target,
			events: input.events,
			canPush: decision.canPush,
		})

		const existing = yield* getFollowByTarget(input.env.APP_DB, {
			followerOrgId: input.followerOrgId,
			targetKind: target.kind,
			targetId: target.id,
		})
		const now = new Date(yield* Clock.currentTimeMillis).toISOString()
		if (existing) {
			return yield* settleExistingFollow({
				db: input.env.APP_DB,
				followerOrgId: input.followerOrgId,
				creatorUserId: input.creatorUserId,
				creatorProfileId: input.creatorProfileId ?? null,
				targetKind: target.kind,
				targetId: target.id,
				requested,
				existing,
				events,
				now,
			})
		}

		yield* consumeFollowCreateSlot(input.env.APP_DB, input.followerOrgId)
		const id = crypto.randomUUID()
		{
			const outcome1 = yield* Effect.gen(function* () {
				yield* insertFollow(input.env.APP_DB, {
					id,
					followerOrgId: input.followerOrgId,
					creatorUserId: input.creatorUserId,
					creatorProfileId: input.creatorProfileId ?? null,
					targetKind: target.kind,
					targetOwnerId: target.ownerId,
					targetId: target.id,
					targetName: target.name,
					createdAt: now,
					...(events ? eventFlags(events) : {}),
				})
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.gen(function* () {
						const error = Cause.squash(cause)

						const raced = yield* getFollowByTarget(input.env.APP_DB, {
							followerOrgId: input.followerOrgId,
							targetKind: target.kind,
							targetId: target.id,
						})
						if (raced) {
							yield* Effect.catch(
								legacy('follow/service.addFollow.releaseRateLimit', () =>
									releaseRateLimit(
										input.env.APP_DB,
										followCreateRateLimitKey(input.followerOrgId),
									),
								),
								() =>
									Effect.sync(() => {
										return undefined
									}),
							)
							return {
								kind: 'return' as const,
								value: yield* settleExistingFollow({
									db: input.env.APP_DB,
									followerOrgId: input.followerOrgId,
									creatorUserId: input.creatorUserId,
									creatorProfileId: input.creatorProfileId ?? null,
									targetKind: target.kind,
									targetId: target.id,
									requested,
									existing: raced,
									events,
									now,
								}),
							}
						}
						return yield* Effect.fail(error)
					}),
				),
			)
			if (outcome1?.kind === 'return') return outcome1.value
		}
		const created = yield* getFollowByTarget(input.env.APP_DB, {
			followerOrgId: input.followerOrgId,
			targetKind: target.kind,
			targetId: target.id,
		})
		if (!created) return yield* Effect.fail(followTargetNotFound(requested))
		return followView(created)
	},
)

export const listFollowsForOrg = Effect.fn('follow/service.listFollowsForOrg')(
	function* (input: {
		db: D1Database
		followerOrgId: string
	}): Effect.fn.Return<Array<FollowView>, unknown> {
		const rows = yield* listFollowsByFollower(input.db, input.followerOrgId)
		return rows.map(followView)
	},
)

export class FollowNotFoundError extends McpCallerError {
	constructor(name: string) {
		super(`This org does not follow ${JSON.stringify(name.trim())}.`)
		this.name = 'FollowNotFoundError'
	}
}

/**
 * Unfollow by `@handle/name`. Matches the live target first, then the stored
 * name, so a follow whose target was deleted or became unreadable can still
 * be removed.
 */
export const removeFollow = Effect.fn('follow/service.removeFollow')(
	function* (input: {
		env: Env
		followerOrgId: string
		name: string
		kind?: FollowTargetKind
	}): Effect.fn.Return<{ removed: FollowView }, unknown> {
		const requested = input.name.trim()
		const follows = yield* listFollowsByFollower(
			input.env.APP_DB,
			input.followerOrgId,
		)
		const target = isScopedPackageName(requested)
			? yield* resolveFollowTarget(input.env.APP_DB, {
					name: requested,
					kind: input.kind,
				})
			: null
		const match =
			(target
				? follows.find(
						(follow) =>
							follow.targetKind === target.kind &&
							follow.targetId === target.id,
					)
				: undefined) ??
			follows.find(
				(follow) =>
					follow.targetName.toLowerCase() === requested.toLowerCase() &&
					(input.kind === undefined || follow.targetKind === input.kind),
			)
		if (!match) return yield* Effect.fail(new FollowNotFoundError(requested))
		yield* deleteFollowForOrg(input.env.APP_DB, {
			followerOrgId: input.followerOrgId,
			id: match.id,
		})
		return { removed: followView(match) }
	},
)

/**
 * Resume/retarget an existing follow for the authorized caller. Compare-and-
 * swap misses reload and retry a few times so a concurrent pause/resume does
 * not return a synthetic active view with the wrong creator.
 */
const settleExistingFollow = Effect.fn('follow/service.settleExistingFollow')(
	function* (input: {
		db: D1Database
		followerOrgId: string
		creatorUserId: string
		creatorProfileId?: string | null
		targetKind: FollowTargetKind
		targetId: string
		requested: string
		existing: FollowRecord
		events: Array<FollowEvent> | null
		now: string
	}): Effect.fn.Return<FollowView, unknown> {
		const settled = yield* settleExistingFollowStatus(input)
		if (!input.events) return settled
		const flags = eventFlags(input.events)
		yield* setFollowEvents(input.db, {
			id: input.existing.id,
			...flags,
			updatedAt: input.now,
		})
		const updated = yield* getFollowByTarget(input.db, {
			followerOrgId: input.followerOrgId,
			targetKind: input.targetKind,
			targetId: input.targetId,
		})
		if (!updated)
			return yield* Effect.fail(followTargetNotFound(input.requested))
		return followView(updated)
	},
)

const settleExistingFollowStatus = Effect.fn(
	'follow/service.settleExistingFollowStatus',
)(function* (input: {
	db: D1Database
	followerOrgId: string
	creatorUserId: string
	creatorProfileId?: string | null
	targetKind: FollowTargetKind
	targetId: string
	requested: string
	existing: FollowRecord
	now: string
}): Effect.fn.Return<FollowView, unknown> {
	let row = input.existing
	for (let attempt = 0; attempt < 3; attempt += 1) {
		if (row.status === 'paused') {
			const resumed = yield* resumeFollow(input.db, {
				id: row.id,
				updatedAt: input.now,
				creatorUserId: input.creatorUserId,
				creatorProfileId: input.creatorProfileId ?? null,
			})
			if (resumed) {
				return followView({
					...row,
					status: 'active',
					pausedAt: null,
					pausedReason: null,
					creatorUserId: input.creatorUserId,
					creatorProfileId: input.creatorProfileId ?? null,
					updatedAt: input.now,
				})
			}
		} else if (
			row.creatorUserId !== input.creatorUserId ||
			row.creatorProfileId !== (input.creatorProfileId ?? null)
		) {
			// Member deletion anonymizes creator_user_id to deleted-user while
			// the org follow stays active. Retarget so a teammate who re-adds
			// can gate delivery before the next publish pauses a private target.
			const retargeted = yield* retargetFollowCreator(input.db, {
				id: row.id,
				updatedAt: input.now,
				creatorUserId: input.creatorUserId,
				creatorProfileId: input.creatorProfileId ?? null,
			})
			if (retargeted) {
				return followView({
					...row,
					creatorUserId: input.creatorUserId,
					creatorProfileId: input.creatorProfileId ?? null,
					updatedAt: input.now,
				})
			}
		} else {
			return followView(row)
		}
		const current = yield* getFollowByTarget(input.db, {
			followerOrgId: input.followerOrgId,
			targetKind: input.targetKind,
			targetId: input.targetId,
		})
		if (!current)
			return yield* Effect.fail(followTargetNotFound(input.requested))
		row = current
	}
	return followView(row)
})

/**
 * `@handle/name` → package or plain repo. When `kind` is omitted and both
 * exist, the package wins. A missing org, package, and repo all return null
 * so the caller can use one not-found error.
 */
export const resolveFollowTarget = Effect.fn(
	'follow/service.resolveFollowTarget',
)(function* (
	db: D1Database,
	input: { name: string; kind?: FollowTargetKind },
): Effect.fn.Return<FollowTargetSnapshot | null, unknown> {
	const handle = getPackageNameScope(input.name)
	const leaf = getPackageNameLeaf(input.name).toLowerCase()
	if (!handle || !leaf) return null
	const org = yield* getOrgBySlug(db, handle)
	if (!org) return null
	const scopedName = `@${org.slug}/${leaf}`
	switch (input.kind) {
		case 'repo':
			return yield* resolveRepo(db, org.id, leaf, scopedName)
		case 'package':
			return yield* resolvePackage(db, org.id, scopedName)
		case undefined:
			return (
				(yield* resolvePackage(db, org.id, scopedName)) ??
				(yield* resolveRepo(db, org.id, leaf, scopedName))
			)
		default: {
			const exhaustive: never = input.kind
			return yield* Effect.fail(
				new Error(`Unsupported follow target kind: ${exhaustive}`),
			)
		}
	}
})

const resolvePackage = Effect.fn('follow/service.resolvePackage')(function* (
	db: D1Database,
	ownerId: string,
	scopedName: string,
): Effect.fn.Return<FollowTargetSnapshot | null, unknown> {
	const saved = yield* legacy(
		'follow/service.resolvePackage.getSavedPackageByName',
		() =>
			getSavedPackageByName(db, {
				userId: ownerId,
				name: scopedName,
			}),
	)
	if (!saved) return null
	return {
		kind: 'package',
		ownerId: saved.userId,
		id: saved.id,
		name: saved.name,
		isPrivate: saved.isPrivate,
	}
})

const resolveRepo = Effect.fn('follow/service.resolveRepo')(function* (
	db: D1Database,
	ownerId: string,
	leaf: string,
	scopedName: string,
): Effect.fn.Return<FollowTargetSnapshot | null, unknown> {
	const repo = yield* legacy(
		'follow/service.resolveRepo.getUserRepoByName',
		() => getUserRepoByName(db, { userId: ownerId, name: leaf }),
	)
	if (!repo) return null
	return {
		kind: 'repo',
		ownerId: repo.userId,
		id: repo.id,
		name: scopedName,
		isPrivate: repo.isPrivate,
	}
})
