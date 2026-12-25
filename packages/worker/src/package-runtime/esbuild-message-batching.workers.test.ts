import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { env } from 'cloudflare:workers'
import { afterEach, expect, test, vi } from 'vitest'
import { executeBundleMessageBatchingFlagKey } from '#universal/feature-flags/registry.ts'
import { silenceIncidentalRuntimeWarnings } from '#worker/test-support/incidental-runtime-warnings.ts'
import { resetExecuteBundleMessageBatchingFlagCache } from './esbuild-message-batching-flag.ts'
import {
	esbuildMessageSchedulerKey,
	esbuildMessagesPerTurn,
} from './esbuild-message-batching.ts'
import { bundleWorkerFiles } from './module-graph-bundle-builders.ts'
import { buildKodyModuleBundle } from './module-graph.ts'

const baseUrl = 'https://kody.dev'
const orgId = ownerIdFromStored('org-esbuild-message-batching')
const moduleCount = 150

/** One entry that reaches `moduleCount` files, each importing the one before. */
function createSourceFiles(entryPath: string) {
	const files: Record<string, string> = {
		[entryPath]: `import { value } from './lib/module-${moduleCount - 1}.ts'
import * as first from './lib/module-0.ts'
export default async function main() {
	const { value: dynamic } = await import('./lib/module-7.ts')
	return { value, first: first.value, dynamic }
}`,
	}
	for (let index = 0; index < moduleCount; index += 1) {
		files[`lib/module-${index}.ts`] =
			index === 0
				? `export const value: number = 1`
				: `import { value as previous } from './module-${index - 1}.ts'
export const value: number = previous + ${index}`
	}
	return files
}

function installedScheduler() {
	return (globalThis as { [key: symbol]: unknown })[
		Symbol.for(esbuildMessageSchedulerKey)
	]
}

/** Timers set with no delay: esbuild's message hop, or the scheduler's turn. */
async function countingMessageTimers<T>(build: () => Promise<T>) {
	const spy = vi.spyOn(globalThis, 'setTimeout')
	try {
		const result = await build()
		const timers = spy.mock.calls.filter((call) => call.length === 1).length
		return { result, timers }
	} finally {
		spy.mockRestore()
	}
}

async function setFlag(enabled: boolean | null) {
	await env.APP_DB.batch([
		env.APP_DB.prepare(
			`CREATE TABLE IF NOT EXISTS feature_flags (key TEXT PRIMARY KEY, enabled INTEGER, rollout_percent INTEGER, audience TEXT)`,
		),
		env.APP_DB.prepare(
			`CREATE TABLE IF NOT EXISTS feature_flag_org_overrides (flag_key TEXT, org_id TEXT, enabled INTEGER)`,
		),
		env.APP_DB.prepare(`DELETE FROM feature_flags WHERE key = ?`).bind(
			executeBundleMessageBatchingFlagKey,
		),
	])
	if (enabled !== null) {
		await env.APP_DB.prepare(
			`INSERT INTO feature_flags (key, enabled) VALUES (?, ?)`,
		)
			.bind(executeBundleMessageBatchingFlagKey, enabled ? 1 : 0)
			.run()
	}
	resetExecuteBundleMessageBatchingFlagCache()
}

function buildAdHocExecute(sourceFiles: Record<string, string>) {
	return buildKodyModuleBundle({
		env,
		baseUrl,
		userId: orgId,
		sourceFiles,
		entryPoint: 'entry.ts',
		bundleContext: 'ad-hoc-execute',
	})
}

afterEach(async () => {
	await setFlag(null)
})

// First in the file: it checks that nothing has been installed in this isolate.
test(
	'ad hoc execute builds the same bundle with the flag off and on, with far fewer timers when on',
	{ timeout: 60_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const sourceFiles = {
			...createSourceFiles('entry.ts'),
			// What an npm import adds; no dependency, so nothing is installed.
			'package.json': JSON.stringify({ dependencies: {} }),
		}

		await setFlag(null)
		// The first build in an isolate also starts esbuild (one more message).
		await buildAdHocExecute(sourceFiles)
		const off = await countingMessageTimers(() =>
			buildAdHocExecute(sourceFiles),
		)
		// Flag off: esbuild calls `setTimeout` itself, once for each message.
		expect(installedScheduler()).toBeUndefined()
		expect(off.timers).toBeGreaterThan(moduleCount * 2)

		await setFlag(true)
		const on = await countingMessageTimers(() => buildAdHocExecute(sourceFiles))
		expect(installedScheduler()).toBeTypeOf('function')
		expect(on.result).toEqual(off.result)
		expect(on.timers).toBeLessThanOrEqual(
			Math.ceil(off.timers / esbuildMessagesPerTurn) + 2,
		)

		// Turning the flag off again is a complete return to one timer each.
		await setFlag(false)
		const offAgain = await countingMessageTimers(() =>
			buildAdHocExecute(sourceFiles),
		)
		expect(offAgain.result).toEqual(off.result)
		expect(offAgain.timers).toBe(off.timers)
	},
)

test(
	'a module without npm imports never reads the flag and is never batched',
	{ timeout: 60_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		await setFlag(true)
		const prepare = vi.spyOn(env.APP_DB, 'prepare')
		try {
			const built = await countingMessageTimers(() =>
				buildAdHocExecute(createSourceFiles('entry.ts')),
			)
			expect(built.timers).toBeGreaterThan(moduleCount * 2)
			expect(
				prepare.mock.calls.some(([sql]) => sql.includes('feature_flags')),
			).toBe(false)
		} finally {
			prepare.mockRestore()
		}
	},
)

test(
	'the bundler returns the same modules, and the same build error, batched or not',
	{ timeout: 60_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const files = createSourceFiles('entry.ts')
		const build = (batchEsbuildMessages: boolean) =>
			bundleWorkerFiles(
				{ files, entryPoint: 'entry.ts', batchEsbuildMessages },
				null,
			)
		const plain = await build(false)
		const batched = await build(true)
		expect(batched).toEqual(plain)

		// A batched build that overlaps a plain one changes neither result.
		const overlapping = await Promise.all([
			build(false),
			build(true),
			build(false),
		])
		for (const bundle of overlapping) expect(bundle).toEqual(plain)

		const broken = {
			...files,
			'lib/module-40.ts': `export const value: number = (`,
		}
		const failure = (batchEsbuildMessages: boolean) =>
			bundleWorkerFiles(
				{ files: broken, entryPoint: 'entry.ts', batchEsbuildMessages },
				null,
			).then(
				() => 'built',
				(error: unknown) => String(error),
			)
		const plainFailure = await failure(false)
		expect(plainFailure).not.toBe('built')
		expect(await failure(true)).toBe(plainFailure)
		// The failed build ended its batching: the next build is plain again.
		const after = await countingMessageTimers(() => build(false))
		expect(after.result).toEqual(plain)
		expect(after.timers).toBeGreaterThan(moduleCount * 2)
	},
)
