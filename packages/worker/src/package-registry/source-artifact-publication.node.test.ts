import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { loadManifestsForSavedPackages } from '#worker/package-invocations/saved-package-manifest-discovery.ts'
import { writePublishedSourceSnapshot } from '#worker/package-runtime/published-runtime-artifacts.ts'
import { readEntitySourceById } from '#worker/repo/entity-sources.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import {
	loadPackageManifestBySourceId,
	loadPackageSourceRowForUser,
	loadServingPackageManifestBySourceId,
} from './source.ts'
import type { SavedPackageRecord } from './types.ts'

const from = ownerIdFromStored('owner-from')
const to = ownerIdFromStored('owner-to')
const now = '2026-12-01T00:00:00.000Z'
const publicationLookup =
	'SELECT transfer_id FROM committed_org_transfer_artifact_publications'

let sqlite: DatabaseSync

beforeEach(() => {
	sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	sqlite.exec('PRAGMA foreign_keys = OFF')
})

afterEach(() => sqlite.close())

function setup() {
	const queries: Array<string> = []
	const { kv } = createMemoryKvNamespace()
	const env = {
		APP_DB: createD1FromSqlite(sqlite, { queries }),
		BUNDLE_ARTIFACTS_KV: kv,
	} as unknown as Env
	return { env, queries, baseUrl: 'https://heykody.dev' }
}

function insertSource(input: {
	id: string
	userId: OwnerId
	publishedCommit: string
	servingCommit?: string
}) {
	sqlite
		.prepare(
			`INSERT INTO entity_sources (
				id, user_id, entity_kind, entity_id, repo_id, published_commit,
				serving_commit, manifest_path, source_root, created_at, updated_at
			) VALUES (?, ?, 'package', ?, ?, ?, ?, 'package.json', '/', ?, ?)`,
		)
		.run(
			input.id,
			input.userId,
			`package-${input.id}`,
			`repo-${input.id}`,
			input.publishedCommit,
			input.servingCommit ?? null,
			now,
			now,
		)
}

function insertPublication(input: {
	sourceId: string
	commit: string
	transferId: string
	state?: 'staging' | 'committed'
}) {
	sqlite
		.prepare(
			`INSERT INTO org_transfer_staging (
				transfer_id, source_owner_id, target_owner_id, fingerprint,
				storage_ids_json, expires_at_ms, state
			) VALUES (?, ?, ?, 'fingerprint', '[]', 1000, ?)`,
		)
		.run(input.transferId, from, to, input.state ?? 'committed')
	sqlite
		.prepare('INSERT INTO org_transfer_artifact_publications VALUES (?, ?, ?)')
		.run(input.sourceId, input.commit, input.transferId)
}

/** Stores the manifest a read of this commit should find, under its own key. */
async function writeCopy(
	env: Env,
	input: { id: string; commit: string; description: string; transfer?: string },
) {
	await writePublishedSourceSnapshot({
		env,
		source: {
			id: input.id,
			user_id: from,
			entity_kind: 'package',
			entity_id: `package-${input.id}`,
			repo_id: `repo-${input.id}`,
			published_commit: input.commit,
			indexed_commit: null,
			manifest_path: 'package.json',
			source_root: '/',
			last_external_check_at: null,
			external_check_until: null,
			created_at: now,
			updated_at: now,
		} satisfies EntitySourceRow,
		files: {
			'package.json': JSON.stringify({
				name: `@owner/${input.id}`,
				exports: { '.': './index.js' },
				kody: { id: input.id, description: input.description },
			}),
		},
		...(input.transfer
			? { transfer: { id: input.transfer, createdAt: now } }
			: {}),
	})
}

test('a published manifest is read without a separate publication lookup', async () => {
	const { env, queries, baseUrl } = setup()
	insertSource({ id: 'normal', userId: to, publishedCommit: 'c1' })
	await writeCopy(env, { id: 'normal', commit: 'c1', description: 'published' })

	const { manifest } = await loadPackageManifestBySourceId({
		env,
		baseUrl,
		userId: to,
		sourceId: 'normal',
	})

	expect(manifest.kody.description).toBe('published')
	expect(queries).toHaveLength(1)
})

test('a package transferred at the same commit reads the transferred copy once the transfer commits', async () => {
	const { env, queries, baseUrl } = setup()
	insertSource({ id: 'moved', userId: from, publishedCommit: 'c1' })
	await writeCopy(env, { id: 'moved', commit: 'c1', description: 'original' })
	await writeCopy(env, {
		id: 'moved',
		commit: 'c1',
		description: 'transferred',
		transfer: 'transfer-1',
	})
	insertPublication({
		sourceId: 'moved',
		commit: 'c1',
		transferId: 'transfer-1',
		state: 'staging',
	})
	const load = async (userId: OwnerId) =>
		(
			await loadPackageManifestBySourceId({
				env,
				baseUrl,
				userId,
				sourceId: 'moved',
			})
		).manifest.kody.description

	expect(await load(from)).toBe('original')

	sqlite.exec(`
		BEGIN;
		UPDATE org_transfer_staging SET state = 'committed';
		UPDATE entity_sources SET user_id = 'owner-to' WHERE id = 'moved';
		COMMIT;
	`)
	queries.length = 0

	expect(await load(to)).toBe('transferred')
	expect(queries).toHaveLength(1)
	await expect(load(from)).rejects.toThrow('was not found')
})

test('a serving or pinned commit that differs from the row looks up its own publication', async () => {
	const { env, queries, baseUrl } = setup()
	insertSource({
		id: 'split',
		userId: to,
		publishedCommit: 'c2',
		servingCommit: 'c1',
	})
	insertPublication({ sourceId: 'split', commit: 'c1', transferId: 't-old' })
	await writeCopy(env, { id: 'split', commit: 'c1', description: 'original' })
	await writeCopy(env, {
		id: 'split',
		commit: 'c1',
		description: 'transferred',
		transfer: 't-old',
	})
	await writeCopy(env, { id: 'split', commit: 'c0', description: 'pinned' })
	const input = { env, baseUrl, userId: to, sourceId: 'split' }

	// The row speaks only for its published commit.
	const row = await readEntitySourceById(env.APP_DB, 'split')
	expect(row?.artifactPublication).toEqual({
		publishedCommit: 'c2',
		transferId: null,
	})
	queries.length = 0

	const serving = await loadServingPackageManifestBySourceId(input)
	expect(serving.manifest.kody.description).toBe('transferred')
	const pinned = await loadPackageManifestBySourceId({ ...input, commit: 'c0' })
	expect(pinned.manifest.kody.description).toBe('pinned')
	expect(
		queries.filter((query) => query.startsWith(publicationLookup)),
	).toHaveLength(2)
})

test('scanning many packages reads their sources and publications in one statement', async () => {
	const { env, queries } = setup()
	const ids = Array.from({ length: 12 }, (_, index) => `scan-${index}`)
	for (const [index, id] of ids.entries()) {
		insertSource({ id, userId: to, publishedCommit: 'c1' })
		await writeCopy(env, { id, commit: 'c1', description: 'original' })
		if (index % 3) continue
		insertPublication({ sourceId: id, commit: 'c1', transferId: `t-${id}` })
		await writeCopy(env, {
			id,
			commit: 'c1',
			description: 'transferred',
			transfer: `t-${id}`,
		})
	}

	const loaded = await loadManifestsForSavedPackages({
		env,
		userId: to,
		savedPackages: ids.map(
			(id) => ({ id, sourceId: id }) as SavedPackageRecord,
		),
	})

	expect(
		loaded.map((result) =>
			result.status === 'fulfilled'
				? result.value.manifest.kody.description
				: String(result.reason),
		),
	).toEqual(ids.map((_, index) => (index % 3 ? 'original' : 'transferred')))
	expect(queries).toHaveLength(1)
})

test('source rows loaded together for different owners carry their publications', async () => {
	const { env, queries } = setup()
	insertSource({ id: 'theirs', userId: from, publishedCommit: 'c1' })
	insertSource({ id: 'ours', userId: to, publishedCommit: 'c1' })
	insertPublication({ sourceId: 'ours', commit: 'c1', transferId: 't-ours' })

	const rows = await Promise.all([
		loadPackageSourceRowForUser({ env, userId: from, sourceId: 'theirs' }),
		loadPackageSourceRowForUser({ env, userId: to, sourceId: 'ours' }),
	])

	expect(rows.map((row) => row.artifactPublication)).toEqual([
		{ publishedCommit: 'c1', transferId: null },
		{ publishedCommit: 'c1', transferId: 't-ours' },
	])
	expect(queries).toHaveLength(1)
})
