import { expect, test } from 'vitest'
import { capabilityProxyWorkflowStepRunId } from './capability-proxy-workflow-step-run.ts'
import type { ApiInvocationContext } from './context.ts'

function ctx(credential: { kind: string; id: string } | null) {
	return {
		callerContext: { request: credential ? { credential } : null },
	} as unknown as ApiInvocationContext
}

test('an execution-context run counts its writes on its own run', () => {
	expect(
		capabilityProxyWorkflowStepRunId(
			ctx({ kind: 'execution-context-run', id: 'context-run-1' }),
		),
	).toBe('context-run-1')
	expect(
		capabilityProxyWorkflowStepRunId(ctx({ kind: 'session', id: 'session-1' })),
	).toBeNull()
	expect(capabilityProxyWorkflowStepRunId(ctx(null))).toBeNull()
})
