import * as Sentry from '@sentry/cloudflare'
import { WorkerEntrypoint } from 'cloudflare:workers'
import { getWorkerEntrypointSentryOptions } from '#worker/sentry-options.ts'
import { recordUsage } from './record-usage.ts'
import { recordCapabilityProxyCpu } from './capability-proxy-cpu.ts'
import {
	packageAppVisitTicketHeaderName,
	readPackageAppCpuAttribution,
} from '#worker/package-runtime/package-app-visit-ticket.ts'
import { runLogRpc } from '#worker/run-records/service.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { AutomationSource } from '@kody-internal/shared/request-context.ts'
import type { PackageAppCpuSample } from '#universal/package-app-cpu-samples.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

const dynamicWorkerCpuEventType = 'dynamic_worker_cpu'

/**
 * Appended to the stable worker id for the Loader cache key of isolates that
 * carry this tail. Bump it when the tail's WorkerCode contract changes so
 * cached isolates pick up the new tail instead of keeping the old one.
 */
export const dynamicWorkerUsageTailLoaderIdSuffix = '-cpu2'

/**
 * Loader id suffix for package-app isolates that carry this tail. Separate
 * from {@link dynamicWorkerUsageTailLoaderIdSuffix} so the package-app
 * contract can change without recycling execute isolates.
 */
export const packageAppUsageTailLoaderIdSuffix = '-cpus2'

/**
 * Diagnostics channel the package-app wrapper publishes on for a sampled
 * request (`{ cold, requestId }`). Only Activity uses this marker. Customer code
 * can publish diagnostics, so it must never influence the meter.
 */
export const packageAppCpuSampleChannel = 'kody:package-app-cpu-sample'

export type DynamicWorkerUsageTailProps = {
	userId: string
	workerId: string
	/** Only hosted execute. Both storage and budget identity are in the cache key. */
	sandbox?: {
		packageId: string | null
		actorUserId?: string
		automationSource?: AutomationSource
	}
	/** Set only by the published package-app loader. */
	packageApp?: {
		packageId: string
		packageName: string | null
	}
	/**
	 * Set for per-org `org-host` isolates. Their CPU is recorded as
	 * `capability_proxy_cpu` and counted toward the org's 5 CPU-s/min
	 * capability-proxy budget, never as `dynamic_worker_cpu`.
	 */
	capabilityProxyOrgHost?: {
		route: 'org_host'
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
	async tail(events: Array<TraceItem>) {
		const props = this.ctx.props
		if (props.capabilityProxyOrgHost) {
			await Promise.all(
				events.map((event) =>
					recordCapabilityProxyCpu({
						env: this.env,
						orgId: props.userId,
						route: props.capabilityProxyOrgHost!.route,
						event,
					}),
				),
			)
			return
		}
		await Promise.all(
			events.map((event) =>
				recordDynamicWorkerTrace({
					env: this.env,
					props: this.ctx.props,
					event,
				}),
			),
		)
	}
}

export const DynamicWorkerUsageTail = Sentry.withSentry(
	getWorkerEntrypointSentryOptions,
	DynamicWorkerUsageTailEntrypoint,
)
export type DynamicWorkerUsageTail = DynamicWorkerUsageTailEntrypoint

export async function recordDynamicWorkerTrace(input: {
	env: Env
	props: DynamicWorkerUsageTailProps
	event: PackageAppCpuSampleTrace
}) {
	await Promise.all([
		recordDynamicWorkerCpu(input),
		input.props.packageApp && recordPackageAppCpuSample(input),
	])
}

export async function recordDynamicWorkerCpu(input: {
	env: Pick<Env, 'USAGE_EVENTS' | 'APP_DB' | 'SECRET_STORE_KEY'>
	props: DynamicWorkerUsageTailProps
	event: Pick<TraceItem, 'cpuTime' | 'wallTime' | 'outcome'> & {
		eventTimestamp?: number | null
		event?: TraceItem['event']
	}
}): Promise<void> {
	if (!input.env.USAGE_EVENTS) return
	const cpuMs = Number(input.event.cpuTime)
	if (!input.props.userId || !Number.isFinite(cpuMs) || cpuMs < 0) return
	const wallMs = Number(input.event.wallTime)
	const app = input.props.packageApp
	// An org id alone is never permission to charge for platform CPU.
	if (!app && !input.props.sandbox) return
	const trigger = input.event.event
	// The same app isolate also receives platform RPCs such as prewarm().
	// Use the runtime's trigger, never a cached request or a diagnostics marker.
	const surface = !app
		? 'sandbox'
		: trigger && 'request' in trigger
			? 'app_fetch'
			: trigger &&
				  'rpcMethod' in trigger &&
				  trigger.rpcMethod === 'handleRealtimeEvent'
				? 'app_realtime'
				: null
	if (!surface) return
	const packageId = app?.packageId ?? input.props.sandbox?.packageId
	const ownerId = input.props.userId
	const visit =
		app && trigger && 'request' in trigger
			? await appFetchCpuAttribution(
					input.env,
					trigger.request,
					ownerId,
					app.packageId,
				)
			: null
	// The visit's billed org (ADR 0095) is request-specific. It can differ
	// from the publisher, even on the same warm worker.
	const billedOrgId = visit?.kind === 'verified' ? visit.billingOrgId : ownerId
	await recordUsage(input.env, {
		userId: billedOrgId,
		// Keep traces with unverifiable attribution out of the credit meter.
		surface: visit?.kind === 'invalid' ? null : surface,
		...(packageId ? { packageId } : {}),
		...(!app && input.props.sandbox?.actorUserId
			? { actorUserId: input.props.sandbox.actorUserId }
			: {}),
		...(!app && input.props.sandbox?.automationSource
			? { automationSource: input.props.sandbox.automationSource }
			: {}),
		...(app && visit?.kind !== 'invalid'
			? {
					...(billedOrgId !== ownerId ? { packageAppOwnerOrgId: ownerId } : {}),
					actorUserId: visit?.visitorId,
					packageAppVisitorUserId: visit?.visitorId ?? '',
					packageAppVisitorProfileId: visit?.profileId,
				}
			: {}),
		eventType: dynamicWorkerCpuEventType,
		...(input.event.eventTimestamp && input.event.eventTimestamp > 0
			? { timestamp: new Date(input.event.eventTimestamp).toISOString() }
			: {}),
		entityId: input.props.workerId,
		cpuMs,
		durationMs: Number.isFinite(wallMs) ? Math.round(wallMs) : null,
		outcome: input.event.outcome === 'ok' ? 'success' : 'error',
	})
}

async function appFetchCpuAttribution(
	env: Pick<Env, 'SECRET_STORE_KEY'>,
	request: TraceItemFetchEventInfoRequest,
	ownerId: string,
	packageId: string,
) {
	// createPackageCodeRequest strips inbound X-Kody-* headers. The host sets
	// the ticket after that, before the fetch reaches any package code.
	try {
		const headers = request.getUnredacted?.().headers ?? request.headers
		const ticket =
			headers[packageAppVisitTicketHeaderName.toLowerCase()] ??
			headers[packageAppVisitTicketHeaderName]
		if (!ticket) return null
		const attribution = await readPackageAppCpuAttribution({
			env,
			ticket,
			ownerId,
			packageId,
		})
		return { kind: 'verified', ...attribution } as const
	} catch {
		return { kind: 'invalid' } as const
	}
}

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
	let path: string | null = null
	try {
		path = fetchEvent ? new URL(fetchEvent.request.url).pathname : null
	} catch {
		path = null
	}
	const timestamp = Number(input.event.eventTimestamp)
	return {
		requestId: requestId.toLowerCase(),
		occurredAt: new Date(
			Number.isFinite(timestamp) && timestamp > 0 ? timestamp : Date.now(),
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
export async function recordPackageAppCpuSample(input: {
	env: Env
	props: DynamicWorkerUsageTailProps
	event: PackageAppCpuSampleTrace
}): Promise<void> {
	const sample = packageAppCpuSampleFromTrace(input)
	if (!sample || !input.props.userId) return
	try {
		await withDeadline(
			{
				label: 'run_log.record_package_app_cpu_sample',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() =>
				runLogRpc({
					env: input.env,
					userId: input.props.userId as OwnerId,
				}).recordPackageAppCpuSample(sample),
		)
	} catch (error) {
		console.warn('Package app CPU sample write failed:', error)
	}
}
