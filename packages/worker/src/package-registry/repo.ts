import type {
	OwnerId,
	PersonId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { d1ContainsLikePattern } from '#worker/d1-like-pattern.ts'
import { allInChunks } from '#worker/d1-chunked-reads.ts'
import { parseTagsJson } from '@kody-internal/shared/tags-json.ts'
import { classifyForkListingRelation } from '#universal/community-listing-ahead.ts'
import { buildLengthSafeVectorId } from '#worker/vectorize/vector-ids.ts'
import { stampFirstSavedPackage } from '#worker/identity/activation-stamps.ts'
import type { OnboardingFunnelEnv } from '#worker/identity/onboarding-funnel-event.ts'
import {
	getPackageNameLeaf,
	getPackageNameScope,
	isScopedPackageName,
} from './package-name.ts'
import { clearCachedPackageAppCustomHostnames } from '#worker/package-app-custom-hostnames/lookup-cache.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import type { OrgAuditWriter } from '#worker/orgs/org-audit.ts'
import {
	packageAuditActions,
	packageSettingsAuditDetails,
	readPackageSettingsForAudit,
	recordPackageAudit,
} from './package-audit.ts'
import { bumpAccessEpochStatement } from '#worker/authorization/access-compile.ts'
import {
	kodyPackageIdPattern,
	type SavedPackageCommunityProvenance,
	type SavedPackageRecord,
	type SavedPackageRow,
	type SavedPackageWithCommunityProvenanceRecord,
} from './types.ts'

const maxSqlBindingsPerChunk = 90

export function savedPackageVectorId(packageId: string) {
	return buildLengthSafeVectorId({ prefix: 'package', rawId: packageId })
}

const savedPackageSelectColumns = `saved_packages.id, saved_packages.user_id, saved_packages.name,
				saved_packages.kody_id, saved_packages.description, saved_packages.tags_json,
				saved_packages.search_text, saved_packages.source_id, saved_packages.has_app,
				saved_packages.has_skills,
				saved_packages.hidden, saved_packages.is_private,
				saved_packages.is_internet_visible, saved_packages.locked_at,
				saved_packages.codemods_opted_out_at,
				saved_packages.redirect_page_to_app,
				saved_packages.created_at, saved_packages.updated_at`

const savedPackageCommunityProvenanceSelectColumns = `${savedPackageSelectColumns},
				community_forks.listing_id AS source_listing_id,
				CASE
					WHEN community_forks.id IS NULL THEN NULL
					WHEN community_listings.id IS NULL THEN 0
					ELSE 1
				END AS listing_current,
				community_forks.listing_kody_id AS listing_kody_id,
				community_listings.name AS listing_name,
				community_forks.origin_commit AS origin_commit,
				community_listings.pinned_commit AS listing_pinned_commit,
				community_listings.published_at AS listing_published_at`

const savedPackageCommunityProvenanceJoins = `LEFT JOIN community_forks
				ON community_forks.forked_package_id = saved_packages.id
				AND community_forks.forker_user_id = saved_packages.user_id
			LEFT JOIN community_listings
				ON community_listings.id = community_forks.listing_id
				AND community_listings.status = 'active'${andLiveDeletedAtSql('community_listings')}`

/** Convert a D1 saved-package row into the domain record used by callers. */
export function mapSavedPackageRow(
	row: Record<string, unknown>,
): SavedPackageRecord {
	return {
		id: String(row['id']),
		userId: String(row['user_id']) as OwnerId,
		name: String(row['name']),
		kodyId: String(row['kody_id']),
		description: String(row['description']),
		tags: parseTagsJson(row['tags_json']),
		searchText:
			row['search_text'] == null ? null : String(row['search_text']).trim(),
		sourceId: String(row['source_id']),
		hasApp:
			row['has_app'] === 1 || row['has_app'] === '1' || row['has_app'] === true,
		hasSkills:
			row['has_skills'] === 1 ||
			row['has_skills'] === '1' ||
			row['has_skills'] === true,
		hidden:
			row['hidden'] === 1 || row['hidden'] === '1' || row['hidden'] === true,
		isPrivate:
			row['is_private'] === 1 ||
			row['is_private'] === '1' ||
			row['is_private'] === true,
		isInternetVisible:
			row['is_internet_visible'] === 1 ||
			row['is_internet_visible'] === '1' ||
			row['is_internet_visible'] === true,
		redirectPageToApp:
			row['redirect_page_to_app'] === 1 ||
			row['redirect_page_to_app'] === '1' ||
			row['redirect_page_to_app'] === true,
		lockedAt:
			row['locked_at'] == null || String(row['locked_at']).trim() === ''
				? null
				: String(row['locked_at']),
		codemodsOptedOutAt:
			row['codemods_opted_out_at'] == null ||
			String(row['codemods_opted_out_at']).trim() === ''
				? null
				: String(row['codemods_opted_out_at']),
		createdAt: String(row['created_at']),
		updatedAt: String(row['updated_at']),
	}
}

function mapSavedPackageWithCommunityProvenanceRow(
	row: Record<string, unknown>,
): SavedPackageWithCommunityProvenanceRecord {
	const savedPackage = mapSavedPackageRow(row)
	if (row['source_listing_id'] == null) {
		return {
			...savedPackage,
			...emptyCommunityProvenance,
		}
	}
	const originCommit =
		row['origin_commit'] == null ? null : String(row['origin_commit'])
	const listingPinnedCommit =
		row['listing_pinned_commit'] == null
			? null
			: String(row['listing_pinned_commit'])
	const listingCurrent =
		row['listing_current'] === 1 ||
		row['listing_current'] === '1' ||
		row['listing_current'] === true
	return {
		...savedPackage,
		sourceListingId: String(row['source_listing_id']),
		listingCurrent,
		listingKodyId:
			row['listing_kody_id'] == null ? null : String(row['listing_kody_id']),
		listingName:
			row['listing_name'] == null ? null : String(row['listing_name']),
		originCommit,
		listingPinnedCommit,
		listingPublishedAt:
			row['listing_published_at'] == null
				? null
				: String(row['listing_published_at']),
		listingAhead:
			listingCurrent &&
			classifyForkListingRelation({ originCommit, listingPinnedCommit }) ===
				'outdated',
		forkListingRelation: listingCurrent
			? classifyForkListingRelation({ originCommit, listingPinnedCommit })
			: null,
	}
}

const emptyCommunityProvenance: SavedPackageCommunityProvenance = {
	sourceListingId: null,
	listingCurrent: null,
	listingKodyId: null,
	listingName: null,
	originCommit: null,
	listingPinnedCommit: null,
	listingPublishedAt: null,
	listingAhead: null,
	forkListingRelation: null,
}
/**
 * Inserts a saved-package row. Returns whether this insert newly claimed
 * `users.first_saved_package_at` for the actor (or the owning user when no
 * actor is passed). Callers that stamp before a projection refresh sync Kit
 * when this returns true — refresh sees an existing row and will not.
 *
 * `kody_id` is always the leaf of `name` (#1909 phase 2). Callers must not
 * invent a second id; an optional leftover `kody_id` field is ignored.
 */
export async function insertSavedPackage(
	db: D1Database,
	row: Omit<
		SavedPackageRow,
		| 'created_at'
		| 'updated_at'
		| 'locked_at'
		| 'is_internet_visible'
		| 'kody_id'
	> & {
		created_at?: string
		updated_at?: string
		/** Defaults to 0 (private app serving). */
		is_internet_visible?: 0 | 1
		/** @deprecated Ignored; derived from `name` leaf (#1909 phase 2). */
		kody_id?: string
	},
	telemetry?: OnboardingFunnelEnv | null,
	options?: {
		stamp?: boolean
		actorUserId?: PersonId
		auditStatements?: ReadonlyArray<D1PreparedStatement>
	},
): Promise<boolean> {
	const now = new Date().toISOString()
	const kodyId = getPackageNameLeaf(row.name)
	// A new package takes back a name a transferred package left in this org,
	// so the cross-org redirect ends in the same write (like GitHub).
	await db.batch([
		db
			.prepare(
				`INSERT INTO saved_packages (
				id, user_id, name, kody_id, description, tags_json, search_text,
				source_id, has_app, has_skills, hidden, is_private,
				is_internet_visible, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.bind(
				row.id,
				row.user_id,
				row.name,
				kodyId,
				row.description,
				row.tags_json,
				row.search_text ?? null,
				row.source_id,
				row.has_app,
				row.has_skills,
				row.hidden ?? 0,
				row.is_private ?? 1,
				row.is_internet_visible ?? 0,
				row.created_at ?? now,
				row.updated_at ?? now,
			),
		db
			.prepare(
				`DELETE FROM package_owner_redirects WHERE old_owner_id = ? AND old_slug = ?`,
			)
			.bind(row.user_id, kodyId),
		...(options?.auditStatements ?? []),
	])
	if (options?.stamp === false) return false
	return await stampFirstSavedPackage(
		db,
		{
			stableUserId: options?.actorUserId ?? row.user_id,
			at: row.created_at ?? now,
		},
		telemetry,
	)
}

/**
 * Next `updated_at` that is strictly after `previous` (ISO). Same-ms clears
 * still advance so a concurrent CAS writer cannot reuse a stale stamp.
 */
export function nextSavedPackageUpdatedAt(
	previous: string | null | undefined,
): string {
	const now = new Date().toISOString()
	if (!previous || now > previous) return now
	const bumpedMs = Date.parse(previous) + 1
	if (Number.isNaN(bumpedMs)) return now
	return new Date(bumpedMs).toISOString()
}

export async function updateSavedPackage(
	db: D1Database,
	input: {
		userId: string
		packageId: string
		name?: string
		description?: string
		tagsJson?: string
		searchText?: string | null
		sourceId?: string
		hasApp?: boolean
		hasSkills?: boolean
		hidden?: boolean
		isPrivate?: boolean
		publishingListing?: D1PreparedStatement
		unlist?: true | string
		isInternetVisible?: boolean
		redirectPageToApp?: boolean
		/** Override the stamp written to `updated_at` (defaults to now). */
		updatedAt?: string
		/**
		 * When set, the update only applies if `updated_at` still matches.
		 * Used so a concurrent clearer cannot be overwritten by a stale writer.
		 */
		expectedUpdatedAt?: string
		/** Match the live source's published and serving commit and attempt, with no held commit. */
		expectedServingRevision?: {
			sourceId: string
			commit: string
			attempt: number
		}
		/** Match the live source's serving commit (allowing a newer held publish). */
		expectedServingCommit?: {
			sourceId: string
			commit: string
		}
		/**
		 * Audits visibility, internet visible, and listing changes. Required so
		 * a new settings write path cannot skip the audit; metadata refreshes
		 * pass null.
		 */
		audit: OrgAuditWriter | null
		/** Called after a changed row is committed. */
		onCommitted?: () => void
	},
) {
	const assignments: Array<string> = []
	const values: Array<unknown> = []

	function addAssignment(column: string, value: unknown) {
		assignments.push(`${column} = ?`)
		values.push(value)
	}

	if (input.name !== undefined) {
		addAssignment('name', input.name)
		// Keep the leftover column in lockstep with the name leaf until phase 4.
		addAssignment('kody_id', getPackageNameLeaf(input.name))
	}
	if (input.description !== undefined) {
		addAssignment('description', input.description)
	}
	if (input.tagsJson !== undefined) {
		addAssignment('tags_json', input.tagsJson)
	}
	if (input.searchText !== undefined) {
		addAssignment('search_text', input.searchText ?? null)
	}
	if (input.sourceId !== undefined) {
		addAssignment('source_id', input.sourceId)
	}
	if (input.hasApp !== undefined) {
		addAssignment('has_app', input.hasApp ? 1 : 0)
	}
	if (input.hasSkills !== undefined) {
		addAssignment('has_skills', input.hasSkills ? 1 : 0)
	}
	if (input.hidden !== undefined) {
		addAssignment('hidden', input.hidden ? 1 : 0)
	}
	if (input.isPrivate !== undefined) {
		addAssignment('is_private', input.isPrivate ? 1 : 0)
	}
	if (input.isInternetVisible !== undefined) {
		addAssignment('is_internet_visible', input.isInternetVisible ? 1 : 0)
	}
	if (input.redirectPageToApp !== undefined) {
		addAssignment('redirect_page_to_app', input.redirectPageToApp ? 1 : 0)
	}

	addAssignment('updated_at', input.updatedAt ?? new Date().toISOString())

	const expectedUpdatedAtClause =
		input.expectedUpdatedAt === undefined ? '' : ' AND updated_at = ?'
	const listingId = typeof input.unlist === 'string' ? input.unlist : null
	const listingClause = input.publishingListing
		? ' AND changes() > 0'
		: listingId
			? ` AND EXISTS (SELECT 1 FROM community_listings
				WHERE id = ? AND package_id = saved_packages.id
				AND owner_user_id = saved_packages.user_id AND status = 'active'${andLiveDeletedAtSql()})`
			: ''
	const revision = input.expectedServingRevision
	const expectedRevisionClause = revision
		? ` AND EXISTS (
			SELECT 1 FROM entity_sources s WHERE s.id = saved_packages.source_id
				AND s.id = ? AND s.user_id = saved_packages.user_id
				AND s.published_commit = ? AND s.serving_commit = ?
				AND s.published_attempt = ? AND s.held_commit IS NULL${andLiveDeletedAtSql('s')}
		)`
		: ''
	const servingCommit = input.expectedServingCommit
	const expectedServingCommitClause = servingCommit
		? ` AND EXISTS (
			SELECT 1 FROM entity_sources s WHERE s.id = saved_packages.source_id
				AND s.id = ? AND s.user_id = saved_packages.user_id
				AND s.serving_commit = ?${andLiveDeletedAtSql('s')}
		)`
		: ''
	const bindValues = [
		...values,
		input.packageId,
		input.userId,
		...(input.expectedUpdatedAt === undefined ? [] : [input.expectedUpdatedAt]),
		...(revision
			? [revision.sourceId, revision.commit, revision.commit, revision.attempt]
			: []),
		...(servingCommit ? [servingCommit.sourceId, servingCommit.commit] : []),
		...(listingId ? [listingId] : []),
	]

	const update = db
		.prepare(
			`UPDATE saved_packages
			SET ${assignments.join(', ')}
			WHERE id = ? AND user_id = ?${andLiveDeletedAtSql()}${expectedUpdatedAtClause}${expectedRevisionClause}${expectedServingCommitClause}${listingClause}`,
		)
		.bind(...bindValues)
	// Visibility decides who may open the app, so it moves the org access
	// epoch with it and outstanding package-app access decisions go stale.
	const changesVisibility =
		input.hidden !== undefined ||
		input.isPrivate !== undefined ||
		input.isInternetVisible !== undefined
	const settingsBefore =
		input.audit && (changesVisibility || input.redirectPageToApp !== undefined)
			? await readPackageSettingsForAudit(db, input)
			: null
	const results = changesVisibility
		? await db.batch([
				...(input.publishingListing ? [input.publishingListing] : []),
				update,
				bumpAccessEpochStatement(db, input.userId, {
					onlyIfPreviousChanged: true,
				}),
				...(input.unlist && input.isPrivate
					? [
							db
								.prepare(`DELETE FROM community_listings
						WHERE owner_user_id = ? AND package_id = ? AND status = 'active'${andLiveDeletedAtSql()}
						AND EXISTS (SELECT 1 FROM saved_packages WHERE id = ? AND user_id = ? AND is_private = 1${andLiveDeletedAtSql()})`)
								.bind(
									input.userId,
									input.packageId,
									input.packageId,
									input.userId,
								),
						]
					: []),
			])
		: [await update.run()]
	const result = results[input.publishingListing ? 1 : 0]

	const changed = (result?.meta.changes ?? 0) > 0
	if (changed) input.onCommitted?.()
	// App-level custom hostname cache embeds the package name leaf (kodyId).
	// A rename must drop cached Host mappings in this isolate or handoff
	// rejects the new slug for up to the cache TTL.
	if (changed && input.name !== undefined) {
		clearCachedPackageAppCustomHostnames(db)
	}
	const settingsDetails =
		changed && settingsBefore
			? packageSettingsAuditDetails(settingsBefore, input)
			: null
	if (settingsDetails) {
		await recordPackageAudit(input.audit, {
			orgId: input.userId,
			packageId: input.packageId,
			name: input.name ?? settingsBefore!.name,
			action: packageAuditActions.updated,
			details: settingsDetails,
		})
	}
	return changed
}

export async function setSavedPackageLockedAt(
	db: D1Database,
	input: {
		userId: string
		packageId: string
		lockedAt: string | null
	},
): Promise<boolean> {
	const result = await db
		.prepare(
			`UPDATE saved_packages
			SET locked_at = ?, updated_at = ?
			WHERE id = ? AND user_id = ?${andLiveDeletedAtSql()}`,
		)
		.bind(
			input.lockedAt,
			new Date().toISOString(),
			input.packageId,
			input.userId,
		)
		.run()
	return (result.meta.changes ?? 0) > 0
}

export async function setSavedPackageCodemodsOptedOutAt(
	db: D1Database,
	input: {
		userId: string
		packageId: string
		optedOutAt: string | null
	},
): Promise<boolean> {
	const result = await db
		.prepare(
			`UPDATE saved_packages
			SET codemods_opted_out_at = ?, updated_at = ?
			WHERE id = ? AND user_id = ?${andLiveDeletedAtSql()}`,
		)
		.bind(
			input.optedOutAt,
			new Date().toISOString(),
			input.packageId,
			input.userId,
		)
		.run()
	return (result.meta.changes ?? 0) > 0
}

export async function deleteSavedPackage(
	db: D1Database,
	input: {
		userId: string
		packageId: string
	},
) {
	const [result] = await db.batch([
		db
			.prepare(
				`DELETE FROM saved_packages WHERE id = ? AND user_id = ?${andLiveDeletedAtSql()}`,
			)
			.bind(input.packageId, input.userId),
		bumpAccessEpochStatement(db, input.userId, { onlyIfPreviousChanged: true }),
	])
	return (result?.meta.changes ?? 0) > 0
}

export async function getSavedPackageById(
	db: D1Database,
	input: {
		userId: string
		packageId: string
	},
): Promise<SavedPackageRecord | null> {
	const row = await db
		.prepare(
			`SELECT ${savedPackageSelectColumns}
			FROM saved_packages
			WHERE id = ? AND user_id = ?${andLiveDeletedAtSql()}`,
		)
		.bind(input.packageId, input.userId)
		.first<Record<string, unknown>>()
	return row ? mapSavedPackageRow(row) : null
}

/**
 * A live saved package by id in whichever org owns it. Only for facts that
 * belong to the package itself (its manifest), never for access decisions.
 */
export async function getSavedPackageByIdInAnyOrg(
	db: D1Database,
	packageId: string,
): Promise<SavedPackageRecord | null> {
	const row = await db
		.prepare(
			`SELECT ${savedPackageSelectColumns}
			FROM saved_packages
			WHERE id = ?${andLiveDeletedAtSql()}`,
		)
		.bind(packageId)
		.first<Record<string, unknown>>()
	return row ? mapSavedPackageRow(row) : null
}

export async function getSavedPackageWithCommunityProvenanceById(
	db: D1Database,
	input: {
		userId: string
		packageId: string
	},
): Promise<SavedPackageWithCommunityProvenanceRecord | null> {
	const row = await db
		.prepare(
			`SELECT ${savedPackageCommunityProvenanceSelectColumns}
			FROM saved_packages
			${savedPackageCommunityProvenanceJoins}
			WHERE saved_packages.id = ? AND saved_packages.user_id = ?${andLiveDeletedAtSql('saved_packages')}`,
		)
		.bind(input.packageId, input.userId)
		.first<Record<string, unknown>>()
	return row ? mapSavedPackageWithCommunityProvenanceRow(row) : null
}

export type SavedPackageRefLookup = {
	userId: string
	/** Package slug (name leaf), `@scope/leaf`, or saved-package UUID. */
	ref: string
	/**
	 * `slug` matches only the name leaf, for URL path segments.
	 * `scoped-name-or-global-id` matches a scoped name in userId or an exact
	 * ID in any org. Callers must authorize the resolved package separately.
	 */
	match?: 'any' | 'slug' | 'scoped-name-or-global-id'
	/**
	 * When no live package owns the slug, follow `package_slug_redirects` to
	 * the package that retired it, then `package_owner_redirects` to a package
	 * moved to another org (the row then has the new owner). Only for URLs
	 * third parties hold on to (webhook ingress, invocation, public pages);
	 * collision checks must not.
	 */
	followRedirects?: boolean
}

/** SQL expression selecting the leaf slug from a saved package name. */
export const savedPackageSlugSql = `substr(saved_packages.name, instr(saved_packages.name, '/') + 1)`

/** Prefer a retired slug match over a retired Kody ID match in the same org. */
export function packageAppSlugRedirectTargetSql(owner: string, slug: string) {
	return `SELECT package_id FROM (
				SELECT package_id, 0 AS priority FROM package_slug_redirects
				WHERE user_id = ${owner} AND old_slug = ${slug}
				UNION ALL
				SELECT package_id, 1 AS priority FROM package_kody_id_redirects
				WHERE user_id = ${owner} AND old_kody_id = ${slug}
			)
			ORDER BY priority
			LIMIT 1`
}

type SavedPackageRefQuery = {
	where: string
	orderBy: string
	values: Array<unknown>
}

function buildSavedPackageRefQuery(
	input: SavedPackageRefLookup,
): SavedPackageRefQuery | null {
	const ref = input.ref.trim()
	if (!ref) return null
	const slug = ref.toLowerCase()
	if (input.match === 'slug') {
		if (!kodyPackageIdPattern.test(slug)) return null
		return {
			where: `saved_packages.user_id = ? AND ${savedPackageSlugSql} = ?`,
			orderBy: 'saved_packages.id',
			values: [input.userId, slug],
		}
	}
	if (ref.startsWith('@')) {
		if (!isScopedPackageName(ref)) return null
		return {
			where: 'saved_packages.user_id = ? AND saved_packages.name = ?',
			orderBy: 'saved_packages.id',
			values: [input.userId, slug],
		}
	}
	if (input.match === 'scoped-name-or-global-id') {
		return {
			where: 'saved_packages.id = ?',
			orderBy: 'saved_packages.id',
			values: [ref],
		}
	}
	return {
		where: `saved_packages.user_id = ?
				AND (saved_packages.id IN (?, ?) OR ${savedPackageSlugSql} = ?)`,
		orderBy: `CASE WHEN saved_packages.id IN (?, ?) THEN 0 ELSE 1 END`,
		values: [input.userId, ref, slug, slug, ref, slug],
	}
}

async function findSavedPackageIdBySlugRedirect(
	db: D1Database,
	input: { userId: string; ref: string },
): Promise<string | null> {
	const ref = input.ref.trim()
	const slug = (
		ref.startsWith('@') ? getPackageNameLeaf(ref) : ref
	).toLowerCase()
	if (!kodyPackageIdPattern.test(slug)) return null
	const row = await db
		.prepare(packageAppSlugRedirectTargetSql('?1', '?2'))
		.bind(input.userId, slug)
		.first<{ package_id: string }>()
	return row?.package_id ?? null
}

/**
 * Package a selected-package transfer moved out of `userId` under this slug
 * (`package_owner_redirects`). The row lives until the old org creates or
 * receives a package with the slug, like a GitHub repo transfer.
 */
export async function findSavedPackageIdByOwnerRedirect(
	db: D1Database,
	input: { userId: string; ref: string },
): Promise<string | null> {
	const ref = input.ref.trim()
	const slug = (
		ref.startsWith('@') ? getPackageNameLeaf(ref) : ref
	).toLowerCase()
	if (!kodyPackageIdPattern.test(slug)) return null
	const row = await db
		.prepare(
			`SELECT package_id FROM package_owner_redirects
			 WHERE old_owner_id = ? AND old_slug = ?`,
		)
		.bind(input.userId, slug)
		.first<{ package_id: string }>()
	return row?.package_id ?? null
}

async function resolveSavedPackageRefRow(
	db: D1Database,
	input: SavedPackageRefLookup & { columns: string; joins: string },
): Promise<Record<string, unknown> | null> {
	const query = buildSavedPackageRefQuery(input)
	if (!query) return null
	const select = (where: string, orderBy: string) =>
		`SELECT ${input.columns}
			FROM saved_packages
			${input.joins}
			WHERE ${where}${andLiveDeletedAtSql('saved_packages')}
			ORDER BY ${orderBy}
			LIMIT 1`
	const live = await db
		.prepare(select(query.where, query.orderBy))
		.bind(...query.values)
		.first<Record<string, unknown>>()
	if (
		live ||
		!input.followRedirects ||
		input.match === 'scoped-name-or-global-id'
	) {
		return live ?? null
	}
	const packageId = await findSavedPackageIdBySlugRedirect(db, input)
	if (!packageId) {
		const movedId = await findSavedPackageIdByOwnerRedirect(db, input)
		if (!movedId) return null
		return await db
			.prepare(select('saved_packages.id = ?', 'saved_packages.id'))
			.bind(movedId)
			.first<Record<string, unknown>>()
	}
	const redirected = await db
		.prepare(
			select(
				'saved_packages.user_id = ? AND saved_packages.id = ?',
				'saved_packages.id',
			),
		)
		.bind(input.userId, packageId)
		.first<Record<string, unknown>>()
	if (!redirected) return null
	// A scoped ref only follows a redirect inside the package's current scope.
	if (
		input.ref.trim().startsWith('@') &&
		getPackageNameScope(input.ref)?.toLowerCase() !==
			getPackageNameScope(String(redirected['name']))
	) {
		return null
	}
	return redirected
}

/**
 * The one saved-package lookup by caller-supplied identity. The slug is the
 * leaf of `saved_packages.name`; a UUID match wins over a slug match.
 */
export async function resolveSavedPackageRef(
	db: D1Database,
	input: SavedPackageRefLookup,
): Promise<SavedPackageRecord | null> {
	const row = await resolveSavedPackageRefRow(db, {
		...input,
		columns: savedPackageSelectColumns,
		joins: '',
	})
	return row ? mapSavedPackageRow(row) : null
}

export async function resolveSavedPackageRefWithCommunityProvenance(
	db: D1Database,
	input: SavedPackageRefLookup,
): Promise<SavedPackageWithCommunityProvenanceRecord | null> {
	const row = await resolveSavedPackageRefRow(db, {
		...input,
		columns: savedPackageCommunityProvenanceSelectColumns,
		joins: savedPackageCommunityProvenanceJoins,
	})
	return row ? mapSavedPackageWithCommunityProvenanceRow(row) : null
}

export async function getSavedPackageByName(
	db: D1Database,
	input: {
		userId: string
		name: string
	},
): Promise<SavedPackageRecord | null> {
	const row = await db
		.prepare(
			`SELECT ${savedPackageSelectColumns}
			FROM saved_packages
			WHERE name = ? AND user_id = ?${andLiveDeletedAtSql()}`,
		)
		.bind(input.name, input.userId)
		.first<Record<string, unknown>>()
	return row ? mapSavedPackageRow(row) : null
}

/** The live saved package published from entity source `sourceId`. */
export async function getSavedPackageBySourceId(
	db: D1Database,
	input: {
		userId: string
		sourceId: string
	},
): Promise<SavedPackageRecord | null> {
	const row = await db
		.prepare(
			`SELECT ${savedPackageSelectColumns}
			FROM saved_packages
			WHERE source_id = ? AND user_id = ?${andLiveDeletedAtSql()}`,
		)
		.bind(input.sourceId, input.userId)
		.first<Record<string, unknown>>()
	return row ? mapSavedPackageRow(row) : null
}

/** Check live source ownership for a page without loading manifests. */
export async function listBuildBindings(
	db: D1Database,
	userId: OwnerId,
	ids: ReadonlyArray<string>,
) {
	const packageIds = [...new Set(ids)]
	if (!packageIds.length)
		return new Map<string, { source_id: string; locked_at: string | null }>()
	const rows = await allInChunks<
		{ id: string; source_id: string; locked_at: string | null },
		string
	>(db, packageIds, maxSqlBindingsPerChunk - 1, (chunk) =>
		db
			.prepare(`SELECT id,source_id,locked_at FROM saved_packages
			 WHERE user_id = ? AND id IN (${chunk.map(() => '?').join(',')})${andLiveDeletedAtSql()}`)
			.bind(userId, ...chunk),
	)
	return new Map(rows.map((row) => [row.id, row]))
}

/** Only fetch names for the on-demand build picker. */
export async function listCheckableRepositories(
	db: D1Database,
	userId: OwnerId,
) {
	const rows = await db
		.prepare(
			`SELECT kody_id FROM saved_packages WHERE user_id = ? AND locked_at IS NULL${andLiveDeletedAtSql()}
		ORDER BY kody_id`,
		)
		.bind(userId)
		.all<{ kody_id: string }>()
	return rows.results.map((row) => row.kody_id)
}

export async function listSavedPackagesByUserId(
	db: D1Database,
	input: {
		userId: string
		idsOrKodyIds?: ReadonlyArray<string>
	},
): Promise<Array<SavedPackageRecord>> {
	const names = input.idsOrKodyIds?.length
		? JSON.stringify(input.idsOrKodyIds)
		: null
	const rows = await db
		.prepare(
			`SELECT ${savedPackageSelectColumns}
			FROM saved_packages
			WHERE user_id = ?${andLiveDeletedAtSql()}
			${names ? 'AND (id IN (SELECT value FROM json_each(?)) OR kody_id IN (SELECT value FROM json_each(?)))' : ''}
            ORDER BY updated_at DESC`,
		)
		.bind(input.userId, ...(names ? [names, names] : []))
		.all<Record<string, unknown>>()
	return (rows.results ?? []).map(mapSavedPackageRow)
}

export async function listSavedPackagesWithCommunityProvenanceByUserId(
	db: D1Database,
	input: {
		userId: string
	},
): Promise<Array<SavedPackageWithCommunityProvenanceRecord>> {
	const rows = await db
		.prepare(
			`SELECT ${savedPackageCommunityProvenanceSelectColumns}
			FROM saved_packages
			${savedPackageCommunityProvenanceJoins}
			WHERE saved_packages.user_id = ?${andLiveDeletedAtSql('saved_packages')}
			ORDER BY saved_packages.updated_at DESC`,
		)
		.bind(input.userId)
		.all<Record<string, unknown>>()
	return (rows.results ?? []).map(mapSavedPackageWithCommunityProvenanceRow)
}

export async function listSavedPackagesBySlugs(
	db: D1Database,
	input: {
		userId: string
		slugs: Array<string>
	},
): Promise<Array<SavedPackageRecord>> {
	if (input.slugs.length === 0) return []
	const uniqueSlugs = [...new Set(input.slugs)]
	const rows = await allInChunks<Record<string, unknown>, string>(
		db,
		uniqueSlugs,
		maxSqlBindingsPerChunk - 1,
		(slugChunk) =>
			db
				.prepare(
					`SELECT ${savedPackageSelectColumns}
					FROM saved_packages
					WHERE user_id = ? AND ${savedPackageSlugSql} IN (${slugChunk.map(() => '?').join(', ')})${andLiveDeletedAtSql()}`,
				)
				.bind(input.userId, ...slugChunk),
	)
	return rows.map(mapSavedPackageRow)
}

export async function listSavedPackagesByIds(
	db: D1Database,
	input: {
		userId: string
		packageIds: Array<string>
	},
): Promise<Array<SavedPackageRecord>> {
	return await listLiveSavedPackagesByIds(db, {
		ownerId: input.userId,
		packageIds: input.packageIds,
	})
}

/**
 * Live saved packages by id in whichever orgs own them, one query per chunk.
 * Same rule as {@link getSavedPackageByIdInAnyOrg}: only for facts that belong
 * to the package itself, never for access decisions.
 */
export async function listSavedPackagesByIdsInAnyOrg(
	db: D1Database,
	packageIds: Iterable<string>,
): Promise<Array<SavedPackageRecord>> {
	return await listLiveSavedPackagesByIds(db, { ownerId: null, packageIds })
}

async function listLiveSavedPackagesByIds(
	db: D1Database,
	input: { ownerId: string | null; packageIds: Iterable<string> },
): Promise<Array<SavedPackageRecord>> {
	const uniquePackageIds = [...new Set(input.packageIds)]
	if (uniquePackageIds.length === 0) return []
	const ownerBindings = input.ownerId === null ? [] : [input.ownerId]
	const rows = await allInChunks<Record<string, unknown>, string>(
		db,
		uniquePackageIds,
		maxSqlBindingsPerChunk - ownerBindings.length,
		(idChunk) =>
			db
				.prepare(
					`SELECT ${savedPackageSelectColumns}
					FROM saved_packages
					WHERE ${ownerBindings.length > 0 ? 'user_id = ? AND ' : ''}id IN (${idChunk.map(() => '?').join(', ')})${andLiveDeletedAtSql()}`,
				)
				.bind(...ownerBindings, ...idChunk),
	)
	return rows.map(mapSavedPackageRow)
}

export async function listSavedPackageCommunityProvenanceByIds(
	db: D1Database,
	input: {
		userId: string
		packageIds: Array<string>
	},
): Promise<Array<SavedPackageWithCommunityProvenanceRecord>> {
	if (input.packageIds.length === 0) return []
	const uniquePackageIds = [...new Set(input.packageIds)]
	const rows = await allInChunks<Record<string, unknown>, string>(
		db,
		uniquePackageIds,
		maxSqlBindingsPerChunk - 1,
		(idChunk) =>
			db
				.prepare(
					`SELECT ${savedPackageCommunityProvenanceSelectColumns}
					FROM saved_packages
					${savedPackageCommunityProvenanceJoins}
					WHERE saved_packages.user_id = ? AND saved_packages.id IN (${idChunk.map(() => '?').join(', ')})${andLiveDeletedAtSql('saved_packages')}`,
				)
				.bind(input.userId, ...idChunk),
	)
	return rows.map(mapSavedPackageWithCommunityProvenanceRow)
}

export type SavedPackageSearchSort = 'updated' | 'created' | 'name'

function savedPackageSearchOrderBy(sort: SavedPackageSearchSort) {
	switch (sort) {
		case 'updated':
			return 'updated_at DESC, id ASC'
		case 'created':
			return 'created_at DESC, id ASC'
		case 'name':
			return 'name COLLATE NOCASE ASC, id ASC'
		default:
			sort satisfies never
			throw new Error(`Unknown saved package sort: ${String(sort)}`)
	}
}

/**
 * Filtered, paged listing of one user's saved packages for browse UIs. The
 * query and count share the same WHERE clause so the reported total always
 * matches the filtered result set.
 */
export async function searchSavedPackagesByUserId(
	db: D1Database,
	input: {
		userId: string
		query?: string
		hasApp?: boolean | null
		sort?: SavedPackageSearchSort
		limit: number
		offset: number
	},
): Promise<{ items: Array<SavedPackageRecord>; total: number }> {
	const conditions = ['user_id = ?']
	const params: Array<unknown> = [input.userId]
	const query = input.query?.trim() ?? ''
	if (query) {
		const pattern = d1ContainsLikePattern(query.toLowerCase())
		conditions.push(
			`(LOWER(name) LIKE ? ESCAPE '\\'
				OR LOWER(kody_id) LIKE ? ESCAPE '\\'
				OR LOWER(description) LIKE ? ESCAPE '\\'
				OR LOWER(COALESCE(search_text, '')) LIKE ? ESCAPE '\\'
				OR LOWER(tags_json) LIKE ? ESCAPE '\\')`,
		)
		params.push(pattern, pattern, pattern, pattern, pattern)
	}
	if (input.hasApp != null) {
		conditions.push('has_app = ?')
		params.push(input.hasApp ? 1 : 0)
	}
	const whereClause = `WHERE ${conditions.join(' AND ')}`
	const orderBy = savedPackageSearchOrderBy(input.sort ?? 'updated')

	const [totalRow, rows] = await Promise.all([
		db
			.prepare(
				`SELECT COUNT(*) AS total FROM saved_packages ${whereClause}${andLiveDeletedAtSql()}`,
			)
			.bind(...params)
			.first<{ total: number }>(),
		db
			.prepare(
				`SELECT ${savedPackageSelectColumns}
				FROM saved_packages
				${whereClause}${andLiveDeletedAtSql()}
				ORDER BY ${orderBy}
				LIMIT ? OFFSET ?`,
			)
			.bind(...params, input.limit, input.offset)
			.all<Record<string, unknown>>(),
	])
	return {
		items: (rows.results ?? []).map(mapSavedPackageRow),
		total: totalRow?.total ?? 0,
	}
}

// Keyset-paged listing across all users, used by maintenance reindex so a
// single query never loads the whole table. Pass the last row id of the
// previous page (or null for the first page).
export async function listSavedPackagesPage(
	db: D1Database,
	input: {
		afterId: string | null
		limit: number
	},
): Promise<Array<SavedPackageRecord>> {
	const rows = await db
		.prepare(
			`SELECT ${savedPackageSelectColumns}
			FROM saved_packages
			WHERE id > ?${andLiveDeletedAtSql()}
			ORDER BY id
			LIMIT ?`,
		)
		.bind(input.afterId ?? '', input.limit)
		.all<Record<string, unknown>>()
	return (rows.results ?? []).map(mapSavedPackageRow)
}

/**
 * True when `app_ids_json` is not there yet. Permanent: the Worker and its D1
 * migrations deploy separately, so a version can serve before its column
 * exists, and a package with no column has only the `default` app.
 */
function isMissingAppIdsColumn(error: unknown) {
	return /no such column: app_ids_json/i.test(String(error))
}

/**
 * Records the named apps a package serves. An empty list (only the `default`
 * app, or no app) stores NULL.
 */
export async function setSavedPackageNamedAppIds(
	db: D1Database,
	input: {
		userId: OwnerId
		packageId: string
		appIds: Array<string>
		/** Skips the write when the source no longer serves this commit. */
		expectedServingCommit?: { sourceId: string; commit: string }
	},
) {
	const servingCommit = input.expectedServingCommit
	try {
		await db
			.prepare(
				`UPDATE saved_packages SET app_ids_json = ?
				WHERE id = ? AND user_id = ? AND deleted_at IS NULL${
					servingCommit
						? ` AND EXISTS (
					SELECT 1 FROM entity_sources s WHERE s.id = saved_packages.source_id
						AND s.id = ? AND s.user_id = saved_packages.user_id
						AND s.serving_commit = ?${andLiveDeletedAtSql('s')}
				)`
						: ''
				}`,
			)
			.bind(
				input.appIds.length > 0 ? JSON.stringify(input.appIds) : null,
				input.packageId,
				input.userId,
				...(servingCommit
					? [servingCommit.sourceId, servingCommit.commit]
					: []),
			)
			.run()
	} catch (error) {
		if (input.appIds.length > 0 || !isMissingAppIdsColumn(error)) throw error
	}
}

/** Named apps per package id for one org; packages with none are absent. */
export async function listSavedPackageNamedAppIds(
	db: D1Database,
	userId: OwnerId,
	packageIds?: ReadonlyArray<string>,
) {
	const { results } = await db
		.prepare(
			`SELECT id, app_ids_json FROM saved_packages
			WHERE user_id = ? AND app_ids_json IS NOT NULL AND deleted_at IS NULL
			${packageIds ? 'AND id IN (SELECT value FROM json_each(?))' : ''}`,
		)
		.bind(userId, ...(packageIds ? [JSON.stringify(packageIds)] : []))
		.all<{ id: string; app_ids_json: string }>()
		.catch((error: unknown) => {
			if (!isMissingAppIdsColumn(error)) throw error
			return { results: [] }
		})
	const byPackageId = new Map<string, Array<string>>()
	for (const row of results) {
		try {
			const parsed: unknown = JSON.parse(row.app_ids_json)
			if (!Array.isArray(parsed)) continue
			byPackageId.set(
				row.id,
				parsed.filter((appId): appId is string => typeof appId === 'string'),
			)
		} catch {
			// A malformed value lists only the default app.
		}
	}
	return byPackageId
}
