import type { ApiInvocationContext } from './context.ts'

/**
 * The execution-context run a lease-authenticated proxy call belongs to. Its
 * external writes count on that run and the workflow step run above it.
 */
export function capabilityProxyWorkflowStepRunId(
	ctx: ApiInvocationContext,
): string | null {
	const credential = ctx.callerContext.request?.credential
	return credential?.kind === 'execution-context-run' && credential.id
		? credential.id
		: null
}
