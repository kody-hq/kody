import { handleSecretMaintenanceRequest } from './maintenance-handler.ts'
import { reindexMemoryVectors } from './mcp/memory/memory-reindex.ts'

export function handleMemoryReindexRequest(request: Request, env: Env) {
	return handleSecretMaintenanceRequest({
		request,
		secret: env.CAPABILITY_REINDEX_SECRET,
		notConfiguredMessage: 'Memory reindex is not configured',
		run: () => reindexMemoryVectors(env),
	})
}
