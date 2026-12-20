import { expect, onTestFinished, test, vi } from 'vitest'
import type { StartExecuteTask } from '../tasks/register-mcp-tasks.ts'

export function testExecuteTasks({
	getExecuteHandler,
	mockModule,
	transportFollowHandle,
	transportBudgetMock,
	okCode,
}: {
	getExecuteHandler: (
		startExecuteTask: StartExecuteTask,
	) => Promise<
		(args: {
			code: string
			conversationId: string
		}) => Promise<{ isError: boolean; structuredContent: { error?: string } }>
	>
	mockModule: {
		beginRunRecord: ReturnType<typeof vi.fn>
		ensureRunRecordStarted: ReturnType<typeof vi.fn>
		runModuleWithRegistry: ReturnType<typeof vi.fn>
	}
	transportFollowHandle: (id: string, key: string) => object
	transportBudgetMock: { remainingMs: number | null }
	okCode: string
}) {
	test('eligible execute starts a task from the prepared module without dispatching inline', async () => {
		const startExecuteTask = vi.fn<StartExecuteTask>(async () => {})
		const handler = await getExecuteHandler(startExecuteTask)
		mockModule.beginRunRecord.mockReturnValueOnce(
			transportFollowHandle('run-task', 'task-key'),
		)
		const artifact = {
			bundle: { mainModule: 'entry', modules: { entry: okCode } },
			wrapped: okCode,
			billingWorkerId: 'worker-day',
			dynamicDependencyPackageIds: [],
		}
		mockModule.runModuleWithRegistry.mockImplementationOnce(
			async (_env, _caller, _code, _params, options) => {
				if (options?.taskModule && 'prepare' in options.taskModule)
					options.taskModule.prepare(artifact, {})
				return { result: undefined, logs: [] }
			},
		)
		mockModule.ensureRunRecordStarted.mockResolvedValueOnce(true)
		const follow = await handler({ code: okCode, conversationId: 'conv-task' })
		expect(mockModule.ensureRunRecordStarted).toHaveBeenCalledWith(
			expect.objectContaining({ staleAfter: expect.any(String) }),
		)
		expect(mockModule.ensureRunRecordStarted).toHaveBeenCalledBefore(
			startExecuteTask,
		)
		expect(follow.structuredContent).toMatchObject({
			runId: 'run-task',
			inProgress: true,
		})
		expect(startExecuteTask).toHaveBeenCalledWith(
			expect.objectContaining({
				module: artifact,
				invocation: expect.objectContaining({
					args: expect.objectContaining({ conversationId: 'conv-task' }),
					fleetEvidenceSource: 'live',
				}),
			}),
		)
		expect(mockModule.runModuleWithRegistry).toHaveBeenCalledTimes(1)
	})

	test.each(['timeout', 'error'] as const)(
		'task preparation %s returns an ordinary error without admitting a task',
		async (mode) => {
			const startExecuteTask = vi.fn<StartExecuteTask>(async () => {})
			const handler = await getExecuteHandler(startExecuteTask)
			mockModule.beginRunRecord.mockReturnValueOnce(
				transportFollowHandle('run-task', 'task-key'),
			)
			if (mode === 'timeout') {
				mockModule.runModuleWithRegistry.mockReturnValueOnce(
					new Promise(() => {}),
				)
				transportBudgetMock.remainingMs = 0
				onTestFinished(() => {
					transportBudgetMock.remainingMs = null
				})
			} else {
				mockModule.runModuleWithRegistry.mockRejectedValueOnce(
					new Error('prepare failed'),
				)
			}
			const response = await handler({
				code: okCode,
				conversationId: 'conv-task',
			})
			expect(response.isError).toBe(true)
			expect(response.structuredContent.error).toContain(
				mode === 'timeout' ? 'response deadline' : 'prepare failed',
			)
			expect(startExecuteTask).not.toHaveBeenCalled()
			const options = mockModule.runModuleWithRegistry.mock.calls[0]?.[4]
			expect(options?.claimWorkerDay).toBeUndefined()
		},
	)

	test('a computed-import graph keeps the ordinary hosted follow handle', async () => {
		const startExecuteTask = vi.fn<StartExecuteTask>(async () => {})
		const handler = await getExecuteHandler(startExecuteTask)
		mockModule.beginRunRecord.mockReturnValueOnce(
			transportFollowHandle('run-fallback', 'fallback'),
		)
		mockModule.runModuleWithRegistry.mockImplementationOnce(
			async (_env, _caller, _code, _params, options) => {
				if (options?.taskModule && 'prepare' in options.taskModule)
					options.taskModule.prepare(null, {})
				transportBudgetMock.remainingMs = 0
				return { result: undefined, logs: [] }
			},
		)
		mockModule.runModuleWithRegistry.mockImplementationOnce(
			async () => await new Promise(() => {}),
		)
		onTestFinished(() => {
			transportBudgetMock.remainingMs = null
		})
		const response = await handler({
			code: okCode,
			conversationId: 'conv-task',
		})
		expect(response.structuredContent).toMatchObject({
			runId: 'run-fallback',
			inProgress: true,
		})
		expect(startExecuteTask).not.toHaveBeenCalled()
		expect(mockModule.runModuleWithRegistry).toHaveBeenCalledTimes(2)
	})
}
