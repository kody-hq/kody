/**
 * Generate the decision 0047 split bindings only for an explicit opt-in.
 */
type JsonRecord = Record<string, unknown>

export const splitVectorIndexCount = 16

export const vectorIndexLayoutVar = 'CAPABILITY_VECTOR_INDEX_LAYOUT'
const vectorIndexLayouts = ['single', 'backfill', 'split'] as const
type VectorIndexLayout = (typeof vectorIndexLayouts)[number]
const indexBinding = 'CAPABILITY_VECTOR_INDEX'
const splitBindingPattern = /^CAPABILITY_VECTOR_INDEX_\d+$/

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

function vectorEntries(env: JsonRecord) {
	return (env.vectorize ?? []) as Array<JsonRecord>
}

function isSplitEntry(entry: JsonRecord) {
	return (
		typeof entry.binding === 'string' && splitBindingPattern.test(entry.binding)
	)
}

/**
 * Applies the layout to `env.<envName>` of a generated config. Returns the
 * split index names that must exist (empty for `single`). `layoutOverride`
 * replaces the committed var (preview label); `splitIndexName` names each
 * split index when the default suffix is not suitable.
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
	const entries = vectorEntries(env).filter((entry) => !isSplitEntry(entry))
	env.vectorize = entries
	if (layout === 'single') return { layout, splitIndexNames: [] }
	const primaryName = entries.find(
		(entry) => entry.binding === indexBinding,
	)?.index_name
	if (typeof primaryName !== 'string' || !primaryName) {
		throw new Error(
			`${vectorIndexLayoutVar}=${layout} needs a named ${indexBinding} binding in env.${input.envName}.vectorize.`,
		)
	}
	const splitIndexNames = Array.from(
		{ length: splitVectorIndexCount },
		(_, shard) => {
			const indexName =
				input.splitIndexName?.(shard) ?? `${primaryName}-${shard}`
			entries.push({
				binding: `${indexBinding}_${shard}`,
				index_name: indexName,
			})
			return indexName
		},
	)
	return { layout, splitIndexNames }
}

/**
 * Platform and runtime route to the same index layout as the origin.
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
	input.workerEnv.vectorize = [
		...vectorEntries(input.workerEnv).filter((entry) => !isSplitEntry(entry)),
		...vectorEntries(input.mainEnv)
			.filter(isSplitEntry)
			.map((entry) => ({ ...entry })),
	]
}
