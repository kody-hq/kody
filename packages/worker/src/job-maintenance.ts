import { handleSecretMaintenanceRequest } from './maintenance-handler.ts'
import { reindexJobVectors } from './jobs/job-reindex.ts'

export function handleJobReindexRequest(request: Request, env: Env) {
	return handleSecretMaintenanceRequest({
		request,
		secret: env.JOB_REINDEX_SECRET,
		notConfiguredMessage: 'Job reindex is not configured',
		run: () => reindexJobVectors(env),
	})
}
