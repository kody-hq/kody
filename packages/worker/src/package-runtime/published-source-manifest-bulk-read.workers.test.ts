import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import { mapEntitySourceRow } from '#worker/repo/entity-sources.ts'
import {
	loadPublishedSourceManifestSnapshots,
	persistPublishedSourceManifestSnapshot,
} from './published-runtime-artifacts.ts'

test('the Workers runtime answers many stored manifests from bulk reads of at most 100 keys', async () => {
	const sources = Array.from({ length: 121 }, (_, index) => {
		const commit = `bulk-${index}`.padEnd(40, '0')
		return {
			...mapEntitySourceRow({
				id: `src-bulk-read-${index}`,
				user_id: 'org-bulk-read',
				entity_kind: 'package',
				entity_id: `pkg-bulk-read-${index}`,
				repo_id: `repo-bulk-read-${index}`,
				published_commit: commit,
				serving_commit: commit,
				manifest_path: 'package.json',
				source_root: '/',
				created_at: '2026-07-24T00:00:00.000Z',
				updated_at: '2026-07-24T00:00:00.000Z',
			}),
			artifactPublication: { publishedCommit: commit, transferId: null },
		}
	})
	// The last one was never stored.
	const stored = sources.slice(0, -1)
	await Promise.all(
		stored.map((source) =>
			persistPublishedSourceManifestSnapshot({
				env,
				userId: source.user_id,
				source,
				snapshot: { manifestContent: `{"name":"${source.entity_id}"}` },
			}),
		),
	)

	const snapshots = await loadPublishedSourceManifestSnapshots({ env, sources })
	expect(
		[...snapshots].map(([sourceId, snapshot]) => [
			sourceId,
			snapshot.manifestContent,
		]),
	).toEqual(
		expect.arrayContaining(
			stored.map((source) => [source.id, `{"name":"${source.entity_id}"}`]),
		),
	)
	expect(snapshots.size).toBe(stored.length)
})
