import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import {
	createWorkflowBinding,
	createWorkflowRunsDatabase,
	packageWorkflowsRunRecordMocks as runRecordMocks,
} from '#worker/test-support/package-workflows.ts'
import {
	dynamicCallableWorkflowsBindingName,
	getPackageRunForUser,
	listWorkflowRunsForUser,
} from './package-workflows.ts'

vi.mock('#worker/run-records/service.ts', () => ({
	getWorkflowProjection: (
		...args: Parameters<typeof runRecordMocks.getWorkflowProjection>
	) => runRecordMocks.getWorkflowProjection(...args),
	listWorkflowProjections: (
		...args: Parameters<typeof runRecordMocks.listWorkflowProjections>
	) => runRecordMocks.listWorkflowProjections(...args),
	upsertWorkflowProjection: (
		...args: Parameters<typeof runRecordMocks.upsertWorkflowProjection>
	) => runRecordMocks.upsertWorkflowProjection(...args),
}))

function createWorkflowEnv(binding: { workflow: Workflow }) {
	return {
		APP_DB: createWorkflowRunsDatabase(),
		DYNAMIC_CALLABLE_WORKFLOWS: binding.workflow,
	} as Env
}

async function seedStalePackageRun(env: Env) {
	runRecordMocks.resetProjections()
	const userId = ownerIdFromStored('user-1')
	const id = 'dynwf-stale-package-run'
	await runRecordMocks.upsertWorkflowProjection({
		env,
		userId,
		projection: {
			id,
			bindingName: dynamicCallableWorkflowsBindingName,
			sourceType: 'inline',
			workflowName: 'packageCheck',
			idempotencyKey: id,
			runAt: '2026-05-08T19:30:00.000Z',
			status: 'running',
			createdAt: '2026-05-08T19:30:00.000Z',
			updatedAt: '2026-05-08T19:30:00.000Z',
		},
	})
	return { env, userId, id }
}

test.each([
	{ phase: 'get', message: 'internal error', returnsStored: true },
	{ phase: 'status', message: 'internal error', returnsStored: true },
	{ phase: 'get', message: 'access denied', returnsStored: false },
	{
		phase: 'status',
		message: 'unrecognized engine error',
		returnsStored: false,
	},
	{
		phase: 'get',
		message: 'workflow instance does not exist',
		returnsStored: true,
	},
	{
		phase: 'status',
		message: 'workflow instance does not exist',
		returnsStored: false,
	},
])(
	'package run polling handles $phase failure: $message',
	async ({ phase, message, returnsStored }) => {
		const error = new Error(message)
		const binding = createWorkflowBinding(
			phase === 'get' ? { getThrows: error } : { statusThrows: error },
		)
		const run = await seedStalePackageRun(createWorkflowEnv(binding))
		const writes = runRecordMocks.upsertWorkflowProjection.mock.calls.length
		const result = getPackageRunForUser(run)
		if (returnsStored) {
			await expect(result).resolves.toMatchObject({ status: 'running' })
		} else {
			await expect(result).rejects.toBe(error)
		}
		expect(runRecordMocks.upsertWorkflowProjection).toHaveBeenCalledTimes(
			writes,
		)
	},
)

test('forced status refresh surfaces a transient engine failure', async () => {
	const error = new Error('internal error')
	const binding = createWorkflowBinding({ getThrows: error })
	const { env, userId } = await seedStalePackageRun(createWorkflowEnv(binding))
	await expect(
		listWorkflowRunsForUser({ env, userId, filter: { status: 'running' } }),
	).rejects.toBe(error)
})

test('package run polling returns the stored status after the refresh deadline', async () => {
	vi.useFakeTimers()
	try {
		const binding = createWorkflowBinding({
			existing: { id: 'dynwf-stale-package-run', status: 'complete' },
		})
		const getStarted = Promise.withResolvers<void>()
		binding.get.mockImplementationOnce(async () => {
			getStarted.resolve()
			return new Promise(() => {})
		})
		const run = await seedStalePackageRun(createWorkflowEnv(binding))
		const result = getPackageRunForUser(run)
		await getStarted.promise
		await vi.advanceTimersByTimeAsync(5_000)
		await expect(result).resolves.toMatchObject({ status: 'running' })
		await expect(getPackageRunForUser(run)).resolves.toMatchObject({
			status: 'complete',
		})
	} finally {
		vi.useRealTimers()
	}
})
