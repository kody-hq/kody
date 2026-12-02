import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import {
	isWorkflowEffectRequest,
	readWorkflowEffectScopeForRun,
	type WorkflowEffectScope,
} from '#worker/package-runtime/workflow-effect-journal.ts'
import type { ApiInvocationContext } from './context.ts'

/**
 * The workflow step attempt an execution-context run's write belongs to, so
 * the context's credentialed fetches journal the same way a cloud step does.
 * Reads D1 only for writes from a lease-authenticated context run.
 */
export async function capabilityProxyWorkflowEffectScope(
	ctx: ApiInvocationContext,
	request: Request,
): Promise<WorkflowEffectScope | null> {
	const credential = ctx.callerContext.request?.credential
	if (credential?.kind !== 'execution-context-run' || !credential.id) {
		return null
	}
	if (!isWorkflowEffectRequest(request)) return null
	const userId = ownerIdFromCaller(ctx.callerContext)
	if (!userId) return null
	return await readWorkflowEffectScopeForRun({
		db: ctx.env.APP_DB,
		userId,
		runId: credential.id,
	})
}
