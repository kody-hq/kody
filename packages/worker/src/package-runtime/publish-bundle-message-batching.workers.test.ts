import { executeModuleEntryFile } from '@kody-internal/shared/execute-module.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { applyD1Migrations, type D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import {
	executeBundleMessageBatchingFlagKey,
	publishBundleMessageBatchingFlagKey,
} from '#universal/feature-flags/registry.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import {
	createSnapshotFilesWorkspace,
	runRepoChecks,
	validatePackageBundles,
} from '#worker/repo/checks.ts'
import { createIsolatedArtifactRebuildRunner } from '#worker/repo/isolated-artifact-rebuild.ts'
import { silenceIncidentalRuntimeWarnings } from '#worker/test-support/incidental-runtime-warnings.ts'
import { setupServedPackageApp } from '#worker/test-support/served-package-app.ts'
import { resetExecuteBundleMessageBatchingFlagCache } from './esbuild-message-batching-flag.ts'
import {
	esbuildMessageSchedulerKey,
	esbuildMessagesPerTurn,
	type EsbuildMessageScheduler,
} from './esbuild-message-batching.ts'
import { bundleWorkerFiles } from './module-graph-bundle-builders.ts'
import { collectPublishedPackageArtifactTargets } from './package-artifact-targets.ts'

const baseUrl = 'https://kody.dev'
const libraryModules = 40
const vendoredModules = 30

/**
 * A package with every kind of publish target: an app, its client, and two
 * exports (each a module and an importable module), over a library the
 * targets share and a vendored ES module npm package, which publish builds
 * as a shared module of its own. `first` makes two packages differ in source.
 */
function createPackageFiles(input: {
	name: string
	kodyId: string
	first?: number
	brokenImport?: boolean
}) {
	const files: Record<string, string> = {
		'package.json': JSON.stringify({
			name: input.name,
			version: '1.0.0',
			type: 'module',
			exports: { './send': './src/send.ts', './count': './src/count.ts' },
			dependencies: { machine: '1.0.0', legacy: '1.0.0' },
			kody: {
				id: input.kodyId,
				description: 'Publish batching fixture',
				app: { entry: './src/app.ts', client: './src/client.ts' },
			},
		}),
		'README.md': '# Fixture\n\nPublish it and call an export.\n',
		'AGENTS.md': '# Fixture\n\nImport `./send` or `./count` and call it.\n',
		'node_modules/machine/package.json': JSON.stringify({
			name: 'machine',
			version: '1.0.0',
			type: 'module',
			exports: { '.': './dist/index.js' },
		}),
		'node_modules/machine/dist/index.js': `import { step } from './step-${vendoredModules - 1}.js'
export function createMachine(id) { return { id, steps: step(0) } }
`,
		'node_modules/legacy/package.json': JSON.stringify({
			name: 'legacy',
			main: 'index.js',
		}),
		'node_modules/legacy/index.js': 'module.exports = { legacy: "legacy" }\n',
		'src/send.ts': `import { createMachine } from 'machine'
import { value } from './lib/module-${libraryModules - 1}.ts'
export default async function send(params: { key?: string } = {}) {
	return { key: params.key ?? 'none', machine: createMachine('send'), value }
}
`,
		'src/count.ts': `import { legacy } from 'legacy'
import { createMachine } from 'machine'
import { value } from './lib/module-${Math.floor(libraryModules / 2)}.ts'
export default async function count() {
	const { value: late } = await import('./lib/module-3.ts')
	return { legacy, machine: createMachine('count'), value, late }
}
`,
		'src/app.ts': `import { value } from './lib/module-${libraryModules - 1}.ts'
export default {
	fetch() {
		return Response.json({ value })
	},
}
`,
		'src/client.ts': `import { value } from './lib/module-${libraryModules - 2}.ts'
document.body.textContent = String(value)
`,
	}
	for (let index = 0; index < vendoredModules; index += 1) {
		files[`node_modules/machine/dist/step-${index}.js`] =
			index === 0
				? 'export function step(count) { return count + 1 }\n'
				: `import { step as previous } from './step-${index - 1}.js'
export function step(count) { return previous(count) + 1 }
`
	}
	for (let index = 0; index < libraryModules; index += 1) {
		files[`src/lib/module-${index}.ts`] =
			index === 0
				? `export const value: number = ${input.first ?? 1}\n`
				: `import { value as previous } from './module-${index - 1}.ts'
export const value: number = previous + ${index}
`
	}
	if (input.brokenImport) {
		files['src/lib/module-5.ts'] =
			`import { missing } from './not-there.ts'\nexport const value: number = missing\n`
	}
	return files
}

type Fixture = Awaited<ReturnType<typeof createFixture>>

async function createFixture(
	kodyId: string,
	options: { first?: number; brokenImport?: boolean } = {},
) {
	const served = await setupServedPackageApp({
		kodyId,
		teamOrg: true,
		appSource: 'export default {fetch(){return new Response("ready")}}',
	})
	const userId = served.appOwnerId as OwnerId
	const savedPackage = await getSavedPackageById(env.APP_DB, {
		userId,
		packageId: served.packageId,
	})
	const publishedCommit = served.source.published_commit
	if (!savedPackage || !publishedCommit) {
		throw new Error('Missing fixture package')
	}
	const sourceFiles = createPackageFiles({
		name: savedPackage.name,
		kodyId: savedPackage.kodyId,
		...options,
	})
	const targets = collectPublishedPackageArtifactTargets(
		parseAuthoredPackageJson({
			content: sourceFiles['package.json']!,
			manifestPath: 'package.json',
		}),
	)
	return {
		userId,
		sourceId: served.source.id,
		publishedCommit,
		sourceFiles,
		targets,
	}
}

/**
 * The publish rebuild as production runs it: the files staged in KV, then
 * built and stored by a `RepoSession` Durable Object of its own.
 */
async function publish(fixture: Fixture) {
	const runner = createIsolatedArtifactRebuildRunner(env)!
	const stagingKey = await runner.stage({
		userId: fixture.userId,
		sourceFiles: fixture.sourceFiles,
	})
	try {
		return await runner.run({
			stagingKey,
			sourceId: fixture.sourceId,
			userId: fixture.userId,
			publishedCommit: fixture.publishedCommit,
			targets: fixture.targets,
			baseUrl,
			force: true,
		})
	} finally {
		await runner.discard(stagingKey)
	}
}

/**
 * Everything a publish left in storage for the package: each KV value as the
 * bytes stored, and each artifact row (its hash and KV key among them). The
 * rows' own write times are the one thing left out.
 */
async function storedArtifacts(fixture: Fixture) {
	const keys: Array<string> = []
	let cursor: string | undefined
	do {
		const page = await env.BUNDLE_ARTIFACTS_KV.list({ cursor })
		for (const key of page.keys) {
			if (key.name.includes(fixture.sourceId)) keys.push(key.name)
		}
		cursor = page.list_complete ? undefined : page.cursor
	} while (cursor)
	keys.sort()
	const values: Record<string, string | null> = {}
	for (const key of keys) {
		values[key] = await env.BUNDLE_ARTIFACTS_KV.get(key, 'text')
	}
	const rows = await env.APP_DB.prepare(
		`SELECT * FROM published_bundle_artifacts WHERE source_id = ? ORDER BY kv_key`,
	)
		.bind(fixture.sourceId)
		.all<Record<string, unknown>>()
	return {
		values,
		rows: rows.results.map(
			({ created_at: _created, updated_at: _updated, ...row }) => row,
		),
	}
}

async function publishAndRead(fixture: Fixture) {
	const outcome = await publish(fixture)
	return { outcome, stored: await storedArtifacts(fixture) }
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

/** For each esbuild build that starts in this isolate: was it batched? */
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

/** The most timers the batched builds of `messages` messages may set. */
function batchedTimerLimit(messages: number, builds: number) {
	return Math.ceil(messages / esbuildMessagesPerTurn) + 2 * builds
}

/** Timers set with no delay: esbuild's message hop, or a build's turn. */
async function countingMessageTimers<T>(work: () => Promise<T>) {
	const spy = vi.spyOn(globalThis, 'setTimeout')
	try {
		const result = await work()
		const timers = spy.mock.calls.filter((call) => call.length === 1).length
		return { result, timers }
	} finally {
		spy.mockRestore()
	}
}

type FlagKey =
	| typeof publishBundleMessageBatchingFlagKey
	| typeof executeBundleMessageBatchingFlagKey

async function clearFlags() {
	await env.APP_DB.batch([
		env.APP_DB.prepare(`DELETE FROM feature_flags WHERE key IN (?, ?)`).bind(
			publishBundleMessageBatchingFlagKey,
			executeBundleMessageBatchingFlagKey,
		),
		env.APP_DB.prepare(
			`DELETE FROM feature_flag_org_overrides WHERE flag_key IN (?, ?)`,
		).bind(
			publishBundleMessageBatchingFlagKey,
			executeBundleMessageBatchingFlagKey,
		),
	])
	resetExecuteBundleMessageBatchingFlagCache()
}

async function setFlag(
	enabled: boolean | null,
	key: FlagKey = publishBundleMessageBatchingFlagKey,
) {
	await clearFlags()
	if (enabled !== null) {
		await env.APP_DB.prepare(
			`INSERT INTO feature_flags (key, enabled) VALUES (?, ?)`,
		)
			.bind(key, enabled ? 1 : 0)
			.run()
	}
}

async function setOrgOverride(org: string, enabled: boolean) {
	await env.APP_DB.prepare(
		`INSERT INTO feature_flag_org_overrides (flag_key, org_id, enabled) VALUES (?, ?, ?)`,
	)
		.bind(publishBundleMessageBatchingFlagKey, org, enabled ? 1 : 0)
		.run()
	resetExecuteBundleMessageBatchingFlagCache()
}

/** Turn the global row off and leave what each isolate has cached alone. */
async function writeFlagRowOff() {
	await env.APP_DB.prepare(`UPDATE feature_flags SET enabled = 0 WHERE key = ?`)
		.bind(publishBundleMessageBatchingFlagKey)
		.run()
}

/**
 * Longer than the flag's 30 second cache. The clock moves as the first build
 * of a sequence starts, so every later target starts after the cached answer
 * has expired.
 */
const pastTheFlagCacheMs = 31_000

/** The time an artifact records as its own, held still so stored bytes compare. */
function holdTheClock() {
	vi.useFakeTimers({ toFake: ['Date'] })
	vi.setSystemTime(new Date('2026-06-01T00:00:00.000Z'))
}

beforeAll(async () => {
	const bindings = env as unknown as {
		TEST_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(env.APP_DB, bindings.TEST_MIGRATIONS)
})

afterEach(async () => {
	vi.useRealTimers()
	await clearFlags()
})

// First in the file: it checks that nothing has been installed in this isolate.
test(
	'a publish stores the same artifacts, byte for byte, with the flag off, on and off again, and sets far fewer timers when on',
	{ timeout: 120_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const fixture = await createFixture('publish-batching-same')
		holdTheClock()

		await setFlag(null)
		// The first build in an isolate also starts esbuild (one more message).
		await publish(fixture)
		const off = await countingMessageTimers(() => publishAndRead(fixture))
		// Flag off: esbuild calls `setTimeout` itself, once for each message.
		expect(installedScheduler()).toBeUndefined()
		expect(off.result.outcome).toMatchObject({ ok: true })
		expect(off.result.outcome.results).toHaveLength(fixture.targets.length)
		// Every target's artifact is among the stored values read back, and
		// has a row.
		const artifactKeys = off.result.outcome.results.map(
			(result) => result.kvKey,
		)
		expect(new Set(artifactKeys).size).toBe(fixture.targets.length)
		expect(Object.keys(off.result.stored.values)).toEqual(
			expect.arrayContaining(artifactKeys),
		)
		expect(off.result.stored.rows.map((row) => row.kv_key).sort()).toEqual(
			[...artifactKeys].sort(),
		)
		for (const key of artifactKeys) {
			expect(off.result.stored.values[key!]).toContain('"modules"')
		}
		expect(off.timers).toBeGreaterThan(fixture.targets.length * libraryModules)

		await setFlag(true)
		const starts: { current?: ReturnType<typeof observeBuildStarts> } = {}
		const on = await countingMessageTimers(async () => {
			// Installed by the first batched build; observe from then on.
			const result = await publishAndRead(fixture)
			starts.current = observeBuildStarts()
			return result
		})
		starts.current?.restore()
		expect(installedScheduler()?.schedule).toBeTypeOf('function')
		expect(on.result.outcome).toEqual(off.result.outcome)
		expect(on.result.stored).toEqual(off.result.stored)
		expect(on.timers).toBeLessThan(off.timers / 4)

		// Every build of a flagged publish is batched: each target's, and the
		// shared npm module's, which is a build of its own.
		const watched = observeBuildStarts()
		try {
			const again = await publishAndRead(fixture)
			expect(again.stored).toEqual(off.result.stored)
			expect(watched.batched.length).toBeGreaterThan(fixture.targets.length)
			expect(new Set(watched.batched)).toEqual(new Set([true]))
		} finally {
			watched.restore()
		}

		// Turning the flag off again is a complete return to one timer each.
		await setFlag(false)
		const plain = observeBuildStarts()
		try {
			const offAgain = await countingMessageTimers(() =>
				publishAndRead(fixture),
			)
			expect(offAgain.result.stored).toEqual(off.result.stored)
			expect(offAgain.timers).toBe(off.timers)
			expect(new Set(plain.batched)).toEqual(new Set([false]))
		} finally {
			plain.restore()
		}
	},
)

test(
	'two orgs publish at once in two Durable Objects, one with the flag on: each stores what it stores alone and the other org is delivered as with the flag off',
	{ timeout: 120_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const flagged = await createFixture('publish-batching-flagged', {
			first: 11,
		})
		const plain = await createFixture('publish-batching-plain', { first: 12 })
		holdTheClock()
		await setFlag(null)
		const flaggedOff = await countingMessageTimers(() =>
			publishAndRead(flagged),
		)
		const plainOff = await countingMessageTimers(() => publishAndRead(plain))

		await setOrgOverride(flagged.userId, true)
		// Make sure a scheduler is installed to observe.
		await publish(flagged)
		await installSchedulerByBatchedBuild()
		const starts = observeBuildStarts()
		try {
			const together = await countingMessageTimers(() =>
				Promise.all([publish(flagged), publish(plain)]),
			)
			expect(together.result[0]).toEqual(flaggedOff.result.outcome)
			expect(together.result[1]).toEqual(plainOff.result.outcome)
			expect(await storedArtifacts(flagged)).toEqual(flaggedOff.result.stored)
			expect(await storedArtifacts(plain)).toEqual(plainOff.result.stored)
			// Some builds got esbuild's own send functions, some batched ones.
			expect(new Set(starts.batched)).toEqual(new Set([true, false]))
			// The org with the flag off set one timer for each of its messages,
			// as it did alone; the flagged org added only its turns.
			expect(together.timers).toBeGreaterThanOrEqual(plainOff.timers)
			expect(together.timers).toBeLessThanOrEqual(
				plainOff.timers +
					batchedTimerLimit(flaggedOff.timers, starts.batched.length),
			)
		} finally {
			starts.restore()
		}
	},
)

test(
	'two flagged orgs publish at once in two Durable Objects: both finish and store what they store alone',
	{ timeout: 120_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const first = await createFixture('publish-batching-first', { first: 21 })
		const second = await createFixture('publish-batching-second', {
			first: 22,
		})
		holdTheClock()
		await setFlag(null)
		const firstOff = await publishAndRead(first)
		const secondOff = await publishAndRead(second)

		await setFlag(true)
		// With one queue for every batched build in the isolate, the second
		// of two overlapping builds in two Durable Objects never finished.
		for (let round = 0; round < 3; round += 1) {
			const together = await Promise.all([publish(first), publish(second)])
			expect(together[0]).toEqual(firstOff.outcome)
			expect(together[1]).toEqual(secondOff.outcome)
			expect(await storedArtifacts(first)).toEqual(firstOff.stored)
			expect(await storedArtifacts(second)).toEqual(secondOff.stored)
		}
	},
)

test(
	'two flagged ad hoc execute builds in two Durable Objects at once both finish with the bundle they build alone',
	{ timeout: 120_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const fixture = await createFixture('publish-batching-execute')
		const sourceFiles = (first: number) => {
			const files: Record<string, string> = {
				'package.json': JSON.stringify({ dependencies: {} }),
				[executeModuleEntryFile]: `import { value } from './lib/module-${libraryModules - 1}.ts'
export default async () => value
`,
			}
			for (const [path, source] of Object.entries(
				createPackageFiles({ name: '@x/y', kodyId: 'y', first }),
			)) {
				if (path.startsWith('src/lib/'))
					files[path.slice('src/'.length)] = source
			}
			return files
		}
		const build = (first: number) =>
			(
				env.REPO_SESSION.get(
					env.REPO_SESSION.idFromName(
						`isolated-execute-bundle-${fixture.userId}-${first}-${crypto.randomUUID()}`,
					),
				) as unknown as {
					buildIsolatedExecuteBundle(input: {
						userId: OwnerId
						baseUrl: string
						sourceFiles: Record<string, string>
						request: null
					}): Promise<{ ok: boolean; bundle?: unknown }>
				}
			).buildIsolatedExecuteBundle({
				userId: fixture.userId,
				baseUrl,
				sourceFiles: sourceFiles(first),
				request: null,
			})
		// A repeat of the same source is served from the isolate's bundle
		// cache, so every build here has a source of its own. Two sources
		// differ in one number, and so do their bundles.
		const expected = (aloneValue: number, alone: unknown, value: number) =>
			JSON.parse(
				JSON.stringify(alone).replaceAll(String(aloneValue), String(value)),
			) as unknown
		await setFlag(null)
		const alone = await build(900_001)
		expect(alone).toMatchObject({ ok: true })
		expect(JSON.stringify(alone)).toContain('900001')
		expect(await build(900_002)).toEqual(expected(900_001, alone, 900_002))

		await setFlag(true, executeBundleMessageBatchingFlagKey)
		await build(900_003)
		await installSchedulerByBatchedBuild()
		const starts = observeBuildStarts()
		try {
			for (let round = 0; round < 3; round += 1) {
				const values = [900_010 + round * 2, 900_011 + round * 2]
				const together = await Promise.all(values.map((value) => build(value)))
				expect(together).toEqual(
					values.map((value) => expected(900_001, alone, value)),
				)
			}
			expect(starts.batched).toEqual([true, true, true, true, true, true])
		} finally {
			starts.restore()
		}
	},
)

test(
	'a package check bundles its targets in two Durable Objects at once with the same result, flag off and on',
	{ timeout: 120_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const fixture = await createFixture('publish-batching-check')
		const check = () =>
			runRepoChecks({
				workspace: createSnapshotFilesWorkspace(fixture.sourceFiles),
				manifestPath: 'package.json',
				sourceRoot: '/',
				env,
				baseUrl,
				userId: fixture.userId,
			}).then((result) => ({ ok: result.ok, results: result.results }))

		await setFlag(null)
		await check()
		const off = await countingMessageTimers(check)
		expect(
			off.result.results.find((result) => result.kind === 'bundle'),
		).toEqual({
			kind: 'bundle',
			ok: true,
			message: `Bundled ${fixture.targets.length} package target(s) successfully.`,
		})

		await setFlag(true)
		const on = await countingMessageTimers(check)
		expect(on.result).toEqual(off.result)
		expect(on.timers).toBeLessThan(off.timers / 4)
	},
)

test(
	'a build error reads the same with the flag off and on, in a package check and in a publish',
	{ timeout: 120_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const fixture = await createFixture('publish-batching-broken', {
			brokenImport: true,
		})
		holdTheClock()
		const bundleTargets = [
			{ path: 'src/send.ts', bundleKind: 'callable' as const },
			{ path: 'src/app.ts', bundleKind: 'app' as const },
			{ path: 'src/client.ts', bundleKind: 'client' as const },
			{ path: 'src/count.ts', bundleKind: 'importable' as const },
		]
		const validate = () =>
			validatePackageBundles({
				env,
				baseUrl,
				userId: fixture.userId,
				sourceFiles: fixture.sourceFiles,
				entryPoints: bundleTargets,
			})

		await setFlag(null)
		const validatedOff = await validate()
		const publishedOff = await publishAndRead(fixture)
		expect(validatedOff.ok).toBe(false)
		expect(validatedOff.message).toContain('not-there')
		expect(publishedOff.outcome.ok).toBe(false)

		await setFlag(true)
		await installSchedulerByBatchedBuild()
		const watched = observeBuildStarts()
		try {
			expect(await validate()).toEqual(validatedOff)
			expect(await publishAndRead(fixture)).toEqual(publishedOff)
			expect(new Set(watched.batched)).toEqual(new Set([true]))
		} finally {
			watched.restore()
		}

		// A failed batched build leaves nothing behind: the next is plain.
		await setFlag(false)
		const plain = observeBuildStarts()
		try {
			expect(await validate()).toEqual(validatedOff)
			expect(new Set(plain.batched)).toEqual(new Set([false]))
		} finally {
			plain.restore()
		}
	},
)

test(
	'a build with warnings returns the same modules and the same warnings, batched and not',
	{ timeout: 60_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const files = {
			'entry.ts': `import { value } from './lib.ts'
export const duplicate = { key: 1, key: 2 }
export default () => (typeof value === 'nubmer' ? value : -1)
`,
			'lib.ts': 'export const value: number = 3\n',
		}
		const build = (batchEsbuildMessages: boolean) =>
			bundleWorkerFiles(
				{
					files,
					entryPoint: 'entry.ts',
					...(batchEsbuildMessages ? { batchEsbuildMessages } : {}),
				},
				null,
			)
		const plain = await build(false)
		expect(plain.warnings?.length).toBeGreaterThan(0)
		expect(await build(true)).toEqual(plain)
	},
)

test(
	'each flag turns on its own builds only: the execute flag never batches a publish, and the publish flag never batches an execute',
	{ timeout: 120_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const fixture = await createFixture('publish-batching-own-flag')
		holdTheClock()
		// Before the count below: the first build in an isolate also starts
		// esbuild (one more message).
		await installSchedulerByBatchedBuild()
		await setFlag(null)
		const off = await countingMessageTimers(() => publishAndRead(fixture))

		await setFlag(true, executeBundleMessageBatchingFlagKey)
		const watched = observeBuildStarts()
		try {
			const publishOnly = await countingMessageTimers(() =>
				publishAndRead(fixture),
			)
			expect(publishOnly.result).toEqual(off.result)
			expect(publishOnly.timers).toBe(off.timers)
			expect(new Set(watched.batched)).toEqual(new Set([false]))
		} finally {
			watched.restore()
		}

		await setFlag(true, publishBundleMessageBatchingFlagKey)
		const { buildKodyModuleBundle } = await import('./module-graph.ts')
		const execute = observeBuildStarts()
		try {
			await buildKodyModuleBundle({
				env,
				baseUrl,
				userId: fixture.userId,
				sourceFiles: {
					'package.json': JSON.stringify({ dependencies: {} }),
					'entry.ts': 'export default async () => 1',
				},
				entryPoint: 'entry.ts',
				bundleContext: 'ad-hoc-execute',
			})
			expect(execute.batched).toEqual([false])
		} finally {
			execute.restore()
		}
	},
)

test(
	'turned off while a bundle check is running: the target being built finishes batched, and the targets that start after the cache window are not batched',
	{ timeout: 120_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const fixture = await createFixture('publish-batching-off-mid-check')
		holdTheClock()
		const bundleTargets = [
			{ path: 'src/send.ts', bundleKind: 'callable' as const },
			{ path: 'src/count.ts', bundleKind: 'callable' as const },
			{ path: 'src/client.ts', bundleKind: 'client' as const },
			{ path: 'src/count.ts', bundleKind: 'importable' as const },
		]
		const validate = (entryPoints: typeof bundleTargets) =>
			validatePackageBundles({
				env,
				baseUrl,
				userId: fixture.userId,
				sourceFiles: fixture.sourceFiles,
				entryPoints,
			})

		await setFlag(true)
		await installSchedulerByBatchedBuild()
		// This isolate now holds "on" for the org, for 30 seconds.
		expect(await validate(bundleTargets.slice(0, 1))).toMatchObject({
			ok: true,
		})
		await writeFlagRowOff()

		const startedAt = Date.now()
		const starts = observeBuildStarts((started) => {
			if (started === 1) vi.setSystemTime(startedAt + pastTheFlagCacheMs)
		})
		try {
			expect(await validate(bundleTargets)).toMatchObject({ ok: true })
			// One esbuild build for each target. The first started inside the
			// window and stayed batched; each later one asked again.
			expect(starts.batched).toEqual([true, false, false, false])
		} finally {
			starts.restore()
		}
	},
)

test(
	'turned off while a publish is rebuilding: the target being built finishes batched, and the targets that start after the cache window are not batched',
	{ timeout: 120_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const fixture = await createFixture('publish-batching-off-mid-rebuild')
		holdTheClock()

		await setFlag(true)
		await installSchedulerByBatchedBuild()
		const allBatched = observeBuildStarts()
		try {
			// This isolate now holds "on" for the org, for 30 seconds.
			await publish(fixture)
		} finally {
			allBatched.restore()
		}
		expect(new Set(allBatched.batched)).toEqual(new Set([true]))
		await writeFlagRowOff()

		const startedAt = Date.now()
		const starts = observeBuildStarts((started) => {
			if (started === 1) vi.setSystemTime(startedAt + pastTheFlagCacheMs)
		})
		try {
			// The stored bytes are not compared here: an artifact records
			// its build time, and this test moves the clock.
			const outcome = await publish(fixture)
			expect(outcome).toMatchObject({ ok: true })
			expect(outcome.results).toHaveLength(fixture.targets.length)
		} finally {
			starts.restore()
		}
		// As many builds as the publish that was batched throughout.
		expect(starts.batched).toHaveLength(allBatched.batched.length)
		// The first target started inside the window; its builds are batched.
		expect(starts.batched[0]).toBe(true)
		// Every target after it asked again and was built plain, and no
		// batched build started after a plain one.
		const firstPlain = starts.batched.indexOf(false)
		expect(firstPlain).toBeGreaterThan(0)
		expect(new Set(starts.batched.slice(firstPlain))).toEqual(new Set([false]))
		expect(
			starts.batched.filter((batched) => !batched).length,
		).toBeGreaterThanOrEqual(fixture.targets.length - 1)
	},
)
