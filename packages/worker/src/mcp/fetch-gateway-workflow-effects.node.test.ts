import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { beforeEach, expect, test, vi } from 'vitest'
import { executeGatewayFetch } from '#mcp/fetch-gateway.ts'
import * as secretService from '#mcp/secrets/service.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	isActiveOrgQuery,
	isOrgBindingMembershipQuery,
	mockPersonalOrgBindingRow,
} from '#worker/test-support/org-binding-query.ts'

import { sessionRequestContext } from '#worker/test-support/request-context.ts'
import { lookupSecretsThroughResolveSecret } from '#worker/test-support/secret-lookup.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import * as usageModule from '#worker/usage/record-usage.ts'

const userMeter = createInMemoryUserMeterEnv()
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
							return { results: [], meta: { changes: 0 } }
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
	return {
		credentialId: `cred-${value}`,
		found: true,
		value,
		scope: 'user',
		allowedHosts,
		allowedPackages,
		placement: null,
	}
}

beforeEach(() => {
	lookupSecretsThroughResolveSecret()
})

test('a credentialed write from a workflow step is journaled so a step retry replays it', async () => {
	vi.spyOn(usageModule, 'recordUsage').mockResolvedValue(undefined)
	vi.spyOn(secretService, 'resolveSecret').mockResolvedValue(
		userSecret('secret-value', ['chat.example.com']),
	)
	const journal = new DatabaseSync(':memory:')
	journal.exec(
		readFileSync(
			new URL(
				'../../migrations/0325-workflow-effect-journal.sql',
				import.meta.url,
			),
			'utf8',
		),
	)
	const journalDb = createD1FromSqlite(journal)
	const journalEnv = {
		...env,
		APP_DB: {
			prepare: (query: string) =>
				query.includes('workflow_effect_')
					? journalDb.prepare(query)
					: env.APP_DB.prepare(query),
		},
	} as unknown as Env
	const sent: Array<Request> = []
	const globalFetch = vi.fn(async (outbound: Request) => {
		sent.push(outbound)
		return new Response('{"id":"msg-1"}', {
			status: 200,
			headers: { 'content-type': 'application/json' },
		})
	})
	const call = (attempt: number, method = 'POST') =>
		executeGatewayFetch({
			env: journalEnv,
			props: {
				...props,
				workflowEffectScope: {
					userId: props.userId,
					workflowId: 'wf-gateway',
					step: 'run step',
					attempt,
				},
			},
			request: new Request('https://chat.example.com/messages', {
				method,
				headers: { Authorization: 'Bearer {{secret:token}}' },
				...(method === 'POST' ? { body: '{"text":"hi"}' } : {}),
			}),
			globalFetch: globalFetch as unknown as typeof fetch,
		})

	const first = await call(1)
	expect(await first.json()).toEqual({ id: 'msg-1' })
	expect(sent[0]?.headers.get('authorization')).toBe('Bearer secret-value')

	const replayed = await call(2)
	expect(sent).toHaveLength(1)
	expect(replayed.headers.get('kody-effect-replayed')).toBe('recorded')
	expect(await replayed.json()).toEqual({ id: 'msg-1' })

	// Reads are not effects: every attempt sends them.
	await call(1, 'GET')
	await call(2, 'GET')
	expect(sent).toHaveLength(3)
})
