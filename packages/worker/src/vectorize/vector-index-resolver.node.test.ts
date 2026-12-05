import type * as VectorNamespaceLimitAlertModule from './vector-namespace-limit-alert.ts'
import { expect, test, vi } from 'vitest'
import { reindexVectorCandidates } from './reindex-batches.ts'
import {
	deleteVectorsByIds,
	hasVectorIndex,
	upsertVectors,
	vectorIndexForRead,
	vectorIndexShard,
	vectorIndexSplitCount,
	vectorIndexesForWrite,
} from './vector-index-resolver.ts'
import { BUILTIN_VECTOR_NAMESPACE } from './vector-namespaces.ts'

const reportVectorUpsertFailure = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('./vector-namespace-limit-alert.ts', async (importOriginal) => ({
	...(await importOriginal<typeof VectorNamespaceLimitAlertModule>()),
	reportVectorUpsertFailure,
}))

type FakeIndex = {
	name: string
	upsert: ReturnType<typeof vi.fn>
	deleteByIds: ReturnType<typeof vi.fn>
}

function fakeIndex(name: string): FakeIndex {
	return {
		name,
		upsert: vi.fn(async () => {}),
		deleteByIds: vi.fn(async () => {}),
	}
}

function buildEnv(layout?: string) {
	const legacy = fakeIndex('legacy')
	const split = Array.from({ length: vectorIndexSplitCount }, (_, shard) =>
		fakeIndex(`split-${shard}`),
	)
	const env = {
		CAPABILITY_VECTOR_INDEX: legacy,
		...Object.fromEntries(
			split.map((index, shard) => [`CAPABILITY_VECTOR_INDEX_${shard}`, index]),
		),
		...(layout === undefined ? {} : { CAPABILITY_VECTOR_INDEX_LAYOUT: layout }),
	} as unknown as Env
	return { env, legacy, split }
}

function names(indexes: ReadonlyArray<unknown>) {
	return indexes.map((index) => (index as FakeIndex).name)
}

// 0x3a = 58, 58 % 16 = 10. 0xff = 255, 255 % 16 = 15.
const ownerA = '3a5b7c9d0e1f2a3b4c5d6e7f8a9b0c1d'
const ownerB = 'ff00112233445566778899aabbccddee'

test('owner namespaces route by first hex byte modulo the split count', () => {
	expect(vectorIndexSplitCount).toBe(16)
	expect(vectorIndexShard(ownerA)).toBe(10)
	expect(vectorIndexShard(ownerB)).toBe(15)
	expect(vectorIndexShard('00ffffff')).toBe(0)
	expect(vectorIndexShard('10ffffff')).toBe(0)
	expect(() => vectorIndexShard('user-1')).toThrow(/two lowercase hex/)
	expect(() => vectorIndexShard('AB12')).toThrow(/two lowercase hex/)
})

test('single layout (the default) resolves every namespace to the existing index', () => {
	for (const layout of [undefined, '', 'single']) {
		const { env } = buildEnv(layout)
		expect(hasVectorIndex(env)).toBe(true)
		expect(names([vectorIndexForRead(env, { namespace: ownerA })])).toEqual([
			'legacy',
		])
		expect(names(vectorIndexesForWrite(env, ownerA))).toEqual(['legacy'])
		expect(names(vectorIndexesForWrite(env, BUILTIN_VECTOR_NAMESPACE))).toEqual(
			['legacy'],
		)
	}
	expect(hasVectorIndex({} as Env)).toBe(false)
	expect(() => vectorIndexesForWrite({} as Env, ownerA)).toThrow(
		/binding is required/,
	)
	expect(
		() => buildEnv('sharded').env && hasVectorIndex(buildEnv('sharded').env),
	).toThrow(/must be one of single, backfill, split/)
})

test('split layout reads one index per search and duplicates builtins into every index', () => {
	const { env } = buildEnv('split')
	expect(names([vectorIndexForRead(env, { namespace: ownerA })])).toEqual([
		'split-10',
	])
	// Builtins come from the caller's own index, so a search stays on one index.
	expect(
		names([
			vectorIndexForRead(env, {
				namespace: BUILTIN_VECTOR_NAMESPACE,
				callerNamespace: ownerB,
			}),
		]),
	).toEqual(['split-15'])
	expect(
		names([vectorIndexForRead(env, { namespace: BUILTIN_VECTOR_NAMESPACE })]),
	).toEqual(['split-0'])
	expect(names(vectorIndexesForWrite(env, ownerA))).toEqual(['split-10'])
	expect(names(vectorIndexesForWrite(env, BUILTIN_VECTOR_NAMESPACE))).toEqual(
		Array.from(
			{ length: vectorIndexSplitCount },
			(_, shard) => `split-${shard}`,
		),
	)
	const { env: missing } = buildEnv('split')
	delete (missing as unknown as Record<string, unknown>)
		.CAPABILITY_VECTOR_INDEX_7
	expect(() => hasVectorIndex(missing)).toThrow(/CAPABILITY_VECTOR_INDEX_7/)
})

test('backfill reads the existing index and writes both sets so switch-on drops nothing', async () => {
	const { env, legacy, split } = buildEnv('backfill')
	expect(names([vectorIndexForRead(env, { namespace: ownerA })])).toEqual([
		'legacy',
	])
	await upsertVectors(env, [
		{ id: 'memory-1', values: [1], namespace: ownerA },
		{ id: 'builtin-1', values: [2], namespace: BUILTIN_VECTOR_NAMESPACE },
	])
	expect(legacy.upsert).toHaveBeenCalledTimes(1)
	expect(legacy.upsert.mock.calls[0]![0]).toHaveLength(2)
	expect(split[10]!.upsert.mock.calls[0]![0]).toEqual([
		{ id: 'memory-1', values: [1], namespace: ownerA },
		{ id: 'builtin-1', values: [2], namespace: BUILTIN_VECTOR_NAMESPACE },
	])
	for (const [shard, index] of split.entries()) {
		if (shard === 10) continue
		expect(index.upsert.mock.calls[0]![0]).toEqual([
			{ id: 'builtin-1', values: [2], namespace: BUILTIN_VECTOR_NAMESPACE },
		])
	}

	await deleteVectorsByIds(env, { ids: ['memory-1'], namespace: ownerA })
	expect(legacy.deleteByIds).toHaveBeenCalledWith(['memory-1'])
	expect(split[10]!.deleteByIds).toHaveBeenCalledWith(['memory-1'])
	expect(
		split.filter((index) => index.deleteByIds.mock.calls.length > 0),
	).toHaveLength(1)
})

test('forced reindex writes builtins into every split index and owners into their own', async () => {
	const { env, legacy, split } = buildEnv('split')
	const result = await reindexVectorCandidates({
		env,
		kind: 'test',
		force: true,
		candidates: [
			{
				id: 'cap-1',
				text: 'builtin',
				namespace: BUILTIN_VECTOR_NAMESPACE,
				metadata: {},
			},
			{ id: 'mem-1', text: 'memory', namespace: ownerB, metadata: {} },
		],
	})
	expect(result).toMatchObject({ upserted: 2 })
	expect(legacy.upsert).not.toHaveBeenCalled()
	for (const [shard, index] of split.entries()) {
		const ids = (index.upsert.mock.calls[0]![0] as Array<{ id: string }>).map(
			(vector) => vector.id,
		)
		expect(ids).toEqual(shard === 15 ? ['cap-1', 'mem-1'] : ['cap-1'])
	}
})

test('a failed upsert is reported for namespace-limit alerting and still throws', async () => {
	const { env, split } = buildEnv('split')
	const error = new Error('VECTOR_UPSERT_ERROR (code = 40024): namespace limit')
	split[10]!.upsert.mockRejectedValueOnce(error)
	await expect(
		upsertVectors(env, [{ id: 'memory-1', values: [1], namespace: ownerA }]),
	).rejects.toBe(error)
	expect(reportVectorUpsertFailure).toHaveBeenCalledWith({
		env,
		error,
		layout: 'split',
	})
})

test('backfill still writes the split index when the legacy index is out of namespaces', async () => {
	const { env, legacy, split } = buildEnv('backfill')
	const error = new Error('VECTOR_UPSERT_ERROR: namespace limit exceeded')
	legacy.upsert.mockRejectedValueOnce(error)
	await upsertVectors(env, [{ id: 'memory-1', values: [1], namespace: ownerA }])
	expect(split[10]!.upsert).toHaveBeenCalledWith([
		{ id: 'memory-1', values: [1], namespace: ownerA },
	])
	expect(reportVectorUpsertFailure).toHaveBeenCalledWith({
		env,
		error,
		layout: 'backfill',
	})

	const other = new Error('VECTOR_UPSERT_ERROR: dimension mismatch')
	legacy.upsert.mockRejectedValueOnce(other)
	await expect(
		upsertVectors(env, [{ id: 'memory-2', values: [1], namespace: ownerA }]),
	).rejects.toBe(other)
})
