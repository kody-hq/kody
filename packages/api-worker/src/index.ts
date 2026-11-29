// effect-edge: Worker fetch handler
import { runEdge } from '../../shared/src/effect/edge.ts'
import { handleApiEdgeRequest, type ApiWorkerEnv } from './edge.ts'

export default {
	fetch(request, env) {
		return runEdge(handleApiEdgeRequest(request, env))
	},
} satisfies ExportedHandler<ApiWorkerEnv>
