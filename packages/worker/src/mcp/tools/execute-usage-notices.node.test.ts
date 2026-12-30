import { DatabaseSync } from 'node:sqlite'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { expect, onTestFinished, test, vi } from 'vitest'
import { preferLocalExecuteNudgeWarning } from '#universal/prefer-local-cli-execute.ts'
import type * as AccessControlModule from '#mcp/capabilities/access-control.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { sessionRequestContext } from '#worker/test-support/request-context.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'

const { runModuleWithRegistry, routeExecuteForCaller, flags } = vi.hoisted(
	() => ({
		runModuleWithRegistry: vi.fn(),
		routeExecuteForCaller: vi.fn(),
		flags: { 'mcp-events-extension': false, 'execution-contexts': false },
	}),
)

vi.mock('#mcp/run-kody-registry.ts', () => ({ runModuleWithRegistry }))

vi.mock(
	import('#worker/execution-contexts/execute-routing.ts'),
	async (original) => ({ ...(await original()), routeExecuteForCaller }),
)

vi.mock('#mcp/capabilities/registry.ts', () => ({
	getCapabilityRegistryForContext: async () => ({ capabilityHandlers: {} }),
}))

vi.mock(
	'#mcp/capabilities/access-control.ts',
	async (importOriginal: () => Promise<typeof AccessControlModule>) => ({
		...(await importOriginal()),
		resolveCallerFeatureFlags: async () => flags,
		callerFeatureFlagEvaluationFailure: async () => null,
	}),
)

const { registerExecuteTool } = await import('./execute.ts')

const email = 'usage-notices@example.com'
const userId = testStableUserIdFromEmail(email)

/** A paid org with a credit wallet, whose one member is the caller. */
function seedOrg(now: string) {
	const sqlite = new DatabaseSync(':memory:')
	onTestFinished(() => sqlite.close())
	applyAllMigrations(sqlite, new URL('../../../migrations/', import.meta.url))
	sqlite
		.prepare(
			`INSERT INTO orgs (id, slug, plan, stripe_plan, stripe_credits_eligible, created_at, updated_at)
			 VALUES (?, 'notices', 'pro', 'pro', 1, ?, ?)`,
		)
		.run(userId, now, now)
	sqlite
		.prepare(
			`INSERT INTO users (username, email, password_hash, stable_user_id, personal_org_id)
			 VALUES ('notices', ?, 'x', ?, ?)`,
		)
		.run(email, userId, userId)
	sqlite
		.prepare(
			`INSERT INTO credit_wallets (user_id, balance_micro_usd, created_at, updated_at)
			 VALUES (?, 5000000, ?, ?)`,
		)
		.run(userId, now, now)
	return sqlite
}

async function getHandler(db: Pick<D1Database, 'prepare'>) {
	const env = {
		...createInMemoryUserMeterEnv().env,
		APP_DB: db,
		BUNDLE_ARTIFACTS_KV: createMemoryKvNamespace().kv,
	}
	const registerTool = vi.fn()
	await registerExecuteTool({
		server: { registerTool } as never,
		getEnv: () => env,
		getCallerContext: () => ({
			baseUrl: 'https://example.com',
			user: { userId, personalOrgId: userId, email },
			request: sessionRequestContext(userId, 'notices'),
		}),
		requireDomain: vi.fn(),
		getLoopbackExports: vi.fn(),
	} as never)
	return registerTool.mock.calls[0]?.[2] as (input: {
		code: string
		conversationId: string
	}) => Promise<CallToolResult>
}

test('usage notices on a new worker share one usage read and fail on their own', async () => {
	vi.useFakeTimers({ toFake: ['Date'] })
	onTestFinished(() => {
		vi.useRealTimers()
	})
	const now = new Date().toISOString()
	const sqlite = seedOrg(now)
	sqlite
		.prepare(
			`INSERT INTO usage_rollups (user_id, metric, month, event_count)
			 VALUES (?, 'dynamic_worker_day', ?, 1000000)`,
		)
		.run(userId, now.slice(0, 7))

	async function runNewWorker(name: string, failingSql?: string) {
		let usageReads = 0
		const real = createD1FromSqlite(sqlite)
		const db = {
			...real,
			prepare(sql: string) {
				if (sql.includes('FROM usage_rollups')) usageReads += 1
				if (failingSql && sql.includes(failingSql)) throw new Error('D1 down')
				return real.prepare(sql)
			},
		}
		vi.clearAllMocks()
		const handler = await getHandler(db)
		runModuleWithRegistry.mockImplementationOnce(
			async (...args: Array<unknown>) => {
				const options = args[4] as {
					claimWorkerDay: (id: string) => Promise<unknown>
				}
				await options.claimWorkerDay(name)
				return { result: { ok: true }, logs: [] }
			},
		)
		const response = await handler({
			code: 'export default async () => ({ ok: true })',
			conversationId: name,
		})
		expect(response.isError).toBeFalsy()
		const text = response.content
			.map((block) => (block.type === 'text' ? block.text : ''))
			.join('\n')
		return {
			usageReads,
			preferLocalAt: text.indexOf(preferLocalExecuteNudgeWarning),
			headsUpAt: text.indexOf('Usage heads-up:'),
			warnings: consoleWarn.mock.calls.map(([message]) => message).sort(),
		}
	}

	const both = await runNewWorker('notices-both')
	expect(both.usageReads).toBe(1)
	expect(both.preferLocalAt).toBeGreaterThan(-1)
	expect(both.headsUpAt).toBeGreaterThan(both.preferLocalAt)

	consoleWarn.mockImplementation(() => {})
	const switchDown = await runNewWorker(
		'notices-switch-down',
		'SELECT usage_warnings_enabled',
	)
	expect(switchDown.preferLocalAt).toBeGreaterThan(-1)
	expect(switchDown.headsUpAt).toBe(-1)
	expect(switchDown.warnings).toEqual(['compute-include-heads-up-failed'])

	const usageDown = await runNewWorker(
		'notices-usage-down',
		'FROM usage_rollups',
	)
	expect(usageDown).toEqual({
		usageReads: 1,
		preferLocalAt: -1,
		headsUpAt: -1,
		warnings: [
			'compute-include-heads-up-failed',
			'prefer-local-execute-nudge-monthly-read-failed',
		],
	})
})

test('a finished machine run reads usage beside its notices, and each fails on its own', async () => {
	const noticesSql = 'FROM execution_context_notices'
	const usageSql = 'FROM org_limit_overrides'
	flags['execution-contexts'] = true
	onTestFinished(() => {
		flags['execution-contexts'] = false
	})

	async function runOnMachine(input: {
		held?: string
		failing?: Array<string>
	}) {
		const now = new Date().toISOString()
		const sqlite = seedOrg(now)
		sqlite
			.prepare(
				`INSERT INTO execution_contexts (id, org_id, operator_user_id, all_members, name,
					public_key_jwk, thumbprint, created_at)
				 VALUES ('ec_box', ?, ?, 0, 'build-box', '{}', 'thumb', ?)`,
			)
			.run(userId, userId, now)
		sqlite
			.prepare(
				`INSERT INTO execution_context_notices (context_id, org_id, kind, fingerprint,
					detail_json, raised_at, updated_at)
				 VALUES ('ec_box', ?, 'misconfigured', 'print', '{"codes":["login_stale"]}', ?, ?)`,
			)
			.run(userId, now, now)
		const real = createD1FromSqlite(sqlite)
		const reads: Array<string> = []
		let ended = false
		const gate = Promise.withResolvers<void>()
		const db = {
			...real,
			prepare(sql: string) {
				const watched = [noticesSql, usageSql].find((part) =>
					sql.includes(part),
				)
				if (watched) reads.push(watched)
				if (!watched || !ended) return real.prepare(sql)
				return {
					bind: (...values: Array<unknown>) => ({
						async all() {
							if (watched === input.held) await gate.promise
							if (input.failing?.includes(watched)) throw new Error('D1 down')
							return await real
								.prepare(sql)
								.bind(...values)
								.all()
						},
					}),
				}
			},
		} as unknown as Pick<D1Database, 'prepare'>
		vi.clearAllMocks()
		const run = Promise.withResolvers<void>()
		routeExecuteForCaller.mockImplementationOnce(async () => {
			await run.promise
			return {
				kind: 'ran',
				metadata: {
					id: 'ec_box',
					name: 'build-box',
					yours: true,
					fellBackToCloud: false,
					attempts: [],
				},
				result: {
					content: [],
					structuredContent: { result: 42 },
					isError: false,
				},
			}
		})
		const handler = await getHandler(db)
		let answered = false
		const answer = handler({
			code: 'export default async () => 42',
			conversationId: 'machine-run',
		}).finally(() => {
			answered = true
		})
		await vi.waitFor(() => expect(routeExecuteForCaller).toHaveBeenCalled())
		// The run can change both, so neither may be read before it ends. The
		// one read here is the entitlement warm-up every call starts with.
		expect(reads).toEqual([usageSql])
		reads.length = 0
		ended = true
		run.resolve()
		if (input.held) {
			await vi.waitFor(() =>
				expect([...reads].sort()).toEqual([noticesSql, usageSql].sort()),
			)
			await new Promise((resolve) => setTimeout(resolve, 20))
			expect(answered).toBe(false)
			gate.resolve()
		}
		const response = await answer
		expect(response).toMatchObject({
			isError: false,
			structuredContent: { result: 42 },
		})
		expect(reads.filter((read) => read === usageSql)).toHaveLength(1)
		return {
			notices: response.structuredContent?.['notices'],
			usage: response.structuredContent?.['usage'],
			warnings: consoleWarn.mock.calls.map(([message]) => message),
		}
	}

	const notices = [expect.objectContaining({ kind: 'context-misconfigured' })]
	const usage = expect.objectContaining({
		day: expect.objectContaining({ used: 0 }),
	})
	const whole = { notices, usage, warnings: [] }
	expect(await runOnMachine({ held: noticesSql })).toEqual(whole)
	expect(await runOnMachine({ held: usageSql })).toEqual(whole)

	consoleWarn.mockImplementation(() => {})
	const usageFailed = ['execute-usage-read-failed']
	expect(await runOnMachine({ failing: [noticesSql] })).toEqual({
		...whole,
		notices: undefined,
	})
	// The usage read fails while the notices are still out.
	expect(await runOnMachine({ held: noticesSql, failing: [usageSql] })).toEqual(
		{ notices, usage: undefined, warnings: usageFailed },
	)
	expect(await runOnMachine({ failing: [noticesSql, usageSql] })).toEqual({
		notices: undefined,
		usage: undefined,
		warnings: usageFailed,
	})
})
