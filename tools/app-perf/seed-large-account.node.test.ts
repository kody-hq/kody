import { expect, test } from 'vitest'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import {
	buildPublishedSourceManifestSnapshotKvKey,
	buildPublishedSourceSnapshotKvKey,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import {
	buildLargeAccountAppSql,
	buildLargeAccountBundleArtifactsKvEntries,
	largeAccountPackageSourceInfo,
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
	expect(entries).toHaveLength(4)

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
