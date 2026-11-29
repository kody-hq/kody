import * as Effect from 'effect/Effect'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { buildPackageJobId } from '#worker/jobs/package-job-id.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'

const mockModule = vi.hoisted(() => ({
	listEnablementsForInstance: vi.fn(),
}))

vi.mock('./repo.ts', () => ({
	listEnablementsForInstance: (...args: Array<unknown>) =>
		mockModule.listEnablementsForInstance(...args),
}))

const { resolveCronJobEnablementHint } =
	await import('./job-enablement-hint.ts')

const env = {} as Env
const orgId = ownerIdFromStored('user-1')
const jobId = buildPackageJobId('pkg-1', 'inbox-refresh')

test('resolveCronJobEnablementHint is null when the job is off or already on', async () => {
	expect(
		await Effect.runPromise(
			resolveCronJobEnablementHint({
				env,
				orgId,
				jobId,
				jobName: 'inbox-refresh',
				enabled: false,
			}),
		),
	).toBeNull()
	expect(mockModule.listEnablementsForInstance).not.toHaveBeenCalled()

	mockModule.listEnablementsForInstance.mockReturnValueOnce(
		Effect.succeed([{ state: 'on' }]),
	)
	expect(
		await Effect.runPromise(
			resolveCronJobEnablementHint({
				env,
				orgId,
				jobId,
				jobName: 'inbox-refresh',
				enabled: true,
			}),
		),
	).toBeNull()
})

test('resolveCronJobEnablementHint returns the owner enablementEnable call without asking', async () => {
	mockModule.listEnablementsForInstance.mockReturnValueOnce(Effect.succeed([]))
	expect(
		await Effect.runPromise(
			resolveCronJobEnablementHint({
				env,
				orgId,
				jobId,
				jobName: 'inbox-refresh',
				enabled: true,
			}),
		),
	).toContain(
		'enablementEnable({ packageId: "pkg-1", triggerKind: "cron", triggerName: "inbox-refresh" })',
	)

	mockModule.listEnablementsForInstance.mockReturnValueOnce(
		Effect.succeed([{ state: 'paused' }]),
	)
	expect(
		await Effect.runPromise(
			resolveCronJobEnablementHint({
				env,
				orgId,
				jobId,
				jobName: 'inbox-refresh',
				enabled: true,
			}),
		),
	).toContain('paused enablement')
})

test('resolveCronJobEnablementHint returns null when the lookup fails', async () => {
	consoleWarn.mockImplementation(() => {})
	mockModule.listEnablementsForInstance.mockReturnValueOnce(
		Effect.fail(new Error('D1 unavailable')),
	)
	expect(
		await Effect.runPromise(
			resolveCronJobEnablementHint({
				env,
				orgId,
				jobId,
				jobName: 'inbox-refresh',
				enabled: true,
			}),
		),
	).toBeNull()
	expect(consoleWarn).toHaveBeenCalledWith(
		'cron-job-enablement-hint-failed',
		expect.any(Error),
	)
})
