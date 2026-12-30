import type { PackageInvocationStoredResponse } from '#worker/package-invocations/repo.ts'

export function queuedSubscriptionResponse(): PackageInvocationStoredResponse {
	return {
		status: 200,
		body: { ok: true, result: { status: 'queued_for_execution_context' } },
		executionContext: {
			id: 'device',
			name: 'Device',
			attempts: [
				{ target: 'device', outcome: 'offline' },
				{ target: 'device', outcome: 'queued' },
			],
			fellBackToCloud: false,
		},
	}
}
