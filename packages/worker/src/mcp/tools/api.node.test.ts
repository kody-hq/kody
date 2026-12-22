import { DatabaseSync } from 'node:sqlite'
import type { JobsServiceContract } from '@kody-internal/shared/jobs/rpc.ts'
import { expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { defaultExecutionResponseLimitBytes } from '#mcp/executor.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { buildMcpUserContextFromGrantProps } from '#worker/mcp-auth-user-context.ts'
import { apiToolOutputSchema, registerApiTool } from './api.ts'
import { expectMcpToolStructuredContent } from '#worker/test-support/mcp-tool-output-validation.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'

const migrationsDirectory = new URL('../../../migrations/', import.meta.url)

type ToolHandler = (input: {
	operationId: string
	params?: Record<string, unknown>
}) => Promise<{
	isError?: boolean
	content: Array<{ type: 'text'; text: string }>
	structuredContent: Record<string, unknown> & {
		error?: { code: string; message: string; details?: unknown }
	}
}>

async function createAgent(
	jobs?: Pick<JobsServiceContract, 'runJobNowFollow'>,
	clientName?: string,
) {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, migrationsDirectory)
	const email = 'api-tool@example.com'
	const userId = testStableUserIdFromEmail(email)
	sqlite
		.prepare(
			`INSERT INTO users (id, username, email, password_hash, stable_user_id, email_verified_at)
			 VALUES (1, 'api-tool', ?, 'hash', ?, '2026-01-01T00:00:00.000Z')`,
		)
		.run(email, userId)
	const env = {
		APP_DB: createD1FromSqlite(sqlite),
		COOKIE_SECRET: 'test-cookie-secret',
		...createInMemoryUserMeterEnv().env,
		...(jobs ? { JOBS: jobs } : {}),
		...(clientName && {
			OAUTH_PROVIDER: { lookupClient: async () => ({ clientName }) },
		}),
	} as unknown as Env
	const authContext = await buildMcpUserContextFromGrantProps(env, { userId })
	const callerContext = createMcpCallerContext({
		source: { kind: 'mcp-oauth' },
		baseUrl: 'https://kody.test',
		user: authContext?.user ?? null,
		oauthClientId: clientName ? `registered-${clientName}` : null,
	})
	const registerTool = vi.fn()
	const agent = {
		lane: 'stateless',
		server: { registerTool },
		getEnv: () => env,
		getCallerContext: () => ({ ...callerContext }),
	}
	await registerApiTool(agent as never)
	return {
		registerTool,
		handler: () => registerTool.mock.calls[0]?.[2] as ToolHandler,
	}
}

test('logs resolved MCP kind on bootstrap without logging the credential', async () => {
	using info = vi.spyOn(console, 'info').mockImplementation(() => {})
	const agent = await createAgent(undefined, 'Grok Bot')
	const result = await agent.handler()({
		operationId: 'cliCredentialBootstrap',
	})
	expect(result.isError).toBeUndefined()
	const log = info.mock.calls.find(
		([message, payload]) =>
			message === 'mcp-event' && String(payload).includes('"lane":"stateless"'),
	)
	expect(JSON.parse(String(log?.[1]))).toMatchObject({
		capabilityName: 'cliCredentialBootstrap',
		outcome: 'success',
		context: { mcpClientKind: 'grok-bot', lane: 'stateless' },
	})
	expect(log?.[1]).not.toMatch(/kody_bc_|kody_at_/)
})

test('omits CLI guidance from the api description for a registered web client', async () => {
	const agent = await createAgent(undefined, 'ChatGPT')
	expect(agent.registerTool.mock.calls[0]?.[1].description).not.toContain(
		'cliCredentialBootstrap',
	)
})

test.each([undefined, false])(
	'the api tool returns a job follow handle with wait: %s',
	async (wait) => {
		const pending = { status: 'in_progress', run_id: 'run-123' } as const
		const runJobNowFollow = vi.fn(async () => pending)
		const agent = await createAgent({ runJobNowFollow })
		const result = await agent.handler()({
			operationId: 'jobRunNow',
			params: { id: 'job-123', ...(wait === undefined ? {} : { wait }) },
		})
		expect(result.isError).toBeUndefined()
		expect(result.structuredContent).toEqual({
			operationId: 'jobRunNow',
			result: pending,
		})
		expect(runJobNowFollow).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ jobId: 'job-123', wait: false }),
		)
	},
)

test('the api tool registers for signed-in callers and runs operations', async () => {
	const agent = await createAgent()
	expect(agent.registerTool).toHaveBeenCalledTimes(1)
	expect(agent.registerTool.mock.calls[0]?.[0]).toBe('api')
	const description = agent.registerTool.mock.calls[0]?.[1].description
	expect(description).toContain('then `kody execute`')
	expect(description).not.toContain('--local')

	const me = await agent.handler()({ operationId: 'metaGetCurrentUser' })
	expect(me.isError).toBeUndefined()
	expect(me.structuredContent['operationId']).toBe('metaGetCurrentUser')
	expect(JSON.stringify(me.structuredContent['result'])).toContain(
		'api-tool@example.com',
	)
	expectMcpToolStructuredContent(apiToolOutputSchema, me.structuredContent)

	const unknown = await agent.handler()({ operationId: 'noSuchOperation' })
	expect(unknown.isError).toBe(true)
	expect(unknown.structuredContent.error?.code).toBe('not_found')
	expectMcpToolStructuredContent(apiToolOutputSchema, unknown.structuredContent)

	const executeOnly = await agent.handler()({
		operationId: 'webhookSyntheticDispatch',
		params: { webhookName: 'hook', kodyId: 'demo' },
	})
	expect(executeOnly.isError).toBe(true)
	expect(executeOnly.structuredContent.error?.code).toBe('not_found')
	expectMcpToolStructuredContent(
		apiToolOutputSchema,
		executeOnly.structuredContent,
	)

	const proxy = await agent.handler()({
		operationId: 'capabilityProxyCall',
		params: { path: ['kody', 'metaGetCurrentUser'], args: [{}] },
	})
	expect(proxy.isError).toBe(true)
	expect(proxy.structuredContent.error?.code).toBe('invalid_request')
	expectMcpToolStructuredContent(apiToolOutputSchema, proxy.structuredContent)
})

test('the api tool compacts JSON display without truncating structured content', async () => {
	const pending = { status: 'in_progress', run_id: '' } as const
	const payload = {
		...pending,
		run_id: 'x'.repeat(
			defaultExecutionResponseLimitBytes - JSON.stringify(pending).length,
		),
	}
	const agent = await createAgent({ runJobNowFollow: async () => payload })
	const result = await agent.handler()({
		operationId: 'jobRunNow',
		params: { id: 'job-123' },
	})

	expect(result.isError).toBeUndefined()
	expect(result.content).toEqual([
		{ type: 'text', text: JSON.stringify(payload) },
	])
	expect(result.structuredContent).toEqual({
		operationId: 'jobRunNow',
		result: payload,
	})
})
