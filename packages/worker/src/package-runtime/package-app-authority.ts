// effect-edge: package app credential authority callbacks and the runs-as promise cache must return Promises
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1 } from '@kody-internal/shared/effect/outbound.ts'
/**
 * Who a package app acts as (ADRs 0068 and 0104).
 *
 * The app acts as its last publisher: through their derived profile with
 * profiles enabled, or directly otherwise. Nobody picks someone else. With no
 * known publisher, a personal-org app acts as the org owner while profiles are
 * off for them, and fails closed once they are on. The cached
 * resolver checks for a live account and an org role. Missing authority
 * returns an owner-facing error.
 */
import {
	personIdFromStored,
	type OwnerId,
	type PersonId,
} from '@kody-internal/shared/owner-person-ids.ts'
import type {
	OrgRole,
	RequestContext,
} from '@kody-internal/shared/request-context.ts'
import type { RuntimePackageAppVisitor } from '@kody-internal/shared/runtime-worker.ts'
import {
	findLivePackageAppOauthGrant,
	touchPackageAppOauthGrantLastUsed,
} from '#app/package-app-oauth-grants.ts'
import { packageAppVisitorNeedScope } from '#app/package-app-oauth-scopes.ts'
import type { PackageAppCredentialAuthority } from '#worker/credentials/credential-client.ts'
import { isPackageCredentialSuppliersEnabled } from '#worker/credentials/credential-suppliers-flag.ts'
import { PromiseLruCache } from '#worker/package-registry/published-package-cache.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import {
	loadOrgBindingForOrg,
	loadOrgBindingForPerson,
} from '#worker/orgs/repo.ts'
import { isProfilesEnabledFor } from '#worker/profiles/flag.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { loadPackageAppProfile } from './package-app-profile.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

export class PackageAppCapabilityNotDeclaredError extends Error {
	readonly capabilityName: string

	constructor(capabilityName: string) {
		super(
			`Package app capability "${capabilityName}" is not listed in kody.app.capabilities. Apps run as their publisher and may call only the Kody capabilities they declare.`,
		)
		this.name = 'PackageAppCapabilityNotDeclaredError'
		this.capabilityName = capabilityName
	}
}

export class PackageAppCapabilityUnavailableError extends Error {
	constructor(capabilityName: string) {
		super(`Package app capability "${capabilityName}" is not available.`)
		this.name = 'PackageAppCapabilityUnavailableError'
	}
}

export type PackageAppAuthorityScope = {
	/** The org that owns the app. */
	orgId: OwnerId
	/** The app package. */
	packageId: string
}

/** Where the runs-as person came from. */
export type PackageAppRunsAsSource = 'publisher' | 'personal-org'

export type PackageAppRunsAs =
	| {
			status: 'ready'
			personId: PersonId
			source: PackageAppRunsAsSource
			role: OrgRole
			email: string
			username: string
			displayName: string
			/** The runs-as person in the owning org, as a package-app credential. */
			request: RequestContext
	  }
	| {
			status: 'unavailable'
			reason: 'not-set' | 'person-unavailable' | 'profile-unavailable'
			message: string
	  }

export const packageAppRunsAsUnavailableMessages = {
	'not-set':
		'This app has no one to run as. An owner of its org must publish it again, as the person the app should act as.',
	'person-unavailable':
		"This app's publisher can no longer act for its org. An owner of its org must publish it again, as the person the app should act as.",
	'profile-unavailable':
		"This app's access was revoked or has not been set up. Its publisher must publish it again, as the person the app should act as.",
	'lookup-failed': 'Kody could not check who this app runs as. Try again.',
} as const

export type PackageAppRunsAsUnavailableReason =
	keyof typeof packageAppRunsAsUnavailableMessages

export class PackageAppRunsAsUnavailableError extends Error {
	readonly reason: PackageAppRunsAsUnavailableReason

	constructor(
		reason: PackageAppRunsAsUnavailableReason,
		options?: ErrorOptions,
	) {
		super(packageAppRunsAsUnavailableMessages[reason], options)
		this.name = 'PackageAppRunsAsUnavailableError'
		this.reason = reason
	}
}

/** Answers with the visitor's identity, never the runs-as person's. */
export const packageAppIdentityCapabilityName = 'metaGetCurrentUser'

/** `kody.visitorNeed({ need, args })`: a consented call on the visitor's data. */
export const packageAppVisitorNeedCallName = 'visitorNeed'

/**
 * A visitor-data call without a live grant covering its need. Never retried
 * as the runs-as person: that would hand the publisher's data to an app that
 * asked for the visitor's.
 */
export class PackageAppVisitorConsentError extends Error {
	constructor(message: string) {
		super(message)
		this.name = 'PackageAppVisitorConsentError'
	}
}

/**
 * Seconds, not minutes: a removed or suspended runs-as person stops acting
 * for the app within this window.
 */
export const packageAppRunsAsCacheTtlMs = 5_000

const runsAsCache = new PromiseLruCache<PackageAppRunsAs>({
	ttlMs: packageAppRunsAsCacheTtlMs,
	limit: 500,
})

function cacheKey(scope: PackageAppAuthorityScope) {
	return JSON.stringify([scope.orgId, scope.packageId])
}

export function forgetPackageAppRunsAs(scope: PackageAppAuthorityScope) {
	runsAsCache.delete(cacheKey(scope))
}

export const loadPackageAppRunsAs = Effect.fn(
	'package-app-authority.loadPackageAppRunsAs',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	scope: PackageAppAuthorityScope
}): Effect.fn.Return<PackageAppRunsAs, unknown> {
	return yield* legacy('runsAsCache.getOrCreate', () =>
		runsAsCache.getOrCreate({
			cacheKey: cacheKey(input.scope),
			create: () => runEdge(resolveRunsAs(input.env.APP_DB, input.scope)),
		}),
	)
})

type Candidate = {
	personId: string
	source: PackageAppRunsAsSource
	/** Set when the app acts as its hidden profile (ADR 0104). */
	profiled?: true
	/** The last publisher, whose flag decides whether the app has a profile. */
	publisherId?: string
}

const resolveCandidate = Effect.fnUntraced(function* (
	db: D1Database,
	scope: PackageAppAuthorityScope,
): Effect.fn.Return<Candidate | null, unknown> {
	const row = yield* d1('package_app_authority.load_package_app_runs_as', () =>
		db
			.prepare(
				`SELECT published_by_person_id FROM package_app_authority
			 WHERE package_id = ? AND owner_id = ?`,
			)
			.bind(scope.packageId, scope.orgId)
			.first<{ published_by_person_id: string | null }>(),
	)
	const publisher = row?.published_by_person_id?.trim()
	// Behind the profiles flag the app acts as its publisher's derived
	// profile, never as a personal-org fallback.
	if (
		publisher &&
		(yield* legacy('isProfilesEnabledFor', () =>
			isProfilesEnabledFor(db, publisher, scope.orgId),
		))
	) {
		return { personId: publisher, source: 'publisher', profiled: true }
	}
	// An unknown publisher clears `published_by_person_id`, so a personal org
	// still falls through to its owner (its only person) and a team org fails
	// closed.
	if (publisher) {
		return { personId: publisher, source: 'publisher', publisherId: publisher }
	}
	const personal = yield* d1(
		'package_app_authority.load_package_app_runs_as_2',
		() =>
			db
				.prepare(
					`SELECT stable_user_id FROM users
			 WHERE (personal_org_id = ? OR stable_user_id = ?)${andLiveDeletedAtSql()}
			 LIMIT 1`,
				)
				.bind(scope.orgId, scope.orgId)
				.first<{ stable_user_id: string }>(),
	)
	if (personal?.stable_user_id) {
		return { personId: personal.stable_user_id, source: 'personal-org' }
	}
	return null
})

const resolveRunsAs = Effect.fnUntraced(function* (
	db: D1Database,
	scope: PackageAppAuthorityScope,
): Effect.fn.Return<PackageAppRunsAs, unknown> {
	const candidate = yield* resolveCandidate(db, scope)
	if (!candidate) {
		return {
			status: 'unavailable',
			reason: 'not-set',
			message: packageAppRunsAsUnavailableMessages['not-set'],
		}
	}
	// With profiles on, an app with no known publisher has no profile to act
	// as, and never falls back to a chosen person or a personal-org owner.
	if (
		!candidate.profiled &&
		(yield* legacy('isProfilesEnabledFor', () =>
			isProfilesEnabledFor(
				db,
				candidate.publisherId ?? candidate.personId,
				scope.orgId,
			),
		))
	) {
		return {
			status: 'unavailable',
			reason: 'profile-unavailable',
			message: packageAppRunsAsUnavailableMessages['profile-unavailable'],
		}
	}
	const person = yield* d1(
		'package_app_authority.load_package_app_runs_as_3',
		() =>
			db
				.prepare(
					`SELECT stable_user_id, username, email, display_name FROM users
			 WHERE stable_user_id = ?
			   AND suspended_at IS NULL
			   AND deleting_at IS NULL${andLiveDeletedAtSql()}
			 LIMIT 1`,
				)
				.bind(candidate.personId)
				.first<{
					stable_user_id: string
					username: string | null
					email: string | null
					display_name: string | null
				}>(),
	)
	const binding = person
		? yield* legacy('loadOrgBindingForOrg', () =>
				loadOrgBindingForOrg(db, person.stable_user_id, scope.orgId),
			)
		: null
	if (!person || !binding?.role) {
		return {
			status: 'unavailable',
			reason: 'person-unavailable',
			message: packageAppRunsAsUnavailableMessages['person-unavailable'],
		}
	}
	const personId = personIdFromStored(person.stable_user_id)
	const username = person.username ?? ''
	const profile = candidate.profiled
		? yield* loadPackageAppProfile({
				db,
				orgId: scope.orgId,
				packageId: scope.packageId,
				publisherId: person.stable_user_id,
			})
		: null
	if (profile && profile.status !== 'ready') {
		return {
			status: 'unavailable',
			reason: 'profile-unavailable',
			message: packageAppRunsAsUnavailableMessages['profile-unavailable'],
		}
	}
	return {
		status: 'ready',
		personId,
		source: candidate.source,
		role: binding.role,
		email: person.email ?? '',
		username,
		displayName: person.display_name?.trim() || username,
		request: deriveRequestContext({
			user: { userId: personId, username: username || undefined },
			source: { kind: 'package-app' },
			orgBinding: binding,
			...(profile?.status === 'ready'
				? {
						profileId: profile.profileId,
						profileChain: profile.chain,
						profileOrgId: scope.orgId,
					}
				: {}),
		}),
	}
})

/** Record who published the app. Publishing as someone else moves the app to them. */
export const recordPackageAppPublisher = Effect.fn(
	'package-app-authority.recordPackageAppPublisher',
)(function* (input: {
	db: D1Database
	scope: PackageAppAuthorityScope
	personId: string
	now?: Date
}) {
	const personId = input.personId.trim()
	if (!personId) return
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	yield* d1('package_app_authority.record_package_app_publisher', () =>
		input.db
			.prepare(
				`INSERT INTO package_app_authority
			 (package_id, owner_id, published_by_person_id, updated_at)
			 VALUES (?, ?, ?, ?)
			 ON CONFLICT(package_id) DO UPDATE SET
				owner_id = excluded.owner_id,
				published_by_person_id = excluded.published_by_person_id,
				publisher_unknown = 0,
				updated_at = excluded.updated_at`,
			)
			.bind(
				input.scope.packageId,
				input.scope.orgId,
				personId,
				now.toISOString(),
			)
			.run(),
	)
	forgetPackageAppRunsAs(input.scope)
})

/**
 * Clear stale publisher attribution without changing the stored owner pick.
 */
export const recordPackageAppPublisherUnknown = Effect.fn(
	'package-app-authority.recordPackageAppPublisherUnknown',
)(function* (input: {
	db: D1Database
	scope: PackageAppAuthorityScope
	now?: Date
}) {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	yield* d1('package_app_authority.record_package_app_publisher_unknown', () =>
		input.db
			.prepare(
				`INSERT INTO package_app_authority
			 (package_id, owner_id, publisher_unknown, updated_at)
			 VALUES (?, ?, 1, ?)
			 ON CONFLICT(package_id) DO UPDATE SET
				owner_id = excluded.owner_id,
				published_by_person_id = NULL,
				publisher_unknown = 1,
				updated_at = excluded.updated_at`,
			)
			.bind(input.scope.packageId, input.scope.orgId, now.toISOString())
			.run(),
	)
	forgetPackageAppRunsAs(input.scope)
})

/**
 * Note who asked to publish a commit that will finish in the durable
 * workflow, or who pushed it over git (the five-minute reconcile publishes it
 * later). Nothing about the live app changes: the person becomes the
 * publisher only when that commit is published (`recordPackageAppPublish`).
 * The latest person to ask for a commit, or push it, replaces an earlier one,
 * so publishing the same commit again as someone else moves the app to them
 * (ADR 0104). Notes are kept
 * for a week, so a finish step that is retried still finds its requester.
 */
export const notePackageAppPublishRequester = Effect.fn(
	'package-app-authority.notePackageAppPublishRequester',
)(function* (input: {
	db: D1Database
	scope: PackageAppAuthorityScope
	personId: string
	commit: string
	now?: Date
}) {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	yield* d1('package_app_authority.note_package_app_publish_requester', () =>
		input.db.batch([
			input.db
				.prepare(
					`DELETE FROM package_app_publish_requests
				 WHERE package_id = ? AND created_at < ?`,
				)
				.bind(
					input.scope.packageId,
					new Date(now.getTime() - publishRequestRetentionMs).toISOString(),
				),
			input.db
				.prepare(
					`INSERT INTO package_app_publish_requests
				 (package_id, commit_sha, owner_id, person_id, created_at)
				 VALUES (?, ?, ?, ?, ?)
				 ON CONFLICT(package_id, commit_sha) DO UPDATE SET
				   person_id = excluded.person_id, created_at = excluded.created_at`,
				)
				.bind(
					input.scope.packageId,
					input.commit,
					input.scope.orgId,
					input.personId,
					now.toISOString(),
				),
		]),
	)
})

const publishRequestRetentionMs = 7 * 24 * 60 * 60 * 1000

const loadPublishRequester = Effect.fnUntraced(function* (
	db: D1Database,
	scope: PackageAppAuthorityScope,
	commit: string,
) {
	const row = yield* d1(
		'package_app_authority.note_package_app_publish_requester_2',
		() =>
			db
				.prepare(
					`SELECT person_id FROM package_app_publish_requests
			 WHERE package_id = ? AND commit_sha = ? AND owner_id = ?`,
				)
				.bind(scope.packageId, commit, scope.orgId)
				.first<{ person_id: string | null }>(),
	)
	return row?.person_id?.trim() || null
})

/**
 * Record the person behind a publish (null: no known person). Call before the
 * new code serves.
 *
 * A publish that finishes in the durable workflow acts as the owning org,
 * which is not a person. The publisher is then whoever asked for that commit
 * (`notePackageAppPublishRequester`). Any other actor who is not a live member
 * of the owning org counts as no known person, so new code never keeps
 * running as the previous publisher.
 */
export const recordPackageAppPublish = Effect.fn(
	'package-app-authority.recordPackageAppPublish',
)(function* (input: {
	db: D1Database
	scope: PackageAppAuthorityScope
	personId: string | null
	commit?: string | null
}) {
	const personId = yield* resolvePackageAppPublishingPerson(input)
	if (personId === null) {
		yield* recordPackageAppPublisherUnknown({
			db: input.db,
			scope: input.scope,
		})
		return
	}
	yield* recordPackageAppPublisher({
		db: input.db,
		scope: input.scope,
		personId,
	})
})

/**
 * The person with a live binding to the owning org who asked for, or pushed,
 * this commit (`notePackageAppPublishRequester`), or null. A grant-only
 * collaborator counts, so their code is recorded as theirs and fails closed
 * instead of running as the org owner.
 */
export const findPackageAppPublishRequester = Effect.fn(
	'package-app-authority.findPackageAppPublishRequester',
)(function* (input: {
	db: D1Database
	scope: PackageAppAuthorityScope
	commit: string
}) {
	const requester = yield* loadPublishRequester(
		input.db,
		input.scope,
		input.commit,
	)
	if (!requester) return null
	const binding = yield* legacy('loadOrgBindingForOrg', () =>
		loadOrgBindingForOrg(input.db, requester, input.scope.orgId),
	)
	return binding ? requester : null
})

/**
 * Note who minted a write token for a package's git remote. Rows stay until a
 * reconcile publish settles, so a push held by a lock keeps its pusher.
 */
export const notePackageGitWriteMinter = Effect.fn(
	'package-app-authority.notePackageGitWriteMinter',
)(function* (input: {
	db: D1Database
	scope: PackageAppAuthorityScope
	personId: string
	expiresAt: string
}) {
	yield* d1('package_app_authority.note_package_git_write_minter', () =>
		input.db
			.prepare(
				`INSERT INTO package_git_write_minters
			 (package_id, owner_id, person_id, expires_at)
			 VALUES (?, ?, ?, ?)
			 ON CONFLICT(package_id, person_id) DO UPDATE SET
				owner_id = excluded.owner_id,
				expires_at = MAX(expires_at, excluded.expires_at)`,
			)
			.bind(
				input.scope.packageId,
				input.scope.orgId,
				input.personId,
				input.expiresAt,
			)
			.run(),
	)
})

/** After a reconcile publish settles: expired tokens cannot push anything newer. */
export const clearExpiredPackageGitWriteMinters = Effect.fn(
	'package-app-authority.clearExpiredPackageGitWriteMinters',
)(function* (input: {
	db: D1Database
	scope: PackageAppAuthorityScope
	now?: Date
}) {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	yield* d1(
		'package_app_authority.clear_expired_package_git_write_minters',
		() =>
			input.db
				.prepare(
					`DELETE FROM package_git_write_minters
			 WHERE package_id = ? AND expires_at < ?`,
				)
				.bind(input.scope.packageId, now.toISOString())
				.run(),
	)
})

/**
 * Who to publish a pushed HEAD as: whoever pushed that commit through the Kody
 * git remote, else the one person holding a write token minted since the last
 * settled publish (tokens push straight to Artifacts). With several holders, a
 * collaborator without an org role wins so their code fails closed; several
 * members are unknown.
 */
export const findPackageAppPusher = Effect.fn(
	'package-app-authority.findPackageAppPusher',
)(function* (input: {
	db: D1Database
	scope: PackageAppAuthorityScope
	commit: string
}) {
	const pusher = yield* findPackageAppPublishRequester(input)
	if (pusher) return pusher
	const { results } = yield* d1(
		'package_app_authority.find_package_app_pusher',
		() =>
			input.db
				.prepare(
					`SELECT person_id FROM package_git_write_minters
			 WHERE package_id = ? AND owner_id = ?`,
				)
				.bind(input.scope.packageId, input.scope.orgId)
				.all<{ person_id: string }>(),
	)
	const bound = []
	for (const { person_id } of results) {
		const binding = yield* legacy('loadOrgBindingForOrg', () =>
			loadOrgBindingForOrg(input.db, person_id, input.scope.orgId),
		)
		if (binding) bound.push({ personId: person_id, role: binding.role })
	}
	if (bound.length === 1) return bound[0]!.personId
	return bound.find((minter) => !minter.role)?.personId ?? null
})

export const resolvePackageAppPublishingPerson = Effect.fn(
	'package-app-authority.resolvePackageAppPublishingPerson',
)(function* (input: {
	db: D1Database
	scope: PackageAppAuthorityScope
	personId: string | null
	commit?: string | null
}) {
	if (input.personId === null) return null
	const isMember = (personId: string) =>
		legacy('loadOrgBindingForOrg', () =>
			loadOrgBindingForOrg(input.db, personId, input.scope.orgId),
		).pipe(Effect.map((binding) => binding !== null))
	if (yield* isMember(input.personId)) return input.personId
	if (!input.commit) return null
	return yield* findPackageAppPublishRequester({
		db: input.db,
		scope: input.scope,
		commit: input.commit,
	})
})

/**
 * False when publishing `commit` again must record a new publisher or
 * reconcile the app's profile: the person behind the publish is not the
 * recorded publisher, or profiles are on for them and the app has no ready
 * profile for them or the grants `commit` needs were never recorded.
 */
export const packageAppProfileIsCurrent = Effect.fn(
	'package-app-authority.packageAppProfileIsCurrent',
)(function* (input: {
	db: D1Database
	scope: PackageAppAuthorityScope
	personId: string | null
	commit: string
}) {
	const publisherId = yield* resolvePackageAppPublishingPerson(input)
	if (!publisherId) return true
	const saved = yield* legacy('getSavedPackageById', () =>
		getSavedPackageById(input.db, {
			userId: input.scope.orgId,
			packageId: input.scope.packageId,
		}),
	)
	if (!saved?.hasApp) return true
	// An unattributed publish forgets the publisher but leaves its profile.
	const recorded = yield* d1(
		'package_app_authority.package_app_profile_is_current',
		() =>
			input.db
				.prepare(
					`SELECT published_by_person_id, profile_grants_commit
			 FROM package_app_authority WHERE package_id = ? AND owner_id = ?`,
				)
				.bind(input.scope.packageId, input.scope.orgId)
				.first<{
					published_by_person_id: string | null
					profile_grants_commit: string | null
				}>(),
	)
	if (recorded?.published_by_person_id !== publisherId) return false
	if (
		!(yield* legacy('isProfilesEnabledFor', () =>
			isProfilesEnabledFor(input.db, publisherId, input.scope.orgId),
		))
	) {
		return true
	}
	// Grants this commit needs were never reconciled, such as a site role.
	if (recorded.profile_grants_commit !== input.commit) return false
	const profile = yield* loadPackageAppProfile({
		db: input.db,
		orgId: input.scope.orgId,
		packageId: input.scope.packageId,
		publisherId,
	})
	return profile.status === 'ready'
})

/** The Sign in with Kody grant a visitor gave this app, read live. */
export type PackageAppVisitorGrantScope = {
	/** The owning org's slug, as grants record it. */
	orgSlug: string
	kodyId: string
}

/**
 * True while the visitor's live grant for this app covers `needKey`. A
 * revoke takes effect on the next call. Marks the grant used.
 */
export const packageAppVisitorConsents = Effect.fn(
	'package-app-authority.packageAppVisitorConsents',
)(function* (input: {
	db: D1Database
	visitorPersonId: string | null | undefined
	grantScope: PackageAppVisitorGrantScope | null | undefined
	needKey: string
	waitUntil?: (promise: Promise<unknown>) => void
}): Effect.fn.Return<boolean, unknown> {
	const personId = input.visitorPersonId?.trim()
	const grantScope = input.grantScope
	if (!personId || !grantScope?.orgSlug || !grantScope.kodyId) return false
	const grant = yield* legacy('findLivePackageAppOauthGrant', () =>
		findLivePackageAppOauthGrant({
			db: input.db,
			personId,
			orgUsername: grantScope.orgSlug.toLowerCase(),
			kodyId: grantScope.kodyId,
		}),
	)
	if (!grant?.scopes.includes(packageAppVisitorNeedScope(input.needKey))) {
		return false
	}
	const touched = legacy('touchPackageAppOauthGrantLastUsed', () =>
		touchPackageAppOauthGrantLastUsed({
			db: input.db,
			grantId: grant.id,
		}),
	).pipe(
		Effect.catch((error) =>
			Effect.sync(() => {
				console.warn('package-app-grant-last-used-failed', error)
			}),
		),
	)
	if (input.waitUntil) input.waitUntil(runEdge(touched))
	else yield* touched
	return true
})

/**
 * Who a package app's credential handles resolve as on each use: a `runsAs`
 * handle as the live runs-as person, a `visitorNeed` handle as the visitor
 * while their consent covers that need.
 */
export function createPackageAppCredentialAuthority(input: {
	env: Pick<Env, 'APP_DB'>
	scope: PackageAppAuthorityScope
	grantScope: PackageAppVisitorGrantScope | null
	visitorRequest: RequestContext | null
	issue: PackageAppCredentialAuthority['issue']
	waitUntil?: (promise: Promise<unknown>) => void
}): PackageAppCredentialAuthority {
	const visitorNeedGrant = Effect.fnUntraced(function* (needKey: string) {
		const visitor = input.visitorRequest
		if (
			!visitor?.actor ||
			!input.grantScope?.orgSlug ||
			!input.grantScope.kodyId
		) {
			return null
		}
		const personId = visitor.actor.userId
		const orgUsername = input.grantScope.orgSlug.toLowerCase()
		const kodyId = input.grantScope.kodyId
		const grant = yield* legacy('findLivePackageAppOauthGrant', () =>
			findLivePackageAppOauthGrant({
				db: input.env.APP_DB,
				personId,
				orgUsername,
				kodyId,
			}),
		)
		if (!grant?.scopes.includes(packageAppVisitorNeedScope(needKey))) {
			return null
		}
		const touched = legacy('touchPackageAppOauthGrantLastUsed', () =>
			touchPackageAppOauthGrantLastUsed({
				db: input.env.APP_DB,
				grantId: grant.id,
			}),
		).pipe(
			Effect.catch((error) =>
				Effect.sync(() => {
					console.warn('package-app-grant-last-used-failed', error)
				}),
			),
		)
		if (input.waitUntil) input.waitUntil(runEdge(touched))
		else yield* touched
		return { request: visitor, grantId: grant.id }
	})
	return {
		issue: input.issue,
		orgId: input.scope.orgId,
		runsAsRequest: () =>
			runEdge(
				loadPackageAppRunsAs({
					env: input.env,
					scope: input.scope,
				}).pipe(
					Effect.map((runsAs) =>
						runsAs.status === 'ready' ? runsAs.request : null,
					),
				),
			),
		visitorNeedRequest: (needKey) =>
			runEdge(
				visitorNeedGrant(needKey).pipe(
					Effect.map((grant) => grant?.request ?? null),
				),
			),
		visitorNeedGrant: (needKey) => runEdge(visitorNeedGrant(needKey)),
	}
}

/**
 * The visitor's request in their own personal org, where the credentials they
 * supply live. It keeps what the visiting credential narrows them to: an agent
 * profile's chain and token scopes ride along from the visit, so a profile
 * reaches only the personal credentials every layer of its chain was granted
 * use on, whatever the person consented to in a browser.
 */
export const createPackageAppVisitorPersonalRequest = Effect.fn(
	'package-app-authority.createPackageAppVisitorPersonalRequest',
)(function* (input: {
	db: D1Database
	visitor: Pick<
		RuntimePackageAppVisitor,
		'userId' | 'username' | 'credential'
	> | null
}) {
	const visitor = input.visitor
	if (!visitor) return null
	const orgBinding = yield* legacy('loadOrgBindingForPerson', () =>
		loadOrgBindingForPerson(input.db, visitor.userId),
	)
	const narrowing = visitor.credential ?? null
	return deriveRequestContext({
		user: { userId: visitor.userId, username: visitor.username },
		source: { kind: 'package-app' },
		orgBinding,
		scopes: narrowing?.scopes ?? null,
		profileId: narrowing?.profileId ?? null,
		profileChain: narrowing?.profileChain ?? null,
		profileOrgId: narrowing?.profileOrgId ?? null,
	})
})

export const createPackageAppVisitorCredentialRequest = Effect.fn(
	'package-app-authority.createPackageAppVisitorCredentialRequest',
)(function* (input: {
	db: D1Database
	orgId: OwnerId
	callerRequest: RequestContext | null
	visitor: Pick<
		RuntimePackageAppVisitor,
		'userId' | 'username' | 'credential'
	> | null
}) {
	const suppliersEnabled = yield* legacy(
		'isPackageCredentialSuppliersEnabled',
		() =>
			isPackageCredentialSuppliersEnabled({
				db: input.db,
				orgId: input.orgId,
				request: input.callerRequest,
			}),
	)
	if (!suppliersEnabled) return input.callerRequest
	return yield* createPackageAppVisitorPersonalRequest({
		db: input.db,
		visitor: input.visitor,
	})
})
