import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { createTestOrgAuditWriter } from '#worker/test-support/create-audit-db.ts'
import { adminLegacyCredentialUsageCapability } from './admin-legacy-credential-usage.ts'

test('legacy usage separates skipped fills from denials and successful fills', async () => {
	const { appDb, db } = createTestOrgAuditWriter()
	const actorId = personIdFromStored('actor-1')
	const createdAt = '2026-10-11T00:00:00.000Z'
	await appDb
		.prepare(
			`INSERT INTO users (username, email, password_hash, stable_user_id)
			 VALUES ('actor', 'actor@example.com', 'test', ?)`,
		)
		.bind(actorId)
		.run()
	await db.batch(
		[
			{ result: 'denied', details: { counts: { body: 2 } } },
			{
				result: 'denied',
				details: { counts: { body: 3 }, outcome: 'skipped' },
			},
			{
				result: 'denied',
				details: { counts: { body: 4 }, outcome: 'skipped' },
			},
			{ result: 'success', details: { counts: { body: 5 } } },
		].map(({ result, details }, index) =>
			db
				.prepare(
					`INSERT INTO org_audit_events (id, org_id, action, result, details_json, created_at)
					 VALUES (?, 'org-1', 'credential.legacy_fill', ?, ?, ?)`,
				)
				.bind(
					`fill-${index}`,
					result,
					JSON.stringify({ surface: 'package', mode: 'name', ...details }),
					createdAt,
				),
		),
	)
	const report = await adminLegacyCredentialUsageCapability.handler(
		{ from: createdAt, to: '2026-10-12T00:00:00.000Z' },
		{
			env: { APP_DB: appDb, AUDIT_DB: db } as Env,
			callerContext: createMcpCallerContext({
				source: { kind: 'mcp-oauth' },
				baseUrl: 'https://example.com',
				user: {
					userId: actorId,
					username: 'actor',
					email: 'actor@example.com',
					displayName: 'Actor',
					roles: ['admin'],
				},
			}),
		},
	)
	expect(report.fills).toEqual([
		{
			placement: 'body',
			surface: 'package',
			mode: 'name',
			result: 'denied',
			count: 2,
		},
		{
			placement: 'body',
			surface: 'package',
			mode: 'name',
			result: 'skipped',
			count: 7,
		},
		{
			placement: 'body',
			surface: 'package',
			mode: 'name',
			result: 'success',
			count: 5,
		},
	])
})
