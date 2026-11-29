import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { withDeadline } from '@kody-internal/shared/with-deadline.ts'
import * as Duration from 'effect/Duration'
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
export const runWithApiRequestProgress = Effect.fn(
	'open-api.runWithApiRequestProgress',
)(function* <T>(
	input: { env: Env; requestId: string | null },
	callback: () => Promise<T>,
): Effect.fn.Return<T, unknown> {
	const kv = progressKv(input.env)
	const requestId = input.requestId
	return yield* legacy('open-api.apiRequestProgressCallback', () =>
		kv && isApiRequestId(requestId)
			? apiRequestProgressStorage.run({ requestId, kv }, callback)
			: callback(),
	)
})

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
	yield* outbound(
		operation,
		() =>
			withDeadline({ label: operation, timeoutMs: progressKvDeadlineMs }, () =>
				scope.kv.put(
					apiRequestProgressKvKey(scope.requestId, progress.step),
					JSON.stringify(progress),
					{ expirationTtl: progressTtlSeconds },
				),
			),
		{ timeout: Duration.infinity },
	).pipe(
		Effect.tapError((error) =>
			Effect.sync(() => reportHandledError(operation, outboundCause(error))),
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
			return outbound(
				operation,
				() =>
					withDeadline(
						{ label: operation, timeoutMs: progressKvDeadlineMs },
						() =>
							kv.get(apiRequestProgressKvKey(input.requestId, step), 'json'),
					),
				{ timeout: Duration.infinity },
			).pipe(
				Effect.tapError((error) =>
					Effect.sync(() =>
						reportHandledError(operation, outboundCause(error)),
					),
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
