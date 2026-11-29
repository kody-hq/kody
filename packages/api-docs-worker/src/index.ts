// effect-edge: Worker fetch handler
import { runEdge } from '../../shared/src/effect/edge.ts'
import { handleApiDocsRequest, type ApiDocsWorkerEnv } from './docs.ts'

export default {
	fetch(request, env) {
		return runEdge(handleApiDocsRequest(request, env))
	},
} satisfies ExportedHandler<ApiDocsWorkerEnv>
