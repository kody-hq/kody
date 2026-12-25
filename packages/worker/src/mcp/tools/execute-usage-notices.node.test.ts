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

const { runModuleWithRegistry } = vi.hoisted(() => ({
	runModuleWithRegistry: vi.fn(),
}))

vi.mock('#mcp/run-kody-registry.ts', () => ({ runModuleWithRegistry }))

vi.mock('#mcp/capabilities/registry.ts', () => ({
	getCapabilityRegistryForContext: async () => ({ capabilityHandlers: {} }),
}))

vi.mock(
	'#mcp/capabilities/access-control.ts',
	async (importOriginal: () => Promise<typeof AccessControlModule>) => ({
		...(await importOriginal()),
		resolveCallerFeatureFlags: async () => ({ 'mcp-events-extension': false }),
		callerFeatureFlagEvaluationFailure: async () => null,
	}),
)

const { registerExecuteTool } = await import('./execute.ts')

test('usage notices on a new worker share one usage read and fail on their own', async () => {
	const email = 'usage-notices@example.com'
	const userId = testStableUserIdFromEmail(email)
	vi.useFakeTimers({ toFake: ['Date'] })
	const now = new Date().toISOString()
	const sqlite = new DatabaseSync(':memory:')
	onTestFinished(() => {
		vi.useRealTimers()
		sqlite.close()
	})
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
		const env = {
			...createInMemoryUserMeterEnv().env,
			APP_DB: db,
			BUNDLE_ARTIFACTS_KV: createMemoryKvNamespace().kv,
		}
		vi.clearAllMocks()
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
		const handler = registerTool.mock.calls[0]?.[2] as (input: {
			code: string
			conversationId: string
		}) => Promise<CallToolResult>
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
