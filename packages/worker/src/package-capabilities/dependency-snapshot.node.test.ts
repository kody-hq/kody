import { expect, test } from 'vitest'
import {
	canonicalizeDependencySnapshot,
	parseDependencySnapshotJson,
	sameDependencySnapshotPin,
	serializeDependencySnapshot,
} from './dependency-snapshot.ts'

test('serialize round-trips and sorts dependencies', () => {
	const snapshot = canonicalizeDependencySnapshot({
		version: 1,
		root: {
			packageId: 'pkg-root',
			kodyId: 'root',
			sourceId: 'src-root',
			publishedCommit: 'commit-root',
		},
		dependencies: [
			{
				sourceId: 'src-b',
				publishedCommit: 'commit-b',
				kodyId: 'b',
				packageId: 'pkg-b',
				transitive: true,
			},
			{
				sourceId: 'src-a',
				publishedCommit: 'commit-a',
				kodyId: 'a',
				packageId: 'pkg-a',
				packageName: '@user/a',
			},
		],
	})
	const json = serializeDependencySnapshot(snapshot)
	const parsed = parseDependencySnapshotJson(json)
	expect(parsed).toEqual(snapshot)
	expect(parsed?.dependencies.map((dependency) => dependency.kodyId)).toEqual([
		'a',
		'b',
	])
})

test('review declarations round-trip without changing the serving pin identity', () => {
	const snapshot = canonicalizeDependencySnapshot({
		version: 1,
		root: {
			packageId: 'pkg-root',
			kodyId: 'root',
			sourceId: 'src-root',
			publishedCommit: 'commit-root',
		},
		dependencies: [],
	})
	const reviewDeclarations = {
		unboundNeeds: [
			{ needKey: 'archived', description: 'An approved need', via: ['root'] },
		],
		manifestFields: [],
	}
	const json = serializeDependencySnapshot({ ...snapshot, reviewDeclarations })
	expect(parseDependencySnapshotJson(json)?.reviewDeclarations).toEqual(
		reviewDeclarations,
	)
	expect(sameDependencySnapshotPin(json, snapshot)).toBe(true)
	expect(
		sameDependencySnapshotPin(json, {
			...snapshot,
			root: { ...snapshot.root, publishedCommit: 'other-commit' },
		}),
	).toBe(false)
})
