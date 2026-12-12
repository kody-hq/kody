import {
	ownerIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { env } from 'cloudflare:workers'
import { applyD1Migrations, type D1Migration } from 'cloudflare:test'
import { expect, test } from 'vitest'
import { ensureOrgsTestSchema } from '#worker/orgs/orgs-test-schema.ts'
import {
	listActivePackagePreviews,
	reservePackagePreview,
} from '#worker/package-previews/repo.ts'
import { ensureSoftDeleteTestColumns } from '#worker/soft-delete/test-schema.ts'
import {
	insertSavedPackage,
	listSavedPackagesByUserId,
	searchSavedPackagesByUserId,
} from './repo.ts'

const userId = ownerIdFromStored('search-user-1')
const otherUserId = ownerIdFromStored('search-user-2')

async function ensureSchema(db: D1Database) {
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS saved_packages (
				id TEXT PRIMARY KEY NOT NULL,
				user_id TEXT NOT NULL,
				name TEXT NOT NULL,
				kody_id TEXT NOT NULL,
				description TEXT NOT NULL,
				tags_json TEXT NOT NULL DEFAULT '[]',
				search_text TEXT,
				source_id TEXT NOT NULL,
				has_app INTEGER NOT NULL DEFAULT 0 CHECK (has_app IN (0, 1)),
				has_skills INTEGER NOT NULL DEFAULT 0 CHECK (has_skills IN (0, 1)),
				hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
				is_private INTEGER NOT NULL DEFAULT 1 CHECK (is_private IN (0, 1)),
				is_internet_visible INTEGER NOT NULL DEFAULT 0,
				locked_at TEXT,
				deleting_at TEXT,
				codemods_opted_out_at TEXT,
				redirect_page_to_app INTEGER NOT NULL DEFAULT 0,
				created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
				updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
			)`,
		)
		.run()
	for (const column of [
		'is_private INTEGER NOT NULL DEFAULT 1',
		'is_internet_visible INTEGER NOT NULL DEFAULT 0',
		'locked_at TEXT',
		'codemods_opted_out_at TEXT',
		'redirect_page_to_app INTEGER NOT NULL DEFAULT 0',
	]) {
		try {
			await db.prepare(`ALTER TABLE saved_packages ADD COLUMN ${column}`).run()
		} catch {
			// Column already present on newer schemas.
		}
	}
	await db
		.prepare(
			`CREATE TABLE IF NOT EXISTS package_owner_redirects (
				old_owner_id TEXT NOT NULL,
				old_slug TEXT NOT NULL,
				package_id TEXT NOT NULL,
				transfer_id TEXT NOT NULL,
				created_at TEXT NOT NULL,
				PRIMARY KEY (old_owner_id, old_slug)
			)`,
		)
		.run()
	await db
		.prepare(`DELETE FROM saved_packages WHERE user_id IN (?, ?)`)
		.bind(userId, otherUserId)
		.run()
	await ensureSoftDeleteTestColumns(db)
}

function buildRow(input: {
	id: string
	userId?: OwnerId
	name: string
	kodyId: string
	description?: string
	tags?: Array<string>
	searchText?: string | null
	hasApp?: boolean
	createdAt: string
	updatedAt: string
}) {
	return {
		id: input.id,
		user_id: input.userId ?? userId,
		name: input.name,
		kody_id: input.kodyId,
		description: input.description ?? '',
		tags_json: JSON.stringify(input.tags ?? []),
		search_text: input.searchText ?? null,
		source_id: `source-${input.id}`,
		has_app: input.hasApp ? (1 as const) : (0 as const),
		has_skills: 0 as const,
		hidden: 0 as const,
		is_private: 0 as const,
		created_at: input.createdAt,
		updated_at: input.updatedAt,
	}
}

type SearchInput = Omit<
	Parameters<typeof searchSavedPackagesByUserId>[1],
	'userId' | 'limit' | 'offset'
> & { limit?: number; offset?: number }

test('searchSavedPackagesByUserId scopes, sorts, queries, filters, and pages', async () => {
	await ensureSchema(env.APP_DB)
	for (const row of [
		buildRow({
			id: 'search-pkg-a',
			name: '@user/alpha-dashboard',
			kodyId: 'alpha-dashboard',
			description: 'Dashboard app for metrics',
			tags: ['dashboard', 'metrics'],
			hasApp: true,
			createdAt: '2026-01-03T00:00:00.000Z',
			updatedAt: '2026-01-05T00:00:00.000Z',
		}),
		buildRow({
			id: 'search-pkg-b',
			name: '@user/beta-notifier',
			kodyId: 'beta-notifier',
			description: 'Sends notification emails',
			searchText: 'email digest 100% coverage',
			createdAt: '2026-01-01T00:00:00.000Z',
			updatedAt: '2026-01-06T00:00:00.000Z',
		}),
		buildRow({
			id: 'search-pkg-c',
			name: '@user/gamma-sync',
			kodyId: 'gamma-sync',
			description: 'Syncs calendars',
			tags: ['calendar'],
			createdAt: '2026-01-02T00:00:00.000Z',
			updatedAt: '2026-01-04T00:00:00.000Z',
		}),
		buildRow({
			id: 'search-pkg-other',
			userId: otherUserId,
			name: '@other/alpha-dashboard',
			kodyId: 'alpha-dashboard',
			description: 'Dashboard app for metrics',
			createdAt: '2026-01-01T00:00:00.000Z',
			updatedAt: '2026-01-07T00:00:00.000Z',
		}),
	]) {
		await insertSavedPackage(env.APP_DB, row)
	}

	const cases: Array<[input: SearchInput, total: number, ids: Array<string>]> =
		[
			[{}, 3, ['search-pkg-b', 'search-pkg-a', 'search-pkg-c']],
			[
				{ sort: 'created' },
				3,
				['search-pkg-a', 'search-pkg-c', 'search-pkg-b'],
			],
			[{ sort: 'name' }, 3, ['search-pkg-a', 'search-pkg-b', 'search-pkg-c']],
			[{ query: 'ALPHA-DASH' }, 1, ['search-pkg-a']],
			[{ query: 'digest' }, 1, ['search-pkg-b']],
			[{ query: 'calendar' }, 1, ['search-pkg-c']],
			[{ query: '100%' }, 1, ['search-pkg-b']],
			[{ query: '%' }, 1, ['search-pkg-b']],
			[{ hasApp: true }, 1, ['search-pkg-a']],
			[{ hasApp: false }, 2, ['search-pkg-b', 'search-pkg-c']],
			[{ limit: 2, offset: 2 }, 3, ['search-pkg-c']],
		]
	for (const [input, total, ids] of cases) {
		const result = await searchSavedPackagesByUserId(env.APP_DB, {
			userId,
			limit: 10,
			offset: 0,
			...input,
		})
		expect({
			input,
			total: result.total,
			ids: result.items.map((i) => i.id),
		}).toEqual({ input, total, ids })
	}
})

test('active previews are not discoverable in package lists or search', async () => {
	const db = env.APP_DB
	const { TEST_MIGRATIONS } = env as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
	}
	await ensureSchema(db)
	await ensureOrgsTestSchema(db)
	await db
		.prepare(
			'CREATE TABLE IF NOT EXISTS entity_sources (id TEXT PRIMARY KEY, serving_commit TEXT)',
		)
		.run()
	await applyD1Migrations(
		db,
		TEST_MIGRATIONS.filter(({ name }) => /^(0247|0401|0402)-/.test(name)),
	)
	const now = Date.now()
	const stamp = new Date(now).toISOString()
	await db
		.prepare(
			'INSERT INTO orgs (id, slug, created_at, updated_at) VALUES (?, ?, ?, ?)',
		)
		.bind(userId, userId, stamp, stamp)
		.run()
	const live = buildRow({
		id: 'live-site',
		name: '@user/live-site',
		kodyId: 'live-site',
		hasApp: true,
		createdAt: stamp,
		updatedAt: stamp,
	})
	await insertSavedPackage(db, live)
	for (const source of [
		null,
		{ packageId: live.id, sourceId: live.source_id },
	]) {
		const destinationLeaf = source ? 'live-site' : 'unlisted-preview'
		await reservePackagePreview({
			db,
			id: `preview-${destinationLeaf}`,
			orgId: userId,
			creatorUserId: 'publisher',
			source,
			destinationLeaf,
			hostLabel: `p-${destinationLeaf}--test`,
			kind: 'static',
			now,
		})
	}
	expect(
		await listActivePackagePreviews({ db, orgId: userId, now }),
	).toHaveLength(2)
	expect(
		(await listSavedPackagesByUserId(db, { userId })).map(({ id }) => id),
	).toEqual([live.id])
	const search = (query: string) =>
		searchSavedPackagesByUserId(db, { userId, query, limit: 10, offset: 0 })
	expect(await search('unlisted-preview')).toEqual({ total: 0, items: [] })
	expect(await search('live-site')).toMatchObject({
		total: 1,
		items: [{ id: live.id }],
	})
})
