import { readFile } from 'node:fs/promises'
import { expect, test } from 'vitest'
import { parseJsonc } from './resource-utils.ts'
import {
	alignSplitVectorEntriesWithMain,
	applyVectorIndexLayout,
	splitVectorIndexCount,
	vectorIndexLayoutVar,
} from './vectorize-split-config.ts'

type JsonRecord = Record<string, unknown>

const workerConfigPaths = [
	'packages/worker/wrangler.jsonc',
	'packages/runtime-worker/wrangler.jsonc',
	'packages/platform-worker/wrangler.jsonc',
]
const expectedSplitBindings = Array.from(
	{ length: splitVectorIndexCount },
	(_, shard) => `CAPABILITY_VECTOR_INDEX_${shard}`,
)

function splitBindings(env: JsonRecord | undefined) {
	return ((env?.vectorize ?? []) as Array<JsonRecord>)
		.map((entry) => String(entry.binding))
		.filter((binding) => /^CAPABILITY_VECTOR_INDEX_\d+$/.test(binding))
}

function generatedConfig(layout?: string): JsonRecord {
	return {
		env: {
			preview: {
				vars: layout === undefined ? {} : { [vectorIndexLayoutVar]: layout },
				vectorize: [{ binding: 'CAPABILITY_VECTOR_INDEX', index_name: 'main' }],
			},
		},
	}
}

function previewEnv(config: JsonRecord) {
	return (config.env as Record<string, JsonRecord>).preview!
}

test('every committed worker config declares only the active Vectorize binding', async () => {
	for (const configPath of workerConfigPaths) {
		const config = parseJsonc<{ env: Record<string, JsonRecord> }>(
			await readFile(configPath, 'utf8'),
		)
		for (const envName of ['production', 'preview']) {
			const vectorize = config.env[envName]?.vectorize as Array<JsonRecord>
			expect
				.soft(vectorize.map(({ binding }) => binding))
				.toEqual(['CAPABILITY_VECTOR_INDEX'])
		}
	}
	const main = parseJsonc<{ env: Record<string, JsonRecord> }>(
		await readFile('packages/worker/wrangler.jsonc', 'utf8'),
	)
	for (const envName of ['production', 'preview']) {
		const vars = main.env[envName]!.vars as JsonRecord
		expect(vars[vectorIndexLayoutVar]).toBe('single')
	}
})

test('only an opt-in layout generates split bindings', () => {
	const single = generatedConfig('single')
	expect(
		applyVectorIndexLayout({ config: single, envName: 'preview' }),
	).toEqual({ layout: 'single', splitIndexNames: [] })
	expect(splitBindings(previewEnv(single))).toEqual([])

	const defaulted = generatedConfig()
	expect(
		applyVectorIndexLayout({ config: defaulted, envName: 'preview' }).layout,
	).toBe('single')

	const split = generatedConfig('single')
	expect(
		applyVectorIndexLayout({
			config: split,
			envName: 'preview',
			layoutOverride: 'split',
			splitIndexName: (shard) => `kody-pr-1-vectors-${shard}`,
		}),
	).toEqual({
		layout: 'split',
		splitIndexNames: expectedSplitBindings.map(
			(_, shard) => `kody-pr-1-vectors-${shard}`,
		),
	})
	expect(splitBindings(previewEnv(split))).toEqual(expectedSplitBindings)
	expect(previewEnv(split).vars).toEqual({ [vectorIndexLayoutVar]: 'split' })

	expect(() =>
		applyVectorIndexLayout({
			config: generatedConfig('sharded'),
			envName: 'preview',
		}),
	).toThrow(/must be one of single, backfill, split/)
})

test('platform and runtime follow the main layout and split bindings', () => {
	const main = generatedConfig('single')
	applyVectorIndexLayout({ config: main, envName: 'preview' })
	const worker = previewEnv(generatedConfig('split'))
	alignSplitVectorEntriesWithMain({
		workerEnv: worker,
		mainEnv: previewEnv(main),
	})
	expect(splitBindings(worker)).toEqual([])
	expect(worker.vars).toEqual({ [vectorIndexLayoutVar]: 'single' })

	const backfill = generatedConfig('backfill')
	expect(
		applyVectorIndexLayout({ config: backfill, envName: 'preview' })
			.splitIndexNames,
	).toEqual(expectedSplitBindings.map((_, shard) => `main-${shard}`))
	const kept = previewEnv(generatedConfig())
	alignSplitVectorEntriesWithMain({
		workerEnv: kept,
		mainEnv: previewEnv(backfill),
	})
	expect(splitBindings(kept)).toEqual(expectedSplitBindings)
	expect(kept.vectorize).toEqual(previewEnv(backfill).vectorize)
	expect(kept.vars).toEqual({ [vectorIndexLayoutVar]: 'backfill' })
})
