/**
 * Who a package app acts as (ADRs 0068 and 0104).
 *
 * The app acts as its last publisher, through their derived profile. Nobody
 * picks someone else, and an app with no known publisher fails closed. The
 * cached resolver checks for a live account, an org role, and a ready
 * profile. Missing authority returns an owner-facing error.
 */
import {
	personIdFromStored,
	type OwnerId,
	type PersonId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { personalOrgIdFromUserRow } from '#worker/orgs/personal-org-id.ts'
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
import { loadAppVisitorCredentialRequests } from '#worker/credentials/app-visitor-credentials.ts'
import { PromiseLruCache } from '#worker/package-registry/published-package-cache.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import {
	loadApprovedPreviewProfile,
	type PreviewReviewEnv,
} from '#worker/package-previews/prod-review.ts'
import { getActivePackagePreview } from '#worker/package-previews/repo.ts'
import type { PackagePreviewRuntimeIdentity } from '#worker/package-previews/runtime-identity.ts'
import {
	loadOrgBindingForOrg,
	loadOrgBindingForPerson,
	orgBindingForOrgFromRows,
} from '#worker/orgs/repo.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { loadProfileChains } from '#worker/profiles/store.ts'
import {
	loadPackageAppProfile,
	type PrefetchedPackageAppProfile,
} from './package-app-profile.ts'
import {
	andActiveOrgSql,
	andLiveDeletedAtSql,
} from '#worker/soft-delete/live-sql.ts'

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
	preview?: PackagePreviewRuntimeIdentity
}

/** Where the runs-as person came from. */
export type PackageAppRunsAsSource = 'publisher'

export type PackageAppRunsAs =
	| {
			status: 'ready'
			personId: PersonId
			personalOrgId?: OwnerId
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

/** How long an isolate reuses its runs-as lookup result. */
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

export async function loadPackageAppRunsAs(input: {
	env: PreviewReviewEnv
	scope: PackageAppAuthorityScope
}): Promise<PackageAppRunsAs> {
	if (input.scope.preview)
		return await readPackageAppRunsAs(input.env.APP_DB, input.scope, input.env)
	return await runsAsCache.getOrCreate({
		cacheKey: cacheKey(input.scope),
		create: () => readPackageAppRunsAs(input.env.APP_DB, input.scope),
	})
}

export function prewarmPackageAppRunsAs(input: {
	env: Pick<Env, 'APP_DB'>
	scope: PackageAppAuthorityScope
}) {
	if (!input.env.APP_DB) return
	void loadPackageAppRunsAs({
		env: input.env,
		scope: input.scope,
	}).catch((error) => {
		console.warn(
			JSON.stringify({
				event: 'package_app_runs_as_prewarm_failed',
				packageId: input.scope.packageId,
				error: error instanceof Error ? error.name : 'unknown',
			}),
		)
	})
}

export async function readPackageAppRunsAs(
	db: D1Database,
	scope: PackageAppAuthorityScope,
	env: PreviewReviewEnv = { APP_DB: db },
): Promise<PackageAppRunsAs> {
	if (scope.preview) {
		const dbPrimary = db.withSession?.('first-primary') ?? db
		const row = await getActivePackagePreview({ db, id: scope.preview.id })
		const approval =
			row &&
			row.org_id === scope.orgId &&
			row.source_package_id === scope.packageId &&
			row.artifact_digest === scope.preview.artifactDigest
				? await loadApprovedPreviewProfile(env, row)
				: null
		const publisher = approval?.publisher
		const actor = publisher?.actor
		const role = publisher?.membership?.role
		if (!approval || !publisher || !actor || !role) {
			return {
				status: 'unavailable',
				reason: 'profile-unavailable',
				message: packageAppRunsAsUnavailableMessages['profile-unavailable'],
			}
		}
		const person = await dbPrimary
			.prepare(
				`SELECT username, email, display_name, personal_org_id FROM users
				 WHERE stable_user_id = ? AND suspended_at IS NULL AND deleting_at IS NULL${andLiveDeletedAtSql()}`,
			)
			.bind(actor.userId)
			.first<{
				username: string
				email: string
				display_name: string
				personal_org_id: string | null
			}>()
		if (!person)
			return {
				status: 'unavailable',
				reason: 'person-unavailable',
				message: packageAppRunsAsUnavailableMessages['person-unavailable'],
			}
		return {
			status: 'ready',
			personId: actor.userId,
			personalOrgId: personalOrgIdFromUserRow({
				personal_org_id: person.personal_org_id,
				stable_user_id: actor.userId,
			}),
			source: 'publisher',
			role,
			username: person.username ?? '',
			email: person.email ?? '',
			displayName: person.display_name || person.username || '',
			request: {
				...publisher,
				credential: {
					...publisher.credential,
					profileId: approval.profileId,
					profileChain: [approval.profileId],
					profileOrgId: scope.orgId,
				},
			},
		}
	}
	const row = await db
		.prepare(
			`${packageAppRunsAsRowSql}
			 WHERE a.package_id = ? AND a.owner_id = ?
			 LIMIT 1`,
		)
		.bind(scope.packageId, scope.orgId)
		.first<PackageAppRunsAsRow>()
	return await packageAppRunsAsFromRow({ db, scope, row })
}

/**
 * {@link readPackageAppRunsAs} for many live apps of one org, for listing
 * their status, never for authorizing a run. One read whatever the number of
 * apps, plus one if a candidate needs a nested profile chain. The ids travel
 * as one JSON parameter instead of one bound parameter per id.
 *
 * Uncached and not written to the runs-as cache, whose size a large org would
 * overflow. Rejects when the shared read fails; an app that fails on its own
 * is a rejected entry beside the others.
 */
export async function readPackageAppsRunsAs(
	db: D1Database,
	input: { orgId: OwnerId; packageIds: ReadonlyArray<string> },
): Promise<Map<string, PromiseSettledResult<PackageAppRunsAs>>> {
	const packageIds = [...new Set(input.packageIds)]
	if (packageIds.length === 0) return new Map()
	const { results } = await db
		.prepare(
			`${packageAppRunsAsRowSql}
			 WHERE a.owner_id = ?
			   AND a.package_id IN (SELECT value FROM json_each(?))`,
		)
		.bind(input.orgId, JSON.stringify(packageIds))
		.all<PackageAppRunsAsRow>()
	const rows = new Map(results.map((row) => [row.package_id, row]))
	let chains: ReturnType<typeof loadProfileChains> | undefined
	const loadChain = async (profileId: string) => {
		chains ??= loadProfileChains(db, {
			orgId: input.orgId,
			profileIds: results.flatMap((row) =>
				row.profile_row_id && row.profile_parent_id ? [row.profile_row_id] : [],
			),
		})
		return (await chains).get(profileId) ?? []
	}
	const settled = await Promise.allSettled(
		packageIds.map((packageId) =>
			packageAppRunsAsFromRow({
				db,
				scope: { orgId: input.orgId, packageId },
				row: rows.get(packageId) ?? null,
				loadChain,
			}),
		),
	)
	return new Map(
		packageIds.map((packageId, index) => [packageId, settled[index]!]),
	)
}

const packageAppRunsAsRowSql = `SELECT a.package_id,
	        a.published_by_person_id,
	        a.profile_id,
	        u.stable_user_id,
	        u.personal_org_id,
	        u.username,
	        u.email,
	        u.display_name,
	        o.id AS binding_org_id,
	        o.slug AS binding_org_slug,
	        m.role AS binding_role,
	        p.id AS profile_row_id,
	        p.parent_profile_id AS profile_parent_id,
	        p.package_app_id AS profile_package_app_id,
	        p.acting_user_id AS profile_acting_user_id,
	        p.revoked_at AS profile_revoked_at,
	        p.expires_at AS profile_expires_at
	 FROM package_app_authority a
	 LEFT JOIN users u
	   ON u.stable_user_id = a.published_by_person_id
	  AND u.suspended_at IS NULL
	  AND u.deleting_at IS NULL${andLiveDeletedAtSql('u')}
	 LEFT JOIN org_memberships m
	   ON m.user_id = u.stable_user_id
	  AND m.org_id = a.owner_id
	  AND m.deleted_at IS NULL
	 LEFT JOIN orgs o
	   ON o.id = m.org_id${andActiveOrgSql('o')}
	 LEFT JOIN profiles p
	   ON p.id = a.profile_id
	  AND p.org_id = a.owner_id`

type PackageAppRunsAsRow = {
	package_id: string
	published_by_person_id: string | null
	profile_id: string | null
	stable_user_id: string | null
	personal_org_id: string | null
	username: string | null
	email: string | null
	display_name: string | null
	binding_org_id: string | null
	binding_org_slug: string | null
	binding_role: OrgRole | null
	profile_row_id: string | null
	profile_parent_id: string | null
	profile_package_app_id: string | null
	profile_acting_user_id: string | null
	profile_revoked_at: string | null
	profile_expires_at: string | null
}

/** The one place a stored row becomes a runs-as answer, read alone or in bulk. */
async function packageAppRunsAsFromRow(input: {
	db: D1Database
	scope: PackageAppAuthorityScope
	row: PackageAppRunsAsRow | null
	loadChain?: PrefetchedPackageAppProfile['loadChain']
}): Promise<PackageAppRunsAs> {
	const { db, scope, row } = input
	const publisher = row?.published_by_person_id?.trim() || null
	if (!publisher) {
		return {
			status: 'unavailable',
			reason: 'not-set',
			message: packageAppRunsAsUnavailableMessages['not-set'],
		}
	}
	if (!row?.stable_user_id) {
		return {
			status: 'unavailable',
			reason: 'person-unavailable',
			message: packageAppRunsAsUnavailableMessages['person-unavailable'],
		}
	}
	const binding =
		row.binding_org_id && row.binding_org_slug && row.binding_role
			? orgBindingForOrgFromRows({
					membership: {
						org_id: row.binding_org_id,
						org_slug: row.binding_org_slug,
						role: row.binding_role,
					},
					grant: null,
				})
			: null
	if (!binding?.role) {
		return {
			status: 'unavailable',
			reason: 'person-unavailable',
			message: packageAppRunsAsUnavailableMessages['person-unavailable'],
		}
	}
	const profile = await loadPackageAppProfile({
		db,
		orgId: scope.orgId,
		packageId: scope.packageId,
		publisherId: row.stable_user_id,
		prefetched: {
			profileId: row.profile_id,
			profile:
				row.profile_row_id && row.profile_acting_user_id
					? {
							id: row.profile_row_id,
							parent_profile_id: row.profile_parent_id,
							package_app_id: row.profile_package_app_id,
							acting_user_id: row.profile_acting_user_id,
							revoked_at: row.profile_revoked_at,
							expires_at: row.profile_expires_at,
						}
					: null,
			loadChain: input.loadChain,
		},
	})
	const personId = personIdFromStored(row.stable_user_id)
	const username = row.username ?? ''
	if (profile.status !== 'ready') {
		return {
			status: 'unavailable',
			reason: 'profile-unavailable',
			message: packageAppRunsAsUnavailableMessages['profile-unavailable'],
		}
	}
	const personalOrgId = personalOrgIdFromUserRow({
		personal_org_id: row.personal_org_id,
		stable_user_id: row.stable_user_id,
	})
	return {
		status: 'ready',
		personId,
		personalOrgId,
		source: 'publisher',
		role: binding.role,
		email: row.email ?? '',
		username,
		displayName: row.display_name?.trim() || username,
		request: deriveRequestContext({
			user: {
				userId: personId,
				personalOrgId,
				username: username || undefined,
			},
			source: { kind: 'package-app' },
			orgBinding: binding,
			profileId: profile.profileId,
			profileChain: profile.chain,
			profileOrgId: scope.orgId,
		}),
	}
}

/** Record who published the app. Publishing as someone else moves the app to them. */
export async function recordPackageAppPublisher(input: {
	db: D1Database
	scope: PackageAppAuthorityScope
	personId: string
	attempt?: { sourceId: string; attempt: number }
	now?: Date
}): Promise<boolean> {
	const personId = input.personId.trim()
	if (!personId) return false
	const insert = input.attempt
		? `INSERT INTO package_app_authority
			 (package_id, owner_id, published_by_person_id, updated_at)
			 SELECT ?, ?, ?, ?
			 WHERE EXISTS (
				SELECT 1 FROM entity_sources
				WHERE id = ? AND publish_attempt_seq = ?
			 )`
		: `INSERT INTO package_app_authority
			 (package_id, owner_id, published_by_person_id, updated_at)
			 VALUES (?, ?, ?, ?)`
	const result = await input.db
		.prepare(
			`${insert}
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
			(input.now ?? new Date()).toISOString(),
			...(input.attempt ? [input.attempt.sourceId, input.attempt.attempt] : []),
		)
		.run()
	const changed = (result.meta.changes ?? 0) > 0
	if (changed) forgetPackageAppRunsAs(input.scope)
	return changed
}

/**
 * Clear stale publisher attribution. The app then fails closed until a publish
 * by a known person records a publisher again.
 */
export async function recordPackageAppPublisherUnknown(input: {
	db: D1Database
	scope: PackageAppAuthorityScope
	attempt?: { sourceId: string; attempt: number }
	now?: Date
}): Promise<boolean> {
	const insert = input.attempt
		? `INSERT INTO package_app_authority
			 (package_id, owner_id, publisher_unknown, updated_at)
			 SELECT ?, ?, 1, ?
			 WHERE EXISTS (
				SELECT 1 FROM entity_sources
				WHERE id = ? AND publish_attempt_seq = ?
			 )`
		: `INSERT INTO package_app_authority
			 (package_id, owner_id, publisher_unknown, updated_at)
			 VALUES (?, ?, 1, ?)`
	const result = await input.db
		.prepare(
			`${insert}
			 ON CONFLICT(package_id) DO UPDATE SET
				owner_id = excluded.owner_id,
				published_by_person_id = NULL,
				publisher_unknown = 1,
				updated_at = excluded.updated_at`,
		)
		.bind(
			input.scope.packageId,
			input.scope.orgId,
			(input.now ?? new Date()).toISOString(),
			...(input.attempt ? [input.attempt.sourceId, input.attempt.attempt] : []),
		)
		.run()
	const changed = (result.meta.changes ?? 0) > 0
	if (changed) forgetPackageAppRunsAs(input.scope)
	return changed
}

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
export async function notePackageAppPublishRequester(input: {
	db: D1Database
	scope: PackageAppAuthorityScope
	personId: string
	commit: string
	now?: Date
}) {
	const now = input.now ?? new Date()
	await input.db.batch([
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
	])
}

const publishRequestRetentionMs = 7 * 24 * 60 * 60 * 1000

async function loadPublishRequester(
	db: D1Database,
	scope: PackageAppAuthorityScope,
	commit: string,
) {
	const row = await db
		.prepare(
			`SELECT person_id FROM package_app_publish_requests
			 WHERE package_id = ? AND commit_sha = ? AND owner_id = ?`,
		)
		.bind(scope.packageId, commit, scope.orgId)
		.first<{ person_id: string | null }>()
	return row?.person_id?.trim() || null
}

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
export async function recordPackageAppPublish(input: {
	db: D1Database
	scope: PackageAppAuthorityScope
	personId: string | null
	commit?: string | null
}) {
	const personId = await resolvePackageAppPublishingPerson(input)
	if (personId === null) {
		await recordPackageAppPublisherUnknown({
			db: input.db,
			scope: input.scope,
		})
		return
	}
	await recordPackageAppPublisher({
		db: input.db,
		scope: input.scope,
		personId,
	})
}

/**
 * The person with a live binding to the owning org who asked for, or pushed,
 * this commit (`notePackageAppPublishRequester`), or null. A grant-only
 * collaborator counts, so their code is recorded as theirs and fails closed
 * instead of running as the org owner.
 */
export async function findPackageAppPublishRequester(input: {
	db: D1Database
	scope: PackageAppAuthorityScope
	commit: string
}) {
	const requester = await loadPublishRequester(
		input.db,
		input.scope,
		input.commit,
	)
	if (!requester) return null
	const binding = await loadOrgBindingForOrg(
		input.db,
		requester,
		input.scope.orgId,
	)
	return binding ? requester : null
}

/**
 * Note who minted a write token for a package's git remote. Rows stay until a
 * reconcile publish settles, so a push held by a lock keeps its pusher.
 */
export async function notePackageGitWriteMinter(input: {
	db: D1Database
	scope: PackageAppAuthorityScope
	personId: string
	expiresAt: string
}) {
	await input.db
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
		.run()
}

/** After a reconcile publish settles: expired tokens cannot push anything newer. */
export async function clearExpiredPackageGitWriteMinters(input: {
	db: D1Database
	scope: PackageAppAuthorityScope
	now?: Date
}) {
	await input.db
		.prepare(
			`DELETE FROM package_git_write_minters
			 WHERE package_id = ? AND expires_at < ?`,
		)
		.bind(input.scope.packageId, (input.now ?? new Date()).toISOString())
		.run()
}

/**
 * Who to publish a pushed HEAD as: whoever pushed that commit through the Kody
 * git remote, else the one person holding a write token minted since the last
 * settled publish (tokens push straight to Artifacts). With several holders, a
 * collaborator without an org role wins so their code fails closed; several
 * members are unknown.
 */
export async function findPackageAppPusher(input: {
	db: D1Database
	scope: PackageAppAuthorityScope
	commit: string
}) {
	const pusher = await findPackageAppPublishRequester(input)
	if (pusher) return pusher
	const { results } = await input.db
		.prepare(
			`SELECT person_id FROM package_git_write_minters
			 WHERE package_id = ? AND owner_id = ?`,
		)
		.bind(input.scope.packageId, input.scope.orgId)
		.all<{ person_id: string }>()
	const bound = []
	for (const { person_id } of results) {
		const binding = await loadOrgBindingForOrg(
			input.db,
			person_id,
			input.scope.orgId,
		)
		if (binding) bound.push({ personId: person_id, role: binding.role })
	}
	if (bound.length === 1) return bound[0]!.personId
	return bound.find((minter) => !minter.role)?.personId ?? null
}

export async function resolvePackageAppPublishingPerson(input: {
	db: D1Database
	scope: PackageAppAuthorityScope
	personId: string | null
	commit?: string | null
}) {
	if (input.personId === null) return null
	const isMember = async (personId: string) =>
		(await loadOrgBindingForOrg(input.db, personId, input.scope.orgId)) !== null
	if (await isMember(input.personId)) return input.personId
	if (!input.commit) return null
	return await findPackageAppPublishRequester({
		db: input.db,
		scope: input.scope,
		commit: input.commit,
	})
}

/**
 * False when publishing `commit` again must record a new publisher or
 * reconcile the app's profile: the person behind the publish is not the
 * recorded publisher, the app has no ready profile for them, or the grants
 * `commit` needs were never recorded.
 */
export async function packageAppProfileIsCurrent(input: {
	db: D1Database
	scope: PackageAppAuthorityScope
	personId: string | null
	commit: string
}) {
	const publisherId = await resolvePackageAppPublishingPerson(input)
	if (!publisherId) return true
	const saved = await getSavedPackageById(input.db, {
		userId: input.scope.orgId,
		packageId: input.scope.packageId,
	})
	if (!saved?.hasApp) return true
	// An unattributed publish forgets the publisher but leaves its profile.
	const recorded = await input.db
		.prepare(
			`SELECT published_by_person_id, profile_grants_commit
			 FROM package_app_authority WHERE package_id = ? AND owner_id = ?`,
		)
		.bind(input.scope.packageId, input.scope.orgId)
		.first<{
			published_by_person_id: string | null
			profile_grants_commit: string | null
		}>()
	if (recorded?.published_by_person_id !== publisherId) return false
	// Grants this commit needs were never reconciled, such as a site role.
	if (recorded.profile_grants_commit !== input.commit) return false
	const profile = await loadPackageAppProfile({
		db: input.db,
		orgId: input.scope.orgId,
		packageId: input.scope.packageId,
		publisherId,
	})
	return profile.status === 'ready'
}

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
export async function packageAppVisitorConsents(input: {
	db: D1Database
	visitorPersonId: string | null | undefined
	grantScope: PackageAppVisitorGrantScope | null | undefined
	needKey: string
	waitUntil?: (promise: Promise<unknown>) => void
}): Promise<boolean> {
	const personId = input.visitorPersonId?.trim()
	const grantScope = input.grantScope
	if (!personId || !grantScope?.orgSlug || !grantScope.kodyId) return false
	const grant = await findLivePackageAppOauthGrant({
		db: input.db,
		personId,
		orgUsername: grantScope.orgSlug.toLowerCase(),
		kodyId: grantScope.kodyId,
	})
	if (!grant?.scopes.includes(packageAppVisitorNeedScope(input.needKey))) {
		return false
	}
	const touched = touchPackageAppOauthGrantLastUsed({
		db: input.db,
		grantId: grant.id,
	}).catch((error: unknown) => {
		console.warn('package-app-grant-last-used-failed', error)
	})
	if (input.waitUntil) input.waitUntil(touched)
	else await touched
	return true
}

/**
 * Who a package app's credential handles resolve as on each use: a `runsAs`
 * handle as the live runs-as person, a `visitorNeed` handle as the visitor
 * while their consent covers that need.
 */
export function createPackageAppCredentialAuthority(input: {
	env: PreviewReviewEnv
	scope: PackageAppAuthorityScope
	grantScope: PackageAppVisitorGrantScope | null
	visitorRequest: RequestContext | null
	issue: PackageAppCredentialAuthority['issue']
	waitUntil?: (promise: Promise<unknown>) => void
}): PackageAppCredentialAuthority {
	return {
		issue: input.issue,
		orgId: input.scope.orgId,
		runsAsRequest: async () => {
			const runsAs = await loadPackageAppRunsAs({
				env: input.env,
				scope: input.scope,
			})
			return runsAs.status === 'ready' ? runsAs.request : null
		},
		visitorNeedRequest: async (needKey) => {
			const grant = await visitorNeedGrant(needKey)
			return grant?.request ?? null
		},
		visitorNeedGrant: async (needKey) => await visitorNeedGrant(needKey),
		executorCredentialRequests: (visitor) =>
			loadAppVisitorCredentialRequests({
				db: input.env.APP_DB,
				visitor,
				appOrgId: input.scope.orgId,
			}),
	}

	async function visitorNeedGrant(needKey: string) {
		const visitor = input.visitorRequest
		if (
			!visitor?.actor ||
			!input.grantScope?.orgSlug ||
			!input.grantScope.kodyId
		) {
			return null
		}
		const grant = await findLivePackageAppOauthGrant({
			db: input.env.APP_DB,
			personId: visitor.actor.userId,
			orgUsername: input.grantScope.orgSlug.toLowerCase(),
			kodyId: input.grantScope.kodyId,
		})
		if (!grant?.scopes.includes(packageAppVisitorNeedScope(needKey))) {
			return null
		}
		const touched = touchPackageAppOauthGrantLastUsed({
			db: input.env.APP_DB,
			grantId: grant.id,
		}).catch((error: unknown) => {
			console.warn('package-app-grant-last-used-failed', error)
		})
		if (input.waitUntil) input.waitUntil(touched)
		else await touched
		return { request: visitor, grantId: grant.id }
	}
}

/**
 * The visitor's request in their own personal org, where the credentials they
 * supply live. It keeps what the visiting credential narrows them to: an agent
 * profile's chain and token scopes ride along from the visit, so a profile
 * reaches only the personal credentials every layer of its chain was granted
 * use on, whatever the person consented to in a browser.
 */
export async function createPackageAppVisitorPersonalRequest(input: {
	db: D1Database
	visitor: Pick<
		RuntimePackageAppVisitor,
		'userId' | 'username' | 'credential'
	> | null
}) {
	const visitor = input.visitor
	if (!visitor) return null
	const orgBinding = await loadOrgBindingForPerson(input.db, visitor.userId)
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
}
