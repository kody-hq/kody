import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { beforeEach, expect, test, vi } from 'vitest'
import { executeGatewayFetch } from '#mcp/fetch-gateway.ts'
import * as secretService from '#mcp/secrets/service.ts'
import {
	fixtureAccessRows,
	isActiveOrgQuery,
	isOrgBindingMembershipQuery,
	mockPersonalOrgBindingRow,
} from '#worker/test-support/org-binding-query.ts'

import { sessionRequestContext } from '#worker/test-support/request-context.ts'
import { lookupSecretsThroughResolveSecret } from '#worker/test-support/secret-lookup.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import * as usageModule from '#worker/usage/record-usage.ts'
import * as runRecordsService from '#worker/run-records/service.ts'
import * as sealedTokenModule from '#worker/credentials/sealed-token.ts'

const userMeter = createInMemoryUserMeterEnv()
const secretGrants = new Set<string>()
const env = {
	APP_DB: {
		prepare(query: string) {
			const normalizedQuery = query.replace(/\s+/g, ' ').trim().toLowerCase()
			return {
				bind(...params: Array<unknown>) {
					return {
						async run() {
							return { meta: { changes: 1 } }
						},
						async first() {
							if (isActiveOrgQuery(normalizedQuery)) return { ok: 1 }
							if (isOrgBindingMembershipQuery(normalizedQuery)) {
								return mockPersonalOrgBindingRow(String(params[1]), 'ada')
							}
							if (
								normalizedQuery.includes('where stable_user_id') &&
								params[0] !== 'user-123'
							) {
								throw new Error(
									'Account reverse-resolution must bind the acting userId.',
								)
							}
							return null
						},
						async all() {
							return {
								results: fixtureAccessRows(
									normalizedQuery,
									params,
									'user-123',
									Array.from(secretGrants, (resourceId) => ({
										resourceId,
										permission: 'secret:use' as const,
									})),
								),
								meta: { changes: 0 },
							}
						},
					}
				},
			}
		},
	} as unknown as D1Database,
	...userMeter.env,
	COOKIE_SECRET: 'test-cookie-secret',
	SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
	// Opt out of credential-resolution audit writes (no AUDIT_DB in this
	// gateway fixture); see auditDatabaseFromEnv (#3456).
	SENTRY_ENVIRONMENT: 'test',
} as unknown as Env

const props = {
	baseUrl: 'https://example.com',
	userId: ownerIdFromStored('user-123'),
	email: null,
	request: sessionRequestContext('user-123', 'ada'),
	storageContext: null,
}

function userSecret(
	value: string,
	allowedHosts: Array<string>,
	allowedPackages: Array<string> = [],
): secretService.ResolvedSecret {
	const credentialId = `cred-${value}`
	secretGrants.add(credentialId)
	return {
		credentialId,
		found: true,
		value,
		scope: 'user',
		allowedHosts,
		allowedPackages,
		placement: null,
	}
}

beforeEach(() => {
	secretGrants.clear()
	lookupSecretsThroughResolveSecret()
})

test('a credentialed write from a workflow step run is counted on that run', async () => {
	vi.spyOn(usageModule, 'recordUsage').mockResolvedValue(undefined)
	vi.spyOn(secretService, 'resolveSecret').mockResolvedValue(
		userSecret('secret-value', ['chat.example.com']),
	)
	const recorded = vi
		.spyOn(runRecordsService, 'recordRunExternalWrite')
		.mockResolvedValue(undefined)
	let status = 200
	const sent: Array<Request> = []
	const globalFetch = vi.fn(async (outbound: Request) => {
		sent.push(outbound)
		return new Response('{"id":"msg-1"}', {
			status,
			headers: { 'content-type': 'application/json' },
		})
	})
	const call = (
		method: string,
		workflowStepRunId: string | null = 'run-step',
	) =>
		executeGatewayFetch({
			env,
			props: { ...props, workflowStepRunId },
			request: new Request('https://chat.example.com/messages?wait=true', {
				method,
				headers: { Authorization: 'Bearer {{secret:token}}' },
				...(method === 'POST' ? { body: '{"text":"hi"}' } : {}),
			}),
			globalFetch: globalFetch as unknown as typeof fetch,
		})

	const first = await call('POST')
	expect(await first.json()).toEqual({ id: 'msg-1' })
	expect(sent[0]?.headers.get('authorization')).toBe('Bearer secret-value')
	expect(recorded).toHaveBeenCalledTimes(1)
	expect(recorded.mock.calls[0]?.[0]).toMatchObject({
		userId: props.userId,
		runId: 'run-step',
		write: {
			method: 'POST',
			target: 'https://chat.example.com',
			status: 200,
		},
	})

	// Reads, runs outside a workflow step, and writes the service refused
	// with 5xx are not counted.
	await call('GET')
	await call('POST', null)
	status = 503
	await call('POST')
	expect(sent).toHaveLength(4)
	expect(recorded).toHaveBeenCalledTimes(1)
})

test('a credentialed write is counted even when the gateway fails after the upstream answered', async () => {
	vi.spyOn(usageModule, 'recordUsage').mockResolvedValue(undefined)
	vi.spyOn(secretService, 'resolveSecret').mockResolvedValue(
		userSecret('secret-value', ['chat.example.com']),
	)
	const recorded = vi
		.spyOn(runRecordsService, 'recordRunExternalWrite')
		.mockResolvedValue(undefined)
	const sealed = vi
		.spyOn(sealedTokenModule, 'sealTokenResponse')
		.mockRejectedValue(new Error('sealing failed'))
	const globalFetch = vi.fn(
		async () => new Response('{"id":"msg-1"}', { status: 201 }),
	)
	try {
		await expect(
			executeGatewayFetch({
				env,
				props: { ...props, workflowStepRunId: 'run-step' },
				request: new Request('https://chat.example.com/messages', {
					method: 'POST',
					headers: { Authorization: 'Bearer {{secret:token}}' },
					body: '{"text":"hi"}',
				}),
				globalFetch: globalFetch as unknown as typeof fetch,
			}),
		).rejects.toThrow('sealing failed')
	} finally {
		sealed.mockRestore()
	}
	expect(globalFetch).toHaveBeenCalledTimes(1)
	expect(recorded).toHaveBeenCalledTimes(1)
	expect(recorded.mock.calls[0]?.[0]).toMatchObject({
		runId: 'run-step',
		write: { method: 'POST', target: 'https://chat.example.com', status: 201 },
	})
})
