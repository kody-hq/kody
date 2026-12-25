import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { expect, test, vi } from 'vitest'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { executeBundleResourceLimitMessage } from '#mcp/execute-bundle-limit-messages.ts'
import { durableObjectIsolateMemoryResetMessage } from '#worker/sentry-options.ts'
import {
	buildExecuteModuleBundle,
	executeBundlePoolSize,
	runIsolatedExecuteBundleBuild,
	type IsolatedExecuteBundleOutcome,
	type IsolatedExecuteBundleRequest,
} from './isolated-execute-bundle.ts'
import * as moduleGraph from './module-graph.ts'

vi.mock('./module-graph.ts', async () => {
	const actual = await vi.importActual<typeof moduleGraph>('./module-graph.ts')
	return { ...actual, buildKodyModuleBundle: vi.fn() }
})

const poolPrefix = 'isolated-execute-bundle-pool-'
const importLine = `import status from 'kody:@acme/factory/status'`

function freshCode(label: string) {
	return `// ${label}\n${importLine}\nexport default async () => status()`
}

function sourceFilesFor(code: string) {
	return { 'main.ts': code, 'package.json': '{}' }
}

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

type Isolate = (
	name: string,
	input: IsolatedExecuteBundleRequest,
) => Promise<IsolatedExecuteBundleOutcome>

/**
 * `REPO_SESSION` whose instances run `isolate` behind a structured-clone
 * boundary, and an `APP_DB` that answers the pool flag read with `flagRow`.
 */
function createEnv(options?: {
	isolate?: Isolate
	flagRow?: Record<string, unknown> | null | Error
}) {
	const calls: Array<{ name: string; refuseWhenBusy: boolean }> = []
	const flagReads: Array<Array<unknown>> = []
	const state = { flagRow: options?.flagRow ?? null }
	const env = {
		APP_DB: {
			prepare() {
				return {
					bind(...values: Array<unknown>) {
						return {
							async first() {
								flagReads.push(values)
								if (state.flagRow instanceof Error) throw state.flagRow
								return state.flagRow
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
					async buildIsolatedExecuteBundle(
						input: IsolatedExecuteBundleRequest,
					) {
						const cloned = structuredClone(input)
						calls.push({
							name,
							refuseWhenBusy: cloned.refuseWhenBusy === true,
						})
						return structuredClone(
							options?.isolate
								? await options.isolate(name, cloned)
								: await runIsolatedExecuteBundleBuild(env, cloned),
						)
					},
				}
			},
		},
	} as unknown as Env
	return { env, calls, flagReads, state }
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

test('a pool instance runs one build at a time; a second build runs on the instance named for its source', async () => {
	const { env, calls } = createEnv()
	let running = 0
	let mostRunningAtOnce = 0
	const releases: Array<() => void> = []
	vi.mocked(moduleGraph.buildKodyModuleBundle).mockImplementation(
		async (input) => {
			running += 1
			mostRunningAtOnce = Math.max(mostRunningAtOnce, running)
			await new Promise<void>((resolve) => releases.push(resolve))
			running -= 1
			return {
				mainModule: 'main.js',
				modules: { 'main.js': input.sourceFiles['main.ts'] ?? '' },
				dependencies: [],
			}
		},
	)
	const codes = [0, 1, 2].map((index) => freshCode(`concurrent-${index}`))

	const pending = codes.map((code) => build(env, { org: 'org-busy', code }))
	await vi.waitFor(() => expect(releases).toHaveLength(3))
	for (const release of releases) release()
	const bundles = await Promise.all(pending)

	// Each build got its own source back, never a neighbour's.
	expect(bundles.map((bundle) => bundle.modules['main.js'])).toEqual(codes)
	// One build holds a pool instance; the other two were refused there and
	// ran on the instances named for their source, as before the pool.
	const ownInstances = calls
		.filter((call) => !call.name.startsWith(poolPrefix))
		.map((call) => call.name)
	const perSourceNames = await Promise.all(
		codes.map((code) => perSourceName('org-busy', code)),
	)
	expect(ownInstances).toHaveLength(2)
	expect(new Set(ownInstances).size).toBe(2)
	expect(ownInstances.every((name) => perSourceNames.includes(name))).toBe(true)
	// The two refused builds asked every pool instance before leaving it.
	expect(calls.filter((call) => call.name.startsWith(poolPrefix))).toHaveLength(
		1 + 2 * executeBundlePoolSize,
	)
	// All three ran at once only because two of them ran outside the pool.
	expect(mostRunningAtOnce).toBe(3)

	// The pool instance takes work again once its build has finished.
	buildsEchoTheirSource()
	const before = calls.length
	await build(env, { org: 'org-busy', code: freshCode('after-busy') })
	expect(calls.slice(before)).toEqual([
		{ name: expect.stringContaining(poolPrefix), refuseWhenBusy: true },
	])
})

test('a build its caller stopped waiting for does not keep the pool instance refusing work', async () => {
	vi.useFakeTimers({ toFake: ['Date'] })
	try {
		const { env, calls } = createEnv()
		vi.mocked(moduleGraph.buildKodyModuleBundle).mockImplementationOnce(
			() => new Promise(() => {}),
		)
		void build(env, { org: 'org-stuck', code: freshCode('stuck') }).catch(
			() => {},
		)
		await vi.waitFor(() =>
			expect(moduleGraph.buildKodyModuleBundle).toHaveBeenCalled(),
		)
		buildsEchoTheirSource()

		await build(env, { org: 'org-stuck', code: freshCode('during') })
		expect(calls.at(-1)?.name.startsWith(poolPrefix)).toBe(false)

		vi.setSystemTime(Date.now() + 16 * 60_000)
		const before = calls.length
		await build(env, { org: 'org-stuck', code: freshCode('later') })
		expect(calls.slice(before).map((call) => call.name)).toEqual([
			expect.stringContaining(poolPrefix),
		])
	} finally {
		vi.useRealTimers()
	}
})

test('a pool instance that runs out of memory hands the build to its own instance', async () => {
	const code = freshCode('pool-reset')
	const { env, calls } = createEnv({
		isolate: async (name, input) => {
			if (name.startsWith(poolPrefix)) {
				throw new Error(durableObjectIsolateMemoryResetMessage)
			}
			return {
				ok: true,
				bundle: {
					mainModule: 'main.js',
					modules: { 'main.js': input.sourceFiles['main.ts'] ?? '' },
					dependencies: [],
				},
			}
		},
	})

	const bundle = await build(env, { org: 'org-reset', code })

	expect(bundle.modules['main.js']).toBe(code)
	expect(calls.map((call) => call.name)).toEqual([
		expect.stringContaining(poolPrefix),
		await perSourceName('org-reset', code),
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
			return {
				mainModule: 'main.js',
				modules: { 'main.js': input.sourceFiles['main.ts'] ?? '' },
				dependencies: [],
			}
		},
	)
	const pooled = createEnv()
	const unpooled = createEnv({ flagRow: { enabled: 0 } })

	const failureOf = async (env: Env) => {
		try {
			await build(env, { org: 'org-failure', code: failing })
		} catch (error) {
			if (error instanceof Error) return error
		}
		throw new Error('Expected the build to fail.')
	}
	const fromPool = await failureOf(pooled.env)
	const fromOwnInstance = await failureOf(unpooled.env)

	expect(fromPool).toBeInstanceOf(McpCallerError)
	expect(fromOwnInstance).toBeInstanceOf(McpCallerError)
	expect({ name: fromPool.name, message: fromPool.message }).toEqual({
		name: fromOwnInstance.name,
		message: 'Package "@acme/factory" was not found.',
	})
	expect(pooled.calls.every((call) => call.name.startsWith(poolPrefix))).toBe(
		true,
	)
	// Every source in the pool's instance still gets its own result.
	for (let index = 0; index < 6; index += 1) {
		const code = freshCode(`after-failure-${index}`)
		const bundle = await build(pooled.env, { org: 'org-failure', code })
		expect(bundle.modules['main.js']).toBe(code)
	}
})

test('with the pool switched off, or its switch unreadable, every build runs on the instance named for its source', async () => {
	buildsEchoTheirSource()
	for (const [org, flagRow] of [
		['org-off', { enabled: 0, rollout_percent: null, audience: null }],
		['org-override-off', { enabled: 1, org_enabled: 0 }],
		['org-unreadable', new Error('D1 is unavailable')],
	] as const) {
		const { env, calls } = createEnv({ flagRow })
		vi.spyOn(console, 'warn').mockImplementation(() => {})
		const codes = [0, 1, 2].map((index) => freshCode(`${org}-${index}`))

		for (const code of codes) await build(env, { org, code })

		expect(calls).toEqual(
			await Promise.all(
				codes.map(async (code) => ({
					name: await perSourceName(org, code),
					refuseWhenBusy: false,
				})),
			),
		)
	}
})

test('the pool switch is read once per org in 30 seconds, and a change then takes effect', async () => {
	vi.useFakeTimers({ toFake: ['Date'] })
	try {
		buildsEchoTheirSource()
		const { env, calls, flagReads, state } = createEnv()

		for (let index = 0; index < 5; index += 1) {
			await build(env, { org: 'org-flag', code: freshCode(`flag-${index}`) })
		}
		expect(flagReads).toEqual([['execute-warm-bundler-pool', 'org-flag']])

		state.flagRow = { enabled: 0 }
		vi.setSystemTime(Date.now() + 31_000)
		const before = calls.length
		const code = freshCode('flag-after-change')
		await build(env, { org: 'org-flag', code })

		expect(flagReads).toHaveLength(2)
		expect(calls.slice(before)).toEqual([
			{ name: await perSourceName('org-flag', code), refuseWhenBusy: false },
		])
	} finally {
		vi.useRealTimers()
	}
})

test('a module with no package imports is built in place and never reads the switch', async () => {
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
