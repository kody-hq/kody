import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import { expect, test, vi } from 'vitest'
import type * as AuditLog from '#worker/audit-log.ts'

const mocks = vi.hoisted(() => ({
	setFeatureFlagUserOverride: vi.fn<() => Effect.Effect<void, Error>>(
		() => Effect.void,
	),
	logAuditEvent: vi.fn<typeof AuditLog.logAuditEvent>(() =>
		Effect.succeed({ persisted: false, failedSinks: [] }),
	),
}))
const logAuditEventSpy = mocks.logAuditEvent
vi.mock('#worker/feature-flags/service.ts', () => ({
	setFeatureFlagUserOverride: mocks.setFeatureFlagUserOverride,
}))
vi.mock('#worker/audit-log.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof AuditLog>()
	return {
		...actual,
		logAuditEvent: mocks.logAuditEvent,
	}
})
import { setWebsiteExperiment } from './experiment-opt-in.ts'

test.each([
	['mcp-events', 'mcp-events-extension', true],
	['execution-contexts', 'execution-contexts', true],
	['execution-contexts', 'execution-contexts', false],
] as const)(
	'setting %s (%s) to %s changes only the authenticated user override and records the audit',
	async (experiment, key, enabled) => {
		mocks.setFeatureFlagUserOverride.mockClear()
		logAuditEventSpy.mockClear()
		const env = { APP_DB: {} } as Env
		expect(
			await runEdge(
				setWebsiteExperiment({
					env,
					request: new Request('https://kody.example/_serverFn/optin'),
					user: { userId: 7, email: 'jane@example.com' },
					experiment,
					enabled,
				}),
			),
		).toEqual({ ok: true, enabled })
		expect(mocks.setFeatureFlagUserOverride).toHaveBeenCalledWith(env.APP_DB, {
			key,
			userId: 7,
			enabled,
			updatedBy: 7,
		})
		expect(logAuditEventSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				category: 'account',
				action: enabled
					? 'feature_flag_self_opt_in'
					: 'feature_flag_self_opt_out',
				result: 'success',
				email: 'jane@example.com',
				path: '/account/experiments',
				reason: `key=${key}`,
			}),
		)
	},
)

test('failed opt-in is not audited as success', async () => {
	logAuditEventSpy.mockClear()
	mocks.setFeatureFlagUserOverride.mockReturnValueOnce(
		Effect.fail(new Error('database unavailable')),
	)
	await expect(
		runEdge(
			setWebsiteExperiment({
				env: { APP_DB: {} } as Env,
				request: new Request('https://kody.example/_serverFn/optin'),
				user: { userId: 7, email: 'jane@example.com' },
				experiment: 'mcp-events',
				enabled: true,
			}),
		),
	).rejects.toThrow('database unavailable')
	expect(logAuditEventSpy).not.toHaveBeenCalled()
})
