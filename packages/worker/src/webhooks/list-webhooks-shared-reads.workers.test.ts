import { applyD1Migrations, type D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import {
	listEnablementsForInstance,
	listInstanceIdsWithLiveEnablement,
} from '#worker/enablements/repo.ts'
import {
	listEntitySourcesByIds,
	listEntitySourcesWithArtifactPublicationForUser,
} from '#worker/repo/entity-sources.ts'

test('D1 in the Workers runtime answers the two shared reads for 1,000 and 10,000 ids in one statement each, through an index', async () => {
	const db = env.APP_DB
	await applyD1Migrations(
		db,
		(env as Env & { TEST_MIGRATIONS: Array<D1Migration> }).TEST_MIGRATIONS,
	)
	const now = '2026-07-24T00:00:00.000Z'
	const owner = 'org-shared-reads'
	const other = 'org-shared-reads-other'
	// Ids as long as the real ones, so the one parameter is as large.
	const ids = Array.from(
		{ length: 10_000 },
		(_, index) =>
			`${String(index).padStart(8, '0')}-0000-4000-8000-5ead5ead5ead`,
	)
	const insertSource = db.prepare(
		`INSERT INTO entity_sources (id, user_id, entity_kind, entity_id, repo_id, published_commit, indexed_commit, serving_commit, manifest_path, source_root, created_at, updated_at, deleted_at)
		 VALUES (?, ?, 'package', ?, ?, ?, ?, ?, 'package.json', '/', ?, ?, ?)`,
	)
	const insertEnablement = db.prepare(
		`INSERT INTO enablements (id, org_id, package_id, trigger_kind, trigger_name, instance_id, enabler_user_id, state, origin, enabled_at, updated_at)
		 VALUES (?, ?, ?, 'webhook', 'events', ?, 'ada', ?, 'enabled', ?, ?)`,
	)
	const rows = ids.flatMap((id, index) => {
		const commit = String(index).padStart(40, '0')
		return [
			// Every seventh belongs to another owner, every fifth was deleted.
			insertSource.bind(
				id,
				index % 7 === 0 ? other : owner,
				`pkg-${id}`,
				`repo-${id}`,
				commit,
				commit,
				commit,
				now,
				now,
				index % 5 === 0 ? now : null,
			),
			...(index % 3 === 0
				? [
						insertEnablement.bind(
							`enb-${id}`,
							index % 11 === 0 ? other : owner,
							`pkg-${id}`,
							`whk-${id}`,
							index % 2 === 0 ? 'on' : 'off',
							now,
							now,
						),
					]
				: []),
		]
	})
	for (let start = 0; start < rows.length; start += 500)
		await db.batch(rows.slice(start, start + 500))

	const byId = (left: { id: string }, right: { id: string }) =>
		left.id.localeCompare(right.id)
	for (const size of [1_000, 10_000]) {
		const wanted = [...ids.slice(0, size), 'no-such-id']
		// D1 takes a string of at most 2,000,000 bytes.
		expect(JSON.stringify(wanted).length).toBeLessThan(500_000)

		const together = await listEntitySourcesWithArtifactPublicationForUser(db, {
			userId: owner,
			ids: wanted,
		})
		const before = (
			await listEntitySourcesByIds(db, wanted, {
				includeArtifactPublication: true,
			})
		).filter((row) => row.user_id === owner)
		// Not deleted (4 in 5) and this owner's (6 in 7).
		expect(together).toHaveLength(Math.round((size * 24) / 35))
		expect(together.toSorted(byId)).toStrictEqual(before.toSorted(byId))

		const instanceIds = wanted.map((id) => `whk-${id}`)
		const approved = await listInstanceIdsWithLiveEnablement({
			db,
			orgId: owner,
			triggerKind: 'webhook',
			instanceIds,
		})
		// One read per URL, as before, for a sample across the range.
		for (const instanceId of instanceIds.filter(
			(_, index) => index % (size / 50) === 0,
		)) {
			const enablements = await listEnablementsForInstance({
				db,
				orgId: owner,
				triggerKind: 'webhook',
				instanceId,
			})
			expect({ instanceId, approved: approved.has(instanceId) }).toEqual({
				instanceId,
				approved: enablements.length > 0,
			})
		}
		expect(approved.size).toBeGreaterThan(size / 10)
	}

	const plan = async (sql: string, ...values: Array<string>) =>
		(
			await db
				.prepare(`EXPLAIN QUERY PLAN ${sql}`)
				.bind(...values)
				.all<{ detail: string }>()
		).results.map((row) => row.detail)
	const idsJson = JSON.stringify(ids)
	const sources = await plan(
		`SELECT entity_sources.*,
		        (SELECT publication.transfer_id
		         FROM committed_org_transfer_artifact_publications publication
		         WHERE publication.source_id = entity_sources.id
		           AND publication.published_commit = entity_sources.published_commit
		        ) AS artifact_transfer_id
		 FROM entity_sources
		 WHERE entity_sources.id IN (SELECT value FROM json_each(?)) AND entity_sources.deleted_at IS NULL`,
		idsJson,
	)
	expect(sources.filter((detail) => detail.startsWith('SCAN'))).toEqual([
		'SCAN json_each VIRTUAL TABLE INDEX 1:',
	])
	expect(sources[0]).toBe(
		'SEARCH entity_sources USING INDEX sqlite_autoindex_entity_sources_1 (id=?)',
	)
	const approvals = await plan(
		`SELECT DISTINCT instance_id FROM enablements
		 WHERE org_id = ? AND trigger_kind = ? AND state <> 'off'
		   AND instance_id IN (SELECT value FROM json_each(?))`,
		owner,
		'webhook',
		idsJson,
	)
	expect(approvals.filter((detail) => detail.startsWith('SCAN'))).toEqual([
		'SCAN json_each VIRTUAL TABLE INDEX 1:',
	])
	expect(approvals[0]).toMatch(/^SEARCH enablements USING INDEX /)
}, 120_000)
