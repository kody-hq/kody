import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { packageTransferDryRunIdPrefix } from '#worker/package-transfer/apply-workflow.ts'
import { runPackageTransfer } from '#worker/package-transfer/run.ts'
import { adminCredentialTransferCapability } from './admin-credential-transfer.ts'
import { orgTransferMemoriesStayNote } from '#worker/org-transfer/report.ts'
import {
	adminPackageTransferCapability,
	adminPackageTransferDryRunJobCapability,
	verifyCompletedDryRunJob,
} from './admin-package-transfer.ts'

vi.mock('#worker/package-transfer/run.ts', () => ({
	runPackageTransfer: vi.fn(),
}))

async function dryRunFixture() {
	const actor = personIdFromStored('actor-1')
	const instanceId = `${await packageTransferDryRunIdPrefix(actor)}${crypto.randomUUID()}`
	const owned = new Set(['from-org', 'to-org'])
	const result = {
		fromOrgId: 'from-org',
		toOrgId: 'to-org',
		outcome: 'complete',
		enablements: 'leave',
		plan: { packageNames: ['private-package'], fingerprint: 'reviewed' },
	}
	const get = vi.fn(async () => ({
		status: async () => ({ status: 'complete', output: result }),
	}))
	const create = vi.fn(async (_input: unknown) => {})
	const ctx = {
		env: {
			APP_DB: {
				prepare(sql: string) {
					return {
						bind(id: string) {
							return {
								async first() {
									if (sql.includes('org_memberships'))
										return owned.has(id) ? { ok: 1 } : null
									return id === actor
										? { id: 1, email: 'actor@example.com', username: 'actor' }
										: null
								},
							}
						},
					}
				},
			},
			ORG_TRANSFER_WORKFLOWS: {
				get,
				create,
			},
		} as unknown as Env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://example.com',
			user: {
				userId: actor,
				username: 'actor',
				email: 'actor@example.com',
				displayName: 'Actor',
				roles: ['admin'],
			},
		}),
	}
	const poll = () =>
		adminPackageTransferDryRunJobCapability.handler({ instanceId }, ctx)
	return { ctx, instanceId, poll, owned, result, get, create }
}

test.each([undefined, []])(
	'credential transfer routes a package-only selection to package transfer (%j)',
	async (credentialIds) => {
		const { ctx } = await dryRunFixture()
		await expect(
			adminCredentialTransferCapability.handler(
				{
					fromOrgId: 'from-org',
					toOrgId: 'to-org',
					packageIds: ['package'],
					mode: 'dry-run',
					...(credentialIds === undefined ? {} : { credentialIds }),
				},
				ctx,
			),
		).rejects.toThrow(
			'use adminPackageTransfer or adminPackageTransferDryRunJob',
		)
	},
)

test('dry-run polling requires current ownership of both orgs before exposing a completed report', async () => {
	const { poll, owned, result } = await dryRunFixture()
	expect(await poll()).toMatchObject({ status: 'complete', result })
	owned.delete('from-org')
	await expect(poll()).rejects.toThrow('The acting admin must own both orgs.')
	owned.add('from-org')
	owned.delete('to-org')
	await expect(poll()).rejects.toThrow('The acting admin must own both orgs.')
})

test('apply rejects an older job marked complete with unfinished review evidence', async () => {
	const { ctx, instanceId, get, result } = await dryRunFixture()
	get.mockResolvedValueOnce({
		status: async () => ({
			status: 'complete',
			output: {
				...result,
				plan: {
					...result.plan,
					sourceReferenceScan: { next_cursor: 'cursor' },
				},
			} as typeof result,
		}),
	})
	await expect(
		verifyCompletedDryRunJob(ctx.env, personIdFromStored('actor-1'), {
			dryRunJobId: instanceId,
			expectedFingerprint: 'reviewed',
			enablements: 'leave',
		}),
	).rejects.toThrow('with complete scan evidence')
})

test('dry-run polling reports only missing instances as caller errors', async () => {
	const { poll, get } = await dryRunFixture()
	get.mockRejectedValueOnce(new Error('workflow instance does not exist'))
	await expect(poll()).rejects.toThrow(
		'No matching package transfer dry-run job.',
	)
	const providerFailure = new Error('Workflow service unavailable')
	get.mockRejectedValueOnce(new Error('instance.not_found'))
	await expect(poll()).rejects.toThrow(
		'No matching package transfer dry-run job.',
	)
	get.mockRejectedValueOnce(providerFailure)
	await expect(poll()).rejects.toBe(providerFailure)
})

test('dry-run jobs accept a Files-only selection without applying', async () => {
	const { ctx, create } = await dryRunFixture()
	await adminPackageTransferDryRunJobCapability.handler(
		{
			fromOrgId: 'from-org',
			toOrgId: 'to-org',
			files: 'all',
		},
		ctx,
	)
	expect(create).toHaveBeenCalledWith(
		expect.objectContaining({
			params: expect.objectContaining({
				dryRun: true,
				packageIds: [],
				files: 'all',
			}),
		}),
	)
})

test('async review carries leave mode and apply refuses a different mode', async () => {
	const { ctx, instanceId, create } = await dryRunFixture()
	const selection = {
		fromOrgId: 'from-org',
		toOrgId: 'to-org',
		packageIds: ['package'],
	}
	await adminPackageTransferDryRunJobCapability.handler(
		{ ...selection, enablements: 'leave' },
		ctx,
	)
	expect(create).toHaveBeenCalledWith(
		expect.objectContaining({
			params: expect.objectContaining({ enablements: 'leave' }),
		}),
	)
	await expect(
		adminPackageTransferCapability.handler(
			{
				...selection,
				mode: 'apply',
				dryRunJobId: instanceId,
				expectedFingerprint: 'reviewed',
			},
			ctx,
		),
	).rejects.toThrow(
		'Apply needs the same enablements mode as the completed dry-run job.',
	)
})

test('the async dry-run job carries credentials for a combined plan', async () => {
	const { ctx, create } = await dryRunFixture()
	const selection = {
		fromOrgId: 'from-org',
		toOrgId: 'to-org',
		packageIds: ['package'],
	}
	await adminPackageTransferDryRunJobCapability.handler(
		{
			...selection,
			credentialIds: ['credential-b', 'credential-a', 'credential-b'],
			credentialUseCursor: 'package-c',
			dependencyRewrites: [{ from: '@source/lib', to: '@target/lib' }],
		},
		ctx,
	)
	expect(create).toHaveBeenCalledWith(
		expect.objectContaining({
			params: expect.objectContaining({
				dryRun: true,
				packageIds: ['package'],
				credentialIds: ['credential-b', 'credential-a'],
				credentialUseCursor: 'package-c',
				dependencyRewrites: [{ from: '@source/lib', to: '@target/lib' }],
				enablements: 'move',
			}),
		}),
	)
	await expect(
		adminPackageTransferDryRunJobCapability.handler(
			{ ...selection, credentialUseCursor: 'package-c' },
			ctx,
		),
	).rejects.toThrow('credentialUseCursor needs the credentialIds it scans for.')
})

test('credential transfer apply from a dry-run job passes its options into the plan check and workflow', async () => {
	const { ctx, instanceId, create } = await dryRunFixture()
	vi.mocked(runPackageTransfer).mockReset()
	vi.mocked(runPackageTransfer).mockResolvedValue({
		mode: 'dry-run',
		outcome: 'planned',
		applied: false,
		fingerprint: 'reviewed',
		summary: {
			from: { id: 'from-org', slug: 'source' },
			to: { id: 'to-org', slug: 'target' },
			blockers: [],
			warnings: [],
			counts: {},
			...Object.fromEntries(
				[
					'packages',
					'repos',
					'secrets',
					'integrations',
					'oauth_apps',
					'mcp_servers',
					'webhooks',
					'enablements',
					'jobs',
					'storages',
					'orphans',
					'clashes',
				].map((key) => [key, []]),
			),
			kept: {
				memories: { count: 0, note: orgTransferMemoriesStayNote },
			},
			scope: {
				transfer: 'packages',
				package_ids: ['package'],
				enablements_mode: 'leave',
				enablements: [],
				redirects_added: [],
				redirects_restored: [],
				redirects_ended: [],
				package_secrets: [],
				credentials: [],
				app_hosts: [],
				follows: [],
				forks: 0,
				webhooks_kept: [],
			},
		},
		refusals: [],
		failure: null,
		backupKey: null,
		storage: [],
		leftovers: {},
		postCommitWarnings: [],
		mcpConnections: [],
		timings: [],
	} as unknown as Awaited<ReturnType<typeof runPackageTransfer>>)
	const options = {
		fromOrgId: 'from-org',
		toOrgId: 'to-org',
		packageIds: ['package'],
		credentialIds: ['credential'],
		dependencyRewrites: [{ from: '@source/lib', to: '@target/lib' }],
		subscriptionRepoints: [
			{
				packageId: 'package',
				fromTopic: 'source.topic',
				toTopic: 'target.topic',
				emitterPackageId: 'emitter',
			},
		],
		enablements: 'leave' as const,
	}
	const apply = (overrides: Record<string, unknown> = {}) =>
		adminCredentialTransferCapability.handler(
			{
				...options,
				mode: 'apply',
				dryRunJobId: instanceId,
				expectedFingerprint: 'reviewed',
				...overrides,
			},
			ctx,
		)
	await expect(apply({ enablements: 'move' })).rejects.toThrow(
		'Apply needs the same enablements mode as the completed dry-run job.',
	)
	await expect(apply({ expectedFingerprint: 'other' })).rejects.toThrow(
		'Apply needs the fingerprint of the completed dry-run job.',
	)
	expect(runPackageTransfer).not.toHaveBeenCalled()
	expect(await apply()).toMatchObject({
		outcome: 'started',
		workflow: { status_capability: 'adminOrgTransferApplyStatus' },
	})
	const expected = {
		packageIds: ['package'],
		credentialIds: ['credential'],
		dependencyRewrites: options.dependencyRewrites,
		subscriptionRepoints: options.subscriptionRepoints,
		enablements: 'leave',
		expectedFingerprint: 'reviewed',
		dryRunJobId: instanceId,
	}
	expect(runPackageTransfer).toHaveBeenCalledWith(
		expect.objectContaining({ ...expected, mode: 'dry-run', skipScans: true }),
	)
	expect(create).toHaveBeenCalledWith(
		expect.objectContaining({ params: expect.objectContaining(expected) }),
	)
	await expect(
		adminCredentialTransferCapability.handler(
			{ ...options, mode: 'dry-run', dryRunJobId: instanceId },
			ctx,
		),
	).rejects.toThrow('dryRunJobId is only valid for apply.')
})

test('a credential transfer dry run passes dependency rewrites and enablements into the plan', async () => {
	const { ctx } = await dryRunFixture()
	vi.mocked(runPackageTransfer).mockReset()
	vi.mocked(runPackageTransfer).mockRejectedValue(new Error('planned'))
	await expect(
		adminCredentialTransferCapability.handler(
			{
				fromOrgId: 'from-org',
				toOrgId: 'to-org',
				packageIds: ['package'],
				credentialIds: ['credential'],
				dependencyRewrites: [{ from: '@source/lib', to: '@target/lib' }],
				enablements: 'leave',
				mode: 'dry-run',
			},
			ctx,
		),
	).rejects.toThrow('planned')
	expect(runPackageTransfer).toHaveBeenCalledWith(
		expect.objectContaining({
			mode: 'dry-run',
			credentialIds: ['credential'],
			dependencyRewrites: [{ from: '@source/lib', to: '@target/lib' }],
			enablements: 'leave',
		}),
	)
})
