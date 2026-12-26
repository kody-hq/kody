import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { expect, test } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	getActiveCommunityListingWithPublisherUsername,
	getCommunityListingAndArtifactPublicationById,
	getCommunityListingById,
	getCommunityListingByOwnerAndKodyId,
	getCommunityListingsByIds,
	insertCommunityListing,
	listActiveCommunityListingsBehindPublished,
	listActiveCommunityListingsWithoutLicense,
	listCommunityListingCandidates,
	listFeaturedCommunityListings,
} from './repo.ts'

const activeNow = `community_listings.status = 'active'`
const activeOnMain = `community_listings.status IN ('active')`

/**
 * A D1 facade that records every statement that filters on active listings,
 * with the rows it returns now and the rows the same statement returned with
 * main's `IN ('active')`.
 */
function createListingsDb() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const compared: Array<{
		query: string
		params: Array<SQLInputValue>
		rows: Array<unknown>
		rowsOnMain: Array<unknown>
	}> = []
	const comparing = {
		prepare(query: string) {
			const statement = db.prepare(query)
			return {
				...statement,
				bind(...params: Array<SQLInputValue>) {
					if (query.includes(activeNow)) {
						compared.push({
							query,
							params,
							rows: sqlite.prepare(query).all(...params),
							rowsOnMain: sqlite
								.prepare(query.replaceAll(activeNow, activeOnMain))
								.all(...params),
						})
					}
					return statement.bind(...params)
				},
			}
		},
	} as unknown as D1Database
	const plan = (query: string, params: Array<SQLInputValue>) =>
		sqlite
			.prepare(`EXPLAIN QUERY PLAN ${query}`)
			.all(...params)
			.map((row) => row['detail'])
	return { sqlite, db, comparing, compared, plan }
}

test('the owner and kody id lookup seeks the active listing index', async () => {
	const { comparing, compared, plan } = createListingsDb()
	await getCommunityListingByOwnerAndKodyId(comparing, {
		ownerUserId: 'owner-1',
		kodyId: 'tool',
	})
	expect(compared).toHaveLength(1)
	const { query, params } = compared[0]!
	expect(plan(query, params)).toContain(
		'SEARCH community_listings USING INDEX idx_community_listings_owner_kody_id_active (owner_user_id=? AND kody_id=?)',
	)
	// Main's form cannot use that index and reads every active listing.
	expect(plan(query.replaceAll(activeNow, activeOnMain), params)).toContain(
		'SEARCH community_listings USING INDEX idx_community_listings_status (status=?)',
	)
})

test("every active listing query returns the rows main's `IN ('active')` returned", async () => {
	const { sqlite, db, comparing, compared, plan } = createListingsDb()
	// Every status, with and without the things the queries also filter on.
	const owners = ['owner-1', 'owner-2']
	const ids: Array<string> = []
	let n = 0
	for (const status of ['active', 'delisted'] as const) {
		for (const variant of [
			'plain',
			'private',
			'deleted',
			'unlicensed',
			'featured',
			'behind',
		]) {
			for (const owner of owners) {
				n += 1
				const id = `listing-${status}-${variant}-${owner}`
				ids.push(id)
				// One active and one delisted listing share an owner and kody id.
				const kodyId = variant === 'plain' ? 'tool' : `tool-${variant}`
				await insertCommunityListing(db, {
					id,
					owner_user_id: owner,
					package_id: `pkg-${id}`,
					source_id: `src-${id}`,
					kody_id: kodyId,
					name: `@${owner}/${kodyId}`,
					description: `${kodyId} helpers`,
					tags_json: '[]',
					category: 'other',
					search_text: null,
					readme_content: null,
					license: variant === 'unlicensed' ? ' ' : 'MIT',
					pinned_commit: 'commit-1',
					status,
					published_at: `2026-01-${String(n).padStart(2, '0')}T00:00:00.000Z`,
				})
				if (variant === 'private') {
					sqlite
						.prepare(
							`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id, is_private)
							 VALUES (?, ?, ?, ?, '', ?, 1)`,
						)
						.run(`pkg-${id}`, owner, `@${owner}/${id}`, id, `src-${id}`)
				}
				if (variant === 'behind') {
					sqlite
						.prepare(
							`INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id, published_commit, created_at, updated_at)
							 VALUES (?, ?, 'package', ?, ?, 'commit-2', '2026-01-01', '2026-01-01')`,
						)
						.run(`src-${id}`, owner, `pkg-${id}`, `repo-${id}`)
				}
			}
		}
	}
	sqlite.exec(
		`UPDATE community_listings SET deleted_at = '2026-02-01T00:00:00.000Z' WHERE id LIKE '%-deleted-%';
		 UPDATE community_listings SET featured_at = published_at WHERE id LIKE '%-featured-%';`,
	)
	const stored = sqlite
		.prepare(`SELECT status, COUNT(*) AS n FROM community_listings GROUP BY 1`)
		.all()
	expect(stored).toEqual([
		{ status: 'active', n: 12 },
		{ status: 'delisted', n: 12 },
	])

	for (const listingId of [...ids, 'missing']) {
		await getCommunityListingById(comparing, {
			listingId,
			includeDelisted: false,
		})
		await getCommunityListingAndArtifactPublicationById(comparing, {
			listingId,
			includeDelisted: false,
		})
		await getActiveCommunityListingWithPublisherUsername(comparing, {
			listingId,
		})
	}
	await getCommunityListingsByIds(comparing, {
		listingIds: [...ids, 'missing'],
		includeDelisted: false,
	})
	for (const ownerUserId of [...owners, 'missing']) {
		for (const kodyId of ['tool', 'tool-private', 'tool-deleted', 'missing']) {
			await getCommunityListingByOwnerAndKodyId(comparing, {
				ownerUserId,
				kodyId,
			})
		}
	}
	for (const afterId of [null, ids[5]!]) {
		await listActiveCommunityListingsWithoutLicense(comparing, {
			afterId,
			limit: 100,
		})
	}
	await listActiveCommunityListingsBehindPublished(comparing, { limit: 100 })
	await listFeaturedCommunityListings(comparing, { limit: 100 })
	for (const input of [
		{},
		{ excludeHiddenPackages: true },
		{ category: 'other' as const },
		{ query: 'tool helpers' },
		{ limit: 3, offset: 2 },
	]) {
		await listCommunityListingCandidates(comparing, {
			includeDelisted: false,
			limit: 100,
			...input,
		})
	}

	// Eight statement shapes filter on active listings.
	expect(compared).toHaveLength(25 * 3 + 1 + 12 + 2 + 1 + 1 + 5)
	for (const { query, rows, rowsOnMain } of compared) {
		expect({ query, rows }).toEqual({ query, rows: rowsOnMain })
	}
	// The comparison saw listings, in each kind of statement.
	const shapes = new Map<string, number>()
	for (const { query, rows } of compared) {
		shapes.set(query, (shapes.get(query) ?? 0) + rows.length)
	}
	expect(shapes.size).toBe(12)
	expect([...shapes.values()].every((rows) => rows > 0)).toBe(true)
	// Only the owner and kody id lookup is planned differently.
	const replanned = new Set<string>()
	for (const { query, params } of compared) {
		const planOnMain = plan(query.replaceAll(activeNow, activeOnMain), params)
		if (plan(query, params).join() !== planOnMain.join()) replanned.add(query)
	}
	expect(
		[...replanned].map((query) => /WHERE\s+(\S+ = \?)/.exec(query)?.[1]),
	).toEqual(['community_listings.owner_user_id = ?'])
})
