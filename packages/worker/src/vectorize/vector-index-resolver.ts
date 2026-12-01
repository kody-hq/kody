import { BUILTIN_VECTOR_NAMESPACE } from './vector-namespaces.ts'

/**
 * The only way worker code picks a Vectorize index (decision 0047).
 *
 * `CAPABILITY_VECTOR_INDEX_LAYOUT` chooses the configured index set:
 *
 * - `single` (default): every namespace lives in `CAPABILITY_VECTOR_INDEX`.
 * - `backfill`: reads stay on `CAPABILITY_VECTOR_INDEX`; writes go to it and
 *   to the split set, so a forced reindex can fill the split set without
 *   search losing anything.
 * - `split`: reads and writes use `CAPABILITY_VECTOR_INDEX_0..N-1`. An owner
 *   namespace lives in index `firstHexByte(ownerId) % N`; `__kody_builtin__` is
 *   duplicated into every index.
 */
export const vectorIndexSplitCount = 16

const vectorIndexLayouts = ['single', 'backfill', 'split'] as const
export type VectorIndexLayout = (typeof vectorIndexLayouts)[number]

const legacyVectorIndexBinding = 'CAPABILITY_VECTOR_INDEX'

export function splitVectorIndexBinding(shard: number) {
	return `${legacyVectorIndexBinding}_${shard}`
}

function runtimeBindings(env: Env) {
	return env as unknown as Record<string, unknown>
}

export function readVectorIndexLayout(env: Env): VectorIndexLayout {
	const raw = runtimeBindings(env)['CAPABILITY_VECTOR_INDEX_LAYOUT']
	if (raw === undefined || raw === '') return 'single'
	const layout = vectorIndexLayouts.find((candidate) => candidate === raw)
	if (!layout) {
		throw new Error(
			`CAPABILITY_VECTOR_INDEX_LAYOUT must be one of ${vectorIndexLayouts.join(', ')}; got ${JSON.stringify(raw)}.`,
		)
	}
	return layout
}

/** First hex byte of the stable owner id, modulo the split count. */
export function vectorIndexShard(namespace: string): number {
	if (!/^[0-9a-f]{2}/.test(namespace)) {
		throw new Error(
			'Vector index routing needs a stable owner id that starts with two lowercase hex characters.',
		)
	}
	return Number.parseInt(namespace.slice(0, 2), 16) % vectorIndexSplitCount
}

type VectorIndexSet =
	| { kind: 'single'; index: VectorizeIndex }
	| { kind: 'split'; indexes: ReadonlyArray<VectorizeIndex> }

function singleIndexSet(env: Env): VectorIndexSet | null {
	const index = runtimeBindings(env)[legacyVectorIndexBinding]
	return index ? { kind: 'single', index: index as VectorizeIndex } : null
}

function splitIndexSet(env: Env): VectorIndexSet {
	const bindings = runtimeBindings(env)
	const indexes: Array<VectorizeIndex> = []
	for (let shard = 0; shard < vectorIndexSplitCount; shard += 1) {
		const index = bindings[splitVectorIndexBinding(shard)]
		if (!index) {
			throw new Error(
				`${splitVectorIndexBinding(shard)} binding is required when CAPABILITY_VECTOR_INDEX_LAYOUT is ${readVectorIndexLayout(env)}.`,
			)
		}
		indexes.push(index as VectorizeIndex)
	}
	return { kind: 'split', indexes }
}

function readIndexSet(env: Env): VectorIndexSet | null {
	return readVectorIndexLayout(env) === 'split'
		? splitIndexSet(env)
		: singleIndexSet(env)
}

function writeIndexSets(env: Env): Array<VectorIndexSet> {
	const layout = readVectorIndexLayout(env)
	const single = layout === 'split' ? null : singleIndexSet(env)
	const sets = single ? [single] : []
	if (layout !== 'single') sets.push(splitIndexSet(env))
	return sets
}

function indexesForNamespace(
	set: VectorIndexSet,
	namespace: string,
): ReadonlyArray<VectorizeIndex> {
	if (set.kind === 'single') return [set.index]
	if (namespace === BUILTIN_VECTOR_NAMESPACE) return set.indexes
	return [set.indexes[vectorIndexShard(namespace)]!]
}

/** True when the configured layout has a readable index. */
export function hasVectorIndex(env: Env): boolean {
	return readIndexSet(env) !== null
}

/**
 * The one index to query for `namespace`. Builtins are duplicated into every
 * split index, so a builtin read uses the caller's index when known and
 * index 0 otherwise: still one query either way.
 */
export function vectorIndexForRead(
	env: Env,
	input: { namespace: string; callerNamespace?: string | null },
): VectorizeIndex | null {
	const set = readIndexSet(env)
	if (!set) return null
	if (set.kind === 'single') return set.index
	if (input.namespace !== BUILTIN_VECTOR_NAMESPACE) {
		return set.indexes[vectorIndexShard(input.namespace)]!
	}
	return input.callerNamespace
		? set.indexes[vectorIndexShard(input.callerNamespace)]!
		: set.indexes[0]!
}

/** Every index that must hold `namespace` under the configured layout. */
export function vectorIndexesForWrite(
	env: Env,
	namespace: string,
): Array<VectorizeIndex> {
	const indexes = writeIndexSets(env).flatMap((set) =>
		indexesForNamespace(set, namespace),
	)
	if (indexes.length === 0) {
		throw new Error(
			'A capability vector index binding is required to write vectors.',
		)
	}
	return indexes
}

/**
 * Upserts each vector into every index its namespace resolves to. A failure
 * reports a namespace-limit alert when it is one, then rethrows. During
 * `backfill`, a full legacy index does not block the split write: the split
 * index is where that namespace is going. Remove when: the decision 0047
 * runbook's final step removes the `backfill` layout.
 */
export async function upsertVectors(
	env: Env,
	vectors: ReadonlyArray<VectorizeVector>,
): Promise<void> {
	const byIndex = new Map<VectorizeIndex, Array<VectorizeVector>>()
	for (const vector of vectors) {
		for (const index of vectorIndexesForWrite(env, vector.namespace ?? '')) {
			const batch = byIndex.get(index) ?? []
			batch.push(vector)
			byIndex.set(index, batch)
		}
	}
	for (const [index, batch] of byIndex) {
		try {
			await index.upsert(batch)
		} catch (error) {
			// Lazy so deploy tooling can import this module without the
			// `cloudflare:` runtime graph behind the ops alert.
			const { isVectorNamespaceLimitError, reportVectorUpsertFailure } =
				await import('./vector-namespace-limit-alert.ts')
			const layout = readVectorIndexLayout(env)
			await reportVectorUpsertFailure({ env, error, layout })
			const legacyIsFull =
				layout === 'backfill' &&
				index === runtimeBindings(env).CAPABILITY_VECTOR_INDEX &&
				isVectorNamespaceLimitError(error)
			if (!legacyIsFull) throw error
		}
	}
}

/** Deletes ids from every index that holds `namespace` under the layout. */
export async function deleteVectorsByIds(
	env: Env,
	input: { ids: ReadonlyArray<string>; namespace: string },
): Promise<void> {
	if (input.ids.length === 0) return
	for (const index of vectorIndexesForWrite(env, input.namespace)) {
		await index.deleteByIds([...input.ids])
	}
}
