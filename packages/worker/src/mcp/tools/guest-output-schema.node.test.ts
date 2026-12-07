import { DatabaseSync } from 'node:sqlite'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, onTestFinished, test, vi } from 'vitest'
import type * as AccessControlModule from '#mcp/capabilities/access-control.ts'
import type * as CapabilityRegistryModule from '#mcp/capabilities/registry.ts'
import type * as ExecuteTransportBudgetModule from '#mcp/execute-transport-budget.ts'
import { runWithInboundRequestSignal } from '#mcp/inbound-request-signal.ts'
import type * as ObservabilityModule from '#mcp/observability.ts'
import type * as AuthorizationModule from '#worker/authorization/authorize.ts'
import { ExecutionContextError } from '#worker/execution-contexts/errors.ts'
import { createGuestAccount } from '#worker/guest/guest-accounts.ts'
import { attachGuestResultBlock } from '#worker/guest/guest-result-block.ts'
import type * as RunRecordsServiceModule from '#worker/run-records/service.ts'
import type { RunRecord, RunRecordHandle } from '#worker/run-records/types.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { expectMcpToolStructuredContent } from '#worker/test-support/mcp-tool-output-validation.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import type * as MemoryToolContextModule from './memory-tool-context.ts'
import { executeToolOutputSchema, runExecuteToolCall } from './execute.ts'
import { searchToolOutputSchema } from './search-tool-definition.ts'

vi.mock('#worker/authorization/authorize.ts', async (importOriginal) => ({
	...(await importOriginal<typeof AuthorizationModule>()),
	runWithRequestPermissions: async (
		_context: unknown,
		run: () => Promise<unknown>,
	) => await run(),
}))

const transportBudgetMock = vi.hoisted(() => ({
	remainingMs: null as number | null,
}))

const routingMock = vi.hoisted(() => ({
	outcome: null as unknown,
	error: null as Error | null,
}))

vi.mock(
	'#worker/execution-contexts/execute-routing.ts',
	async (importActual) => ({
		...(await importActual<object>()),
		routeExecuteForCaller: async () => {
			if (routingMock.error) throw routingMock.error
			return routingMock.outcome
		},
	}),
)

vi.mock('#worker/execute-health-heartbeat.ts', () => ({
	scheduleFleetExecuteLastSuccess: vi.fn(),
}))

vi.mock('#mcp/execute-transport-budget.ts', async () => {
	const actual = await vi.importActual<typeof ExecuteTransportBudgetModule>(
		'#mcp/execute-transport-budget.ts',
	)
	return {
		...actual,
		remainingTransportBudgetMs: (
			input: Parameters<
				typeof ExecuteTransportBudgetModule.remainingTransportBudgetMs
			>[0],
		) =>
			transportBudgetMock.remainingMs === null
				? actual.remainingTransportBudgetMs(input)
				: transportBudgetMock.remainingMs,
	}
})

const mockModule = vi.hoisted(() => ({
	runModuleWithRegistry: vi.fn(),
	surfaceToolMemories: vi.fn(async () => null),
	getCapabilityRegistryForContext: vi.fn(async () => ({
		capabilityHandlers: {},
	})),
	resolveCallerFeatureFlags: vi.fn(async () => ({})),
	beginRunRecord: vi.fn(),
	claimRunRecord: vi.fn(),
	ensureRunRecordStarted: vi.fn(async () => true),
	finishRunRecord: vi.fn(async () => {}),
	abandonRunRecord: vi.fn(async () => {}),
	getRunRecord: vi.fn(async (): Promise<RunRecord | null> => null),
	getRunRecordByIdempotencyKey: vi.fn(
		async (): Promise<RunRecord | null> => null,
	),
	updateRunningRunRecordMetadata: vi.fn(async () => {}),
}))

vi.mock('#mcp/run-kody-registry.ts', () => ({
	runModuleWithRegistry: mockModule.runModuleWithRegistry,
}))

vi.mock('./memory-tool-context.ts', async () => {
	const actual = await vi.importActual<typeof MemoryToolContextModule>(
		'./memory-tool-context.ts',
	)
	return {
		...actual,
		surfaceToolMemories: mockModule.surfaceToolMemories,
	}
})

vi.mock('#mcp/capabilities/registry.ts', async () => {
	const actual = await vi.importActual<typeof CapabilityRegistryModule>(
		'#mcp/capabilities/registry.ts',
	)
	return {
		...actual,
		getCapabilityRegistryForContext: mockModule.getCapabilityRegistryForContext,
	}
})

vi.mock('#mcp/capabilities/access-control.ts', async () => {
	const actual = await vi.importActual<typeof AccessControlModule>(
		'#mcp/capabilities/access-control.ts',
	)
	return {
		...actual,
		resolveCallerFeatureFlags: mockModule.resolveCallerFeatureFlags,
	}
})

vi.mock('#worker/run-records/service.ts', async () => {
	const actual = await vi.importActual<typeof RunRecordsServiceModule>(
		'#worker/run-records/service.ts',
	)
	return {
		...actual,
		beginRunRecord: mockModule.beginRunRecord,
		claimRunRecord: mockModule.claimRunRecord,
		ensureRunRecordStarted: mockModule.ensureRunRecordStarted,
		finishRunRecord: mockModule.finishRunRecord,
		abandonRunRecord: mockModule.abandonRunRecord,
		getRunRecord: mockModule.getRunRecord,
		getRunRecordByIdempotencyKey: mockModule.getRunRecordByIdempotencyKey,
		updateRunningRunRecordMetadata: mockModule.updateRunningRunRecordMetadata,
	}
})

vi.mock('#mcp/observability.ts', async () => {
	const actual = await vi.importActual<typeof ObservabilityModule>(
		'#mcp/observability.ts',
	)
	return {
		...actual,
		logMcpEvent: vi.fn(),
	}
})

const secretStoreKey = 'guest-output-schema-test-secret-key-32-chars'
const okCode = 'export default () => ({ ok: true })'

async function createGuestFixture() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const { env: meterEnv } = createInMemoryUserMeterEnv()
	const env = {
		...meterEnv,
		APP_DB: db,
		SECRET_STORE_KEY: secretStoreKey,
	} as unknown as Env
	const created = await createGuestAccount({
		env: { APP_DB: db, SECRET_STORE_KEY: secretStoreKey },
		requestIp: '203.0.113.10',
		clientName: 'Claude Code',
	})
	if (!created.ok) throw new Error('guest account creation failed')
	const ownerId = created.personalOrgId
	const callerContext = {
		baseUrl: 'https://kody.test',
		user: {
			userId: created.personId,
			email: created.email,
			guestExpiresAt: created.expiresAt,
		},
		storageContext: { sessionId: 'guest-session', userId: ownerId },
		request: {
			actor: { userId: created.personId, email: created.email },
			org: { id: ownerId, slug: 'guest-org' },
			credential: { kind: 'mcp-oauth', scopes: null },
			membership: { role: 'owner' },
		},
	} as unknown as McpCallerContext
	return { env, callerContext, ownerId }
}

function makeRunHandle(id: string, idempotencyKey: string): RunRecordHandle {
	return {
		id,
		startedAtMs: Date.now(),
		context: {
			userId: ownerIdFromStored('guest-owner'),
			surface: 'execute',
			name: null,
			storageId: null,
			idempotencyKey,
			metadata: {},
		},
		start: () => {},
		ensureStarted: async () => true,
		finish: async () => {},
	} as unknown as RunRecordHandle
}

test('guest execute completed, running follow handle, error, routing error, replay, and task dispatch all pass strict outputSchema', async () => {
	const { env, callerContext } = await createGuestFixture()
	const loopbackExports = {} as Cloudflare.Exports

	// 1. Completed result
	mockModule.beginRunRecord.mockReturnValueOnce(
		makeRunHandle('run-guest-ok', 'execute:guest-ok'),
	)
	mockModule.runModuleWithRegistry.mockResolvedValueOnce({
		result: { answer: 42 },
		logs: ['hi'],
	})
	const completed = await runExecuteToolCall({
		env,
		callerContext,
		loopbackExports,
		args: { code: okCode, conversationId: 'conv-guest-ok' },
	})
	expect(completed.isError).toBe(false)
	expect(completed.structuredContent).toHaveProperty('guest')
	expectMcpToolStructuredContent(
		executeToolOutputSchema,
		completed.structuredContent,
	)

	// 2. Transport-budget running follow handle (the Claude Code 2.1.x failure mode)
	transportBudgetMock.remainingMs = 0
	onTestFinished(() => {
		transportBudgetMock.remainingMs = null
		routingMock.error = null
		routingMock.outcome = null
	})
	mockModule.beginRunRecord.mockReturnValueOnce(
		makeRunHandle('run-guest-follow', 'execute:guest-follow'),
	)
	let rejectPending: (error: Error) => void = () => {}
	mockModule.runModuleWithRegistry.mockReturnValueOnce(
		new Promise((_resolve, reject) => {
			rejectPending = reject
		}),
	)
	const abortController = new AbortController()
	const follow = await runWithInboundRequestSignal(abortController.signal, () =>
		runExecuteToolCall({
			env,
			callerContext,
			loopbackExports,
			args: { code: okCode, conversationId: 'conv-guest-follow' },
		}),
	)
	expect(follow.isError).toBe(false)
	expect(follow.structuredContent).toMatchObject({
		runId: 'run-guest-follow',
		idempotencyKey: 'execute:guest-follow',
		inProgress: true,
		status: 'running',
	})
	expect(follow.structuredContent).toHaveProperty('guest')
	expectMcpToolStructuredContent(
		executeToolOutputSchema,
		follow.structuredContent,
	)
	rejectPending(new Error('cleanup'))
	transportBudgetMock.remainingMs = null

	// 3. Sandbox error result
	mockModule.beginRunRecord.mockReturnValueOnce(
		makeRunHandle('run-guest-err', 'execute:guest-err'),
	)
	mockModule.runModuleWithRegistry.mockResolvedValueOnce({
		error: new Error('ReferenceError: boom'),
		logs: [],
	})
	const sandboxError = await runExecuteToolCall({
		env,
		callerContext,
		loopbackExports,
		args: { code: okCode, conversationId: 'conv-guest-err' },
	})
	expect(sandboxError.isError).toBe(true)
	expect(sandboxError.structuredContent).toHaveProperty('guest')
	expectMcpToolStructuredContent(
		executeToolOutputSchema,
		sandboxError.structuredContent,
	)

	// 4. ExecutionContextError with errorCode and attempts
	routingMock.error = new ExecutionContextError({
		status: 409,
		code: 'no_execution_context_available',
		message: 'No execution context available.',
		details: {
			attempts: [{ target: 'ec_1', name: 'laptop', outcome: 'offline' }],
		},
	})
	const routingError = await runExecuteToolCall({
		env,
		callerContext,
		loopbackExports,
		args: { code: okCode, conversationId: 'conv-guest-route-err' },
	})
	routingMock.error = null
	expect(routingError.isError).toBe(true)
	expect(routingError.structuredContent).toMatchObject({
		errorCode: 'no_execution_context_available',
		attempts: [{ target: 'ec_1', name: 'laptop', outcome: 'offline' }],
	})
	expect(routingError.structuredContent).toHaveProperty('guest')
	expectMcpToolStructuredContent(
		executeToolOutputSchema,
		routingError.structuredContent,
	)

	// 5. Keyed replay (completed)
	const retainedRun = {
		id: 'run-guest-replay',
		status: 'ok',
		idempotencyKey: 'guest-replay-key',
		metadata: { result: { cached: true } },
	} as unknown as RunRecord
	mockModule.getRunRecordByIdempotencyKey.mockResolvedValueOnce(retainedRun)
	const replayed = await runExecuteToolCall({
		env,
		callerContext,
		loopbackExports,
		args: {
			code: okCode,
			idempotencyKey: 'guest-replay-key',
			conversationId: 'conv-guest-replay',
		},
	})
	expect(replayed.isError).toBe(false)
	expect(replayed.structuredContent).toMatchObject({ replayed: true })
	expect(replayed.structuredContent).toHaveProperty('guest')
	expectMcpToolStructuredContent(
		executeToolOutputSchema,
		replayed.structuredContent,
	)

	// 6. Task dispatch terminal result (stored by MCP task workflow)
	const taskRunRecord = makeRunHandle('run-guest-task', 'execute:guest-task')
	mockModule.runModuleWithRegistry.mockResolvedValueOnce({
		result: { taskDone: true },
		logs: [],
	})
	const taskResult = await runExecuteToolCall({
		env,
		callerContext,
		loopbackExports,
		args: { code: okCode, conversationId: 'conv-guest-task' },
		taskDispatch: {
			prepared: {
				mainModule: 'entry.js',
				modules: { 'entry.js': okCode },
			} as never,
			workerDayCreated: false,
			runRecord: taskRunRecord,
		},
	})
	expect(taskResult.isError).toBe(false)
	expect(taskResult.structuredContent).toHaveProperty('guest')
	expectMcpToolStructuredContent(
		executeToolOutputSchema,
		taskResult.structuredContent,
	)
})

test('guest-augmented search result passes strict searchToolOutputSchema', async () => {
	const { env, callerContext } = await createGuestFixture()
	const response = await attachGuestResultBlock(
		{
			content: [{ type: 'text' as const, text: 'matches' }],
			structuredContent: {
				conversationId: 'conv-search-guest',
				timing: {
					startedAt: '2026-08-05T00:00:00.000Z',
					endedAt: '2026-08-05T00:00:01.000Z',
					durationMs: 100,
				},
				result: { matches: [] },
			},
		},
		{ env, callerContext },
	)
	expect(response.structuredContent).toHaveProperty('guest')
	expectMcpToolStructuredContent(
		searchToolOutputSchema,
		response.structuredContent,
	)
})
