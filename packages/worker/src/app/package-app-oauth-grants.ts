import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import {
	readPackageAppOauthScope,
	serializePackageAppOauthScopes,
	type PackageAppOauthScope,
} from '#app/package-app-oauth-scopes.ts'

export type PackageAppOauthGrant = {
	id: string
	personId: string
	orgUsername: string
	kodyId: string
	scopes: Array<PackageAppOauthScope>
	createdAt: string
	lastUsedAt: string | null
}

type GrantRow = {
	id: string
	person_id: string
	org_username: string
	kody_id: string
	scopes: string
	created_at: string
	last_used_at: string | null
}

const grantColumns = `id, person_id, org_username, kody_id, scopes, created_at, last_used_at`
const maxPackageAppOauthGrantUpdateAttempts = 5

type LiveGrantLookupInput = {
	db: D1Database
	personId: string
	orgUsername: string
	kodyId: string
}

function parseScopes(raw: string): Array<PackageAppOauthScope> {
	return raw.split(/\s+/).flatMap((part) => {
		const scope = readPackageAppOauthScope(part)
		return scope ? [scope] : []
	})
}

function toGrant(row: GrantRow): PackageAppOauthGrant {
	return {
		id: row.id,
		personId: row.person_id,
		orgUsername: row.org_username,
		kodyId: row.kody_id,
		scopes: parseScopes(row.scopes),
		createdAt: row.created_at,
		lastUsedAt: row.last_used_at ?? null,
	}
}

const findLivePackageAppOauthGrantRow = Effect.fn(
	'package-app-oauth-grants.findLivePackageAppOauthGrantRow',
)(function* (
	input: LiveGrantLookupInput,
): Effect.fn.Return<GrantRow | null, unknown> {
	return yield* d1(
		'package-app-oauth-grants.findLivePackageAppOauthGrantRow.first',
		() =>
			input.db
				.prepare(
					`SELECT ${grantColumns}
			 FROM package_app_oauth_grants
			 WHERE person_id = ? AND org_username = ? AND kody_id = ?
			   AND revoked_at IS NULL
			 LIMIT 1`,
				)
				.bind(input.personId, input.orgUsername, input.kodyId)
				.first<GrantRow>(),
	).pipe(Effect.mapError(outboundCause))
})

export const findLivePackageAppOauthGrant = Effect.fn(
	'package-app-oauth-grants.findLivePackageAppOauthGrant',
)(function* (
	input: LiveGrantLookupInput,
): Effect.fn.Return<PackageAppOauthGrant | null, unknown> {
	const row = yield* findLivePackageAppOauthGrantRow(input)
	return row ? toGrant(row) : null
})

export const findPackageAppGrantCredentialMapping = Effect.fn(
	'package-app-oauth-grants.findPackageAppGrantCredentialMapping',
)(function* (input: {
	db: D1Database
	grantId: string
	needKey: string
}): Effect.fn.Return<Array<string>, unknown> {
	const row = yield* d1(
		'package-app-oauth-grants.findPackageAppGrantCredentialMapping.first',
		() =>
			input.db
				.prepare(
					`SELECT credential_ids_json
			 FROM package_app_grant_credential_mappings
			 WHERE grant_id = ? AND need_key = ?`,
				)
				.bind(input.grantId, input.needKey)
				.first<{ credential_ids_json: string }>(),
	).pipe(Effect.mapError(outboundCause))
	if (!row) return []
	return yield* Effect.sync(() => {
		const parsed: unknown = JSON.parse(row.credential_ids_json)
		if (!Array.isArray(parsed)) return []
		return [
			...new Set(
				parsed.filter(
					(id): id is string => typeof id === 'string' && id.length > 0,
				),
			),
		]
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
				return []
			}),
		),
	)
})

export const hasCredentialMappingOutsidePackageAppRevoke = Effect.fn(
	'package-app-oauth-grants.hasCredentialMappingOutsidePackageAppRevoke',
)(function* (input: {
	db: D1Database
	credentialId: string
	grantId: string
	personId: string
	personOrgId: string
	needKey?: string | null
}): Effect.fn.Return<boolean, unknown> {
	const otherGrantMapping = yield* d1(
		'package-app-oauth-grants.hasCredentialMappingOutsidePackageAppRevoke.first',
		() =>
			input.db
				.prepare(
					`SELECT 1 AS found
			 FROM package_app_grant_credential_mappings AS mapping
			 JOIN package_app_oauth_grants AS owner_grant
			   ON owner_grant.id = mapping.grant_id,
			      json_each(mapping.credential_ids_json) AS credential
			 WHERE owner_grant.person_id = ?
			   AND credential.value = ?
			   AND NOT (
			     mapping.grant_id = ?
			     AND (? IS NULL OR mapping.need_key = ?)
			   )
			 LIMIT 1`,
				)
				.bind(
					input.personId,
					input.credentialId,
					input.grantId,
					input.needKey ?? null,
					input.needKey ?? null,
				)
				.first<{ found: number }>(),
	).pipe(Effect.mapError(outboundCause))
	if (otherGrantMapping) return true
	const otherCredentialMapping = yield* d1(
		'package-app-oauth-grants.hasCredentialMappingOutsidePackageAppRevoke.first',
		() =>
			input.db
				.prepare(
					`SELECT 1 AS found
			 FROM credential_mappings AS mapping,
			      json_each(mapping.credential_ids_json) AS credential
			 WHERE credential.value = ?
			   AND (
			     mapping.org_id = ?
			     OR mapping.person_user_id = ?
			   )
			 LIMIT 1`,
				)
				.bind(input.credentialId, input.personOrgId, input.personId)
				.first<{ found: number }>(),
	).pipe(Effect.mapError(outboundCause))
	return Boolean(otherCredentialMapping)
})

export const upsertPackageAppGrantCredentialMapping = Effect.fn(
	'package-app-oauth-grants.upsertPackageAppGrantCredentialMapping',
)(function* (input: {
	db: D1Database
	grantId: string
	needKey: string
	credentialIds: ReadonlyArray<string>
	now?: Date
}) {
	const now = (
		input.now ?? new Date(yield* Clock.currentTimeMillis)
	).toISOString()
	yield* d1(
		'package-app-oauth-grants.upsertPackageAppGrantCredentialMapping.run',
		() =>
			input.db
				.prepare(
					`INSERT INTO package_app_grant_credential_mappings
			 (grant_id, need_key, credential_ids_json, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?)
			 ON CONFLICT(grant_id, need_key) DO UPDATE SET
			   credential_ids_json = excluded.credential_ids_json,
			   updated_at = excluded.updated_at`,
				)
				.bind(
					input.grantId,
					input.needKey,
					JSON.stringify([...new Set(input.credentialIds)]),
					now,
					now,
				)
				.run(),
	).pipe(Effect.mapError(outboundCause))
})

/** Every live app grant a person gave, newest first (Connected apps page). */
export const listLivePackageAppOauthGrantsForPerson = Effect.fn(
	'package-app-oauth-grants.listLivePackageAppOauthGrantsForPerson',
)(function* (input: {
	db: D1Database
	personId: string
}): Effect.fn.Return<Array<PackageAppOauthGrant>, unknown> {
	const result = yield* d1(
		'package-app-oauth-grants.listLivePackageAppOauthGrantsForPerson.all',
		() =>
			input.db
				.prepare(
					`SELECT ${grantColumns}
			 FROM package_app_oauth_grants
			 WHERE person_id = ? AND revoked_at IS NULL
			 ORDER BY created_at DESC, id ASC
			 LIMIT 200`,
				)
				.bind(input.personId)
				.all<GrantRow>(),
	).pipe(Effect.mapError(outboundCause))
	return (result.results ?? []).map(toGrant)
})

/** A live grant for one app, with the visitor's live (not deleted) account. */
export type PackageAppConnectedGrant = PackageAppOauthGrant & {
	username: string | null
	displayName: string | null
	avatarKey: string | null
	profilePublic: boolean
}

type ConnectedGrantRow = GrantRow & {
	username: string | null
	display_name: string | null
	avatar_key: string | null
	profile_visibility: string | null
}

const connectedGrantFrom = `FROM package_app_oauth_grants g
	 INNER JOIN users u ON u.stable_user_id = g.person_id AND u.deleted_at IS NULL
	 WHERE g.org_username = ? AND g.kody_id = ? AND g.revoked_at IS NULL`

/**
 * Live grants for one package app (`org_username`/`kody_id`, both lowercase),
 * most recently used first; never-used grants sort by when they connected.
 * Grants of deleted accounts are left out.
 */
export const listLivePackageAppOauthGrantsForApp = Effect.fn(
	'package-app-oauth-grants.listLivePackageAppOauthGrantsForApp',
)(function* (input: {
	db: D1Database
	orgUsername: string
	kodyId: string
	limit: number
	offset: number
}): Effect.fn.Return<
	{ grants: Array<PackageAppConnectedGrant>; total: number },
	unknown
> {
	const orgUsername = input.orgUsername.toLowerCase()
	const kodyId = input.kodyId.toLowerCase()
	const [rows, count] = yield* Effect.all(
		[
			d1(
				'package-app-oauth-grants.listLivePackageAppOauthGrantsForApp.all',
				() =>
					input.db
						.prepare(
							`SELECT g.id, g.person_id, g.org_username, g.kody_id, g.scopes,
				   g.created_at, g.last_used_at,
				   u.username, u.display_name, u.avatar_key, u.profile_visibility
				 ${connectedGrantFrom}
				 ORDER BY COALESCE(g.last_used_at, g.created_at) DESC, g.id ASC
				 LIMIT ? OFFSET ?`,
						)
						.bind(orgUsername, kodyId, input.limit, input.offset)
						.all<ConnectedGrantRow>(),
			).pipe(Effect.mapError(outboundCause)),
			d1(
				'package-app-oauth-grants.listLivePackageAppOauthGrantsForApp.first',
				() =>
					input.db
						.prepare(`SELECT COUNT(*) AS total ${connectedGrantFrom}`)
						.bind(orgUsername, kodyId)
						.first<{ total: number }>(),
			).pipe(Effect.mapError(outboundCause)),
		],
		{ concurrency: 'unbounded' },
	)
	return {
		grants: (rows.results ?? []).map((row) => ({
			...toGrant(row),
			username: row.username,
			displayName: row.display_name,
			avatarKey: row.avatar_key,
			profilePublic: row.profile_visibility === 'public',
		})),
		total: Number(count?.total ?? 0),
	}
})

/** One live grant of this app by id, or null when it is gone or not this app's. */
export const findLivePackageAppOauthGrantForApp = Effect.fn(
	'package-app-oauth-grants.findLivePackageAppOauthGrantForApp',
)(function* (input: {
	db: D1Database
	orgUsername: string
	kodyId: string
	grantId: string
}): Effect.fn.Return<PackageAppOauthGrant | null, unknown> {
	const row = yield* d1(
		'package-app-oauth-grants.findLivePackageAppOauthGrantForApp.first',
		() =>
			input.db
				.prepare(
					`SELECT ${grantColumns}
			 FROM package_app_oauth_grants
			 WHERE id = ? AND org_username = ? AND kody_id = ? AND revoked_at IS NULL`,
				)
				.bind(
					input.grantId,
					input.orgUsername.toLowerCase(),
					input.kodyId.toLowerCase(),
				)
				.first<GrantRow>(),
	).pipe(Effect.mapError(outboundCause))
	return row ? toGrant(row) : null
})

export function grantCoversScopes(
	grant: PackageAppOauthGrant,
	requested: ReadonlyArray<PackageAppOauthScope>,
) {
	const have = new Set(grant.scopes)
	return requested.every((scope) => have.has(scope))
}

/**
 * The grant records the scope set the person consented to. A later request
 * for more scopes asks again; asking for fewer keeps working.
 */
export const upsertPackageAppOauthGrant = Effect.fn(
	'package-app-oauth-grants.upsertPackageAppOauthGrant',
)(function* (input: {
	db: D1Database
	personId: string
	orgUsername: string
	kodyId: string
	scopes: ReadonlyArray<PackageAppOauthScope>
	now?: Date
}) {
	const now = (
		input.now ?? new Date(yield* Clock.currentTimeMillis)
	).toISOString()
	const scopes = serializePackageAppOauthScopes(input.scopes)
	for (
		let attempt = 0;
		attempt < maxPackageAppOauthGrantUpdateAttempts;
		attempt++
	) {
		const existing = yield* findLivePackageAppOauthGrantRow(input)
		if (existing) {
			const merged = serializePackageAppOauthScopes([
				...toGrant(existing).scopes,
				...input.scopes,
			])
			const updated = yield* d1(
				'package-app-oauth-grants.upsertPackageAppOauthGrant.first',
				() =>
					input.db
						.prepare(
							`UPDATE package_app_oauth_grants
					 SET scopes = ?
					 WHERE id = ? AND scopes = ? AND revoked_at IS NULL
					 RETURNING id`,
						)
						.bind(merged, existing.id, existing.scopes)
						.first<{ id: string }>(),
			).pipe(Effect.mapError(outboundCause))
			if (updated) return updated.id
			continue
		}

		const id = crypto.randomUUID()
		const inserted = yield* d1(
			'package-app-oauth-grants.upsertPackageAppOauthGrant.first',
			() =>
				input.db
					.prepare(
						`INSERT INTO package_app_oauth_grants
				 (id, person_id, org_username, kody_id, scopes, created_at)
				 VALUES (?, ?, ?, ?, ?, ?)
				 ON CONFLICT DO NOTHING
				 RETURNING id`,
					)
					.bind(
						id,
						input.personId,
						input.orgUsername,
						input.kodyId,
						scopes,
						now,
					)
					.first<{ id: string }>(),
		).pipe(Effect.mapError(outboundCause))
		if (inserted) return inserted.id
	}
	return yield* Effect.fail(
		new Error(
			'Package app OAuth grant changed repeatedly while updating scopes',
		),
	)
})

export const upsertPackageAppOauthGrantWithCredentialMappings = Effect.fn(
	'package-app-oauth-grants.upsertPackageAppOauthGrantWithCredentialMappings',
)(function* (input: {
	db: D1Database
	personId: string
	orgUsername: string
	kodyId: string
	scopes: ReadonlyArray<PackageAppOauthScope>
	mappings: ReadonlyArray<{
		needKey: string
		credentialIds: ReadonlyArray<string>
	}>
	now?: Date
}) {
	const now = (
		input.now ?? new Date(yield* Clock.currentTimeMillis)
	).toISOString()
	for (
		let attempt = 0;
		attempt < maxPackageAppOauthGrantUpdateAttempts;
		attempt++
	) {
		const existing = yield* findLivePackageAppOauthGrantRow(input)
		const scopes = serializePackageAppOauthScopes([
			...(existing ? toGrant(existing).scopes : []),
			...input.scopes,
		])
		const statements = [
			existing
				? input.db
						.prepare(
							`UPDATE package_app_oauth_grants
							 SET scopes = ?
							 WHERE id = ? AND scopes = ? AND revoked_at IS NULL`,
						)
						.bind(scopes, existing.id, existing.scopes)
				: input.db
						.prepare(
							`INSERT INTO package_app_oauth_grants
							 (id, person_id, org_username, kody_id, scopes, created_at)
							 VALUES (?, ?, ?, ?, ?, ?)
							 ON CONFLICT DO NOTHING`,
						)
						.bind(
							crypto.randomUUID(),
							input.personId,
							input.orgUsername,
							input.kodyId,
							scopes,
							now,
						),
		]
		for (const mapping of input.mappings) {
			if (mapping.credentialIds.length === 0) {
				statements.push(
					input.db
						.prepare(
							`DELETE FROM package_app_grant_credential_mappings
							 WHERE need_key = ?
							   AND grant_id IN (
							     SELECT id FROM package_app_oauth_grants
							     WHERE person_id = ? AND org_username = ? AND kody_id = ?
							       AND scopes = ? AND revoked_at IS NULL
							   )`,
						)
						.bind(
							mapping.needKey,
							input.personId,
							input.orgUsername,
							input.kodyId,
							scopes,
						),
				)
				continue
			}
			statements.push(
				input.db
					.prepare(
						`INSERT INTO package_app_grant_credential_mappings
						 (grant_id, need_key, credential_ids_json, created_at, updated_at)
						 SELECT id, ?, ?, ?, ? FROM package_app_oauth_grants
						 WHERE person_id = ? AND org_username = ? AND kody_id = ?
						   AND scopes = ? AND revoked_at IS NULL
						 ON CONFLICT(grant_id, need_key) DO UPDATE SET
						   credential_ids_json = excluded.credential_ids_json,
						   updated_at = excluded.updated_at`,
					)
					.bind(
						mapping.needKey,
						JSON.stringify([...new Set(mapping.credentialIds)]),
						now,
						now,
						input.personId,
						input.orgUsername,
						input.kodyId,
						scopes,
					),
			)
		}
		yield* d1(
			'package-app-oauth-grants.upsertPackageAppOauthGrantWithCredentialMappings.batch',
			() => input.db.batch(statements),
		).pipe(Effect.mapError(outboundCause))
		const current = yield* findLivePackageAppOauthGrantRow(input)
		if (current?.scopes === scopes) return
	}
	return yield* Effect.fail(
		new Error(
			'Package app OAuth grant changed repeatedly while updating credential mappings',
		),
	)
})

export const revokePackageAppOauthGrantsForPersonApp = Effect.fn(
	'package-app-oauth-grants.revokePackageAppOauthGrantsForPersonApp',
)(function* (input: {
	db: D1Database
	personId: string
	orgUsername: string
	kodyId: string
	now?: Date
}) {
	const now = (
		input.now ?? new Date(yield* Clock.currentTimeMillis)
	).toISOString()
	yield* d1(
		'package-app-oauth-grants.revokePackageAppOauthGrantsForPersonApp.run',
		() =>
			input.db
				.prepare(
					`UPDATE package_app_oauth_grants
			 SET revoked_at = ?
			 WHERE person_id = ? AND org_username = ? AND kody_id = ?
			   AND revoked_at IS NULL`,
				)
				.bind(now, input.personId, input.orgUsername, input.kodyId)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	yield* d1(
		'package-app-oauth-grants.revokePackageAppOauthGrantsForPersonApp.run',
		() =>
			input.db
				.prepare(
					`DELETE FROM package_app_grant_credential_mappings
			 WHERE grant_id IN (
			   SELECT id FROM package_app_oauth_grants
			   WHERE person_id = ? AND org_username = ? AND kody_id = ?
			     AND revoked_at IS NOT NULL
			 )`,
				)
				.bind(input.personId, input.orgUsername, input.kodyId)
				.run(),
	).pipe(Effect.mapError(outboundCause))
})

export const revokePackageAppOauthGrantScope = Effect.fn(
	'package-app-oauth-grants.revokePackageAppOauthGrantScope',
)(function* (input: {
	db: D1Database
	personId: string
	orgUsername: string
	kodyId: string
	scope: string
	now?: Date
}) {
	const scope = readPackageAppOauthScope(input.scope)
	if (!scope || scope === 'profile') return false
	for (
		let attempt = 0;
		attempt < maxPackageAppOauthGrantUpdateAttempts;
		attempt++
	) {
		const grant = yield* findLivePackageAppOauthGrantRow(input)
		if (!grant) return false
		const currentScopes = toGrant(grant).scopes
		if (!currentScopes.includes(scope)) return false
		const scopes = serializePackageAppOauthScopes([
			'profile',
			...currentScopes.filter((existing) => existing !== scope),
		])
		const updated = yield* d1(
			'package-app-oauth-grants.revokePackageAppOauthGrantScope.first',
			() =>
				input.db
					.prepare(
						`UPDATE package_app_oauth_grants
				 SET scopes = ?
				 WHERE id = ? AND scopes = ? AND revoked_at IS NULL
				 RETURNING id`,
					)
					.bind(scopes, grant.id, grant.scopes)
					.first<{ id: string }>(),
		).pipe(Effect.mapError(outboundCause))
		if (updated) {
			const needKey = scope.startsWith('need:') ? scope.slice(5) : null
			if (needKey) {
				yield* d1(
					'package-app-oauth-grants.revokePackageAppOauthGrantScope.run',
					() =>
						input.db
							.prepare(
								`DELETE FROM package_app_grant_credential_mappings
						 WHERE grant_id = ? AND need_key = ?`,
							)
							.bind(grant.id, needKey)
							.run(),
				).pipe(Effect.mapError(outboundCause))
			}
			return true
		}
	}
	return yield* Effect.fail(
		new Error(
			'Package app OAuth grant changed repeatedly while updating scopes',
		),
	)
})

/** Last-use timestamps move at most once a minute per grant. */
export const packageAppOauthGrantLastUsedResolutionMs = 60_000

/**
 * Record a signed-in visit to the app on a grant just read, writing only when
 * its last use is older than the resolution. Never throws.
 */
export const notePackageAppOauthGrantUse = Effect.fn(
	'package-app-oauth-grants.notePackageAppOauthGrantUse',
)(function* (input: {
	db: D1Database
	grant: Pick<PackageAppOauthGrant, 'id' | 'lastUsedAt'>
	now?: Date
}) {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const lastUsed = input.grant.lastUsedAt
		? Date.parse(input.grant.lastUsedAt)
		: Number.NaN
	if (now.getTime() - lastUsed < packageAppOauthGrantLastUsedResolutionMs) {
		return
	}
	yield* touchPackageAppOauthGrantLastUsed({
		db: input.db,
		grantId: input.grant.id,
		now,
	}).pipe(
		Effect.catch((error: unknown) =>
			Effect.sync(() => {
				console.warn('package-app-grant-last-used-failed', error)
			}),
		),
	)
})

export const touchPackageAppOauthGrantLastUsed = Effect.fn(
	'package-app-oauth-grants.touchPackageAppOauthGrantLastUsed',
)(function* (input: { db: D1Database; grantId: string; now?: Date }) {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const threshold = new Date(
		now.getTime() - packageAppOauthGrantLastUsedResolutionMs,
	).toISOString()
	yield* d1(
		'package-app-oauth-grants.touchPackageAppOauthGrantLastUsed.run',
		() =>
			input.db
				.prepare(
					`UPDATE package_app_oauth_grants
			 SET last_used_at = ?
			 WHERE id = ? AND revoked_at IS NULL
			   AND (last_used_at IS NULL OR last_used_at < ?)`,
				)
				.bind(now.toISOString(), input.grantId, threshold)
				.run(),
	).pipe(Effect.mapError(outboundCause))
})
