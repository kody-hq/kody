import { vi } from 'vitest'
import type * as AuditLog from '#worker/audit-log.ts'

// This setup file (wired into the node-unit project in vitest.node-forks.config.ts)
// routes audit calls through a shared spy so tests can assert the events they
// expect — and that none fire where they shouldn't — without writing to a
// second database or leaking background work into the runner.
//
// - Calls are cleared between tests (`clearMocks: true`), so assertions are
//   always per-test.
// - Files that test the real audit pipeline (e.g. asserting `audit_events`
//   rows) opt out with `vi.unmock('#worker/audit-log.ts')`.
// - Files that need to override other exports (e.g. `getRequestIp`) declare
//   their own `vi.mock('#worker/audit-log.ts', ...)`, which takes precedence.
export const logAuditEventSpy = vi.fn<typeof AuditLog.logAuditEvent>(
	async () => ({ persisted: false, failedSinks: [] }),
)

vi.mock('#worker/audit-log.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof AuditLog>()
	return {
		...actual,
		logAuditEvent: (...args: Parameters<typeof AuditLog.logAuditEvent>) =>
			logAuditEventSpy(...args),
		deferAuditEvent: (...args: Parameters<typeof AuditLog.deferAuditEvent>) => {
			void logAuditEventSpy(...args)
		},
	}
})

// Compact `action:result` view of every audit event recorded so far, in call
// order. Asserting on this catches extra unexpected events that a bare
// `toHaveBeenCalledWith` would let through.
export function auditEventSummaries() {
	return logAuditEventSpy.mock.calls.map(
		([event]) => `${event.action}:${event.result}`,
	)
}
