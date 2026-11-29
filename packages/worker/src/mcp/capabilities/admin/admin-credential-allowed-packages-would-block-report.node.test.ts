import * as Effect from 'effect/Effect'
import { runEdge as runCapabilityEffect } from '@kody-internal/shared/effect/edge.ts'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import {
	auditEventSummaries,
	logAuditEventSpy,
} from '#worker/test-support/audit-log-spy.ts'

const mocks = vi.hoisted(() => ({
	buildAllowedPackagesWouldBlockReport: vi.fn(),
}))

vi.mock('#worker/credentials/allowed-packages-would-block.ts', () => ({
	allowedPackagesWouldBlockReportOwnerLimitMax: 500,
	buildAllowedPackagesWouldBlockReport: (...args: Array<unknown>) =>
		mocks.buildAllowedPackagesWouldBlockReport(...args),
}))

const {
	adminCredentialAllowedPackagesWouldBlockReportCapability,
	defaultSinceDay,
	utcDaySchema,
} = await import('./admin-credential-allowed-packages-would-block-report.ts')

function createContext(roles: Array<string>) {
	const actorId = personIdFromStored('actor-1')
	return {
		env: {
			APP_DB: {
				prepare(_sql: string) {
					return {
						bind(stableUserId: string) {
							return {
								async first() {
									if (stableUserId !== actorId) return null
									return {
										id: 1,
										email: 'actor@example.com',
										username: 'actor',
									}
								},
							}
						},
					}
				},
			} as unknown as D1Database,
		} as Env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://heykody.dev',
			user: {
				userId: actorId,
				username: 'actor',
				email: 'actor@example.com',
				displayName: 'Actor',
				roles,
			},
		}),
	}
}

const report = {
	since: '2026-10-16',
	until: null,
	totals: {
		owners: 1,
		credentials: 1,
		packages: 1,
		credentialPackagePairs: 1,
		selfAuthoredPackages: 1,
		adoptedPackages: 0,
		observations: 3,
	},
	ownersTruncated: false,
	owners: [],
}

test('allowed-packages would-block report is admin-only and read-only', async () => {
	await expect(
		runCapabilityEffect(
			adminCredentialAllowedPackagesWouldBlockReportCapability.handler(
				{ ownerLimit: 100 },
				createContext(['user']),
			),
		),
	).rejects.toThrow('lacks required role "admin"')
	expect(mocks.buildAllowedPackagesWouldBlockReport).not.toHaveBeenCalled()
	expect(logAuditEventSpy).toHaveBeenCalledWith(
		expect.objectContaining({
			action: 'mcp_capability_denied',
			reason: 'role',
		}),
	)

	mocks.buildAllowedPackagesWouldBlockReport.mockReturnValueOnce(
		Effect.succeed(report),
	)
	const result = await runCapabilityEffect(
		adminCredentialAllowedPackagesWouldBlockReportCapability.handler(
			{ since: '2026-10-16', ownerLimit: 100 },
			createContext(['admin']),
		),
	)
	expect(result).toEqual(report)
	expect(mocks.buildAllowedPackagesWouldBlockReport).toHaveBeenCalledWith({
		db: expect.anything(),
		since: '2026-10-16',
		until: null,
		ownerLimit: 100,
	})

	mocks.buildAllowedPackagesWouldBlockReport.mockReturnValueOnce(
		Effect.succeed(report),
	)
	await runCapabilityEffect(
		adminCredentialAllowedPackagesWouldBlockReportCapability.handler(
			{ ownerLimit: 100 },
			createContext(['admin']),
		),
	)
	const secondCall = mocks.buildAllowedPackagesWouldBlockReport.mock
		.calls[1]?.[0] as { since: string } | undefined
	const defaultSince = secondCall?.since
	expect(defaultSince).toMatch(/^\d{4}-\d{2}-\d{2}$/)
	expect(auditEventSummaries()).toEqual([
		'mcp_capability_denied:failure',
		'adminCredentialAllowedPackagesWouldBlockReport:success',
		'adminCredentialAllowedPackagesWouldBlockReport:success',
	])
})

test('default window is 7 UTC days including today, and days must be real dates', () => {
	expect(defaultSinceDay(new Date('2026-10-23T18:00:00.000Z'))).toBe(
		'2026-10-17',
	)
	expect(utcDaySchema.safeParse('2026-10-17').success).toBe(true)
	expect(utcDaySchema.safeParse('2026-02-30').success).toBe(false)
	expect(utcDaySchema.safeParse('2026-13-01').success).toBe(false)
})
