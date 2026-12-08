import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { packageTransferDryRunIdPrefix } from '#worker/package-transfer/apply-workflow.ts'
import { adminPackageTransferDryRunJobCapability } from './admin-package-transfer.ts'

test('dry-run polling requires current ownership of both orgs before exposing a completed report', async () => {
	const actor = personIdFromStored('actor-1')
	const instanceId = `${await packageTransferDryRunIdPrefix(actor)}${crypto.randomUUID()}`
	const owned = new Set(['from-org', 'to-org'])
	const result = {
		fromOrgId: 'from-org',
		toOrgId: 'to-org',
		outcome: 'complete',
		plan: { packageNames: ['private-package'], fingerprint: 'reviewed' },
	}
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
				async get() {
					return {
						async status() {
							return { status: 'complete', output: result }
						},
					}
				},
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
	expect(await poll()).toMatchObject({ status: 'complete', result })
	owned.delete('from-org')
	await expect(poll()).rejects.toThrow('The acting admin must own both orgs.')
	owned.add('from-org')
	owned.delete('to-org')
	await expect(poll()).rejects.toThrow('The acting admin must own both orgs.')
})
