import type { WorkflowEvent, WorkflowStep } from 'cloudflare:workers'
import { expect, test, vi } from 'vitest'
import {
	OrgTransferApplyWorkflow,
	type PackageTransferDryRunPayload,
} from './apply-workflow.ts'
import { runPackageTransfer } from './run.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { TransferCheckpointRefused } from './stage-release.ts'
import { packageTransferPlanningWindows } from './planning-windows.ts'
import { withDeadline } from '@kody-internal/shared/with-deadline.ts'

vi.mock('@sentry/cloudflare', async (importOriginal) => ({
	...(await importOriginal<typeof import('@sentry/cloudflare')>()),
	instrumentWorkflowWithSentry: (_options: unknown, entrypoint: unknown) =>
		entrypoint,
}))
vi.mock('./run.ts', () => ({ runPackageTransfer: vi.fn() }))
vi.mock('#worker/identity/permissions-db.ts', () => ({
	isActiveSiteAdmin: async () => true,
}))

function dryRunEvent(timestamp = new Date()) {
	return {
		instanceId: 'job',
		workflowName: 'org-transfer',
		timestamp,
		payload: {
			dryRun: true,
			actor: { userId: 'person-admin', username: null },
			baseUrl: 'https://example.test',
			fromOrgId: 'from',
			toOrgId: 'to',
			packageIds: ['package'],
			enablements: 'leave',
		},
	} satisfies WorkflowEvent<PackageTransferDryRunPayload>
}

test('dry-run workflow rechecks ownership for every new checkpoint and does not stage after revocation', async () => {
	let owned = ['from', 'to']
	const env = {
		APP_DB: {
			prepare: () => ({
				bind: () => ({
					all: async () => ({ results: owned.map((org_id) => ({ org_id })) }),
				}),
			}),
		},
	} as unknown as Env
	const work = vi.fn(async () => 'staged')
	vi.mocked(runPackageTransfer).mockImplementationOnce(
		async ({ background, enablements }) => {
			expect(enablements).toBe('leave')
			const checkpoint = background!.checkpoint!
			expect(await checkpoint('first', work)).toBe('staged')
			const build = background!.timings!.startBuilds('package', 2)
			build.startStep(1).finish(true)
			const failed = build.startStep(2)
			failed.recordError('Cannot resolve package; api_key=fixture-not-a-secret')
			failed.finish(false)
			build.finish()
			owned = ['to']
			await checkpoint('next', work)
			throw new Error('Expected staging to be refused')
		},
	)
	const entry = new OrgTransferApplyWorkflow({} as ExecutionContext, env)
	const event = dryRunEvent()
	const step = {
		do: async (
			_name: string,
			configOrWork: unknown,
			attempt?: () => Promise<unknown>,
		) => await (attempt ?? (configOrWork as () => Promise<unknown>))(),
	} as WorkflowStep
	expect(await entry.run(event, step)).toMatchObject({
		enablements: 'leave',
		outcome: 'refused',
		plan: null,
		reason: expect.stringContaining('nothing moved'),
		timings: [
			expect.objectContaining({
				phase: 'builds',
				build_progress: expect.objectContaining({
					steps_completed: 1,
					steps_total: 2,
					steps: expect.arrayContaining([
						expect.objectContaining({
							last_error_message: 'Cannot resolve package; api_key=[redacted]',
						}),
					]),
				}),
			}),
		],
	})
	expect(work).toHaveBeenCalledTimes(1)
})

test('expired or hung authorization refuses without invoking the planner', async () => {
	vi.useFakeTimers()
	try {
		vi.mocked(runPackageTransfer).mockClear()
		const entry = new OrgTransferApplyWorkflow(
			{} as ExecutionContext,
			{} as Env,
		)
		const step = { do: vi.fn(() => new Promise(() => {})) }
		const expired = await entry.run(
			dryRunEvent(new Date(Date.now() - 600_000)),
			step as unknown as WorkflowStep,
		)
		expect(expired).toMatchObject({
			outcome: 'refused',
			plan: null,
			reason: expect.stringContaining('No fingerprint'),
		})
		expect(step.do).not.toHaveBeenCalled()
		const pending = entry.run(
			dryRunEvent(new Date(Date.now() - 599_000)),
			step as unknown as WorkflowStep,
		)
		await vi.advanceTimersByTimeAsync(1_000)
		expect(await pending).toMatchObject({
			outcome: 'refused',
			plan: null,
			reason: expect.stringContaining('authorization'),
		})
		expect(step.do).toHaveBeenCalledWith(
			'authorize dry run',
			expect.objectContaining({
				timeout: '1 seconds',
				retries: { limit: 0, delay: '1 second' },
			}),
			expect.any(Function),
		)
		expect(runPackageTransfer).not.toHaveBeenCalled()
	} finally {
		vi.useRealTimers()
	}
})

test('oversized checkpoint results replay from a bounded reference and deterministic refusals do not retry', async () => {
	const { kv } = createMemoryKvNamespace()
	const env = {
		BUNDLE_ARTIFACTS_KV: kv,
		APP_DB: {
			prepare: () => ({
				bind: () => ({
					all: async () => ({
						results: [{ org_id: 'from' }, { org_id: 'to' }],
					}),
				}),
			}),
		},
	} as unknown as Env
	const longResult = Array.from({ length: 512 }, (_, index) => ({
		target: `${index}${'a'.repeat(2400)}`,
	}))
	const work = vi.fn(async () => longResult)
	const steps = new Map<string, unknown>()
	vi.mocked(runPackageTransfer).mockImplementationOnce(
		async ({ background }) => {
			const checkpoint = background!.checkpoint!
			expect(await checkpoint('large', work)).toEqual(longResult)
			expect(await checkpoint('large', work)).toEqual(longResult)
			await checkpoint('missing-dependency', async () => {
				throw new TransferCheckpointRefused(
					'Dependency "@target/missing" is unavailable. No fingerprint was issued.',
				)
			})
			throw new Error('Expected checkpoint refusal')
		},
	)
	const step = {
		do: async (
			name: string,
			_config: unknown,
			attempt: () => Promise<unknown>,
		) => {
			if (!steps.has(name)) steps.set(name, await attempt())
			return steps.get(name)
		},
	} as WorkflowStep
	const entry = new OrgTransferApplyWorkflow({} as ExecutionContext, env)
	expect(await entry.run(dryRunEvent(), step)).toMatchObject({
		outcome: 'refused',
		plan: null,
		reason: expect.stringContaining('Dependency "@target/missing"'),
	})
	expect(JSON.stringify(steps.get('large')).length).toBeLessThan(256)
	expect(work).toHaveBeenCalledOnce()
	expect(steps.get('missing-dependency')).toMatchObject({
		refused: expect.stringContaining('No fingerprint'),
	})
})

test.each([false, true])(
	'planning has a hard stop with recent checkpoint progress = %s',
	async (progress) => {
		vi.useFakeTimers()
		try {
			const startedAt = Date.now()
			const { deadline, clock, checkpointCompleted } =
				packageTransferPlanningWindows(startedAt, 900_000)
			const result = withDeadline(
				{ label: 'planning', timeoutMs: deadline - startedAt, clock },
				() => new Promise<never>(() => {}),
			)
			const settled = vi.fn()
			const failure = result.catch(settled)
			await vi.advanceTimersByTimeAsync(599_000)
			if (progress) checkpointCompleted()
			await vi.advanceTimersByTimeAsync(1_000)
			if (progress) {
				expect(settled).not.toHaveBeenCalled()
				await vi.advanceTimersByTimeAsync(179_999)
				checkpointCompleted()
				expect(settled).not.toHaveBeenCalled()
				await vi.advanceTimersByTimeAsync(1)
			}
			await failure
			expect(settled).toHaveBeenCalledOnce()
			expect(Date.now() - startedAt).toBe(progress ? 780_000 : 600_000)
		} finally {
			vi.useRealTimers()
		}
	},
)
