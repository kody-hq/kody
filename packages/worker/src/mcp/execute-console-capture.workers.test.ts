import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { runBundledModuleWithRegistry } from '#mcp/run-kody-registry.ts'
import { buildKodyModuleBundle } from '#worker/package-runtime/module-graph.ts'
import { silenceIncidentalRuntimeWarnings } from '#worker/test-support/incidental-runtime-warnings.ts'

/**
 * Regression coverage for sandbox console capture: user modules are loaded via
 * `import("./main.js")`, so a lexical `const console` in `evaluate()` cannot
 * shadow the free `console` binding those modules resolve. Capture patches
 * `globalThis.console` once per isolate and routes each call's logs through
 * AsyncLocalStorage (like fetch), so reused dynamic workers never write into
 * another run's `__logs`, even when runs overlap.
 */

const reuseEnv = {
	...env,
	APP_COMMIT_SHA: 'b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3',
} as Env

function createCaller(userId: string) {
	return createMcpCallerContext({
		source: { kind: 'mcp-oauth' },
		baseUrl: 'https://kody.dev',
		user: {
			userId: personIdFromStored(userId),
			email: `${userId}@example.com`,
			displayName: 'Console Capture',
		},
	})
}

async function bundleLines(runEnv: Env, userId: string, lines: Array<string>) {
	return await buildKodyModuleBundle({
		env: runEnv,
		baseUrl: 'https://kody.dev',
		userId,
		sourceFiles: { 'entry.ts': lines.join('\n') },
		entryPoint: 'entry.ts',
	})
}

async function runBundle(
	runEnv: Env,
	userId: string,
	bundle: Awaited<ReturnType<typeof bundleLines>>,
	additionalTools?: Record<string, () => Promise<unknown>>,
	onConsole?: (lines: Array<string>) => Promise<void>,
) {
	return await runBundledModuleWithRegistry(
		runEnv,
		createCaller(userId),
		bundle,
		undefined,
		{
			skipCapabilityRegistry: true,
			...(additionalTools ? { additionalTools } : {}),
			...(onConsole ? { onConsole } : {}),
		},
	)
}

test(
	'console capture contract: levels on success, capture through throw, and unshimmed methods',
	{ timeout: 60_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const userId = ownerIdFromStored('user-console-capture-contract')
		const cases = [
			{
				label: 'log/warn/error levels are captured with the correct prefix',
				lines: [
					"\tconsole.log('alpha')",
					"\tconsole.log('beta')",
					"\tconsole.warn('heads up')",
					"\tconsole.error('boom line')",
					"\treturn 'ok'",
				],
				expected: {
					error: undefined,
					result: 'ok',
					logs: ['alpha', 'beta', '[warn] heads up', '[error] boom line'],
				},
			},
			{
				label: 'logs emitted before a throw are still captured',
				lines: [
					"\tconsole.log('before throw')",
					"\tconsole.warn('about to fail')",
					"\tthrow new Error('sandbox boom')",
				],
				expected: {
					error: 'sandbox boom',
					result: undefined,
					logs: ['before throw', '[warn] about to fail'],
				},
			},
			{
				// Unshimmed console methods (table, dir, count, time, …) do not
				// throw; only console.log output is included in the captured logs.
				label: 'unshimmed console methods',
				lines: [
					"\tconsole.log('before table')",
					'\tconsole.table({ ok: true })',
					'\tconsole.dir({ ok: true })',
					"\tconsole.count('label')",
					"\tconsole.countReset('label')",
					"\tconsole.time('t')",
					"\tconsole.timeEnd('t')",
					"\treturn 'ok'",
				],
				expected: { error: undefined, result: 'ok', logs: ['before table'] },
			},
		]
		for (const { label, lines, expected } of cases) {
			const bundle = await bundleLines(env, userId, [
				'export default async function main() {',
				...lines,
				'}',
			])
			const run = await runBundle(env, userId, bundle)
			expect({
				label,
				error: run.error,
				result: run.result,
				logs: run.logs,
			}).toEqual({ label, ...expected })
		}
	},
)

test(
	'reused dynamic workers capture only the current run logs',
	{ timeout: 60_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const userId = ownerIdFromStored('user-console-capture-reuse')
		// Identical code + modules + acting user => same dynamic-worker id.
		// Per-run labels arrive through RPC dispatchers, not baked code.
		const bundle = await bundleLines(reuseEnv, userId, [
			"import { kody } from 'kody:runtime'",
			'export default async function main() {',
			'\tconst { label } = await kody.ping_capability({})',
			'\tconsole.log(label)',
			'\tconsole.log(`${label}-tail`)',
			'\treturn label',
			'}',
		])
		for (const label of ['first-run', 'second-run']) {
			const run = await runBundle(reuseEnv, userId, bundle, {
				ping_capability: async () => ({ label }),
			})
			expect(run.error).toBeUndefined()
			expect(run.logs).toEqual([label, `${label}-tail`])
		}
	},
)

test.each([false, true])(
	'overlapping runs on one dynamic worker capture only their own logs, streaming %s',
	{ timeout: 60_000 },
	async (streaming) => {
		silenceIncidentalRuntimeWarnings()
		const userId = ownerIdFromStored('user-console-capture-overlap')
		// Same code + acting user => same dynamic-worker id for every run.
		const bundle = await bundleLines(reuseEnv, userId, [
			"import { kody } from 'kody:runtime'",
			'export default async function main() {',
			'\tconst { label } = await kody.ping_capability({})',
			'\tconsole.log(`${label}-before`)',
			'\tawait kody.rendezvous_capability({})',
			'\tconsole.warn(`${label}-after`)',
			'\treturn label',
			'}',
		])
		// Both runs log once, then wait until the other has logged too, so
		// each run's second log happens while the other run is still active.
		let arrivals = 0
		let releaseBoth!: () => void
		const bothArrived = new Promise<void>((resolve) => {
			releaseBoth = resolve
		})
		const live = { first: [] as Array<string>, second: [] as Array<string> }
		const runOverlapping = (label: keyof typeof live) =>
			runBundle(
				reuseEnv,
				userId,
				bundle,
				{
					ping_capability: async () => ({ label }),
					rendezvous_capability: async () => {
						arrivals += 1
						if (arrivals === 2) releaseBoth()
						await bothArrived
						return {}
					},
				},
				streaming
					? async (lines) => {
							live[label].push(...lines)
						}
					: undefined,
			)
		const [first, second] = await Promise.all([
			runOverlapping('first'),
			runOverlapping('second'),
		])
		expect(
			[first, second].map(({ error, result, logs }) => ({
				error,
				result,
				logs,
			})),
		).toEqual([
			{
				error: undefined,
				result: 'first',
				logs: ['first-before', '[warn] first-after'],
			},
			{
				error: undefined,
				result: 'second',
				logs: ['second-before', '[warn] second-after'],
			},
		])

		if (streaming)
			expect(live).toEqual({ first: first.logs, second: second.logs })
		for (const label of ['third', 'fourth']) {
			const run = await runBundle(reuseEnv, userId, bundle, {
				ping_capability: async () => ({ label }),
				rendezvous_capability: async () => ({}),
			})
			expect({ error: run.error, logs: run.logs }).toEqual({
				error: undefined,
				logs: [`${label}-before`, `[warn] ${label}-after`],
			})
		}
	},
)

test(
	'console overwrites from one run do not leak into the next run on a reused worker',
	{ timeout: 60_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const userId = ownerIdFromStored('user-console-capture-overwrite')
		const bundle = await bundleLines(reuseEnv, userId, [
			"import { kody } from 'kody:runtime'",
			'export default async function main() {',
			'\tconst { label, clobber } = await kody.ping_capability({})',
			'\tconsole.log(label)',
			"\tif (clobber === 'method') console.log = () => {}",
			"\tif (clobber === 'object') globalThis.console = { log() {}, warn() {} }",
			'\treturn label',
			'}',
		])
		const runs = []
		for (const [label, clobber] of [
			['clobber-method', 'method'],
			['after-method', null],
			['clobber-object', 'object'],
			['after-object', null],
		] as const) {
			const run = await runBundle(reuseEnv, userId, bundle, {
				ping_capability: async () => ({ label, clobber }),
			})
			runs.push({ error: run.error, logs: run.logs })
		}
		expect(runs).toEqual([
			{ error: undefined, logs: ['clobber-method'] },
			{ error: undefined, logs: ['after-method'] },
			{ error: undefined, logs: ['clobber-object'] },
			{ error: undefined, logs: ['after-object'] },
		])
	},
)

test(
	'an unresponsive console observer cannot turn a successful evaluation into a timeout',
	{ timeout: 60_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const userId = ownerIdFromStored('user-console-stall')
		const bundle = await bundleLines(env, userId, [
			'export default function main() {',
			"  console.log('finished')",
			'  return 42',
			'}',
		])
		const received: Array<string> = []
		let release!: () => void
		const stalled = new Promise<void>((resolve) => {
			release = resolve
		})
		try {
			const result = await runBundledModuleWithRegistry(
				env,
				createCaller(userId),
				bundle,
				undefined,
				{
					skipCapabilityRegistry: true,
					executorTimeoutMs: 3000,
					onConsole: async (lines) => {
						received.push(...lines)
						await stalled
					},
				},
			)
			expect(result.error).toBeUndefined()
			expect(result.result).toBe(42)
			expect(result.logs).toEqual(['finished'])
			expect(received).toEqual(result.logs)
		} finally {
			release()
		}
	},
)

test(
	'the host delivers the trailing burst once when the sandbox returns during a console RPC',
	{ timeout: 60_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const userId = ownerIdFromStored('user-console-tail')
		const bundle = await bundleLines(env, userId, [
			'export default function main() {',
			"  for (let i = 0; i < 85; i++) console.log('line ' + i)",
			'  return 42',
			'}',
		])
		const received: Array<string> = []
		const sizes: Array<number> = []
		const result = await runBundle(env, userId, bundle, {}, async (lines) => {
			sizes.push(lines.length)
			received.push(...lines)
			await new Promise((resolve) => setTimeout(resolve, 5))
		})
		expect(result.result).toBe(42)
		expect(Math.max(...sizes)).toBeLessThanOrEqual(32)
		expect(received).toEqual(Array.from({ length: 85 }, (_, i) => 'line ' + i))
	},
)

test(
	'a build reader gets live console lines before the sandbox can finish, then resumes without a duplicate',
	{ timeout: 60_000 },
	async () => {
		silenceIncidentalRuntimeWarnings()
		const { buildConsoleReporter } =
			await import('#worker/run-records/build-progress.ts')
		const { runLogRpc } = await import('#worker/run-records/service.ts')
		const userId = ownerIdFromStored(
			'user-console-stream-' + crypto.randomUUID(),
		)
		const rpc = runLogRpc({ env, userId })
		const id = 'dynwf-console'
		await rpc.upsertWorkflowProjection({
			id,
			sourceType: 'inline',
			workflowName: 'packagePublishExternalPush',
			isPackageBuild: true,
			bindingName: 'DYNAMIC_CALLABLE_WORKFLOWS',
			idempotencyKey: userId + ':packagePublishExternalPush:v3:example',
			runAt: new Date().toISOString(),
			status: 'running',
		})
		const bundle = await bundleLines(env, userId, [
			"import { kody } from 'kody:runtime'",
			'export default async function main() {',
			"  console.log('compiling')",
			"  console.warn('a warning')",
			'  await kody.rendezvous_capability({})',
			"  console.error('missing import')",
			"  throw new Error('compile failed')",
			'}',
		])
		let release!: () => void
		const gate = new Promise<void>((resolve) => {
			release = resolve
		})
		let finished = false
		const read = { owner: userId, id, includeAttempts: true }
		const first = rpc.readBuildSnapshot({ ...read, wait: true })
		const execution = runBundledModuleWithRegistry(
			env,
			createCaller(userId),
			bundle,
			undefined,
			{
				skipCapabilityRegistry: true,
				additionalTools: {
					rendezvous_capability: async () => {
						await gate
						return {}
					},
				},
				onConsole: buildConsoleReporter(env, userId, id, 'attempt-1'),
			},
		).then((result) => {
			finished = true
			return result
		})
		try {
			const live = await first
			expect(finished).toBe(false)
			expect(live?.events).toMatchObject([
				{
					output: [
						{
							source: 'executor',
							attemptId: 'attempt-1',
							level: 'log',
							message: 'compiling',
						},
						{ level: 'warn', message: 'a warning' },
					],
				},
			])
			const next = rpc.readBuildSnapshot({
				...read,
				after: live!.events[0]!.seq,
				wait: true,
			})
			release()
			expect((await next)?.events).toMatchObject([
				{ output: [{ level: 'error', message: 'missing import' }] },
			])
			expect(await execution).toMatchObject({
				logs: ['compiling', '[warn] a warning', '[error] missing import'],
				error: 'compile failed',
			})
		} finally {
			release()
			await execution
		}
	},
)
