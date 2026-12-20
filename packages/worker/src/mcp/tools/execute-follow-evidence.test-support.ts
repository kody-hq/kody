import { expect, onTestFinished, test, vi } from 'vitest'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import type { RunRecordHandle } from '#worker/run-records/types.ts'

export function testExecuteFollowEvidence({
	getExecuteHandler,
	mockModule,
	transportFollowHandle,
	transportBudgetMock,
	heartbeatMock,
	okCode,
}: {
	getExecuteHandler: () => Promise<
		(args: { code: string; conversationId: string }) => Promise<{
			structuredContent: unknown
		}>
	>
	mockModule: Record<
		| 'beginRunRecord'
		| 'ensureRunRecordStarted'
		| 'finishRunRecord'
		| 'runModuleWithRegistry'
		| 'surfaceToolMemories',
		ReturnType<typeof vi.fn>
	>
	transportFollowHandle: (id: string, key: string) => RunRecordHandle
	transportBudgetMock: { remainingMs: number | null }
	heartbeatMock: {
		scheduleFleetExecuteLastPlatformFailure: ReturnType<typeof vi.fn>
	}
	okCode: string
}) {
	test('execute finishes the run when setup fails after the follow response', async () => {
		transportBudgetMock.remainingMs = 0
		onTestFinished(() => {
			transportBudgetMock.remainingMs = null
		})
		consoleWarn.mockImplementation(() => {})
		const handle = transportFollowHandle(
			'run-setup-failed',
			'execute:setup-key',
		)
		const handler = await getExecuteHandler()
		mockModule.beginRunRecord.mockReturnValueOnce(handle)
		let rejectMemories: (error: Error) => void = () => {}
		mockModule.surfaceToolMemories.mockImplementationOnce(
			() =>
				new Promise((_resolve, reject) => {
					rejectMemories = reject
				}),
		)
		const response = await handler({
			code: okCode,
			conversationId: 'conv-setup-failed',
		})
		expect(response.structuredContent).toMatchObject({
			runId: 'run-setup-failed',
			inProgress: true,
		})
		expect(mockModule.runModuleWithRegistry).not.toHaveBeenCalled()
		rejectMemories(new Error('memory failed'))
		await vi.waitFor(() => {
			expect(mockModule.finishRunRecord).toHaveBeenCalled()
		})
		expect(mockModule.finishRunRecord).toHaveBeenCalledWith(
			expect.objectContaining({
				handle,
				status: 'error',
				error: expect.objectContaining({ message: 'memory failed' }),
			}),
		)
	})

	test('records a platform failure while preparing the transport follow response', async () => {
		transportBudgetMock.remainingMs = 0
		onTestFinished(() => {
			transportBudgetMock.remainingMs = null
		})
		const handler = await getExecuteHandler()
		mockModule.beginRunRecord.mockReturnValueOnce(
			transportFollowHandle('run-follow-failure', 'execute:follow-failure'),
		)
		const failure = Promise.withResolvers<{
			error: string
			logs: Array<string>
		}>()
		const confirmRun = Promise.withResolvers<boolean>()
		mockModule.runModuleWithRegistry.mockReturnValueOnce(failure.promise)
		mockModule.ensureRunRecordStarted.mockReturnValueOnce(confirmRun.promise)
		const response = handler({
			code: okCode,
			conversationId: 'conv-follow-failure',
		})
		try {
			await vi.waitFor(() => {
				expect(mockModule.ensureRunRecordStarted).toHaveBeenCalled()
				expect(mockModule.runModuleWithRegistry).toHaveBeenCalled()
			})
			failure.resolve({
				error:
					'D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.',
				logs: [],
			})
			await vi.waitFor(() => {
				expect(
					heartbeatMock.scheduleFleetExecuteLastPlatformFailure,
				).toHaveBeenCalledWith(
					expect.objectContaining({ kind: 'd1_transient', synthetic: false }),
				)
			})
		} finally {
			confirmRun.resolve(true)
			await response
		}
	})

	test('uses retained artifact preparation failure after detachment', async () => {
		transportBudgetMock.remainingMs = 0
		onTestFinished(() => {
			transportBudgetMock.remainingMs = null
		})
		const handler = await getExecuteHandler()
		const handle = transportFollowHandle(
			'run-artifact-failure',
			'execute:artifact-failure',
		)
		mockModule.beginRunRecord.mockReturnValueOnce(handle)
		const failure = Promise.withResolvers<{
			error: string
			logs: Array<string>
		}>()
		mockModule.runModuleWithRegistry.mockReturnValueOnce(failure.promise)
		expect(
			await handler({ code: okCode, conversationId: 'conv-artifact-failure' }),
		).toMatchObject({ structuredContent: { inProgress: true } })
		handle.context.metadata = {
			...handle.context.metadata,
			executionFailure: {
				started: false,
				safe_to_retry: true,
				kind: 'artifact_preparation_failed',
				message: 'Artifact preparation failed.',
			},
		}
		failure.resolve({
			error: 'The package source could not be read after retries.',
			logs: [],
		})
		await vi.waitFor(() => {
			expect(
				heartbeatMock.scheduleFleetExecuteLastPlatformFailure,
			).toHaveBeenCalledWith(
				expect.objectContaining({
					kind: 'artifact_preparation_failed',
					synthetic: false,
				}),
			)
		})
	})
}
