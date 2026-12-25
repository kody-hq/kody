import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import { mapEntitySourceRow } from '#worker/repo/entity-sources.ts'
import {
	buildPublishedSourceManifestSnapshotKvKey,
	loadPublishedSourceManifestSnapshot,
	loadPublishedSourceManifestSnapshots,
	persistPublishedSourceManifestSnapshot,
} from './published-runtime-artifacts.ts'

// `count` published sources of one owner, none of them stored yet.
function sourcesFor(owner: string, count: number) {
	return Array.from({ length: count }, (_, index) => {
		const commit = `${owner}-${index}`.padEnd(40, '0').slice(0, 40)
		return {
			...mapEntitySourceRow({
				id: `src-${owner}-${index}`,
				user_id: owner,
				entity_kind: 'package',
				entity_id: `pkg-${owner}-${index}`,
				repo_id: `repo-${owner}-${index}`,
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
}
type Source = ReturnType<typeof sourcesFor>[number]
const content = (source: Source, padding = '') =>
	JSON.stringify({ name: source.entity_id, padding })
const store = (source: Source, manifestContent = content(source)) =>
	persistPublishedSourceManifestSnapshot({
		env,
		userId: source.user_id,
		source,
		snapshot: { manifestContent },
	})
// The read each manifest had before, and still has when the bulk read has
// no answer for it.
const single = async (source: Source) =>
	(
		await loadPublishedSourceManifestSnapshot({
			env,
			userId: source.user_id,
			source,
		})
	)?.manifestContent
const key = (source: Source) =>
	buildPublishedSourceManifestSnapshotKvKey({
		sourceId: source.id,
		publishedCommit: source.published_commit!,
	})

test('the Workers runtime answers many stored manifests from bulk reads of at most 100 keys', async () => {
	const sources = sourcesFor('org-bulk-read', 121)
	// The last one was never stored.
	const stored = sources.slice(0, -1)
	await Promise.all(stored.map((source) => store(source)))

	const snapshots = await loadPublishedSourceManifestSnapshots({ env, sources })
	expect(
		[...snapshots].map(([sourceId, snapshot]) => [
			sourceId,
			snapshot.manifestContent,
		]),
	).toEqual(
		expect.arrayContaining(
			stored.map((source) => [source.id, content(source)]),
		),
	)
	expect(snapshots.size).toBe(stored.length)
})

test('the Workers runtime refuses a bulk read of more than 100 keys, of more than 25 MB, or with a value that is not JSON', async () => {
	const kv = env.BUNDLE_ARTIFACTS_KV
	await expect(
		kv.get(
			Array.from({ length: 101 }, (_, index) => `no-such-key-${index}`),
			'json',
		),
	).rejects.toThrow('maximum of 100 keys')
	// 100 keys are one read, and a key that is not stored answers null.
	const hundred = await kv.get(
		Array.from({ length: 100 }, (_, index) => `no-such-key-${index}`),
		'json',
	)
	expect([...hundred.values()]).toEqual(Array.from({ length: 100 }, () => null))

	const large = sourcesFor('org-bulk-large', 4)
	// Each is stored whole, and three of them together pass 25 MB.
	await Promise.all(
		large
			.slice(0, 3)
			.map((source) => store(source, content(source, 'x'.repeat(9_000_000)))),
	)
	await store(large[3]!)
	await expect(kv.get(large.map(key), 'json')).rejects.toThrow('25MB')
	// The bulk read of the four has no answer, and each single read still has.
	expect(
		(await loadPublishedSourceManifestSnapshots({ env, sources: large })).size,
	).toBe(0)
	expect(await single(large[3]!)).toBe(content(large[3]!))
	expect(await single(large[0]!)).toHaveLength(
		content(large[0]!, 'x'.repeat(9_000_000)).length,
	)

	const mixed = sourcesFor('org-bulk-not-json', 3)
	await Promise.all(mixed.map((source) => store(source)))
	await kv.put(key(mixed[1]!), 'not json')
	await expect(kv.get(mixed.map(key), 'json')).rejects.toThrow('non-json value')
	expect(
		(await loadPublishedSourceManifestSnapshots({ env, sources: mixed })).size,
	).toBe(0)
	expect(await single(mixed[0]!)).toBe(content(mixed[0]!))
	expect(await single(mixed[2]!)).toBe(content(mixed[2]!))
})

test('a manifest stored in parts is left to its single read, beside the ones the bulk read answers', async () => {
	const sources = sourcesFor('org-bulk-parts', 3)
	await Promise.all(sources.slice(0, 2).map((source) => store(source)))
	// Past one KV value: stored as parts behind a small pointer.
	const big = content(sources[2]!, 'x'.repeat(26 * 1024 * 1024))
	await store(sources[2]!, big)
	expect(
		(await env.BUNDLE_ARTIFACTS_KV.get(key(sources[2]!), 'text'))!.length,
	).toBeLessThan(1024)

	const snapshots = await loadPublishedSourceManifestSnapshots({ env, sources })
	expect([...snapshots.keys()].toSorted()).toEqual(
		sources.slice(0, 2).map((source) => source.id),
	)
	expect(await single(sources[2]!)).toHaveLength(big.length)
})

test('a bulk read that fails once answers nothing that time and everything the next', async () => {
	const sources = sourcesFor('org-bulk-transient', 5)
	await Promise.all(sources.map((source) => store(source)))
	const kv = env.BUNDLE_ARTIFACTS_KV
	let failures = 1
	const flaky = {
		...env,
		BUNDLE_ARTIFACTS_KV: new Proxy(kv, {
			get(target, prop) {
				const value = Reflect.get(target, prop, target) as unknown
				if (typeof value !== 'function') return value
				if (prop !== 'get') return value.bind(target) as unknown
				return (keys: string | Array<string>, type: 'json') => {
					if (Array.isArray(keys) && failures-- > 0)
						return Promise.reject(new Error('KV is unavailable'))
					return target.get(keys as string, type)
				}
			},
		}),
	} as Env
	expect(
		(await loadPublishedSourceManifestSnapshots({ env: flaky, sources })).size,
	).toBe(0)
	expect(
		[
			...(await loadPublishedSourceManifestSnapshots({ env: flaky, sources })),
		].map(([sourceId, snapshot]) => [sourceId, snapshot.manifestContent]),
	).toEqual(sources.map((source) => [source.id, content(source)]))
})
