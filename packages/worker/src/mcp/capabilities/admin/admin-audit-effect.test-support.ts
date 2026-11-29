import * as Effect from 'effect/Effect'
import { beforeEach } from 'vitest'
import { logAuditEventSpy } from '#worker/test-support/audit-log-spy.ts'

beforeEach(() => {
	logAuditEventSpy.mockImplementation(() =>
		Effect.succeed({ persisted: false, failedSinks: [] }),
	)
})
