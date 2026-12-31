import type * as ReconciledPushPublishModule from '#worker/jobs/reconciled-push-publish.ts'
import type * as OpsAlertModule from '#worker/ops-alert.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import type { WorkflowStep } from 'cloudflare:workers'
import { NonRetryableError } from 'cloudflare:workflows'
import { expect, test, vi } from 'vitest'
import type {
	OrgRole,
	RequestLineage,
} from '@kody-internal/shared/request-context.ts'
import { sessionRequestLineage } from '#worker/test-support/request-context.ts'
import {
	reconciledPushPublishWorkflowCode,
	reconciledPushPublishWorkflowName,
} from '#worker/jobs/reconciled-push-publish.constants.ts'
import {
	publishedCommitMovedDuringPublishMessage,
	buildArtifactsHeadChangedBeforePublishMessage,
} from '#worker/repo/publish-concurrency-caller-error.ts'
import { publishBuildContextRunDeadlineMs } from '#worker/publish-offload/policy.ts'
import type * as PackageInvocationsService from '#worker/package-invocations/service.ts'
import type * as RunKodyRegistry from '#mcp/run-kody-registry.ts'
import type * as RunRecordsServiceModule from '#worker/run-records/service.ts'
import {
	AccountSuspendedError,
	accountSuspendedMessage,
} from '#worker/account/account-suspension.ts'
import type { PackageInvocationStoredResponse } from '#worker/package-invocations/repo.ts'
import type { WorkflowProjectionUpsertInput } from '#worker/run-records/service.ts'
import { UserCodeError, isUserCodeError } from '#worker/user-code-error.ts'
import { backgroundExecutorTimeoutMs } from '#mcp/executor-budgets.ts'
import {
	publishComputeLimitMessage,
	publishOutsideCloudAdvice,
} from '#worker/repo/isolated-runner-limit-message.ts'
import {
	durableObjectIsolateCpuResetMessage,
	durableObjectIsolateMemoryResetMessage,
	filterSentryEvent,
} from '#worker/sentry-options.ts'
import type { ErrorEvent } from '@sentry/cloudflare'
import {
	McpCallerError,
	isMcpCallerError,
} from '#worker/errors/caller-error.ts'
import {
	buildExternalPublishSnapshotTooLargeMessage,
	externalPublishSnapshotMaxTotalBytes,
} from '#worker/repo/external-publish-clone.ts'
import { durablePublishWorkflowCode } from './durable-publish-result.ts'
import {
	DynamicCallableWorkflowBase,
	createDynamicCallableWorkflow,
	dynamicCallableWorkflowsBindingName,
	type DynamicCallableWorkflowPayload,
} from './package-workflows.ts'
import {
	packageWorkflowsInvocationMocks as invocationMocks,
	packageWorkflowsRunRecordMocks as runRecordMocks,
	createWorkflowBinding,
	createStatefulWorkflowBinding,
	createWorkflowRunsDatabase,
} from '#worker/test-support/package-workflows.ts'

vi.mock('#worker/package-invocations/service.ts', () => ({
	invokePackageExport: (
		...args: Parameters<typeof PackageInvocationsService.invokePackageExport>
	) => invocationMocks.invokePackageExport(...args),
}))

const publishRunMocks = vi.hoisted(() => ({
	reportProgress: vi.fn(
		async (
			_input: Parameters<
				typeof RunRecordsServiceModule.setWorkflowProjectionProgress
			>[0],
		) => ({ ok: true as const }),
	),
	routeDurablePublishBuild: vi.fn(),
	publishReconciledPush: vi.fn(),
	backOffReconciledPush: vi.fn(),
}))

vi.mock('#worker/publish-offload/durable-publish-route.ts', () => ({
	routeDurablePublishBuild: (...args: Array<unknown>) =>
		publishRunMocks.routeDurablePublishBuild(...args),
}))

vi.mock('#worker/jobs/reconciled-push-publish.ts', async (original) => ({
	...(await original<typeof ReconciledPushPublishModule>()),
	publishReconciledPush: (...args: Array<unknown>) =>
		publishRunMocks.publishReconciledPush(...args),
	backOffReconciledPush: (...args: Array<unknown>) =>
		publishRunMocks.backOffReconciledPush(...args),
}))

vi.mock('#mcp/run-kody-registry.ts', () => ({
	runModuleWithRegistry: (
		...args: Parameters<typeof RunKodyRegistry.runModuleWithRegistry>
	) => invocationMocks.runModuleWithRegistry(...args),
}))

const opsAlertMocks = vi.hoisted(() => ({
	dispatchOpsAlert: vi.fn(async (_input: unknown) => 'notified' as const),
}))

vi.mock('#worker/ops-alert.ts', async (original) => ({
	...(await original<typeof OpsAlertModule>()),
	dispatchOpsAlert: (input: unknown) => opsAlertMocks.dispatchOpsAlert(input),
}))

const backgroundUserMocks = vi.hoisted(() => ({
	resolveBackgroundMcpUser: vi.fn(async (_db: D1Database, userId: string) => ({
		userId,
		email: `${userId}@example.com`,
		username: userId,
		displayName: userId,
	})),
}))

vi.mock('#worker/identity/background-mcp-user.ts', () => ({
	resolveBackgroundMcpUser: (db: D1Database, userId: string) =>
		backgroundUserMocks.resolveBackgroundMcpUser(db, userId),
}))

vi.mock('#worker/run-records/service.ts', () => ({
	setWorkflowProjectionProgress: publishRunMocks.reportProgress,
	findCompetingPackagePublishes: async () => [],
	beginRunRecord: (
		...args: Parameters<typeof RunRecordsServiceModule.beginRunRecord>
	) => runRecordMocks.beginRunRecord(...args),
	finishRunRecord: (
		...args: Parameters<typeof RunRecordsServiceModule.finishRunRecord>
	) => runRecordMocks.finishRunRecord(...args),
	closeStoppedWorkflowAttemptRuns: (
		...args: Parameters<
			typeof RunRecordsServiceModule.closeStoppedWorkflowAttemptRuns
		>
	) => runRecordMocks.closeStoppedWorkflowAttemptRuns(...args),
	ensureRunRecordStarted: () => runRecordMocks.ensureRunRecordStarted(),
	readWorkflowStepExternalWrites: (input: {
		workflowId: string
		runId: string | null
	}) => runRecordMocks.readWorkflowStepExternalWrites(input),
	updateRunErrorTriage: vi.fn(async () => ({ ok: true as const, run: {} })),
	upsertWorkflowProjection: (...args: Array<unknown>) =>
		runRecordMocks.upsertWorkflowProjection(
			...(args as [
				{
					env: Env
					userId: string
					projection: WorkflowProjectionUpsertInput
				},
			]),
		),
	getWorkflowProjection: (...args: Array<unknown>) =>
		runRecordMocks.getWorkflowProjection(
			...(args as [{ env: Env; userId: string; id: string }]),
		),
	findWorkflowProjectionByIdempotencyKey: (...args: Array<unknown>) =>
		runRecordMocks.findWorkflowProjectionByIdempotencyKey(
			...(args as [
				{
					env: Env
					userId: string
					idempotencyKey: string
					bindingName?: string | null
				},
			]),
		),
	listWorkflowProjections: (...args: Array<unknown>) =>
		runRecordMocks.listWorkflowProjections(
			...(args as [
				{
					env: Env
					userId: string
					limit?: number | null
					cursor?: string | null
					status?: string | null
					bindingName?: string | null
				},
			]),
		),
	countActiveWorkflowProjections: (...args: Array<unknown>) =>
		runRecordMocks.countActiveWorkflowProjections(
			...(args as [{ env: Env; userId: string }]),
		),
	reserveWorkflowProjectionSlot: (...args: Array<unknown>) =>
		runRecordMocks.reserveWorkflowProjectionSlot(
			...(args as [
				{
					env: Env
					userId: string
					projection: WorkflowProjectionUpsertInput
				},
			]),
		),
	deleteWorkflowProjectionIfCreating: (...args: Array<unknown>) =>
		runRecordMocks.deleteWorkflowProjectionIfCreating(
			...(args as [{ env: Env; userId: string; id: string }]),
		),
}))

type FinishArgs = { status: string; logs?: Array<string>; error: unknown }

const runAt = '2026-05-03T12:34:56.000Z'
const packageBody = { packageId: 'pkg-1', exportName: './workflow-run-event' }

function createWorkflowEnv(
	binding: { workflow: Workflow },
	db = createWorkflowRunsDatabase(),
) {
	return {
		APP_DB: db,
		DYNAMIC_CALLABLE_WORKFLOWS: binding.workflow,
		APP_BASE_URL: 'https://app.example.com',
		RUN_LOG: {} as DurableObjectNamespace,
		REPO_SESSION_BLOBS: { put: vi.fn() },
	} as unknown as Env
}

function createInlineStep(attempt = 1) {
	return {
		sleepUntil: vi.fn(),
		do: vi.fn(
			async (
				_name: string,
				_config: unknown,
				callback: (ctx?: { attempt: number }) => unknown,
			) => await callback({ attempt }),
		),
	} as unknown as WorkflowStep
}

/**
 * Mirrors how the Workflows engine retries `step.do`: attempts 1..limit+1, and
 * a failure stops early only when its `name` is `NonRetryableError` (or its
 * message starts with it). The engine sees the error after an RPC hop, so it
 * cannot rely on `instanceof`.
 */
function createRetryingStep() {
	const attempts = new Map<string, number>()
	const step = {
		sleepUntil: vi.fn(),
		do: vi.fn(
			async (
				name: string,
				config: { retries?: { limit: number } },
				callback: (ctx?: { attempt: number }) => unknown,
			) => {
				const limit = config.retries?.limit ?? 0
				for (let attempt = 1; ; attempt++) {
					attempts.set(name, attempt)
					try {
						return await callback({ attempt })
					} catch (error) {
						const terminal =
							error instanceof Error &&
							(error.name === 'NonRetryableError' ||
								error.message.startsWith('NonRetryableError'))
						if (terminal || attempt > limit) throw error
					}
				}
			},
		),
	} as unknown as WorkflowStep
	return { step, attempts }
}

/** Queues a run for `user-1` on a fresh stateful binding; `run()` executes its queued payload. */
async function queueWorkflow(
	body: Record<string, unknown>,
	packageContext: {
		packageId: string
		kodyId: string
		sourceId: string
	} | null = null,
	options: {
		publishedCommit?: string
		step?: WorkflowStep
		lineage?: RequestLineage
	} = {},
) {
	const binding = createStatefulWorkflowBinding()
	const env = createWorkflowEnv(
		binding,
		createWorkflowRunsDatabase({ publishedCommit: options.publishedCommit }),
	)
	const created = await createDynamicCallableWorkflow({
		env,
		userId: ownerIdFromStored('user-1'),
		lineage: options.lineage ?? sessionRequestLineage('user-1'),
		packageContext,
		body: body as never,
	})
	const queued = binding.instances.get(created.id)
	if (!queued?.params) throw new Error('Expected queued workflow payload.')
	const step = options.step ?? createInlineStep()
	const run = (payload: unknown = queued.params, instanceId = created.id) =>
		new DynamicCallableWorkflowBase(
			{ waitUntil: vi.fn() } as unknown as ExecutionContext,
			env,
		).run(
			{
				payload: payload as DynamicCallableWorkflowPayload,
				timestamp: new Date(),
				instanceId,
				workflowName: 'dynamic-callable-workflow',
			},
			step,
		)
	return { env, binding, created, queued, run, step }
}

const findRun = (id: string) =>
	runRecordMocks.listForUser('user-1').find((row) => row.id === id)

test('createDynamicCallableWorkflow queues inline code without package context and records runs before status reads', async () => {
	runRecordMocks.resetProjections()
	const code =
		'export default async function main(p) { return { ok: true, p } }'
	const { binding, created } = await queueWorkflow({
		code,
		runAt,
		idempotencyKey: 'inline-key',
		params: { greeting: 'hello' },
	})

	expect(created).toMatchObject({
		ok: true,
		id: expect.stringMatching(/^dynwf-/),
		source_type: 'inline',
		workflow_name: 'inline-code',
		export_name: null,
		status: 'queued',
	})
	expect(binding.create).toHaveBeenCalledWith({
		id: created.id,
		params: expect.objectContaining({
			version: 3,
			sourceType: 'inline',
			userId: ownerIdFromStored('user-1'),
			packageContext: null,
			code,
			params: { greeting: 'hello' },
		}),
		retention: { successRetention: '30 days', errorRetention: '30 days' },
	})
	expect(runRecordMocks.listForUser('user-1')).toEqual([
		expect.objectContaining({
			id: created.id,
			bindingName: dynamicCallableWorkflowsBindingName,
			status: 'queued',
			idempotencyKey: 'inline-key',
		}),
	])

	runRecordMocks.resetProjections()
	await expect(
		createDynamicCallableWorkflow({
			env: createWorkflowEnv(
				createWorkflowBinding({
					existing: null,
					statusThrows: new Error('status unavailable'),
				}),
			),
			userId: ownerIdFromStored('user-1'),
			lineage: sessionRequestLineage('user-1'),
			packageContext: null,
			body: {
				code: 'export default async function main() { return { ok: true } }',
				runAt,
				idempotencyKey: 'status-failure-key',
			},
		}),
	).rejects.toThrow('status unavailable')
	expect(runRecordMocks.listForUser('user-1')).toEqual([
		expect.objectContaining({
			status: 'queued',
			idempotencyKey: 'status-failure-key',
			bindingName: dynamicCallableWorkflowsBindingName,
		}),
	])
})

test('DynamicCallableWorkflowBase executes queued inline code and records completion', async () => {
	runRecordMocks.resetProjections()
	vi.useFakeTimers()
	try {
		// Create and complete under ordered clocks so monotonic upsert accepts
		// the terminal projection (lagging timestamps must not regress status).
		vi.setSystemTime(new Date(runAt))
		const code =
			'export default async function main(p){ return { ok: true, p }; }'
		const { created, run, step } = await queueWorkflow({
			code,
			runAt,
			idempotencyKey: 'execute-smoke',
			params: { greeting: 'hello' },
		})
		invocationMocks.runModuleWithRegistry.mockResolvedValueOnce({
			result: { ok: true, p: { greeting: 'hello' } },
			logs: [],
		})
		vi.setSystemTime(new Date('2026-05-03T12:35:00.000Z'))
		await expect(run()).resolves.toEqual({
			ok: true,
			p: { greeting: 'hello' },
		})
		const backgroundCaller = expect.objectContaining({
			executionOrigin: 'background',
			user: expect.objectContaining({ userId: ownerIdFromStored('user-1') }),
		})
		expect(invocationMocks.runModuleWithRegistry).toHaveBeenCalledWith(
			expect.objectContaining({ APP_BASE_URL: 'https://app.example.com' }),
			backgroundCaller,
			code,
			{ greeting: 'hello' },
			{
				packageContext: null,
				executorTimeoutMs: backgroundExecutorTimeoutMs,
				runSurface: 'workflow',
				workflowStepRunId: 'run-1',
			},
		)
		// The step outlasts the 5-minute sandbox so the sandbox timeout and run
		// finish land before the engine would cut the step.
		expect(step.do).toHaveBeenCalledWith(
			'execute inline workflow code',
			expect.objectContaining({ timeout: '6 minutes' }),
			expect.any(Function),
		)
		expect(findRun(created.id)).toMatchObject({
			status: 'complete',
			completedAt: expect.any(String),
			bindingName: dynamicCallableWorkflowsBindingName,
		})
	} finally {
		vi.useRealTimers()
	}
})

test('inline workflow sandbox failures throw UserCodeError except Durable Object resets', async () => {
	for (const { error, logs, userCode } of [
		{ error: 'boom', logs: ['[error] boom'], userCode: true },
		{
			error: 'Durable Object reset because its code was updated.',
			logs: [],
			userCode: false,
		},
	]) {
		runRecordMocks.resetProjections()
		const { created, run } = await queueWorkflow({
			code: 'export default async function main(){ throw new Error("boom"); }',
			runAt,
			idempotencyKey: `inline-failure-${userCode}`,
		})
		invocationMocks.runModuleWithRegistry.mockResolvedValueOnce({
			result: undefined,
			error,
			logs,
		})
		const thrown = await run().catch((caught: unknown) => caught)
		expect(thrown).toBeInstanceOf(Error)
		expect((thrown as Error).message).toBe(error)
		expect(thrown instanceof UserCodeError).toBe(userCode)
		expect(isUserCodeError(thrown)).toBe(userCode)
		expect(findRun(created.id)).toMatchObject({
			status: 'errored',
			lastError: error,
			bindingName: dynamicCallableWorkflowsBindingName,
		})
		expect(runRecordMocks.beginRunRecord).toHaveBeenLastCalledWith(
			expect.objectContaining({
				userId: ownerIdFromStored('user-1'),
				context: expect.objectContaining({
					surface: 'workflow',
					workflowId: created.id,
					storageId: null,
					metadata: expect.objectContaining({
						sourceType: 'inline',
						workflow_step_attempt: 1,
					}),
				}),
			}),
		)
		const beginContext = runRecordMocks.beginRunRecord.mock.calls.at(-1)?.[0]
			?.context as { packageId?: string } | undefined
		expect(beginContext?.packageId).toBeUndefined()
		const [finish] = runRecordMocks.finishRunRecord.mock
			.lastCall as unknown as [FinishArgs]
		expect(finish).toMatchObject({ status: 'error', logs })
		expect(finish.error).toBeInstanceOf(Error)
		expect(finish.error instanceof UserCodeError).toBe(userCode)
	}
})

test('package-created inline workflows retain package secret authorization context', async () => {
	runRecordMocks.resetProjections()
	const packageContext = {
		packageId: 'package-1',
		kodyId: 'example-package',
		sourceId: 'source-1',
	}
	const { queued, run } = await queueWorkflow(
		{
			code: 'export default async function main(){ return { ok: true }; }',
			idempotencyKey: 'package-inline-security-context',
		},
		packageContext,
	)
	invocationMocks.runModuleWithRegistry.mockResolvedValueOnce({
		result: { ok: true },
		logs: [],
	})
	const legacyPayload = { ...(queued.params as Record<string, unknown>) }
	delete legacyPayload['packageContext']
	await expect(run(legacyPayload, 'legacy-inline-workflow')).rejects.toThrow(
		'packageContext must be an object or null',
	)

	await run()

	const storageContext = {
		sessionId: null,
		appId: 'package-1',
		packageId: 'package-1',
		storageId: null,
	}
	expect(invocationMocks.runModuleWithRegistry).toHaveBeenCalledWith(
		expect.any(Object),
		expect.objectContaining({ storageContext }),
		expect.any(String),
		undefined,
		{
			packageContext,
			executorTimeoutMs: backgroundExecutorTimeoutMs,
			runSurface: 'workflow',
			workflowStepRunId: 'run-1',
		},
	)
})

test('package export failures mark the run errored and classify user-code vs infrastructure errors', async () => {
	const failure = (status: number, code: string | null, message: string) => ({
		status,
		body: { ok: false, error: code ? { code, message } : { message } },
	})
	const shadeToolMessage =
		'Shade workflow event failed: Tool "kody.mcp[\\"home\\"].$tools.bond_shade_set_position" not found'
	const cases: Array<
		[PackageInvocationStoredResponse, string, 'user' | 'infrastructure' | null]
	> = [
		[failure(500, null, shadeToolMessage), shadeToolMessage, null],
		[
			{ status: 302, body: { ok: false } },
			'Package workflow export failed with HTTP 302.',
			'infrastructure',
		],
		[
			failure(500, 'execution_failed', 'boom from user package'),
			'boom from user package',
			'user',
		],
		[
			failure(404, 'export_not_found', 'Export "./missing" was not found.'),
			'Export "./missing" was not found.',
			'user',
		],
		[
			failure(
				503,
				'artifact_preparation_failed',
				'Package artifact preparation failed before execution.',
			),
			'Package artifact preparation failed before execution.',
			'infrastructure',
		],
		[
			failure(500, 'invocation_failed', 'Durable Object storage blew up.'),
			'Durable Object storage blew up.',
			'infrastructure',
		],
		[
			failure(
				503,
				'durable_object_reset',
				'Durable Object reset because its code was updated.',
			),
			'Durable Object reset because its code was updated.',
			'infrastructure',
		],
	]
	for (const [response, message, kind] of cases) {
		runRecordMocks.resetProjections()
		const { created, run } = await queueWorkflow({
			...packageBody,
			runAt,
			idempotencyKey: `package-failure-${response.status}-${message}`,
			params: { key: 'west-sensitive-reopen' },
		})
		invocationMocks.invokePackageExport.mockResolvedValueOnce(response)

		const thrown = await run().catch((caught: unknown) => caught)
		expect(thrown).toBeInstanceOf(Error)
		expect((thrown as Error).message).toBe(message)
		expect(findRun(created.id)).toMatchObject({
			status: 'errored',
			completedAt: expect.any(String),
			lastError: message,
		})
		expect(runRecordMocks.beginRunRecord).toHaveBeenLastCalledWith(
			expect.objectContaining({
				context: expect.objectContaining({
					surface: 'workflow',
					packageId: 'pkg-1',
					workflowId: created.id,
				}),
			}),
		)
		const [finish] = runRecordMocks.finishRunRecord.mock
			.lastCall as unknown as [FinishArgs]
		expect(finish.status).toBe('error')
		expect(finish.error).toBeInstanceOf(Error)
		if (kind) {
			expect(thrown instanceof UserCodeError).toBe(kind === 'user')
			expect(isUserCodeError(thrown)).toBe(kind === 'user')
			expect(finish.error instanceof UserCodeError).toBe(kind === 'user')
		}
	}
})

test('suspended owners fail inline and package workflow steps once without retries', async () => {
	const bodies = [
		{
			code: 'export default async function main() { return { ok: true } }',
			idempotencyKey: 'suspended-inline',
		},
		{ ...packageBody, idempotencyKey: 'suspended-package' },
	]
	for (const body of bodies) {
		runRecordMocks.resetProjections()
		const { step, attempts } = createRetryingStep()
		const { created, run } = await queueWorkflow({ ...body, runAt }, null, {
			step,
		})
		invocationMocks.runModuleWithRegistry.mockReset()
		invocationMocks.invokePackageExport.mockReset()
		// The inline path resolves the owner itself; the package path gets the
		// structured 403 that module execution returns for a suspended owner.
		backgroundUserMocks.resolveBackgroundMcpUser.mockRejectedValueOnce(
			new AccountSuspendedError(),
		)
		invocationMocks.invokePackageExport.mockResolvedValueOnce({
			status: 403,
			body: {
				ok: false,
				error: { code: 'account_suspended', message: accountSuspendedMessage },
			},
		})

		const failure = await run().catch((caught: unknown) => caught)
		if (!(failure instanceof NonRetryableError)) {
			throw new Error('Expected a NonRetryableError.')
		}
		expect(failure.message).toBe(accountSuspendedMessage)
		expect(sentryEventFor(failure)).toBeNull()
		expect(invocationMocks.runModuleWithRegistry).not.toHaveBeenCalled()
		expect(
			attempts.get(
				'code' in body
					? 'execute inline workflow code'
					: 'invoke saved package workflow export',
			),
		).toBe(1)
		expect(findRun(created.id)).toMatchObject({
			status: 'errored',
			lastError: accountSuspendedMessage,
		})
		backgroundUserMocks.resolveBackgroundMcpUser.mockReset()
	}
})

test('inline code that throws a kody-terminal error fails its step once with that reason', async () => {
	runRecordMocks.resetProjections()
	const { step, attempts } = createRetryingStep()
	const { created, run } = await queueWorkflow(
		{
			code: 'export default async function main() { return null }',
			runAt,
			idempotencyKey: 'terminal-inline',
		},
		null,
		{ step },
	)
	invocationMocks.runModuleWithRegistry.mockReset()
	invocationMocks.runModuleWithRegistry.mockResolvedValue({
		result: undefined,
		error:
			'Error: kody-terminal: packagePublishExternalPush returned checks_failed: bundle: too big',
		logs: [],
	})

	const failure = await run().catch((caught: unknown) => caught)
	if (!(failure instanceof NonRetryableError)) {
		throw new Error('Expected a NonRetryableError.')
	}
	expect(failure.message).toBe(
		'packagePublishExternalPush returned checks_failed: bundle: too big',
	)
	expect(sentryEventFor(failure)).toBeNull()
	expect(attempts.get('execute inline workflow code')).toBe(1)
	expect(findRun(created.id)).toMatchObject({
		status: 'errored',
		lastError:
			'packagePublishExternalPush returned checks_failed: bundle: too big',
	})
	const [finish] = runRecordMocks.finishRunRecord.mock.lastCall as unknown as [
		FinishArgs,
	]
	expect(finish).toMatchObject({ status: 'error' })
	invocationMocks.runModuleWithRegistry.mockReset()
})

test.each([
	[
		'a returned memory reset',
		durableObjectIsolateMemoryResetMessage,
		false,
		true,
	],
	['a thrown CPU reset', durableObjectIsolateCpuResetMessage, true, true],
	[
		'a mapped publish limit',
		'This publish exceeded a Kody compute limit (Durable Object CPU time or memory)',
		false,
		false,
	],
	['a thrown clone limit', publishComputeLimitMessage('clone'), true, true],
] as const)(
	'a durable publish stops after %s',
	async (_, message, thrown, reported) => {
		runRecordMocks.resetProjections()
		const { step, attempts } = createRetryingStep()
		const { created, run } = await queueWorkflow(
			{
				code: durablePublishWorkflowCode,
				workflowName: 'packagePublishExternalPush',
				runAt,
				idempotencyKey: 'publish-compute-limit',
			},
			null,
			{ step },
		)
		const invoke = invocationMocks.runModuleWithRegistry
		invoke.mockReset()
		if (thrown) {
			invoke.mockRejectedValue(
				new Error('Publish invocation failed', { cause: new Error(message) }),
			)
		} else {
			invoke.mockResolvedValue({ result: undefined, error: message, logs: [] })
		}
		try {
			const failure = await run().catch((caught: unknown) => caught)
			if (!(failure instanceof NonRetryableError)) {
				throw new Error('Expected a NonRetryableError.')
			}
			// A bare isolate reset names no package step, and the clone refuses
			// oversized repos before inflating, so both are Kody's to fix.
			expect(sentryEventFor(failure) !== null).toBe(reported)
			expect(attempts.get('execute inline workflow code')).toBe(1)
			expect(findRun(created.id)).toMatchObject({
				status: 'errored',
				lastError: expect.stringContaining('Package state:'),
			})
			expect(findRun(created.id)?.lastError).toContain(message)
			expect(lastFinish()).toMatchObject({
				status: 'error',
				skipErrorSubscriptions: false,
				error: {
					message: expect.stringContaining(publishOutsideCloudAdvice()),
				},
			})
		} finally {
			invoke.mockReset()
		}
	},
)

test('a durable publish can still retry a deploy reset', async () => {
	runRecordMocks.resetProjections()
	const { step, attempts } = createRetryingStep()
	const { run } = await queueWorkflow(
		{
			code: durablePublishWorkflowCode,
			workflowName: 'packagePublishExternalPush',
			runAt,
			idempotencyKey: 'publish-deploy-reset',
		},
		null,
		{ step },
	)
	const invoke = invocationMocks.runModuleWithRegistry
	invoke.mockReset()
	invoke
		.mockResolvedValueOnce({
			result: undefined,
			error: 'Durable Object reset because its code was updated.',
			logs: [],
		})
		.mockResolvedValueOnce({ result: { status: 'published' }, logs: [] })
	try {
		await expect(run()).resolves.toMatchObject({ status: 'published' })
		expect(attempts.get('execute inline workflow code')).toBe(2)
	} finally {
		invoke.mockReset()
	}
})

function sentryEventFor(error: Error) {
	const event = {
		exception: { values: [{ type: error.name, value: error.message }] },
	} as ErrorEvent
	return filterSentryEvent(event, { originalException: error })
}

async function failDurablePublish(
	idempotencyKey: string,
	outcome: { error: string } | { result: unknown },
) {
	const { step, attempts } = createRetryingStep()
	const { env, queued, created, run } = await queueWorkflow(
		{
			code: durablePublishWorkflowCode,
			workflowName: 'packagePublishExternalPush',
			runAt,
			idempotencyKey,
		},
		{ packageId: 'pkg-1', kodyId: 'shade-automation', sourceId: 'source-1' },
		{ step, publishedCommit: 'a'.repeat(40) },
	)
	const invoke = invocationMocks.runModuleWithRegistry
	invoke.mockReset()
	invoke.mockResolvedValue({ result: undefined, ...outcome, logs: [] })
	try {
		const failure = await run({
			...(queued.params as object),
			enqueuedCommit: 'a'.repeat(40),
		}).catch((caught: unknown) => caught)
		if (!(failure instanceof Error)) throw new Error('Expected a failure.')
		const source = await env.APP_DB.prepare(
			'SELECT external_check_until FROM entity_sources WHERE id = ?',
		)
			.bind('source-1')
			.first<{ external_check_until: string | null }>()
		return {
			failure,
			attempts: attempts.get('execute inline workflow code'),
			run: findRun(created.id),
			externalCheckUntil: source?.external_check_until ?? null,
		}
	} finally {
		invoke.mockReset()
	}
}

test('a durable publish that loses the HEAD race fails off Sentry and reopens reconcile', async () => {
	runRecordMocks.resetProjections()
	const race = buildArtifactsHeadChangedBeforePublishMessage(
		'a'.repeat(40),
		'b'.repeat(40),
	)
	const result = await failDurablePublish('publish-head-race', { error: race })
	expect(result.failure).toBeInstanceOf(NonRetryableError)
	expect(isMcpCallerError(result.failure)).toBe(true)
	expect(sentryEventFor(result.failure)).toBeNull()
	expect(result.attempts).toBe(1)
	expect(result.run).toMatchObject({
		status: 'errored',
		lastError: expect.stringMatching(/^Publish workflow: .* Package state: /),
	})
	expect(result.run?.lastError).toContain(race.split(' Retry')[0])
	expect(result.run?.lastError).not.toContain('Retry the publish')
	expect(result.externalCheckUntil).not.toBeNull()
})

test('a durable publish with a missing export fails once off Sentry', async () => {
	runRecordMocks.resetProjections()
	const message = 'Package "library" does not define export "./missing".'
	const result = await failDurablePublish('publish-checks-failed', {
		result: {
			status: 'checks_failed',
			failed_checks: [{ kind: 'bundle', ok: false, message }],
		},
	})
	expect(result.failure).toBeInstanceOf(NonRetryableError)
	expect(isMcpCallerError(result.failure)).toBe(true)
	expect(sentryEventFor(result.failure)).toBeNull()
	expect(result.attempts).toBe(1)
	expect(result.run?.lastError).toContain(
		`packagePublishExternalPush returned checks_failed: bundle: ${message}`,
	)
})

test('a durable publish refused by a check Kody itself failed still reaches Sentry', async () => {
	runRecordMocks.resetProjections()
	const result = await failDurablePublish('publish-checks-platform', {
		result: {
			status: 'checks_failed',
			failed_checks: [
				{
					kind: 'dependencies',
					ok: false,
					message: 'saved dependency manifest would not load',
					failureOrigin: 'platform',
				},
			],
		},
	})
	expect(result.failure).toBeInstanceOf(NonRetryableError)
	expect(isMcpCallerError(result.failure)).toBe(false)
	expect(sentryEventFor(result.failure)).not.toBeNull()
	expect(result.attempts).toBe(1)
	expect(result.run?.lastError).toContain(
		'dependencies: saved dependency manifest would not load',
	)
})

test('an unrelated durable publish failure still reaches Sentry', async () => {
	runRecordMocks.resetProjections()
	const result = await failDurablePublish('publish-server-fault', {
		error: 'Artifacts fetch failed with status 500.',
	})
	expect(isMcpCallerError(result.failure)).toBe(false)
	expect(result.failure).not.toBeInstanceOf(NonRetryableError)
	expect(result.attempts).toBeGreaterThan(1)
	expect(sentryEventFor(result.failure)).not.toBeNull()
	expect(result.run?.lastError).toContain(
		'Artifacts fetch failed with status 500.',
	)
	expect(result.externalCheckUntil).toBeNull()
})

test('a failed inline workflow run names the package and commit it ran for', async () => {
	runRecordMocks.resetProjections()
	runRecordMocks.beginRunRecord.mockClear()
	const { step } = createRetryingStep()
	const { queued, run } = await queueWorkflow(
		{
			code: 'export default async function main() { return null }',
			workflowName: 'packagePublishExternalPush',
			runAt,
			idempotencyKey: 'failed-publish-names-package',
		},
		{ packageId: 'pkg-crm', kodyId: 'crm', sourceId: 'source-crm' },
		{ step },
	)
	invocationMocks.runModuleWithRegistry.mockReset()
	invocationMocks.runModuleWithRegistry.mockResolvedValue({
		result: undefined,
		error:
			'Error: kody-terminal: packagePublishExternalPush returned checks_failed: credentials: over the limit',
		logs: [],
	})

	await expect(
		run({ ...(queued.params as object), enqueuedCommit: 'c'.repeat(40) }),
	).rejects.toBeInstanceOf(NonRetryableError)
	expect(runRecordMocks.beginRunRecord).toHaveBeenCalledTimes(1)
	expect(runRecordMocks.beginRunRecord).toHaveBeenCalledWith(
		expect.objectContaining({
			context: expect.objectContaining({
				name: 'packagePublishExternalPush',
				packageId: 'pkg-crm',
				kodyId: 'crm',
				sourceId: 'source-crm',
				metadata: {
					sourceType: 'inline',
					workflow_step_attempt: 1,
					enqueued_commit: 'c'.repeat(40),
				},
			}),
		}),
	)
	invocationMocks.runModuleWithRegistry.mockReset()
})

test('package and inline workflows each record exactly one workflow run with workflowId', async () => {
	runRecordMocks.resetProjections()
	const packageRun = await queueWorkflow({
		...packageBody,
		workflowName: 'shade-event',
		runAt,
		idempotencyKey: 'package-single-run-record',
		params: { key: 'north' },
	})
	invocationMocks.invokePackageExport.mockResolvedValueOnce({
		status: 200,
		body: { result: { ok: true, source: 'package' }, logs: ['[log] pkg'] },
	})
	await packageRun.run()
	expect(runRecordMocks.beginRunRecord).toHaveBeenCalledTimes(1)
	expect(runRecordMocks.beginRunRecord).toHaveBeenCalledWith(
		expect.objectContaining({
			userId: ownerIdFromStored('user-1'),
			context: expect.objectContaining({
				surface: 'workflow',
				name: 'shade-event',
				packageId: 'pkg-1',
				workflowId: packageRun.created.id,
				metadata: expect.objectContaining({
					sourceType: 'package',
					exportName: './workflow-run-event',
					workflow_step_attempt: 1,
				}),
			}),
		}),
	)
	expect(runRecordMocks.finishRunRecord).toHaveBeenCalledTimes(1)
	expect(runRecordMocks.finishRunRecord).toHaveBeenCalledWith(
		expect.objectContaining({
			status: 'success',
			logs: ['[log] pkg'],
			result: { ok: true, source: 'package' },
		}),
	)
	expect(invocationMocks.invokePackageExport).toHaveBeenCalledWith(
		expect.objectContaining({
			request: expect.objectContaining({ source: 'package-workflow' }),
		}),
	)

	runRecordMocks.beginRunRecord.mockClear()
	runRecordMocks.finishRunRecord.mockClear()
	const inlineRun = await queueWorkflow({
		code: 'export default async function main(){ return { ok: true }; }',
		workflowName: 'inline-once',
		runAt,
		idempotencyKey: 'inline-single-run-record',
	})
	invocationMocks.runModuleWithRegistry.mockResolvedValueOnce({
		result: { ok: true, source: 'inline' },
		logs: ['[log] inline'],
	})
	await inlineRun.run()
	expect(runRecordMocks.beginRunRecord).toHaveBeenCalledTimes(1)
	expect(runRecordMocks.beginRunRecord).toHaveBeenCalledWith(
		expect.objectContaining({
			context: expect.objectContaining({
				surface: 'workflow',
				name: 'inline-once',
				workflowId: inlineRun.created.id,
				metadata: expect.objectContaining({
					sourceType: 'inline',
					workflow_step_attempt: 1,
				}),
			}),
		}),
	)
	expect(runRecordMocks.finishRunRecord).toHaveBeenCalledTimes(1)
	expect(runRecordMocks.finishRunRecord).toHaveBeenCalledWith(
		expect.objectContaining({
			status: 'success',
			logs: ['[log] inline'],
			result: { ok: true, source: 'inline' },
		}),
	)
})

test('workflow steps inherit the request that started the workflow', async () => {
	runRecordMocks.resetProjections()
	const lineage = sessionRequestLineage('user-1')
	const packageRun = await queueWorkflow({
		...packageBody,
		runAt,
		idempotencyKey: 'package-lineage',
	})
	expect(packageRun.queued.params).toMatchObject({ lineage })
	invocationMocks.invokePackageExport.mockResolvedValue({
		status: 200,
		body: { result: { ok: true } },
	})
	await packageRun.run()
	expect(invocationMocks.invokePackageExport).toHaveBeenLastCalledWith(
		expect.objectContaining({
			token: expect.objectContaining({
				request: { kind: 'inherited', lineage },
			}),
		}),
	)

	invocationMocks.invokePackageExport.mockReset()
	const { lineage: _lineage, ...payloadWithoutLineage } = packageRun.queued
		.params as DynamicCallableWorkflowPayload
	await expect(packageRun.run(payloadWithoutLineage)).rejects.toThrow(
		'Dynamic callable workflow payload has no request lineage.',
	)
	expect(invocationMocks.invokePackageExport).not.toHaveBeenCalled()

	const inlineRun = await queueWorkflow({
		code: 'export default async function main(){ return { ok: true }; }',
		runAt,
		idempotencyKey: 'inline-lineage',
	})
	invocationMocks.runModuleWithRegistry.mockResolvedValueOnce({
		result: { ok: true },
		logs: [],
	})
	await inlineRun.run()
	expect(invocationMocks.runModuleWithRegistry).toHaveBeenLastCalledWith(
		expect.anything(),
		expect.objectContaining({
			request: expect.objectContaining({
				actor: lineage.actor,
				attribution: lineage.attribution,
				credential: lineage.credential,
			}),
		}),
		expect.anything(),
		undefined,
		expect.anything(),
	)
})

/** `person-2` started a workflow in team org `user-1` while holding `role`. */
function teamStarterLineage(role: OrgRole): RequestLineage {
	const base = sessionRequestLineage('person-2')
	return {
		...base,
		credential: { ...base.credential, orgId: ownerIdFromStored('user-1') },
		membership: { role },
	}
}

async function seedTeamOrg(db: D1Database, starterRole: OrgRole | null) {
	const now = '2026-05-03T00:00:00.000Z'
	await db
		.prepare(
			`INSERT INTO orgs (id, slug, plan, created_at, updated_at)
			 VALUES ('user-1', 'team', 'free', ?, ?)`,
		)
		.bind(now, now)
		.run()
	if (starterRole) {
		await db
			.prepare(
				`INSERT INTO org_memberships (org_id, user_id, role, created_at)
				 VALUES ('user-1', 'person-2', ?, ?)`,
			)
			.bind(starterRole, now)
			.run()
	}
}

test('workflow steps use the live org role of their starter, not the enqueue snapshot', async () => {
	const bodies = [
		{
			code: 'export default async function main() { return { ok: true } }',
			idempotencyKey: 'live-role-inline',
		},
		{ ...packageBody, idempotencyKey: 'live-role-package' },
	]
	const requestOf = () =>
		invocationMocks.invokePackageExport.mock.lastCall?.[0].token.request ?? null
	for (const body of bodies) {
		for (const [liveRole, expected] of [
			['owner', { role: 'owner' }],
			['member', { role: 'member' }],
		] as const) {
			runRecordMocks.resetProjections()
			invocationMocks.runModuleWithRegistry.mockReset()
			invocationMocks.invokePackageExport.mockReset()
			invocationMocks.runModuleWithRegistry.mockResolvedValueOnce({
				result: { ok: true },
				logs: [],
			})
			invocationMocks.invokePackageExport.mockResolvedValueOnce({
				status: 200,
				body: { result: { ok: true } },
			})
			const { env, run } = await queueWorkflow({ ...body, runAt }, null, {
				lineage: teamStarterLineage('owner'),
			})
			await seedTeamOrg(env.APP_DB, liveRole)
			await run()
			if ('code' in body) {
				expect(
					invocationMocks.runModuleWithRegistry.mock.lastCall?.[1],
				).toMatchObject({ request: { membership: expected } })
			} else {
				expect(requestOf()).toMatchObject({
					kind: 'inherited',
					lineage: { membership: expected },
				})
			}
		}

		runRecordMocks.resetProjections()
		invocationMocks.runModuleWithRegistry.mockReset()
		invocationMocks.invokePackageExport.mockReset()
		const { step, attempts } = createRetryingStep()
		const { env, created, run } = await queueWorkflow(
			{ ...body, runAt },
			null,
			{ step, lineage: teamStarterLineage('owner') },
		)
		await seedTeamOrg(env.APP_DB, null)
		await expect(run()).rejects.toSatisfy(
			(error: unknown) =>
				error instanceof NonRetryableError &&
				error.message.includes('no longer has access') &&
				sentryEventFor(error) === null,
		)
		expect(invocationMocks.runModuleWithRegistry).not.toHaveBeenCalled()
		expect(invocationMocks.invokePackageExport).not.toHaveBeenCalled()
		expect(
			attempts.get(
				'code' in body
					? 'execute inline workflow code'
					: 'invoke saved package workflow export',
			),
		).toBe(1)
		expect(findRun(created.id)).toMatchObject({ status: 'errored' })
	}
})

type InvokeInput = Parameters<
	typeof PackageInvocationsService.invokePackageExport
>[0]
type FinishHandleArgs = {
	status: string
	handle: {
		context: {
			publishedCommit?: string | null
			metadata?: Record<string, unknown> | null
		}
	} | null
}

/** Stands in for module execution: reports the commit the attempt resolved. */
function resolveCommitThen(
	commit: string,
	response: PackageInvocationStoredResponse,
) {
	return async (input: InvokeInput) => {
		input.sourceRevision?.onResolved?.(commit)
		return response
	}
}

function lastFinish() {
	return runRecordMocks.finishRunRecord.mock
		.lastCall?.[0] as unknown as FinishHandleArgs
}

test('package workflows record the enqueue commit and the exact commit each attempt ran', async () => {
	runRecordMocks.resetProjections()
	const { created, queued, run } = await queueWorkflow(
		{ ...packageBody, runAt, idempotencyKey: 'provenance-latest' },
		null,
		{ publishedCommit: 'commit-a' },
	)
	expect(created).toMatchObject({
		enqueued_commit: 'commit-a',
		source_revision: 'latest',
	})
	expect(queued.params).toMatchObject({ enqueuedCommit: 'commit-a' })
	expect(queued.params).not.toHaveProperty('sourceRevision')
	expect(findRun(created.id)).toMatchObject({
		enqueuedCommit: 'commit-a',
		sourceRevision: 'latest',
	})

	invocationMocks.invokePackageExport.mockImplementationOnce(
		resolveCommitThen('commit-a', {
			status: 200,
			body: { result: { ok: true } },
		}),
	)
	await run()
	const invokeInput = invocationMocks.invokePackageExport.mock
		.lastCall?.[0] as InvokeInput
	expect(invokeInput.sourceRevision?.pinnedCommit).toBeNull()
	const finish = lastFinish()
	expect(finish.status).toBe('success')
	expect(finish.handle?.context.publishedCommit).toBe('commit-a')
	expect(finish.handle?.context.metadata).toMatchObject({
		source_revision: 'latest',
		enqueued_commit: 'commit-a',
	})
	expect(finish.handle?.context.metadata).not.toHaveProperty(
		'source_revision_changed',
	)

	// Republished while queued: a `latest` attempt runs the new commit and
	// says so.
	invocationMocks.invokePackageExport.mockImplementationOnce(
		resolveCommitThen('commit-b', {
			status: 200,
			body: { result: { ok: true } },
		}),
	)
	await run()
	expect(lastFinish().handle?.context.publishedCommit).toBe('commit-b')
	expect(lastFinish().handle?.context.metadata).toMatchObject({
		enqueued_commit: 'commit-a',
		source_revision_changed: true,
		resolved_commit: 'commit-b',
	})
})

test('pinned package workflows run only the enqueue commit and fail once when it moved', async () => {
	runRecordMocks.resetProjections()
	const pinnedStep = createRetryingStep()
	const { created, queued, run } = await queueWorkflow(
		{
			...packageBody,
			runAt,
			idempotencyKey: 'provenance-pinned',
			sourceRevision: 'pinned',
		},
		null,
		{ publishedCommit: 'commit-a', step: pinnedStep.step },
	)
	expect(created).toMatchObject({
		enqueued_commit: 'commit-a',
		source_revision: 'pinned',
	})
	expect(queued.params).toMatchObject({
		enqueuedCommit: 'commit-a',
		sourceRevision: 'pinned',
	})

	invocationMocks.invokePackageExport.mockImplementationOnce(
		resolveCommitThen('commit-a', {
			status: 200,
			body: { result: { ok: true } },
		}),
	)
	await run()
	const pinnedInvoke = invocationMocks.invokePackageExport.mock
		.lastCall?.[0] as InvokeInput
	expect(pinnedInvoke.sourceRevision?.pinnedCommit).toBe('commit-a')
	expect(lastFinish().handle?.context.publishedCommit).toBe('commit-a')

	const refusal =
		'Package "shade-automation" was republished after this run was queued.'
	// Every attempt would find the same moved commit.
	invocationMocks.invokePackageExport.mockReset()
	invocationMocks.invokePackageExport.mockImplementation(
		resolveCommitThen('commit-b', {
			status: 409,
			body: {
				ok: false,
				error: { code: 'source_revision_changed', message: refusal },
			},
		}),
	)
	const failure = await run().catch((caught: unknown) => caught)
	if (!(failure instanceof NonRetryableError)) {
		throw new Error('Expected a NonRetryableError.')
	}
	expect(failure.message).toBe(refusal)
	// The owner's republish is not a platform defect.
	expect(sentryEventFor(failure)).toBeNull()
	// The engine must not retry the refused step.
	expect(invocationMocks.invokePackageExport).toHaveBeenCalledTimes(1)
	expect(pinnedStep.attempts.get('invoke saved package workflow export')).toBe(
		1,
	)
	const finish = lastFinish()
	expect(finish.status).toBe('error')
	// Nothing ran, so the attempt claims no published commit.
	expect(finish.handle?.context.publishedCommit).toBeNull()
	expect(finish.handle?.context.metadata).toMatchObject({
		source_revision: 'pinned',
		enqueued_commit: 'commit-a',
		source_revision_changed: true,
		resolved_commit: 'commit-b',
	})
	invocationMocks.invokePackageExport.mockReset()
})

test('workflows.create validates sourceRevision', async () => {
	runRecordMocks.resetProjections()
	await expect(
		queueWorkflow({
			code: 'export default async function main() { return 1 }',
			idempotencyKey: 'inline-pinned',
			sourceRevision: 'pinned',
		}),
	).rejects.toThrow('sourceRevision applies to package exports only')
	await expect(
		queueWorkflow({
			...packageBody,
			idempotencyKey: 'bad-revision',
			sourceRevision: 'HEAD',
		}),
	).rejects.toThrow('sourceRevision must be "latest" or "pinned"')
	await expect(
		queueWorkflow({
			...packageBody,
			idempotencyKey: 'pinned-unpublished',
			sourceRevision: 'pinned',
		}),
	).rejects.toThrow('it has no published revision yet')
})

test('only the attempt that ends the workflow notifies run error subscribers, and later attempts close stopped ones', async () => {
	runRecordMocks.resetProjections()
	runRecordMocks.finishRunRecord.mockClear()
	runRecordMocks.closeStoppedWorkflowAttemptRuns.mockClear()
	const { step, attempts } = createRetryingStep()
	const { created, run } = await queueWorkflow(
		{
			code: 'export default async function main() { return null }',
			runAt,
			idempotencyKey: 'retry-then-pass',
		},
		null,
		{ step },
	)
	invocationMocks.runModuleWithRegistry.mockReset()
	invocationMocks.runModuleWithRegistry
		.mockResolvedValueOnce({
			result: undefined,
			error: 'Error: Execution timed out after 300s',
			logs: [],
		})
		.mockResolvedValueOnce({
			result: undefined,
			error: 'Error: Execution timed out after 300s',
			logs: [],
		})
		.mockResolvedValueOnce({ result: { ok: true }, logs: [] })

	await run()
	expect(attempts.get('execute inline workflow code')).toBe(3)
	const finishes = runRecordMocks.finishRunRecord.mock.calls.map(([input]) => ({
		status: input.status,
		skip: input.skipErrorSubscriptions ?? false,
	}))
	expect(finishes).toEqual([
		{ status: 'error', skip: true },
		{ status: 'error', skip: true },
		{ status: 'success', skip: false },
	])
	const outcomes =
		runRecordMocks.closeStoppedWorkflowAttemptRuns.mock.calls.map(([input]) => [
			input.workflowId,
			input.outcome,
		])
	expect(outcomes).toEqual([
		[created.id, 'retried'],
		[created.id, 'retried'],
		[created.id, 'succeeded'],
	])
	invocationMocks.runModuleWithRegistry.mockReset()
})

test('the final failed attempt notifies subscribers and closes stopped attempts as a failure', async () => {
	runRecordMocks.resetProjections()
	runRecordMocks.finishRunRecord.mockClear()
	runRecordMocks.closeStoppedWorkflowAttemptRuns.mockClear()
	const { step, attempts } = createRetryingStep()
	const { created, run } = await queueWorkflow(
		{
			code: 'export default async function main() { return null }',
			runAt,
			idempotencyKey: 'always-fails',
		},
		null,
		{ step },
	)
	invocationMocks.runModuleWithRegistry.mockReset()
	invocationMocks.runModuleWithRegistry.mockResolvedValue({
		result: undefined,
		error: 'Error: boom',
		logs: [],
	})

	await expect(run()).rejects.toThrow(/boom/)
	expect(attempts.get('execute inline workflow code')).toBe(4)
	const skips = runRecordMocks.finishRunRecord.mock.calls.map(
		([input]) => input.skipErrorSubscriptions ?? false,
	)
	expect(skips).toEqual([true, true, true, false])
	expect(
		runRecordMocks.closeStoppedWorkflowAttemptRuns.mock.lastCall?.[0],
	).toMatchObject({ workflowId: created.id, outcome: 'failed' })
	invocationMocks.runModuleWithRegistry.mockReset()
})

const publishPackageContext = {
	packageId: 'package-1',
	kodyId: 'demo',
	sourceId: 'source-1',
}

async function queuePublishRun(params: Record<string, unknown>) {
	runRecordMocks.resetProjections()
	publishRunMocks.routeDurablePublishBuild.mockReset()
	const invoke = invocationMocks.runModuleWithRegistry
	invoke.mockReset()
	invoke.mockResolvedValue({ result: { status: 'published' }, logs: [] })
	const { step, attempts } = createRetryingStep()
	const queued = await queueWorkflow(
		{
			code: durablePublishWorkflowCode,
			workflowName: 'packagePublishExternalPush',
			runAt,
			idempotencyKey: 'publish-route',
			params,
		},
		publishPackageContext,
		{ step },
	)
	const run = () =>
		queued.run({
			...(queued.queued.params as Record<string, unknown>),
			enqueuedCommit: 'commit-new',
		})
	return { ...queued, run, step, attempts, invoke }
}

test('a durable publish routes its build in its own step and publishes with the build a context sealed', async () => {
	const { run, step, invoke } = await queuePublishRun({
		package_id: 'package-1',
		context: 'laptop',
	})
	publishRunMocks.routeDurablePublishBuild.mockResolvedValueOnce({
		kind: 'context',
		buildId: 'build-1',
		contextName: 'laptop',
	})
	await run()
	expect(publishRunMocks.routeDurablePublishBuild).toHaveBeenCalledWith(
		expect.objectContaining({
			ownerUserId: ownerIdFromStored('user-1'),
			packageId: 'package-1',
			sourceId: 'source-1',
			commit: 'commit-new',
			requestedContext: 'laptop',
			// Routing follows the person who started the run.
			callerContext: expect.objectContaining({
				request: expect.objectContaining({
					actor: expect.objectContaining({ userId: 'user-1' }),
				}),
			}),
		}),
	)
	// The step outlasts a context build and never starts a second one.
	expect(step.do).toHaveBeenCalledWith(
		'route publish build',
		{
			retries: expect.objectContaining({ limit: 0 }),
			timeout: publishBuildContextRunDeadlineMs + 60_000,
		},
		expect.any(Function),
	)
	expect(invoke.mock.calls[0]?.[3]).toEqual({
		package_id: 'package-1',
		context: 'laptop',
		publish_build_id: 'build-1',
		expected_head: 'commit-new',
	})
})

test('a publish retry reports its wait and a failed progress write never fails the build', async () => {
	const { run, invoke, created } = await queuePublishRun({
		publish_build_id: 'uploaded',
	})
	publishRunMocks.reportProgress.mockClear()
	publishRunMocks.reportProgress.mockRejectedValueOnce(
		new Error('progress storage offline'),
	)
	invoke.mockResolvedValueOnce({
		result: undefined,
		error: 'Error: transient failure',
		logs: [],
	})
	await run()
	expect(publishRunMocks.reportProgress).toHaveBeenCalledWith(
		expect.objectContaining({
			id: created.id,
			progress: {
				phase: 'retry',
				message: 'Publish attempt 1 failed. Waiting to retry.',
			},
		}),
	)
	expect(invoke).toHaveBeenCalledTimes(2)
	expect(invoke.mock.calls[1]?.[4]).toMatchObject({
		buildWorkflowId: created.id,
	})
	expect(findRun(created.id)?.status).toBe('complete')
})

test('a durable publish with an uploaded build does not route', async () => {
	const params = { publish_build_id: 'build-uploaded' }
	const { run, invoke } = await queuePublishRun(params)
	await run()
	expect(publishRunMocks.routeDurablePublishBuild).not.toHaveBeenCalled()
	expect(invoke.mock.calls[0]?.[3]).toEqual({
		...params,
		expected_head: 'commit-new',
	})
})

test.each([true, false])(
	'a durable cloud publish forwards the selection and optional plan (explicit %s)',
	async (explicit) => {
		const params = explicit ? { context: 'cloud' } : { package_id: 'package-1' }
		const { run, invoke } = await queuePublishRun(params)
		const build = explicit
			? {
					version: 1,
					builder: 'cloud',
					packageId: 'package-1',
					commit: 'commit-new',
					assetDirectory: null,
					targetsSha256: 'a'.repeat(64),
					buildId: 'cloud-1',
				}
			: undefined
		const routing = {
			via: explicit ? 'requested' : 'chain',
			fellBackToCloud: !explicit,
			reason: explicit ? 'requested_cloud' : 'jaguar: busy',
			attempts: explicit
				? []
				: [{ target: 'ec_1', name: 'jaguar', outcome: 'busy' }],
		}
		publishRunMocks.routeDurablePublishBuild.mockResolvedValueOnce({
			kind: 'cloud',
			...routing,
			build,
		})
		await run()
		expect(publishRunMocks.routeDurablePublishBuild).toHaveBeenCalledWith(
			expect.objectContaining({ requestedContext: explicit ? 'cloud' : null }),
		)
		expect(invoke.mock.calls[0]?.[3]).toEqual({
			...params,
			...(build ? { publish_build_contract: build } : {}),
			publish_build_routing: routing,
			expected_head: 'commit-new',
		})
	},
)

test('a durable publish whose routing is refused fails once with the refusal and never publishes', async () => {
	const { created, run, attempts, invoke } = await queuePublishRun({
		context: 'laptop',
	})
	publishRunMocks.routeDurablePublishBuild.mockRejectedValueOnce(
		new Error('Package "demo" is bound to execution context "laptop"'),
	)
	await expect(run()).rejects.toBeInstanceOf(NonRetryableError)
	expect(attempts.get('route publish build')).toBe(1)
	expect(invoke).not.toHaveBeenCalled()
	expect(findRun(created.id)).toMatchObject({
		status: 'errored',
		lastError: expect.stringContaining('bound to execution context'),
	})
})

test('a durable publish whose owner was suspended before routing fails once off Sentry', async () => {
	const { created, run, attempts, invoke } = await queuePublishRun({
		context: 'laptop',
	})
	publishRunMocks.routeDurablePublishBuild.mockRejectedValueOnce(
		new AccountSuspendedError(),
	)
	const failure = await run().catch((caught: unknown) => caught)
	if (!(failure instanceof NonRetryableError)) {
		throw new Error('Expected a NonRetryableError.')
	}
	expect(failure.message).toBe(accountSuspendedMessage)
	expect(sentryEventFor(failure)).toBeNull()
	expect(attempts.get('route publish build')).toBe(1)
	expect(invoke).not.toHaveBeenCalled()
	expect(findRun(created.id)).toMatchObject({
		status: 'errored',
		lastError: accountSuspendedMessage,
	})
})

const reconcileLineage: RequestLineage = {
	actor: null,
	attribution: {
		kind: 'automation',
		source: 'event',
		sourceId: 'artifacts-reconcile',
	},
	credential: {
		kind: 'platform-event',
		id: 'artifacts-reconcile',
		orgId: ownerIdFromStored('user-1'),
		scopes: null,
	},
	membership: null,
}

const reconciledPushParams = {
	source_id: 'source-1',
	package_id: 'package-1',
	commit: 'commit-new',
	base_url: 'https://app.example.com',
	pusher: 'user-pusher',
}

async function queueReconciledPush(lineage: RequestLineage) {
	runRecordMocks.resetProjections()
	publishRunMocks.publishReconciledPush.mockReset()
	publishRunMocks.backOffReconciledPush.mockReset()
	invocationMocks.runModuleWithRegistry.mockReset()
	const { step, attempts } = createRetryingStep()
	const queued = await queueWorkflow(
		{
			code: reconciledPushPublishWorkflowCode,
			workflowName: reconciledPushPublishWorkflowName,
			runAt,
			idempotencyKey: 'reconciled-push',
			params: reconciledPushParams,
		},
		null,
		{ step, lineage },
	)
	return { ...queued, step, attempts }
}

test('a reconciled push run publishes in one native step and completes', async () => {
	const { created, run, step } = await queueReconciledPush(reconcileLineage)
	publishRunMocks.publishReconciledPush.mockResolvedValueOnce({
		status: 'published',
		commit: 'commit-new',
	})
	await expect(run()).resolves.toEqual({
		status: 'published',
		commit: 'commit-new',
	})
	expect(publishRunMocks.publishReconciledPush).toHaveBeenCalledWith(
		expect.objectContaining({
			userId: ownerIdFromStored('user-1'),
			params: reconciledPushParams,
		}),
	)
	expect(step.do).toHaveBeenCalledWith(
		'publish pushed head',
		{ retries: expect.objectContaining({ limit: 0 }), timeout: '10 minutes' },
		expect.any(Function),
	)
	expect(invocationMocks.runModuleWithRegistry).not.toHaveBeenCalled()
	expect(publishRunMocks.backOffReconciledPush).not.toHaveBeenCalled()
	expect(findRun(created.id)).toMatchObject({ status: 'complete' })
})

test('a reconciled push run that dies backs its head off and fails without a second publish', async () => {
	const { created, run, attempts } = await queueReconciledPush(reconcileLineage)
	publishRunMocks.publishReconciledPush.mockRejectedValue(
		new Error('step timed out'),
	)
	const failure = await run().catch((error: unknown) => error)
	if (!(failure instanceof Error)) throw new Error('Expected a failure.')
	expect(failure.message).toBe('step timed out')
	expect(sentryEventFor(failure)).not.toBeNull()
	expect(attempts.get('publish pushed head')).toBe(1)
	expect(publishRunMocks.backOffReconciledPush).toHaveBeenCalledWith(
		expect.objectContaining({ params: reconciledPushParams }),
	)
	expect(findRun(created.id)).toMatchObject({ status: 'errored' })
})

test('a reconciled push over the publish snapshot limit fails once as a caller error', async () => {
	const { created, run, attempts } = await queueReconciledPush(reconcileLineage)
	const tooLarge = buildExternalPublishSnapshotTooLargeMessage({
		totalBytes: 34_200_000,
		limitBytes: externalPublishSnapshotMaxTotalBytes,
		fileCount: 43,
	})
	// What the RepoSession RPC hands back: a plain Error that kept its name.
	const rpcError = new Error(tooLarge)
	rpcError.name = new McpCallerError(tooLarge).name
	publishRunMocks.publishReconciledPush.mockRejectedValue(rpcError)
	const failure = await run().catch((error: unknown) => error)
	if (!(failure instanceof Error)) throw new Error('Expected a failure.')
	expect(failure.message).toBe(tooLarge)
	expect(isMcpCallerError(failure)).toBe(true)
	expect(sentryEventFor(failure)).toBeNull()
	expect(attempts.get('publish pushed head')).toBe(1)
	expect(findRun(created.id)).toMatchObject({
		status: 'errored',
		lastError: tooLarge,
	})
})

test('a reconciled push run that did not publish fails so the same head can be dispatched again', async () => {
	const { created, run } = await queueReconciledPush(reconcileLineage)
	publishRunMocks.publishReconciledPush.mockResolvedValueOnce({
		status: 'checks_failed',
		commit: 'commit-new',
		failed_checks: [
			{ kind: 'typecheck', ok: false, message: 'TS2322 in index.ts' },
		],
	})
	const failure = (await run().catch((error: unknown) => error)) as Error
	expect(failure).toBeInstanceOf(NonRetryableError)
	expect(isMcpCallerError(failure)).toBe(true)
	expect(sentryEventFor(failure)).toBeNull()
	// The publish already recorded the failed head.
	expect(publishRunMocks.backOffReconciledPush).not.toHaveBeenCalled()
	expect(findRun(created.id)).toMatchObject({
		status: 'errored',
		lastError:
			'Publishing pushed commit commit-new returned checks_failed: typecheck: TS2322 in index.ts',
	})
})

test('a reconciled push superseded by a newer publish fails once as the owner outcome, off Sentry', async () => {
	const { created, run, attempts } = await queueReconciledPush(reconcileLineage)
	publishRunMocks.publishReconciledPush.mockResolvedValueOnce({
		status: 'superseded',
		commit: 'commit-new',
		message: publishedCommitMovedDuringPublishMessage,
	})
	const failure = (await run().catch((error: unknown) => error)) as Error
	expect(failure).toBeInstanceOf(NonRetryableError)
	expect(isMcpCallerError(failure)).toBe(true)
	expect(sentryEventFor(failure)).toBeNull()
	expect(attempts.get('publish pushed head')).toBe(1)
	// The newer publish won; this head is not a failed head to back off.
	expect(publishRunMocks.backOffReconciledPush).not.toHaveBeenCalled()
	expect(findRun(created.id)).toMatchObject({
		status: 'errored',
		lastError:
			'Publishing pushed commit commit-new returned superseded: The published commit moved while this publish was running.',
		retryHint: null,
	})
})

test('a reconciled push refused by a check Kody itself failed still reaches Sentry', async () => {
	const { created, run } = await queueReconciledPush(reconcileLineage)
	publishRunMocks.publishReconciledPush.mockResolvedValueOnce({
		status: 'checks_failed',
		commit: 'commit-new',
		failed_checks: [
			{
				kind: 'dependencies',
				ok: false,
				message: 'saved dependency manifest would not load',
				failureOrigin: 'platform',
			},
		],
	})
	const failure = (await run().catch((error: unknown) => error)) as Error
	expect(failure).toBeInstanceOf(NonRetryableError)
	expect(isMcpCallerError(failure)).toBe(false)
	expect(sentryEventFor(failure)).not.toBeNull()
	expect(findRun(created.id)?.lastError).toContain(
		'dependencies: saved dependency manifest would not load',
	)
})

test('a run a person starts with the reconciled push name and code is ordinary inline code, not a publish', async () => {
	const { run } = await queueReconciledPush(sessionRequestLineage('user-1'))
	invocationMocks.runModuleWithRegistry.mockResolvedValueOnce({
		result: null,
		logs: [],
	})
	await run()
	expect(publishRunMocks.publishReconciledPush).not.toHaveBeenCalled()
	expect(invocationMocks.runModuleWithRegistry).toHaveBeenCalledTimes(1)
})

const sentWrite = {
	method: 'POST',
	target: 'https://chat.example.test',
	status: 200,
	at: '2026-12-01T00:00:00.000Z',
}

/**
 * The incident shape: a step makes an external write through Kody's
 * credentialed fetch boundary, then a later call in the same step throws.
 */
function writeThenThrow({ write = true }: { write?: boolean } = {}) {
	const sent: Array<{ runId: string | null }> = []
	let attempt = 0
	invocationMocks.runModuleWithRegistry.mockReset()
	invocationMocks.runModuleWithRegistry.mockImplementation(
		async (...args: Array<unknown>) => {
			attempt += 1
			const { workflowStepRunId = null } = args[4] as {
				workflowStepRunId?: string | null
			}
			if (write) {
				sent.push({ runId: workflowStepRunId })
				if (workflowStepRunId) {
					runRecordMocks.recordExternalWrite(workflowStepRunId, sentWrite)
				}
			}
			if (attempt === 1) {
				return {
					result: undefined,
					error: 'Error: a later call in this step is unavailable.',
					logs: [],
				}
			}
			return { result: { posted: true }, logs: [] }
		},
	)
	return sent
}

async function queueRetryingWorkflow(input: {
	idempotencyKey: string
	safeToRepeat?: boolean
}) {
	runRecordMocks.resetProjections()
	runRecordMocks.finishRunRecord.mockClear()
	opsAlertMocks.dispatchOpsAlert.mockClear()
	const { step, attempts } = createRetryingStep()
	const queued = await queueWorkflow(
		{
			code: 'export default async function main() { return null }',
			runAt,
			...input,
		},
		null,
		{ step },
	)
	return { ...queued, attempts }
}

test('a step that fails after an external write fails the run once and does not send the write again', async () => {
	const { created, run, attempts } = await queueRetryingWorkflow({
		idempotencyKey: 'write-then-throw',
	})
	const sent = writeThenThrow()

	await expect(run()).rejects.toThrow(/^failed_after_side_effect: /)
	expect(attempts.get('execute inline workflow code')).toBe(1)
	expect(sent).toEqual([{ runId: 'run-1' }])
	const [finish] = runRecordMocks.finishRunRecord.mock.calls.map(
		([input]) => input,
	)
	expect(finish?.status).toBe('error')
	expect(finish?.skipErrorSubscriptions).toBe(false)
	expect(finish?.handle?.context.metadata).toMatchObject({
		failed_after_side_effect: true,
		side_effect_count: 1,
		side_effect_writes: [sentWrite],
	})
	expect(String(finish?.error)).toContain(
		'a later call in this step is unavailable',
	)
	expect(opsAlertMocks.dispatchOpsAlert).toHaveBeenCalledTimes(1)
	expect(opsAlertMocks.dispatchOpsAlert.mock.calls[0]?.[0]).toMatchObject({
		event: {
			event: 'ops.alert',
			alert: 'workflow_failed_after_side_effect',
			details: { workflow_id: created.id, effect_count: 1 },
		},
	})
	invocationMocks.runModuleWithRegistry.mockReset()
})

test('a step that fails before any external write keeps its normal retry', async () => {
	const { run, attempts } = await queueRetryingWorkflow({
		idempotencyKey: 'throw-before-write',
	})
	writeThenThrow({ write: false })

	await run()
	expect(attempts.get('execute inline workflow code')).toBe(2)
	expect(opsAlertMocks.dispatchOpsAlert).not.toHaveBeenCalled()
	invocationMocks.runModuleWithRegistry.mockReset()
})

test('a safeToRepeat step retries normally after an external write', async () => {
	const { run, attempts } = await queueRetryingWorkflow({
		idempotencyKey: 'write-then-throw-safe',
		safeToRepeat: true,
	})
	const sent = writeThenThrow()

	await run()
	expect(attempts.get('execute inline workflow code')).toBe(2)
	// The author said a repeat is fine, so Kody does not count the writes.
	expect(sent).toEqual([{ runId: null }, { runId: null }])
	expect(opsAlertMocks.dispatchOpsAlert).not.toHaveBeenCalled()
	invocationMocks.runModuleWithRegistry.mockReset()
})

test('a retry after an attempt that stopped after a write does not run the step again', async () => {
	runRecordMocks.resetProjections()
	opsAlertMocks.dispatchOpsAlert.mockClear()
	const { env, created, queued } = await queueWorkflow({
		code: 'export default async function main() { return null }',
		runAt,
		idempotencyKey: 'killed-after-write',
	})
	// The killed attempt's run row has the write on it.
	runRecordMocks.recordExternalWrite(`workflow:${created.id}`, sentWrite)
	invocationMocks.runModuleWithRegistry.mockReset()
	await expect(
		new DynamicCallableWorkflowBase(
			{ waitUntil: vi.fn() } as unknown as ExecutionContext,
			env,
		).run(
			{
				payload: queued.params as DynamicCallableWorkflowPayload,
				timestamp: new Date(),
				instanceId: created.id,
				workflowName: 'dynamic-callable-workflow',
			},
			createInlineStep(2),
		),
	).rejects.toThrow(/^failed_after_side_effect: /)
	expect(invocationMocks.runModuleWithRegistry).not.toHaveBeenCalled()
	expect(opsAlertMocks.dispatchOpsAlert).toHaveBeenCalledTimes(1)
	expect(
		runRecordMocks.closeStoppedWorkflowAttemptRuns.mock.lastCall?.[0],
	).toMatchObject({ workflowId: created.id, outcome: 'failed' })
})

test('workflows.create validates safeToRepeat', async () => {
	await expect(
		queueWorkflow({
			code: 'export default async function main() { return null }',
			runAt,
			safeToRepeat: 'yes',
		}),
	).rejects.toThrow('workflows.create safeToRepeat must be a boolean.')
})
