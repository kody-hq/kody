// effect-edge: Worker fetch, scheduled, and queue handlers
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Sentry from '@sentry/cloudflare'
import type { JobsWorkerEnv } from './env.ts'
import { handleJobsHealthRequest } from './health.ts'
import { JobManager } from './manager-do.ts'
import {
	dispatchScheduledLanes,
	handleScheduledDispatchQueue,
} from './scheduled.ts'
import { buildSentryOptions } from './sentry-options.ts'
import { JobsService } from './service.ts'

export { JobManager, JobsService }

const handler = {
	fetch(request: Request, env: JobsWorkerEnv) {
		return runEdge(
			handleJobsHealthRequest(request, env).pipe(
				Effect.map(
					(healthResponse) =>
						healthResponse ?? new Response('Not found', { status: 404 }),
				),
			),
		)
	},
	scheduled(
		controller: ScheduledController,
		env: JobsWorkerEnv,
		ctx: ExecutionContext,
	) {
		ctx.waitUntil(runEdge(dispatchScheduledLanes({ controller, env })))
	},
	queue(batch: MessageBatch<unknown>, env: JobsWorkerEnv) {
		return runEdge(handleScheduledDispatchQueue(batch, env))
	},
} satisfies ExportedHandler<JobsWorkerEnv>

export default Sentry.withSentry(
	(env: JobsWorkerEnv) => buildSentryOptions(env),
	handler,
)
