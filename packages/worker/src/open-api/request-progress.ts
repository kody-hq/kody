import { withDeadline } from '@kody-internal/shared/with-deadline.ts'
import * as Effect from 'effect/Effect'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { AsyncLocalStorage } from 'node:async_hooks'
import {
	apiRequestProgressKvKey,
	apiRequestProgressSteps,
	isApiRequestId,
	parseApiRequestProgress,
	type ApiRequestProgress,
} from '@kody-internal/shared/api-request-progress.ts'

const progressKvDeadlineMs = 2_000

type ApiRequestProgressScope = { requestId: string; kv: KVNamespace }

const apiRequestProgressStorage =
	new AsyncLocalStorage<ApiRequestProgressScope>()

/** Short-lived: only the edge's 503 right after an origin failure reads it. */
const progressTtlSeconds = 300

function progressKv(env: Env) {
	return (env as Env & { BUNDLE_ARTIFACTS_KV?: KVNamespace })
		.BUNDLE_ARTIFACTS_KV
}

/**
 * Bind the edge's request id for this `KodyApi` request so long operations
 * can record their step with {@link recordApiRequestProgress}.
 */
export function runWithApiRequestProgress<T>(
	input: { env: Env; requestId: string | null },
	callback: () => T,
): T {
	const kv = progressKv(input.env)
	const requestId = input.requestId
	return kv && isApiRequestId(requestId)
		? apiRequestProgressStorage.run({ requestId, kv }, callback)
		: callback()
}

/**
 * Best effort and awaited, so the step is stored before the CPU-heavy work
 * after it starts. One key per step: KV allows one write per key per second.
 */
export const recordApiRequestProgress = Effect.fn(
	'open-api.recordApiRequestProgress',
)(function* (progress: ApiRequestProgress) {
	const scope = apiRequestProgressStorage.getStore()
	if (!scope) return
	const operation = 'api_request_progress.write'
	yield* withDeadline(
		{ label: operation, timeoutMs: progressKvDeadlineMs },
		() =>
			scope.kv.put(
				apiRequestProgressKvKey(scope.requestId, progress.step),
				JSON.stringify(progress),
				{ expirationTtl: progressTtlSeconds },
			),
	).pipe(
		Effect.tapError((error) =>
			Effect.sync(() => reportHandledError(operation, error)),
		),
		Effect.ignore,
	)
})

/** The last step a request recorded, or null when it recorded none. */
export const readApiRequestProgress = Effect.fn(
	'open-api.readApiRequestProgress',
)(function* (input: {
	env: Env
	requestId: string
}): Effect.fn.Return<ApiRequestProgress | null> {
	const kv = progressKv(input.env)
	if (!kv || !isApiRequestId(input.requestId)) return null
	const recorded = yield* Effect.forEach(
		apiRequestProgressSteps,
		(step) => {
			const operation = 'api_request_progress.read'
			return withDeadline(
				{ label: operation, timeoutMs: progressKvDeadlineMs },
				() => kv.get(apiRequestProgressKvKey(input.requestId, step), 'json'),
			).pipe(
				Effect.tapError((error) =>
					Effect.sync(() => reportHandledError(operation, error)),
				),
				Effect.orElseSucceed(() => null),
			)
		},
		{ concurrency: 'unbounded' },
	)
	for (let index = recorded.length - 1; index >= 0; index -= 1) {
		const progress = parseApiRequestProgress(recorded[index])
		if (progress) return progress
	}
	return null
})
