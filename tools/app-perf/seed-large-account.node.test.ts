import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import {
	buildPublishedCredentialNeedsKvKey,
	buildPublishedSourceManifestSnapshotKvKey,
	buildPublishedSourceSnapshotKvKey,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import {
	buildLargeAccountAppSql,
	buildLargeAccountBillingSql,
	buildLargeAccountBundleArtifactsKvEntries,
	largeAccountPackageSourceInfo,
	wranglerSeedStdio,
} from './seed-large-account.ts'

test('large account seed emits matching entity_sources rows and published KV snapshots', () => {
	const ownerId = 'owner-perf-test'
	const now = new Date('2026-12-01T00:00:00.000Z')
	const shape = {
		packages: 2,
		jobs: 0,
		runs: 0,
		ledger: 0,
		projections: 0,
	}
	const sql = buildLargeAccountAppSql({ ownerId, shape, now })
	const entries = buildLargeAccountBundleArtifactsKvEntries({
		ownerId,
		shape,
		now,
	})
	expect(entries).toHaveLength(6)
	for (let index = 0; index < shape.packages; index += 1) {
		const info = largeAccountPackageSourceInfo(ownerId, index)
		expect(entries).toContainEqual({
			key: buildPublishedCredentialNeedsKvKey(info),
			value: '[]',
		})
	}

	const info = largeAccountPackageSourceInfo(ownerId, 0)
	expect(sql).toContain('INSERT OR REPLACE INTO entity_sources')
	expect(sql).toContain(info.sourceId)
	expect(sql).toContain(info.publishedCommit)

	const sourceKey = buildPublishedSourceSnapshotKvKey({
		sourceId: info.sourceId,
		publishedCommit: info.publishedCommit,
	})
	const manifestKey = buildPublishedSourceManifestSnapshotKvKey({
		sourceId: info.sourceId,
		publishedCommit: info.publishedCommit,
	})
	const sourceEntry = entries.find((entry) => entry.key === sourceKey)
	const manifestEntry = entries.find((entry) => entry.key === manifestKey)
	expect(sourceEntry).toBeDefined()
	expect(manifestEntry).toBeDefined()

	const sourceSnapshot = JSON.parse(sourceEntry!.value) as {
		version: number
		sourceId: string
		publishedCommit: string
		manifestPath: string
		files: Record<string, string>
	}
	expect(sourceSnapshot.version).toBe(1)
	expect(sourceSnapshot.sourceId).toBe(info.sourceId)
	expect(sourceSnapshot.publishedCommit).toBe(info.publishedCommit)
	expect(sourceSnapshot.files['src/index.ts']).toContain('export default')

	const parsed = parseAuthoredPackageJson({
		content: sourceSnapshot.files[sourceSnapshot.manifestPath]!,
		manifestPath: sourceSnapshot.manifestPath,
		mode: 'published',
	})
	expect(parsed.kody.id).toBe(info.name)
	expect(parsed.exports['.']).toBe('./src/index.ts')

	const manifestSnapshot = JSON.parse(manifestEntry!.value) as {
		version: number
		manifestContent: string
	}
	expect(manifestSnapshot.version).toBe(1)
	expect(manifestSnapshot.manifestContent).toBe(
		sourceSnapshot.files[sourceSnapshot.manifestPath],
	)
})

test('large account billing seed applies to the schema with this month of attribution', () => {
	const ownerId = 'owner-perf-billing'
	const now = new Date('2026-12-04T12:00:00.000Z')
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(
		sqlite,
		new URL('../../packages/worker/migrations/', import.meta.url),
	)
	sqlite
		.prepare(
			`INSERT INTO orgs (id, slug, plan, created_at, updated_at)
			 VALUES (?, 'perf', 'free', ?, ?)`,
		)
		.run(ownerId, now.toISOString(), now.toISOString())
	const shape = { packages: 8, jobs: 0, runs: 0, ledger: 0, projections: 0 }
	sqlite.exec(buildLargeAccountBillingSql({ ownerId, shape, now }))

	expect(
		sqlite
			.prepare(
				'SELECT plan, stripe_credits_eligible AS eligible FROM orgs WHERE id = ?',
			)
			.get(ownerId),
	).toEqual({ plan: 'pro', eligible: 1 })
	const days = sqlite
		.prepare(
			'SELECT COUNT(DISTINCT day) AS days FROM usage_attribution_daily WHERE user_id = ?',
		)
		.get(ownerId) as { days: number }
	expect(days.days).toBe(4)
	const rollups = sqlite
		.prepare('SELECT COUNT(*) AS count FROM usage_rollups WHERE user_id = ?')
		.get(ownerId) as { count: number }
	expect(rollups.count).toBe(2)

	sqlite.exec(
		buildLargeAccountBillingSql({
			ownerId,
			shape: { ...shape, packages: 4 },
			now,
		}),
	)
	const packages = sqlite
		.prepare(
			'SELECT COUNT(DISTINCT package_id) AS count FROM usage_attribution_daily WHERE user_id = ?',
		)
		.get(ownerId) as { count: number }
	expect(packages.count).toBe(4 + 20 + 1)
})

test('late-month large-account billing SQL outgrows spawnSync maxBuffer of Wrangler JSON', () => {
	const sql = buildLargeAccountBillingSql({
		ownerId: 'owner-perf-buffer',
		shape: { packages: 200, jobs: 70, runs: 0, ledger: 0, projections: 0 },
		now: new Date('2026-12-31T12:00:00.000Z'),
	})
	const statements = sql.split(';').filter((part) => part.trim().length > 0)
	const wranglerStatementJson = JSON.stringify({
		results: [],
		success: true,
		meta: { duration: 0 },
	})
	// Compact JSON is a lower bound; Wrangler pretty-prints each statement.
	const minWranglerJsonBytes = statements.length * wranglerStatementJson.length
	expect(minWranglerJsonBytes).toBeGreaterThan(1024 * 1024)
})

test('wrangler seed stdio discards stdout larger than spawnSync maxBuffer', () => {
	const result = spawnSync(
		process.execPath,
		['-e', 'process.stdout.write("x".repeat(2 * 1024 * 1024))'],
		{ encoding: 'utf8', stdio: wranglerSeedStdio },
	)
	expect(result.status).toBe(0)
	expect(result.signal).toBeNull()
})
