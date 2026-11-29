// effect-edge: Worker and Durable Object fetch and storage initialization callbacks
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers'
import {
	isRepoPushQueueSourceId,
	repoPushQueueSourceIdHeader,
	repoPushQueueV1Path,
} from '@kody-internal/shared/repo-push-queue-protocol.ts'
import {
	RepoPushQueue,
	repoPushQueueRetryResponse,
	type RepoPushQueueEvent,
	type RepoPushQueueStore,
} from './repo-push-queue.ts'

export type PushQueueWorkerEnv = {
	REPO_PUSH_QUEUE_V1: DurableObjectNamespace
	APP_COMMIT_SHA?: string
	/** Overrides the default Artifacts upstream host suffix. */
	ARTIFACTS_UPSTREAM_HOST_SUFFIX?: string
}

function chunkKey(entryId: string, index: number) {
	return `chunk:${entryId}:${String(index).padStart(6, '0')}`
}

export function createDurableObjectPushQueueStore(
	storage: DurableObjectStorage,
): RepoPushQueueStore {
	return {
		putChunk(entryId, index, bytes) {
			return outbound(
				'repoPushQueue.putChunk',
				() => storage.put(chunkKey(entryId, index), bytes),
				{
					// Landing times out separately and must await any outstanding write.
					timeout: Duration.infinity,
				},
			)
		},
		getChunk(entryId, index) {
			return outbound(
				'repoPushQueue.getChunk',
				() => storage.get<Uint8Array>(chunkKey(entryId, index)),
				{
					timeout: Duration.infinity,
				},
			)
		},
		deleteEntry: Effect.fn('repoPushQueue.deleteEntry')(
			function* (entryId, chunkCount) {
				const keys = Array.from({ length: chunkCount }, (_, index) =>
					chunkKey(entryId, index),
				)
				// storage.delete accepts at most 128 keys per call.
				for (let start = 0; start < keys.length; start += 128) {
					yield* outbound(
						'repoPushQueue.deleteChunks',
						() => storage.delete(keys.slice(start, start + 128)),
						{
							timeout: Duration.infinity,
						},
					)
				}
			},
		),
		sync() {
			return outbound('repoPushQueue.syncChunks', () => storage.sync(), {
				timeout: Duration.infinity,
			})
		},
	}
}

function logQueueEvent(event: RepoPushQueueEvent) {
	console.log(
		JSON.stringify({ message: `repo-push-queue-${event.event}`, ...event }),
	)
}

/**
 * One instance per repo source id (`idFromName(sourceId)`), shared by every
 * origin isolate. Versioned class name: a breaking change ships as
 * `RepoPushQueueV2` and V1 objects drain naturally.
 */
export class RepoPushQueueV1 extends DurableObject<PushQueueWorkerEnv> {
	readonly #queue: RepoPushQueue

	constructor(ctx: DurableObjectState, env: PushQueueWorkerEnv) {
		super(ctx, env)
		this.#queue = new RepoPushQueue({
			store: createDurableObjectPushQueueStore(ctx.storage),
			fetch: (url, init) => fetch(url, init),
			log: logQueueEvent,
			upstreamHostSuffix: env.ARTIFACTS_UPSTREAM_HOST_SUFFIX || undefined,
		})
		// A fresh instance has no live waiters or tokens, so anything stored
		// belongs to a replaced instance whose callers already got a 503.
		void ctx.blockConcurrencyWhile(() =>
			runEdge(
				outbound('repoPushQueue.resetStorage', () => ctx.storage.deleteAll(), {
					timeout: Duration.infinity,
				}),
			),
		)
	}

	override fetch(request: Request): Promise<Response> {
		return runEdge(this.#queue.handle(request))
	}
}

export const routeToRepoPushQueue = Effect.fn('repoPushQueue.route')(function* (
	request: Request,
	namespace: DurableObjectNamespace,
) {
	const url = new URL(request.url)
	if (request.method !== 'POST' || url.pathname !== repoPushQueueV1Path) {
		return new Response('Not found', { status: 404 })
	}
	const sourceId = request.headers.get(repoPushQueueSourceIdHeader)
	if (!isRepoPushQueueSourceId(sourceId)) {
		return new Response('Invalid push queue source id.', { status: 400 })
	}
	if (!request.headers.get('Authorization')) {
		return new Response('Missing Artifacts credentials.', { status: 401 })
	}
	const response = yield* Effect.result(
		outbound(
			'repoPushQueue.forwardToQueue',
			() => {
				const stub = namespace.get(namespace.idFromName(sourceId))
				return stub.fetch(request)
			},
			{
				// The per-repo queue owns the arrival and exchange deadlines.
				timeout: Duration.infinity,
			},
		),
	)
	if (Result.isSuccess(response)) return response.success
	const error = outboundCause(response.failure)
	console.error(
		JSON.stringify({
			message: 'repo-push-queue-stub-failed',
			sourceId,
			error: error instanceof Error ? error.message : String(error),
		}),
	)
	return repoPushQueueRetryResponse('unavailable')
})

/**
 * Service-binding-only entrypoint (origin `REPO_PUSH_QUEUE`). Named
 * entrypoints are not reachable from the public internet; the default
 * export only serves `/health`.
 */
export class RepoPushQueueGateway extends WorkerEntrypoint<PushQueueWorkerEnv> {
	override fetch(request: Request): Promise<Response> {
		return runEdge(routeToRepoPushQueue(request, this.env.REPO_PUSH_QUEUE_V1))
	}
}

export function handlePushQueueHealthRequest(
	request: Request,
	env: Pick<PushQueueWorkerEnv, 'APP_COMMIT_SHA'>,
): Response {
	const url = new URL(request.url)
	if (url.pathname !== '/health') {
		return new Response('Not found', { status: 404 })
	}
	return Response.json(
		{ ok: true, commit: env.APP_COMMIT_SHA ?? null },
		{ headers: { 'Cache-Control': 'no-store' } },
	)
}

export default {
	fetch(request: Request, env: PushQueueWorkerEnv) {
		return runEdge(
			Effect.sync(() => handlePushQueueHealthRequest(request, env)),
		)
	},
} satisfies ExportedHandler<PushQueueWorkerEnv>
