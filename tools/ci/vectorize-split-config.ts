/**
 * Generated-config handling for the decision 0047 Vectorize split. The
 * committed wrangler configs declare `CAPABILITY_VECTOR_INDEX_0..N-1` and the
 * `CAPABILITY_VECTOR_INDEX_LAYOUT` var. While the layout is `single` the split
 * bindings are dropped from the generated config, so no split index has to
 * exist; any other layout keeps them and deploy tooling ensures each index.
 */
type JsonRecord = Record<string, unknown>

/** Must match `vectorIndexSplitCount` in the worker's vector-index-resolver.ts. */
export const splitVectorIndexCount = 16

export const vectorIndexLayoutVar = 'CAPABILITY_VECTOR_INDEX_LAYOUT'
const vectorIndexLayouts = ['single', 'backfill', 'split'] as const
type VectorIndexLayout = (typeof vectorIndexLayouts)[number]
const splitBindingPattern = /^CAPABILITY_VECTOR_INDEX_(\d+)$/

function envRecord(config: JsonRecord, envName: string): JsonRecord {
	const envs = config.env as Record<string, JsonRecord> | undefined
	const env = envs?.[envName]
	if (!env || typeof env !== 'object') {
		throw new Error(`Generated config has no env.${envName}.`)
	}
	return env
}

function parseVectorIndexLayout(raw: unknown): VectorIndexLayout {
	if (raw === undefined || raw === '') return 'single'
	const layout = vectorIndexLayouts.find((candidate) => candidate === raw)
	if (!layout) {
		throw new Error(
			`${vectorIndexLayoutVar} must be one of ${vectorIndexLayouts.join(', ')}; got ${JSON.stringify(raw)}.`,
		)
	}
	return layout
}

function splitEntries(env: JsonRecord) {
	const vectorize = Array.isArray(env.vectorize)
		? (env.vectorize as Array<JsonRecord>)
		: []
	return vectorize.flatMap((entry) => {
		const match =
			typeof entry.binding === 'string'
				? splitBindingPattern.exec(entry.binding)
				: null
		return match ? [{ entry, shard: Number(match[1]) }] : []
	})
}

/**
 * Applies the layout to `env.<envName>` of a generated config. Returns the
 * split index names that must exist (empty for `single`). `layoutOverride`
 * replaces the committed var (preview label); `splitIndexName` renames each
 * split index (per-preview names).
 */
export function applyVectorIndexLayout(input: {
	config: JsonRecord
	envName: string
	layoutOverride?: string
	splitIndexName?: (shard: number) => string
}): { layout: VectorIndexLayout; splitIndexNames: Array<string> } {
	const env = envRecord(input.config, input.envName)
	const vars = (env.vars ?? {}) as JsonRecord
	const layout = parseVectorIndexLayout(
		input.layoutOverride || vars[vectorIndexLayoutVar],
	)
	env.vars = { ...vars, [vectorIndexLayoutVar]: layout }
	const entries = splitEntries(env)
	if (layout === 'single') {
		env.vectorize = (env.vectorize as Array<JsonRecord>).filter(
			(entry) => !entries.some((split) => split.entry === entry),
		)
		return { layout, splitIndexNames: [] }
	}
	if (entries.length === 0) {
		throw new Error(
			`${vectorIndexLayoutVar}=${layout} needs CAPABILITY_VECTOR_INDEX_<n> bindings in env.${input.envName}.vectorize.`,
		)
	}
	const splitIndexNames = entries.map(({ entry, shard }) => {
		if (input.splitIndexName) entry.index_name = input.splitIndexName(shard)
		if (typeof entry.index_name !== 'string' || !entry.index_name) {
			throw new Error(`${String(entry.binding)} has no index_name.`)
		}
		return entry.index_name
	})
	return { layout, splitIndexNames }
}

/**
 * Platform and runtime declare the same split bindings as the main worker and
 * must route with the same layout. Copies the main layout var and drops the
 * split bindings the main generated config dropped, so resource copying does
 * not demand bindings that a `single` layout intentionally removed.
 */
export function alignSplitVectorEntriesWithMain(input: {
	workerEnv: JsonRecord
	mainEnv: JsonRecord
}) {
	const mainVars = (input.mainEnv.vars ?? {}) as JsonRecord
	input.workerEnv.vars = {
		...((input.workerEnv.vars ?? {}) as JsonRecord),
		[vectorIndexLayoutVar]: parseVectorIndexLayout(
			mainVars[vectorIndexLayoutVar],
		),
	}
	const mainBindings = new Set(
		splitEntries(input.mainEnv).map(({ entry }) => entry.binding),
	)
	const workerSplit = splitEntries(input.workerEnv)
	if (workerSplit.length === 0) return
	input.workerEnv.vectorize = (
		input.workerEnv.vectorize as Array<JsonRecord>
	).filter((entry) =>
		workerSplit.every(
			(split) => split.entry !== entry || mainBindings.has(entry.binding),
		),
	)
}
