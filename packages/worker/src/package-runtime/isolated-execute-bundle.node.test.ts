import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { expect, test, vi } from 'vitest'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { executeBundleResourceLimitMessage } from '#mcp/execute-bundle-limit-messages.ts'
import { durableObjectIsolateMemoryResetMessage } from '#worker/sentry-options.ts'
import {
	buildExecuteModuleBundle,
	createExecuteBundleBuildIsolate,
	executeBundlePoolSize,
	type IsolatedExecuteBundleRequest,
} from './isolated-execute-bundle.ts'
import * as moduleGraph from './module-graph.ts'

vi.mock('./module-graph.ts', async () => {
	const actual = await vi.importActual<typeof moduleGraph>('./module-graph.ts')
	return { ...actual, buildKodyModuleBundle: vi.fn() }
})

const poolPrefix = 'isolated-execute-bundle-pool-'
const importLine = `import status from 'kody:@acme/factory/status'`
const flagOn = { enabled: 1, rollout_percent: null, audience: null }

function freshCode(label: string) {
	return `// ${label}\n${importLine}\nexport default async () => status()`
}

function sourceFilesFor(code: string) {
	return { 'main.ts': code, 'package.json': '{}' }
}

/** The instance name every build used before the pool, computed apart from it. */
async function perSourceName(org: string, code: string) {
	const files = sourceFilesFor(code)
	const digest = await sha256Hex(
		JSON.stringify(
			Object.keys(files)
				.sort()
				.map((path) => [path, files[path as keyof typeof files]]),
		),
	)
	return `isolated-execute-bundle-${org}-${digest}`
}

function poolName(org: string, slot: number) {
	return `${poolPrefix}${org}-${slot}`
}

/** `own` is the method every build called before the pool. */
type Method = 'own' | 'pooled'

type Isolate = (
	name: string,
	input: IsolatedExecuteBundleRequest,
	method: Method,
) => Promise<unknown>

/**
 * `REPO_SESSION` whose instances run the real isolate side behind a
 * structured-clone boundary, and an `APP_DB` that answers the pool flag read
 * with `flagRow` (the pool is on unless a test says otherwise). Each instance
 * name gets its own isolate, as when the platform places instances apart;
 * `isolates: 'shared'` puts every instance in one isolate, which the platform
 * may also do.
 */
function createEnv(options?: {
	isolate?: Isolate
	isolates?: 'separate' | 'shared'
	flagRow?: Record<string, unknown> | null | Error | Promise<never>
}) {
	const calls: Array<{
		name: string
		method: Method
		input: IsolatedExecuteBundleRequest
	}> = []
	const flagReads: Array<Array<unknown>> = []
	const state = {
		flagRow: options && 'flagRow' in options ? options.flagRow : flagOn,
	}
	const shared = createExecuteBundleBuildIsolate()
	const isolates = new Map<
		string,
		ReturnType<typeof createExecuteBundleBuildIsolate>
	>()
	const isolateFor = (name: string) => {
		if (options?.isolates === 'shared') return shared
		const isolate = isolates.get(name) ?? createExecuteBundleBuildIsolate()
		isolates.set(name, isolate)
		return isolate
	}
	const run = async (name: string, method: Method, input: unknown) => {
		const cloned = structuredClone(input) as IsolatedExecuteBundleRequest
		calls.push({ name, method, input: cloned })
		if (options?.isolate) {
			return structuredClone(await options.isolate(name, cloned, method))
		}
		return structuredClone(
			method === 'pooled'
				? await isolateFor(name).buildPooled(env, cloned)
				: await isolateFor(name).build(env, cloned),
		)
	}
	const env = {
		APP_DB: {
			prepare() {
				return {
					bind(...values: Array<unknown>) {
						return {
							async first() {
								flagReads.push(values)
								if (state.flagRow instanceof Error) throw state.flagRow
								return await state.flagRow
							},
						}
					},
				}
			},
		},
		REPO_SESSION: {
			idFromName: (name: string) => name,
			get(name: string) {
				return {
					buildIsolatedExecuteBundle: (input: unknown) =>
						run(name, 'own', input),
					buildPooledExecuteBundle: (input: unknown) =>
						run(name, 'pooled', input),
				}
			},
		},
	} as unknown as Env
	return { env, calls, flagReads, state }
}

function routes(calls: Array<{ name: string; method: Method }>) {
	return calls.map(({ name, method }) => ({ name, method }))
}

function bundleOf(input: { sourceFiles: Record<string, string> }) {
	return {
		mainModule: 'main.js',
		modules: { 'main.js': input.sourceFiles['main.ts'] ?? '' },
		dependencies: [],
	}
}

/** Each build returns its own entry source, so mixed-up output would show. */
function buildsEchoTheirSource() {
	vi.mocked(moduleGraph.buildKodyModuleBundle).mockImplementation(
		async (input) => ({
			mainModule: 'main.js',
			modules: {
				'main.js': `${input.userId}:${input.sourceFiles['main.ts'] ?? ''}`,
			},
			dependencies: [],
		}),
	)
}

/**
 * Builds stay running until released by label (the comment line of
 * `freshCode`). Records how many ran at once, in all and per instance.
 */
function buildsWaitToBeReleased(calls: Array<{ name: string }>) {
	const releases = new Map<string, () => void>()
	const running = new Map<string, number>()
	const mostAtOnce = new Map<string, number>()
	let runningInAll = 0
	const seen = { mostRunningAtOnce: 0, mostAtOnce, started: releases }
	vi.mocked(moduleGraph.buildKodyModuleBundle).mockImplementation(
		async (input) => {
			// The instance that received the most recent call is the one building.
			const name = calls.at(-1)?.name ?? ''
			const now = (running.get(name) ?? 0) + 1
			running.set(name, now)
			mostAtOnce.set(name, Math.max(mostAtOnce.get(name) ?? 0, now))
			runningInAll += 1
			seen.mostRunningAtOnce = Math.max(seen.mostRunningAtOnce, runningInAll)
			const label = (input.sourceFiles['main.ts'] ?? '').split('\n')[0] ?? ''
			await new Promise<void>((resolve) => releases.set(label, resolve))
			running.set(name, (running.get(name) ?? 1) - 1)
			runningInAll -= 1
			return bundleOf(input)
		},
	)
	return {
		seen,
		release(label: string) {
			const release = releases.get(`// ${label}`)
			if (!release) throw new Error(`No build "${label}" is running.`)
			release()
		},
		async started(label: string) {
			await vi.waitFor(() => expect(releases.has(`// ${label}`)).toBe(true))
		},
	}
}

function build(env: Env, input: { org: string; code: string }) {
	return buildExecuteModuleBundle({
		env,
		baseUrl: 'https://heykody.dev',
		userId: ownerIdFromStored(input.org),
		code: input.code,
		sourceFiles: sourceFilesFor(input.code),
		request: null,
	})
}

test('new source in one org builds on the few pool instances, so it reaches a started bundler', async () => {
	buildsEchoTheirSource()
	const { env, calls } = createEnv()

	for (let index = 0; index < 12; index += 1) {
		const code = freshCode(`pool-regression-${index}`)
		const bundle = await build(env, { org: 'org-pool-1', code })
		expect(bundle.modules['main.js']).toBe(`org-pool-1:${code}`)
	}

	const names = new Set(calls.map((call) => call.name))
	expect(names.size).toBeLessThanOrEqual(executeBundlePoolSize)
	expect([...names].every((name) => name.startsWith(poolPrefix))).toBe(true)
	// Twelve builds on at most the pool's instances: all but the first on
	// each instance found the bundler already started.
	expect(calls).toHaveLength(12)
	expect(calls.every((call) => call.method === 'pooled')).toBe(true)
})

test('a repeated module builds on the same instance, and another org never shares one', async () => {
	buildsEchoTheirSource()
	const { env, calls } = createEnv()
	const code = freshCode('affinity')

	await build(env, { org: 'org-affinity-1', code })
	await build(env, { org: 'org-affinity-1', code })
	for (let index = 0; index < 8; index += 1) {
		await build(env, { org: 'org-affinity-2', code: freshCode(`b-${index}`) })
	}

	expect(calls[0]?.name).toBe(calls[1]?.name)
	const firstOrg = new Set(calls.slice(0, 2).map((call) => call.name))
	const secondOrg = new Set(calls.slice(2).map((call) => call.name))
	expect([...firstOrg].every((name) => name.includes('org-affinity-1'))).toBe(
		true,
	)
	expect([...secondOrg].every((name) => name.includes('org-affinity-2'))).toBe(
		true,
	)
	expect([...firstOrg].some((name) => secondOrg.has(name))).toBe(false)
})

test('each pool instance runs one build at a time: concurrent builds take one slot each, and the next runs on the instance named for its source', async () => {
	const org = 'org-busy'
	const { env, calls } = createEnv()
	const builds = buildsWaitToBeReleased(calls)
	const labels = ['concurrent-0', 'concurrent-1', 'concurrent-2']
	const codes = labels.map(freshCode)

	const pending: Array<ReturnType<typeof build>> = []
	for (const [index, code] of codes.entries()) {
		pending.push(build(env, { org, code }))
		await builds.started(labels[index] ?? '')
	}

	// The first build holds slot 0. The second was refused there and holds
	// slot 1. The third was refused by both and runs as before the pool.
	expect(routes(calls)).toEqual([
		{ name: poolName(org, 0), method: 'pooled' },
		{ name: poolName(org, 0), method: 'pooled' },
		{ name: poolName(org, 1), method: 'pooled' },
		{ name: poolName(org, 0), method: 'pooled' },
		{ name: poolName(org, 1), method: 'pooled' },
		{ name: await perSourceName(org, codes[2] ?? ''), method: 'own' },
	])
	for (const label of labels) builds.release(label)
	const bundles = await Promise.all(pending)

	// Each build got its own source back, never a neighbour's.
	expect(bundles.map((bundle) => bundle.modules['main.js'])).toEqual(codes)
	expect(builds.seen.mostRunningAtOnce).toBe(3)
	expect([...builds.seen.mostAtOnce.values()]).toEqual([1, 1, 1])

	// A slot takes work again once its build has settled.
	buildsEchoTheirSource()
	const before = calls.length
	await build(env, { org, code: freshCode('after-busy') })
	expect(routes(calls.slice(before))).toEqual([
		{ name: poolName(org, 0), method: 'pooled' },
	])
})

test('pool instances the platform placed in one isolate share one build: the others run on the instances named for their source', async () => {
	const org = 'org-colocated'
	const { env, calls } = createEnv({ isolates: 'shared' })
	const builds = buildsWaitToBeReleased(calls)
	const labels = ['colocated-0', 'colocated-1', 'colocated-2']
	const codes = labels.map(freshCode)

	const pending: Array<ReturnType<typeof build>> = []
	for (const [index, code] of codes.entries()) {
		pending.push(build(env, { org, code }))
		await builds.started(labels[index] ?? '')
	}

	expect(routes(calls)).toEqual([
		{ name: poolName(org, 0), method: 'pooled' },
		{ name: poolName(org, 0), method: 'pooled' },
		{ name: poolName(org, 1), method: 'pooled' },
		{ name: await perSourceName(org, codes[1] ?? ''), method: 'own' },
		{ name: poolName(org, 0), method: 'pooled' },
		{ name: poolName(org, 1), method: 'pooled' },
		{ name: await perSourceName(org, codes[2] ?? ''), method: 'own' },
	])
	for (const label of labels) builds.release(label)
	expect(
		(await Promise.all(pending)).map((bundle) => bundle.modules['main.js']),
	).toEqual(codes)
})

test('a build that never settles keeps its pool instance refusing work, however long ago it started', async () => {
	vi.useFakeTimers({ toFake: ['Date'] })
	try {
		const org = 'org-stuck'
		const { env, calls } = createEnv()
		const builds = buildsWaitToBeReleased(calls)
		// Neither build is ever released: one holds each slot for good.
		for (const label of ['stuck-0', 'stuck-1']) {
			void build(env, { org, code: freshCode(label) }).catch(() => {})
			await builds.started(label)
		}

		for (const [label, minutesLater] of [
			['during', 0],
			['after-the-old-timeout', 16],
			['much-later', 24 * 60],
		] as const) {
			vi.setSystemTime(Date.now() + minutesLater * 60_000)
			const code = freshCode(label)
			const before = calls.length
			const pending = build(env, { org, code })
			await builds.started(label)
			builds.release(label)

			expect((await pending).modules['main.js']).toBe(code)
			// Asked both slots, was refused by both, and ran as before the pool.
			expect(routes(calls.slice(before))).toEqual([
				{ name: poolName(org, 0), method: 'pooled' },
				{ name: poolName(org, 1), method: 'pooled' },
				{ name: await perSourceName(org, code), method: 'own' },
			])
		}
		// No instance ever ran two builds at once.
		expect(Math.max(...builds.seen.mostAtOnce.values())).toBe(1)
	} finally {
		vi.useRealTimers()
	}
})

test('a build that settles after the old 15 minute window held its slot until then, and frees it when it settles', async () => {
	vi.useFakeTimers({ toFake: ['Date'] })
	try {
		const org = 'org-slow'
		const { env, calls } = createEnv()
		const builds = buildsWaitToBeReleased(calls)
		const slowCode = freshCode('slow')
		const slow = build(env, { org, code: slowCode })
		await builds.started('slow')

		vi.setSystemTime(Date.now() + 16 * 60_000)
		const secondCode = freshCode('second')
		const before = calls.length
		const second = build(env, { org, code: secondCode })
		await builds.started('second')

		// Slot 0 still refuses: the second build runs on slot 1, not beside it.
		expect(routes(calls.slice(before))).toEqual([
			{ name: poolName(org, 0), method: 'pooled' },
			{ name: poolName(org, 1), method: 'pooled' },
		])
		builds.release('second')
		expect((await second).modules['main.js']).toBe(secondCode)

		builds.release('slow')
		expect((await slow).modules['main.js']).toBe(slowCode)
		expect(Math.max(...builds.seen.mostAtOnce.values())).toBe(1)

		// Settled, so slot 0 takes the next build.
		buildsEchoTheirSource()
		const afterSettled = calls.length
		await build(env, { org, code: freshCode('after-slow') })
		expect(routes(calls.slice(afterSettled))).toEqual([
			{ name: poolName(org, 0), method: 'pooled' },
		])
	} finally {
		vi.useRealTimers()
	}
})

test('a build that fails frees its pool instance', async () => {
	const org = 'org-rejects'
	const { env, calls } = createEnv()
	vi.mocked(moduleGraph.buildKodyModuleBundle).mockRejectedValueOnce(
		new Error('The bundler failed.'),
	)
	await expect(build(env, { org, code: freshCode('rejects') })).rejects.toThrow(
		'The bundler failed.',
	)

	buildsEchoTheirSource()
	const before = calls.length
	await build(env, { org, code: freshCode('after-rejects') })
	expect(routes(calls.slice(before))).toEqual([
		{ name: poolName(org, 0), method: 'pooled' },
	])
})

test.each([
	[
		'is still on code from before the pool',
		async () => {
			throw new TypeError(
				'The RPC receiver does not implement the method "buildPooledExecuteBundle".',
			)
		},
	],
	[
		'fails for a reason of its own',
		async () => Promise.reject(new Error('Network connection lost.')),
	],
	['answers nothing', async () => undefined],
	[
		'answers with a bare build outcome',
		async (input: IsolatedExecuteBundleRequest) => ({
			ok: true,
			bundle: {
				...bundleOf(input),
				mainModule: 'built-without-the-busy-check.js',
			},
		}),
	],
	[
		'answers in another protocol version',
		async (input: IsolatedExecuteBundleRequest) => ({
			pool: 'execute-bundle-pool-0',
			busy: false,
			outcome: { ok: true, bundle: bundleOf(input) },
		}),
	],
	[
		'answers with half an outcome',
		async () => ({
			pool: 'execute-bundle-pool-1',
			busy: false,
			outcome: { ok: true },
		}),
	],
] as const)(
	'a pool instance that %s is not used: the build runs once on the instance named for its source',
	async (label, poolAnswer) => {
		const org = `org-protocol-${label.replaceAll(' ', '-')}`
		const code = freshCode(label)
		vi.spyOn(console, 'warn').mockImplementation(() => {})
		const { env, calls } = createEnv({
			isolate: async (_name, input, method) =>
				method === 'pooled'
					? await poolAnswer(input)
					: { ok: true, bundle: bundleOf(input) },
		})

		const bundle = await build(env, { org, code })

		expect(bundle).toEqual(bundleOf({ sourceFiles: sourceFilesFor(code) }))
		// It does not go on to the next slot of a pool it cannot trust.
		expect(routes(calls)).toEqual([
			{ name: poolName(org, 0), method: 'pooled' },
			{ name: await perSourceName(org, code), method: 'own' },
		])
	},
)

test('a pool instance that runs out of memory hands the build to its own instance', async () => {
	const code = freshCode('pool-reset')
	const { env, calls } = createEnv({
		isolate: async (name, input) => {
			if (name.startsWith(poolPrefix)) {
				throw new Error(durableObjectIsolateMemoryResetMessage)
			}
			return { ok: true, bundle: bundleOf(input) }
		},
	})

	const bundle = await build(env, { org: 'org-reset', code })

	expect(bundle.modules['main.js']).toBe(code)
	expect(routes(calls)).toEqual([
		{ name: poolName('org-reset', 0), method: 'pooled' },
		{ name: await perSourceName('org-reset', code), method: 'own' },
	])
})

test('a build too large for its own instance is refused with the resource limit message', async () => {
	const { env, calls } = createEnv({
		isolate: async () => {
			throw new Error(durableObjectIsolateMemoryResetMessage)
		},
	})

	const failure = await build(env, {
		org: 'org-too-large',
		code: freshCode('too-large'),
	}).catch((error: unknown) => error)

	expect(failure).toBeInstanceOf(McpCallerError)
	expect((failure as Error).message).toBe(executeBundleResourceLimitMessage)
	expect(calls).toHaveLength(2)
})

test('a failed build reports the same error from the pool as from its own instance, and is not served to the next caller', async () => {
	const failing = freshCode('fails')
	vi.mocked(moduleGraph.buildKodyModuleBundle).mockImplementation(
		async (input) => {
			if (input.sourceFiles['main.ts'] === failing) {
				throw new McpCallerError('Package "@acme/factory" was not found.')
			}
			return bundleOf(input)
		},
	)
	const pooled = createEnv()
	const unpooled = createEnv({ flagRow: { enabled: 0 } })

	// One org each: the flag read is cached per org, so sharing an org would
	// send the second call down the first call's path.
	const failureOf = async (env: Env, org: string) => {
		try {
			await build(env, { org, code: failing })
		} catch (error) {
			if (error instanceof Error) return error
		}
		throw new Error('Expected the build to fail.')
	}
	const fromPool = await failureOf(pooled.env, 'org-failure-pooled')
	const fromOwnInstance = await failureOf(unpooled.env, 'org-failure-own')

	expect(routes(pooled.calls)).toEqual([
		{ name: poolName('org-failure-pooled', 0), method: 'pooled' },
	])
	expect(routes(unpooled.calls)).toEqual([
		{ name: await perSourceName('org-failure-own', failing), method: 'own' },
	])
	expect(fromPool).toBeInstanceOf(McpCallerError)
	expect(fromOwnInstance).toBeInstanceOf(McpCallerError)
	expect({ name: fromPool.name, message: fromPool.message }).toEqual({
		name: fromOwnInstance.name,
		message: 'Package "@acme/factory" was not found.',
	})
	// Every source in the pool's instance still gets its own result.
	for (let index = 0; index < 6; index += 1) {
		const code = freshCode(`after-failure-${index}`)
		const bundle = await build(pooled.env, { org: 'org-failure-pooled', code })
		expect(bundle.modules['main.js']).toBe(code)
	}
})

test.each([
	['no flag rows (the default)', null],
	['the global row off', { enabled: 0, rollout_percent: null, audience: null }],
	['the global row off and the org row on', { enabled: 0, org_enabled: 1 }],
	['the global row on and the org row off', { enabled: 1, org_enabled: 0 }],
	['a rollout of 0 percent', { enabled: 1, rollout_percent: 0 }],
	['a flag read that fails', new Error('D1 is unavailable')],
	['a flag read that never answers', new Promise<never>(() => {})],
] as const)(
	'with %s, every build makes exactly the call it made before the pool',
	async (label, flagRow) => {
		buildsEchoTheirSource()
		const org = `org-off-${label.replaceAll(' ', '-')}`
		const { env, calls } = createEnv({ flagRow })
		vi.spyOn(console, 'warn').mockImplementation(() => {})
		const codes = [0, 1, 2].map((index) => freshCode(`${org}-${index}`))

		for (const code of codes) await build(env, { org, code })

		// The instance name, the method and the whole request of the code
		// before the pool: nothing more is sent and no pool instance is asked.
		expect(calls).toEqual(
			await Promise.all(
				codes.map(async (code) => ({
					name: await perSourceName(org, code),
					method: 'own',
					input: {
						userId: org,
						baseUrl: 'https://heykody.dev',
						sourceFiles: sourceFilesFor(code),
						request: null,
					},
				})),
			),
		)
	},
)

test.each([
	['the global row on', flagOn],
	['no global row and the org row on', { enabled: null, org_enabled: 1 }],
	[
		'a rollout of 0 percent and the org row on',
		{ enabled: 1, rollout_percent: 0, org_enabled: 1 },
	],
	['a rollout of 100 percent', { enabled: 1, rollout_percent: 100 }],
	[
		'the global row on for the experiments audience',
		{ enabled: 1, rollout_percent: null, audience: 'experiments_opt_in' },
	],
] as const)('with %s, a build runs on the pool', async (label, flagRow) => {
	buildsEchoTheirSource()
	const org = `org-on-${label.replaceAll(' ', '-')}`
	const { env, calls } = createEnv({ flagRow })

	await build(env, { org, code: freshCode(org) })

	expect(routes(calls)).toEqual([{ name: poolName(org, 0), method: 'pooled' }])
})

test('the flag is read once per org in 30 seconds; switched off, the next read sends every build the way it went before the pool, and a build running on the pool finishes there', async () => {
	vi.useFakeTimers({ toFake: ['Date'] })
	try {
		const org = 'org-flag'
		const { env, calls, flagReads, state } = createEnv()
		buildsEchoTheirSource()
		for (let index = 0; index < 5; index += 1) {
			await build(env, { org, code: freshCode(`flag-${index}`) })
		}
		expect(flagReads).toEqual([['execute-warm-bundler-pool', org]])

		// A build is running on the pool when the flag is switched off, with
		// an org row left on.
		const builds = buildsWaitToBeReleased(calls)
		const runningCode = freshCode('running-at-the-switch')
		const running = build(env, { org, code: runningCode })
		await builds.started('running-at-the-switch')
		state.flagRow = { enabled: 0, org_enabled: 1 }

		// Until the cached read expires, a build still asks the pool. Slot 0
		// is busy, so it runs on slot 1.
		vi.setSystemTime(Date.now() + 29_000)
		let before = calls.length
		const cached = build(env, { org, code: freshCode('within-the-cache') })
		await builds.started('within-the-cache')
		builds.release('within-the-cache')
		await cached
		expect(flagReads).toHaveLength(1)
		expect(routes(calls.slice(before))).toEqual([
			{ name: poolName(org, 0), method: 'pooled' },
			{ name: poolName(org, 1), method: 'pooled' },
		])

		// The cached read expires mid-sequence. From this call on, no pool
		// instance is asked, although slot 1 is free.
		vi.setSystemTime(Date.now() + 2_000)
		for (const label of ['after-the-switch-0', 'after-the-switch-1']) {
			before = calls.length
			const code = freshCode(label)
			const pending = build(env, { org, code })
			await builds.started(label)
			builds.release(label)
			await pending
			expect(calls.slice(before)).toEqual([
				{
					name: await perSourceName(org, code),
					method: 'own',
					input: {
						userId: org,
						baseUrl: 'https://heykody.dev',
						sourceFiles: sourceFilesFor(code),
						request: null,
					},
				},
			])
		}
		expect(flagReads).toHaveLength(2)

		// The build that was running on the pool was not stopped.
		builds.release('running-at-the-switch')
		expect((await running).modules['main.js']).toBe(runningCode)
	} finally {
		vi.useRealTimers()
	}
})

test('a module with no package imports is built in place and never reads the flag', async () => {
	buildsEchoTheirSource()
	const { env, calls, flagReads } = createEnv()

	await buildExecuteModuleBundle({
		env,
		baseUrl: 'https://heykody.dev',
		userId: ownerIdFromStored('org-inline'),
		code: 'export default async () => 1',
		sourceFiles: { 'main.ts': 'export default async () => 1' },
		request: null,
	})

	expect(calls).toEqual([])
	expect(flagReads).toEqual([])
})
