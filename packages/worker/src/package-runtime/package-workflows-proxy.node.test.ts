import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { sessionRequestLineage } from '#worker/test-support/request-context.ts'
import { createDynamicCallableWorkflow } from './package-workflows.ts'
import {
	packageWorkflowsRunRecordMocks as runRecordMocks,
	createStatefulWorkflowBinding,
	createWorkflowRunsDatabase,
} from '#worker/test-support/package-workflows.ts'
vi.mock('#worker/run-records/service.ts', () => ({
	findWorkflowProjectionByIdempotencyKey: (
		input: Parameters<
			typeof runRecordMocks.findWorkflowProjectionByIdempotencyKey
		>[0],
	) => runRecordMocks.findWorkflowProjectionByIdempotencyKey(input),
	reserveWorkflowProjectionSlot: (
		input: Parameters<typeof runRecordMocks.reserveWorkflowProjectionSlot>[0],
	) => runRecordMocks.reserveWorkflowProjectionSlot(input),
	getWorkflowProjection: (
		input: Parameters<typeof runRecordMocks.getWorkflowProjection>[0],
	) => runRecordMocks.getWorkflowProjection(input),
	upsertWorkflowProjection: (
		input: Parameters<typeof runRecordMocks.upsertWorkflowProjection>[0],
	) => runRecordMocks.upsertWorkflowProjection(input),
}))
const runAt = '2026-05-03T12:34:56.000Z'

test('an export target from a dependency sets the queued package and revision instead of the caller', async () => {
	runRecordMocks.resetProjections()
	const binding = createStatefulWorkflowBinding()
	const enqueuedCommit = 'dependency-published-commit'
	const env = {
		APP_DB: createWorkflowRunsDatabase({
			savedPackage: {
				id: 'pkg-dependency',
				kody_id: 'dependency',
				source_id: 'source-dependency',
			},
			publishedCommit: enqueuedCommit,
		}),
		DYNAMIC_CALLABLE_WORKFLOWS: binding.workflow,
		APP_BASE_URL: 'https://app.example.com',
		RUN_LOG: {},
	} as unknown as Env
	const created = await createDynamicCallableWorkflow({
		env,
		userId: ownerIdFromStored('user-1'),
		lineage: sessionRequestLineage('user-1'),
		packageContext: {
			packageId: 'pkg-caller',
			kodyId: 'caller',
			sourceId: 'source-caller',
		},
		body: { packageId: 'pkg-dependency', exportName: './wakes/tick' },
	})

	const target = {
		packageId: 'pkg-dependency',
		kodyId: 'dependency',
		sourceId: 'source-dependency',
		enqueuedCommit,
	}
	expect(binding.instances.get(created.id)?.params).toMatchObject({
		...target,
		exportName: './wakes/tick',
	})
	expect(
		runRecordMocks.listForUser('user-1').find((row) => row.id === created.id),
	).toMatchObject(target)
})

test('proxy workflow inspection precedes the only commit and never runs on idempotent replay', async () => {
	runRecordMocks.resetProjections()
	const binding = createStatefulWorkflowBinding()
	const env = {
		APP_DB: createWorkflowRunsDatabase(),
		DYNAMIC_CALLABLE_WORKFLOWS: binding.workflow,
		APP_BASE_URL: 'https://app.example.com',
		RUN_LOG: {},
	} as unknown as Env
	const params = { greeting: 'hello' }
	const inspectWorkflowParams = vi.fn(
		async (_params: Record<string, unknown>) => ({
			bytes: 20,
			needsNormalization: false,
		}),
	)
	const create = () =>
		createDynamicCallableWorkflow({
			env,
			userId: ownerIdFromStored('user-1'),
			lineage: sessionRequestLineage('user-1'),
			body: {
				code: 'export default async p=>p',
				params,
				runAt,
				idempotencyKey: 'inspect-once',
			},
			inspectWorkflowParams,
		})
	const disconnected = new Error('inspection failed')
	inspectWorkflowParams.mockRejectedValueOnce(disconnected)
	await expect(create()).rejects.toBe(disconnected)
	inspectWorkflowParams.mockResolvedValueOnce({
		bytes: 16385,
		needsNormalization: false,
	})
	await expect(create()).rejects.toThrow(
		'workflow params must be 16384 bytes or less',
	)
	expect(binding.create).not.toHaveBeenCalled()
	const result = await create()
	expect(result).toMatchObject({
		ok: true,
		status: 'queued',
		source_type: 'inline',
	})
	expect(binding.instances.get(result.id)?.params).toMatchObject({ params })
	expect(inspectWorkflowParams).toHaveBeenLastCalledWith(params)
	inspectWorkflowParams.mockClear()
	expect(await create()).toMatchObject({ ok: true, id: result.id })
	expect(inspectWorkflowParams).not.toHaveBeenCalled()
	// Simulate the engine accepting the run but RunLog losing the projection.
	runRecordMocks.resetProjections()
	inspectWorkflowParams.mockRejectedValue(disconnected)
	expect(await create()).toMatchObject({ ok: true, id: result.id })
	expect(inspectWorkflowParams).not.toHaveBeenCalled()
	expect(binding.create).toHaveBeenCalledTimes(1)
})
