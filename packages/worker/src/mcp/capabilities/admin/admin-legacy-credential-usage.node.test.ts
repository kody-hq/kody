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
				details: { counts: { body: 3 }, outcome: 'skipped', scope: 'none' },
			},
			{
				result: 'denied',
				details: { counts: { body: 4 }, outcome: 'skipped', scope: 'session' },
			},
			{ result: 'success', details: { counts: { body: 5 } } },
		].map(({ result, details }, index) =>
			db
				.prepare(
					`INSERT INTO org_audit_events (id, org_id, action, result, details_json, created_at, resource_id)
					 VALUES (?, ?, 'credential.legacy_fill', ?, ?, ?, ?)`,
				)
				.bind(
					`fill-${index}`,
					index === 3 ? 'org-2' : 'org-1',
					result,
					JSON.stringify({ surface: 'package', mode: 'name', ...details }),
					createdAt,
					index === 3 ? null : 'package-1',
				),
		),
	)
	const ctx = {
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
	}
	const window = { from: createdAt, to: '2026-11-11T00:00:00.000Z' }
	const report = await adminLegacyCredentialUsageCapability.handler(
		{ ...window, includeSkipped: true },
		ctx,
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
	expect(
		(
			await adminLegacyCredentialUsageCapability.handler(
				{ ...window, groupBy: 'package', includeSkipped: false },
				ctx,
			)
		).fills,
	).toEqual([
		{ ...report.fills[0], packageId: 'package-1' },
		{ ...report.fills[2], packageId: null },
	])
	expect(
		(
			await adminLegacyCredentialUsageCapability.handler(
				{ ...window, groupBy: 'org', includeSkipped: true },
				ctx,
			)
		).fills,
	).toEqual(
		report.fills.map((row) => ({
			...row,
			orgId: row.result === 'success' ? 'org-2' : 'org-1',
		})),
	)
	expect(
		(
			await adminLegacyCredentialUsageCapability.handler(
				{ ...window, groupBy: 'scope', includeSkipped: true },
				ctx,
			)
		).fills,
	).toEqual([
		{ ...report.fills[0], scope: null },
		{ ...report.fills[1], scope: 'none', count: 3 },
		{ ...report.fills[1], scope: 'session', count: 4 },
		{ ...report.fills[2], scope: null },
	])
	await expect(
		adminLegacyCredentialUsageCapability.handler(
			{ ...window, to: '2026-11-11T00:00:00.001Z', includeSkipped: true },
			ctx,
		),
	).rejects.toThrow('no more than 31 days')
})
