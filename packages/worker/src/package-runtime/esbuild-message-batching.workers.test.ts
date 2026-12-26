import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { env } from 'cloudflare:workers'
import { runInDurableObject } from 'cloudflare:test'
import { afterEach, expect, test, vi } from 'vitest'
import { executeBundleMessageBatchingFlagKey } from '#universal/feature-flags/registry.ts'
import { silenceIncidentalRuntimeWarnings } from '#worker/test-support/incidental-runtime-warnings.ts'
import { resetExecuteBundleMessageBatchingFlagCache } from './esbuild-message-batching-flag.ts'
import {
	esbuildMessageSchedulerKey,
	esbuildMessagesPerTurn,
	type EsbuildMessageScheduler,
} from './esbuild-message-batching.ts'
import { bundleWorkerFiles } from './module-graph-bundle-builders.ts'
import { buildKodyModuleBundle } from './module-graph.ts'

const baseUrl = 'https://kody.dev'
const orgId = ownerIdFromStored('org-esbuild-message-batching')
const otherOrgId = ownerIdFromStored('org-esbuild-message-batching-other')
const moduleCount = 150

/**
 * One entry that reaches `moduleCount` files, each importing the one before.
 * `first` is the first module's value, so two builds can differ in source.
 */
function createSourceFiles(entryPath: string, first = 1) {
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
				? `export const value: number = ${first}`
				: `import { value as previous } from './module-${index - 1}.ts'
export const value: number = previous + ${index}`
	}
	return files
}

function installedScheduler() {
	return (globalThis as { [key: symbol]: unknown })[
		Symbol.for(esbuildMessageSchedulerKey)
	] as EsbuildMessageScheduler | undefined
}

/**
 * Installs the scheduler in this isolate, as the first batched build does, so
 * a test can observe build starts without an earlier test having run.
 */
async function installSchedulerByBatchedBuild() {
	await bundleWorkerFiles(
		{
			files: { 'entry.ts': 'export default 1\n' },
			entryPoint: 'entry.ts',
			batchEsbuildMessages: true,
		},
		null,
	)
}

/**
 * Watch esbuild builds start in this isolate. `batched` records, for each,
 * whether the build was given batched send functions or esbuild's own.
 */
function observeBuildStarts(onStart?: (started: number) => void) {
	const scheduler = installedScheduler()!
	const original = scheduler.sendsForBuild
	const batched: Array<boolean> = []
	scheduler.sendsForBuild = (options, sendRequest, sendResponse) => {
		const sends = original(options, sendRequest, sendResponse)
		batched.push(sends[1] !== sendResponse)
		onStart?.(batched.length)
		return sends
	}
	return {
		batched,
		restore() {
			scheduler.sendsForBuild = original
		},
	}
}

/** What an npm import adds; no dependency, so nothing is installed. */
function withPackageJson(files: Record<string, string>) {
	return { ...files, 'package.json': JSON.stringify({ dependencies: {} }) }
}

/** The most timers a batched build of `messages` messages may set. */
function batchedTimerLimit(messages: number) {
	return Math.ceil(messages / esbuildMessagesPerTurn) + 2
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
		env.APP_DB.prepare(
			`DELETE FROM feature_flag_org_overrides WHERE flag_key = ?`,
		).bind(executeBundleMessageBatchingFlagKey),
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

/** Write the global row and leave what each isolate has cached alone. */
async function writeFlagRow(enabled: boolean) {
	await env.APP_DB.prepare(
		`INSERT INTO feature_flags (key, enabled) VALUES (?, ?)
		 ON CONFLICT (key) DO UPDATE SET enabled = excluded.enabled`,
	)
		.bind(executeBundleMessageBatchingFlagKey, enabled ? 1 : 0)
		.run()
}

async function setOrgOverride(org: string, enabled: boolean) {
	await env.APP_DB.prepare(
		`INSERT INTO feature_flag_org_overrides (flag_key, org_id, enabled) VALUES (?, ?, ?)`,
	)
		.bind(executeBundleMessageBatchingFlagKey, org, enabled ? 1 : 0)
		.run()
	resetExecuteBundleMessageBatchingFlagCache()
}

function buildAdHocExecute(
	sourceFiles: Record<string, string>,
	org: string = orgId,
) {
	return buildKodyModuleBundle({
		env,
		baseUrl,
		userId: org,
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
		const sourceFiles = withPackageJson(createSourceFiles('entry.ts'))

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
		expect(installedScheduler()?.schedule).toBeTypeOf('function')
		expect(on.result).toEqual(off.result)
		expect(on.timers).toBeLessThanOrEqual(batchedTimerLimit(off.timers))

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
	'two orgs build at once, one with the flag on: the other org is delivered exactly as with the flag off',
	{ timeout: 60_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const flaggedFiles = withPackageJson(createSourceFiles('entry.ts', 11))
		const plainFiles = withPackageJson(createSourceFiles('entry.ts', 12))
		await setFlag(null)
		const flaggedOff = await countingMessageTimers(() =>
			buildAdHocExecute(flaggedFiles, orgId),
		)
		const plainOff = await countingMessageTimers(() =>
			buildAdHocExecute(plainFiles, otherOrgId),
		)

		await setOrgOverride(orgId, true)
		const settled = new Set<string>()
		const overlapAtBuildStart: Array<boolean> = []
		await installSchedulerByBatchedBuild()
		const starts = observeBuildStarts(() => {
			overlapAtBuildStart.push(settled.size === 0)
		})
		try {
			const together = await countingMessageTimers(() =>
				Promise.all([
					buildAdHocExecute(flaggedFiles, orgId).finally(() =>
						settled.add('flagged'),
					),
					buildAdHocExecute(plainFiles, otherOrgId).finally(() =>
						settled.add('plain'),
					),
				]),
			)
			expect(together.result[0]).toEqual(flaggedOff.result)
			expect(together.result[1]).toEqual(plainOff.result)
			// Both builds were inside esbuild at the same time.
			expect(overlapAtBuildStart).toEqual([true, true])
			// One build got esbuild's own send functions, one got batched ones.
			expect([...starts.batched].sort()).toEqual([false, true])
			// The org with the flag off set one timer for each of its messages,
			// as it did alone; the flagged org added only its turns.
			expect(together.timers).toBeGreaterThan(plainOff.timers)
			expect(together.timers).toBeLessThanOrEqual(
				plainOff.timers + batchedTimerLimit(flaggedOff.timers),
			)
		} finally {
			starts.restore()
		}
	},
)

test(
	'the flag is turned off while a batched build runs: that build stays batched and the next one is plain',
	{ timeout: 60_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const runningFiles = withPackageJson(createSourceFiles('entry.ts', 21))
		const nextFiles = withPackageJson(createSourceFiles('entry.ts', 22))
		await setFlag(null)
		const runningOff = await countingMessageTimers(() =>
			buildAdHocExecute(runningFiles),
		)
		const nextOff = await countingMessageTimers(() =>
			buildAdHocExecute(nextFiles),
		)

		// This isolate has read the flag as on; then it is turned off.
		await setFlag(true)
		await buildAdHocExecute(withPackageJson(createSourceFiles('entry.ts', 23)))
		await writeFlagRow(false)

		let next: Promise<unknown> | null = null
		let runningSettled = false
		let overlapped = false
		await installSchedulerByBatchedBuild()
		const starts = observeBuildStarts((started) => {
			if (started === 1) {
				// The running build has just started inside esbuild. Now this
				// isolate's cached answer runs out and the next build begins.
				resetExecuteBundleMessageBatchingFlagCache()
				next = buildAdHocExecute(nextFiles)
			} else {
				overlapped = !runningSettled
			}
		})
		try {
			const both = await countingMessageTimers(async () => {
				const running = await buildAdHocExecute(runningFiles).finally(() => {
					runningSettled = true
				})
				return { running, next: await next }
			})
			expect(starts.batched).toEqual([true, false])
			expect(both.result.running).toEqual(runningOff.result)
			expect(both.result.next).toEqual(nextOff.result)
			// The next build: one timer for each message. The running build:
			// only its turns, to its end.
			expect(both.timers).toBeGreaterThanOrEqual(nextOff.timers)
			expect(both.timers).toBeLessThanOrEqual(
				nextOff.timers + batchedTimerLimit(runningOff.timers),
			)
			console.info(JSON.stringify({ event: 'flag_off_mid_build', overlapped }))
		} finally {
			starts.restore()
		}
	},
)

test(
	'the flag is turned on while a plain build runs: that build keeps one timer for each message',
	{ timeout: 60_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const runningFiles = withPackageJson(createSourceFiles('entry.ts', 31))
		const nextFiles = withPackageJson(createSourceFiles('entry.ts', 32))
		await setFlag(null)
		const runningOff = await countingMessageTimers(() =>
			buildAdHocExecute(runningFiles),
		)
		const nextOff = await countingMessageTimers(() =>
			buildAdHocExecute(nextFiles),
		)

		// This isolate has read the flag as off; then it is turned on.
		await setFlag(false)
		await buildAdHocExecute(withPackageJson(createSourceFiles('entry.ts', 33)))
		await writeFlagRow(true)

		let next: Promise<unknown> | null = null
		let runningSettled = false
		let overlapped = false
		await installSchedulerByBatchedBuild()
		const starts = observeBuildStarts((started) => {
			if (started === 1) {
				resetExecuteBundleMessageBatchingFlagCache()
				next = buildAdHocExecute(nextFiles)
			} else {
				overlapped = !runningSettled
			}
		})
		try {
			const both = await countingMessageTimers(async () => {
				const running = await buildAdHocExecute(runningFiles).finally(() => {
					runningSettled = true
				})
				return { running, next: await next }
			})
			expect(starts.batched).toEqual([false, true])
			// The batched build started and ran while the plain one was running.
			expect(overlapped).toBe(true)
			expect(both.result.running).toEqual(runningOff.result)
			expect(both.result.next).toEqual(nextOff.result)
			expect(both.timers).toBeGreaterThanOrEqual(runningOff.timers)
			expect(both.timers).toBeLessThanOrEqual(
				runningOff.timers + batchedTimerLimit(nextOff.timers),
			)
		} finally {
			starts.restore()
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
		// The failed build left nothing behind: the next build is plain.
		const after = await countingMessageTimers(() => build(false))
		expect(after.result).toEqual(plain)
		expect(after.timers).toBeGreaterThan(moduleCount * 2)
	},
)

test(
	'two batched builds at once in two Durable Objects of this isolate both finish with their own bundle',
	{ timeout: 60_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const firstFiles = createSourceFiles('entry.ts', 41)
		const secondFiles = createSourceFiles('entry.ts', 42)
		const build = (files: Record<string, string>) =>
			bundleWorkerFiles(
				{ files, entryPoint: 'entry.ts', batchEsbuildMessages: true },
				null,
			)
		// What each build returns alone, built from the test's own request.
		const firstAlone = await build(firstFiles)
		const secondAlone = await build(secondFiles)
		expect(secondAlone).not.toEqual(firstAlone)

		const objectIds: Array<string> = []
		let finished = 0
		const overlapAtBuildStart: Array<boolean> = []
		const starts = observeBuildStarts(() => {
			overlapAtBuildStart.push(finished === 0)
		})
		/** Build inside the named RepoSession object, in that object's context. */
		const buildInObject = (name: string, files: Record<string, string>) =>
			runInDurableObject(
				env.REPO_SESSION.get(env.REPO_SESSION.idFromName(name)),
				async (_instance, state) => {
					objectIds.push(state.id.toString())
					try {
						return await build(files)
					} finally {
						finished += 1
					}
				},
			)
		// With one queue for every batched build, one object delivered the
		// other's messages, workerd refused the cross-object work and neither
		// build settled. Fail in bounded time, and say so, if that returns.
		let stop: ReturnType<typeof setTimeout> | undefined
		const stalled = new Promise<never>((_resolve, reject) => {
			stop = setTimeout(
				() =>
					reject(
						new Error(
							'Two batched builds in two Durable Objects did not finish within 20 seconds.',
						),
					),
				20_000,
			)
		})
		try {
			const together = await Promise.race([
				Promise.all([
					buildInObject('esbuild-message-batching-first', firstFiles),
					buildInObject('esbuild-message-batching-second', secondFiles),
				]),
				stalled,
			])
			expect(together[0]).toEqual(firstAlone)
			expect(together[1]).toEqual(secondAlone)
			// Two distinct objects, both batched, both inside esbuild at once.
			expect(new Set(objectIds).size).toBe(2)
			expect(starts.batched).toEqual([true, true])
			expect(overlapAtBuildStart).toEqual([true, true])
		} finally {
			clearTimeout(stop)
			starts.restore()
		}
	},
)
