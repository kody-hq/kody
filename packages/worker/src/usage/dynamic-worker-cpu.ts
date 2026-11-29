// effect-edge: Dynamic Worker tail entrypoint returns a Promise
import * as Clock from 'effect/Clock'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
	OutboundCallError,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Sentry from '@sentry/cloudflare'
import { WorkerEntrypoint } from 'cloudflare:workers'
import { getWorkerEntrypointSentryOptions } from '#worker/sentry-options.ts'
import { recordUsage } from './record-usage.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { PackageAppCpuSample } from '#universal/package-app-cpu-samples.ts'

export const dynamicWorkerCpuEventType = 'dynamic_worker_cpu'

/**
 * Appended to the stable worker id for the Loader cache key of isolates that
 * carry this tail. Bump it when the tail's WorkerCode contract changes so
 * cached isolates pick up the new tail instead of keeping the old one.
 */
export const dynamicWorkerUsageTailLoaderIdSuffix = '-cpu1'

/**
 * Loader id suffix for package-app isolates that carry this tail. Separate
 * from {@link dynamicWorkerUsageTailLoaderIdSuffix} so the package-app
 * contract can change without recycling execute isolates.
 */
export const packageAppUsageTailLoaderIdSuffix = '-cpus1'

/**
 * Diagnostics channel the package-app wrapper publishes on for a sampled
 * request (`{ cold, requestId }`). The tail records only invocations that
 * carry it, so unsampled requests cost one in-isolate check and no write.
 */
export const packageAppCpuSampleChannel = 'kody:package-app-cpu-sample'

export type DynamicWorkerUsageTailProps = {
	userId: string
	workerId: string
	/**
	 * Set for package-app isolates. Their samples go to the owner's RunLog
	 * for Activity and never to usage metering, plan limits, or entitlements.
	 */
	packageApp?: {
		packageId: string
		packageName: string | null
	}
}

/**
 * Tail worker attached to Worker Loader isolates (`WorkerCode.tails`). The
 * runtime delivers one trace event per invocation after the response, so
 * recording here adds no latency to the run. `cpuTime` is Cloudflare's own
 * per-invocation CPU measurement; wall time is never used as a CPU stand-in.
 * Props are identity only: `LOADER.get` keeps the first factory's WorkerCode
 * for a cache id, and the id already hashes the user. Zero CPU is still
 * recorded, so `event_count` doubles as tail delivery coverage against
 * `dynamic_worker_invoke` (tails are best-effort). `outcome` is the isolate's
 * platform outcome (`exceededCpu`, `exception`, …), not the sandbox result:
 * user code errors are caught inside `evaluate` and still trace as `ok`.
 */
class DynamicWorkerUsageTailEntrypoint extends WorkerEntrypoint<
	Env,
	DynamicWorkerUsageTailProps
> {
	tail(events: Array<TraceItem>) {
		const { ctx, env } = this
		return runEdge(
			Effect.fn('dynamic-worker-cpu.tail')(function* () {
				const props = ctx.props
				if (props.packageApp) {
					yield* Effect.all(
						events.map((event) =>
							recordPackageAppCpuSample({ env, props, event }),
						),
						{ concurrency: 'unbounded' },
					)
					return
				}
				yield* Effect.all(
					events.map((event) =>
						recordDynamicWorkerCpu({
							env,
							props,
							event,
						}),
					),
					{ concurrency: 'unbounded' },
				)
			})(),
		)
	}
}

export const DynamicWorkerUsageTail = Sentry.withSentry(
	getWorkerEntrypointSentryOptions,
	DynamicWorkerUsageTailEntrypoint,
)
export type DynamicWorkerUsageTail = DynamicWorkerUsageTailEntrypoint

export const recordDynamicWorkerCpu = Effect.fn(
	'dynamic-worker-cpu.recordDynamicWorkerCpu',
)(function* (input: {
	env: Pick<Env, 'USAGE_EVENTS' | 'APP_DB'>
	props: DynamicWorkerUsageTailProps
	event: Pick<TraceItem, 'cpuTime' | 'wallTime' | 'outcome'>
}): Effect.fn.Return<void, unknown> {
	if (!input.env.USAGE_EVENTS) return
	const cpuMs = Number(input.event.cpuTime)
	if (!input.props.userId || !Number.isFinite(cpuMs) || cpuMs < 0) return
	const wallMs = Number(input.event.wallTime)
	yield* recordUsage(input.env, {
		userId: input.props.userId,
		eventType: dynamicWorkerCpuEventType,
		entityId: input.props.workerId,
		cpuMs,
		durationMs: Number.isFinite(wallMs) ? Math.round(wallMs) : null,
		outcome: input.event.outcome === 'ok' ? 'success' : 'error',
	})
})

const requestIdPattern =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type PackageAppCpuSampleTrace = Pick<
	TraceItem,
	'cpuTime' | 'wallTime' | 'outcome' | 'eventTimestamp' | 'event'
> & {
	diagnosticsChannelEvents?: TraceItem['diagnosticsChannelEvents']
}

/** Builds the stored sample, or null when this invocation was not sampled. */
export function packageAppCpuSampleFromTrace(input: {
	props: DynamicWorkerUsageTailProps
	event: PackageAppCpuSampleTrace
}): PackageAppCpuSample | null {
	const packageApp = input.props.packageApp
	if (!packageApp) return null
	const marker = input.event.diagnosticsChannelEvents?.find(
		(entry) => entry.channel === packageAppCpuSampleChannel,
	)
	if (!marker) return null
	const message = (marker.message ?? {}) as {
		cold?: unknown
		requestId?: unknown
	}
	const requestId =
		typeof message.requestId === 'string' ? message.requestId.trim() : ''
	if (!requestIdPattern.test(requestId)) return null
	const cpuMs = Number(input.event.cpuTime)
	const wallMs = Number(input.event.wallTime)
	if (!Number.isFinite(cpuMs) || cpuMs < 0) return null
	if (!Number.isFinite(wallMs) || wallMs < 0) return null
	const fetchEvent =
		input.event.event && 'request' in input.event.event
			? (input.event.event as TraceItemFetchEventInfo)
			: null
	const path = fetchEvent
		? (URL.parse(fetchEvent.request.url)?.pathname ?? null)
		: null
	const timestamp = Number(input.event.eventTimestamp)
	return {
		requestId: requestId.toLowerCase(),
		occurredAt: new Date(
			Number.isFinite(timestamp) && timestamp > 0
				? timestamp
				: Context.get(Context.empty(), Clock.Clock).currentTimeMillisUnsafe(),
		).toISOString(),
		packageId: packageApp.packageId,
		packageName: packageApp.packageName,
		cold: message.cold === true,
		cpuMs: Math.round(cpuMs * 1000) / 1000,
		wallMs: Math.round(wallMs * 1000) / 1000,
		path,
		status: fetchEvent?.response?.status ?? null,
		outcome: input.event.outcome === 'ok' ? 'ok' : 'error',
	}
}

/**
 * Stores a sampled package-app request in the owner's RunLog for Activity.
 * Observability only: this never calls `recordUsage`, so it is not billed
 * and does not count toward plan limits or entitlements.
 */
export const recordPackageAppCpuSample = Effect.fn(
	'dynamic-worker-cpu.recordPackageAppCpuSample',
)(function* (input: {
	env: Env
	props: DynamicWorkerUsageTailProps
	event: PackageAppCpuSampleTrace
}): Effect.fn.Return<void, unknown> {
	const sample = packageAppCpuSampleFromTrace(input)
	if (!sample || !input.props.userId) return
	{
		const attempt = yield* Effect.result(
			Effect.gen(function* () {
				const { runLogRpc } = yield* outbound(
					'dynamic-worker-cpu.recordPackageAppCpuSample.import',
					() => import('#worker/run-records/service.ts'),
					{ timeout: Infinity },
				)
				yield* legacy(
					'dynamic-worker-cpu.recordPackageAppCpuSample.recordPackageAppCpuSample',
					() =>
						runLogRpc({
							env: input.env,
							userId: input.props.userId as OwnerId,
						}).recordPackageAppCpuSample(sample),
				)
			}).pipe(Effect.catchDefect((defect) => Effect.fail(defect))),
		)
		if (attempt._tag === 'Failure') {
			const error =
				attempt.failure instanceof OutboundCallError
					? outboundCause(attempt.failure)
					: attempt.failure

			console.warn('Package app CPU sample write failed:', error)
		}
	}
})
