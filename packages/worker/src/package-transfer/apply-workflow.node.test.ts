import type { WorkflowEvent, WorkflowStep } from 'cloudflare:workers'
import { expect, test, vi } from 'vitest'
import {
	OrgTransferApplyWorkflow,
	type PackageTransferDryRunPayload,
} from './apply-workflow.ts'
import { runPackageTransfer } from './run.ts'

vi.mock('@sentry/cloudflare', async (importOriginal) => ({
	...(await importOriginal<typeof import('@sentry/cloudflare')>()),
	instrumentWorkflowWithSentry: (_options: unknown, entrypoint: unknown) =>
		entrypoint,
}))
vi.mock('./run.ts', () => ({ runPackageTransfer: vi.fn() }))
vi.mock('#worker/identity/permissions-db.ts', () => ({
	isActiveSiteAdmin: async () => true,
}))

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
			owned = ['to']
			await checkpoint('next', work)
			throw new Error('Expected staging to be refused')
		},
	)
	const entry = new OrgTransferApplyWorkflow({} as ExecutionContext, env)
	const event = {
		instanceId: 'job',
		workflowName: 'org-transfer',
		timestamp: new Date(),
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
	})
	expect(work).toHaveBeenCalledTimes(1)
})
