import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { packageTransferDryRunIdPrefix } from '#worker/package-transfer/apply-workflow.ts'
import {
	adminPackageTransferCapability,
	adminPackageTransferDryRunJobCapability,
} from './admin-package-transfer.ts'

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

test('dry-run polling requires current ownership of both orgs before exposing a completed report', async () => {
	const { poll, owned, result } = await dryRunFixture()
	expect(await poll()).toMatchObject({ status: 'complete', result })
	owned.delete('from-org')
	await expect(poll()).rejects.toThrow('The acting admin must own both orgs.')
	owned.add('from-org')
	owned.delete('to-org')
	await expect(poll()).rejects.toThrow('The acting admin must own both orgs.')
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
