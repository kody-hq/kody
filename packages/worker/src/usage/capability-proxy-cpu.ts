import { channel } from 'node:diagnostics_channel'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { userMeterRpc } from '#worker/entitlements/user-meter-client.ts'
import {
	canWriteCapabilityProxyCpuBudgetCache,
	capabilityProxyCpuBudgetLimitMs,
	capabilityProxyCpuBudgetWindowMs,
	openCapabilityProxyCpuBudgetBreaker,
	type CapabilityProxyCpuBudgetRoute,
} from '#worker/open-api/capability-proxy-cpu-budget.ts'
import { recordUsage } from './record-usage.ts'

export const capabilityProxyCpuEventType = 'capability_proxy_cpu'

/**
 * Diagnostics channel published by `open-api/http-handler.ts` for every
 * authenticated `POST /v1/capability-proxy/call` and `POST /v1/apps/fetch`
 * request so the `kody-platform` tail consumer can attribute
 * `TraceItem.cpuTime` to the billing org with zero hot-path I/O.
 */
export const capabilityProxyCpuChannel = 'kody:capability-proxy-cpu'

export type CapabilityProxyCpuMarker = {
	orgId: string
	route: CapabilityProxyCpuBudgetRoute
}

const validRoutes = new Set<string>([
	'capability_proxy_call',
	'app_fetch',
	'org_host',
])

const markerChannel = channel(capabilityProxyCpuChannel)

export function publishCapabilityProxyCpuMarker(
	marker: CapabilityProxyCpuMarker,
): void {
	if (!marker.orgId) return
	markerChannel.publish(marker)
}

export function readCapabilityProxyCpuMarker(
	event: Pick<TraceItem, 'diagnosticsChannelEvents'>,
): CapabilityProxyCpuMarker | null {
	const entries = event.diagnosticsChannelEvents
	if (!entries || entries.length === 0) return null
	for (const entry of entries) {
		if (entry.channel !== capabilityProxyCpuChannel) continue
		const message = entry.message
		if (!message || typeof message !== 'object') continue
		const record = message as Record<string, unknown>
		if (
			typeof record.orgId === 'string' &&
			record.orgId.length > 0 &&
			typeof record.route === 'string' &&
			validRoutes.has(record.route)
		) {
			return {
				orgId: record.orgId,
				route: record.route as CapabilityProxyCpuBudgetRoute,
			}
		}
	}
	return null
}

export type CapabilityProxyCpuTailEnv = Partial<
	Pick<Env, 'USAGE_EVENTS' | 'APP_DB' | 'USER_METER' | 'BUNDLE_ARTIFACTS_KV'>
>

/**
 * Record one Cloudflare-measured capability-proxy CPU trace event:
 * 1. Always write the observe-only `capability_proxy_cpu` usage event (when
 *    `USAGE_EVENTS` is bound), including zero-CPU traces so `event_count`
 *    measures tail coverage.
 * 2. When `cpuMs > 0`, feed the billing org's rolling 60-second window in
 *    `UserMeter` and open the KV deny entry if the 5 CPU-s/min budget is
 *    exceeded. Both steps fail open on error.
 */
export async function recordCapabilityProxyCpu(input: {
	env: CapabilityProxyCpuTailEnv
	orgId: string
	route: CapabilityProxyCpuBudgetRoute
	event: Pick<TraceItem, 'cpuTime' | 'wallTime' | 'outcome'>
	now?: number
}): Promise<void> {
	const cpuMs = Number(input.event.cpuTime)
	if (!input.orgId || !Number.isFinite(cpuMs) || cpuMs < 0) return
	const wallMs = Number(input.event.wallTime)

	if (input.env.USAGE_EVENTS) {
		await recordUsage(input.env as Pick<Env, 'USAGE_EVENTS' | 'APP_DB'>, {
			userId: input.orgId,
			eventType: capabilityProxyCpuEventType,
			entityId: input.route,
			cpuMs,
			durationMs: Number.isFinite(wallMs) ? Math.round(wallMs) : null,
			outcome: input.event.outcome === 'ok' ? 'success' : 'error',
		})
	}

	if (cpuMs <= 0 || !input.env.USER_METER) return

	const now = input.now ?? Date.now()
	try {
		const reserveCacheWrite =
			Boolean(input.env.BUNDLE_ARTIFACTS_KV) &&
			canWriteCapabilityProxyCpuBudgetCache(input.orgId, now)
		const status = await withDeadline(
			{
				label: 'UserMeter.recordCapabilityProxyCpu',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() =>
				userMeterRpc({
					env: input.env as Pick<Env, 'USER_METER'>,
					userId: input.orgId as OwnerId,
				}).recordCapabilityProxyCpu({
					nowMs: now,
					cpuMs,
					limitMs: capabilityProxyCpuBudgetLimitMs,
					windowMs: capabilityProxyCpuBudgetWindowMs,
					reserveCacheWrite,
				}),
		)
		// Older meters omit the hint. Only a writer that opted in can use
		// that fallback, even if its local state changed during the RPC.
		if (
			reserveCacheWrite &&
			status.exceeded &&
			status.cacheWriteReserved !== false
		) {
			await openCapabilityProxyCpuBudgetBreaker({
				env: input.env,
				orgId: input.orgId,
				cacheWriteId: status.cacheWriteId,
				cpuMsInWindow: status.cpuMsInWindow,
				retryAfterMs: status.retryAfterMs,
				now,
			})
		}
	} catch (error) {
		console.warn('capability-proxy-cpu-meter-record-failed', {
			orgId: input.orgId,
			route: input.route,
			cpuMs,
			error: error instanceof Error ? error.message : String(error),
		})
	}
}

/**
 * Tail handler called by `kody-platform` for `kody-production` traces.
 * Skips any event without a `kody:capability-proxy-cpu` marker in O(1).
 */
export async function handleCapabilityProxyCpuTail(
	events: ReadonlyArray<
		Pick<
			TraceItem,
			'cpuTime' | 'wallTime' | 'outcome' | 'diagnosticsChannelEvents'
		>
	>,
	env: CapabilityProxyCpuTailEnv,
	options?: { now?: number },
): Promise<void> {
	const matched: Array<{
		marker: CapabilityProxyCpuMarker
		event: Pick<TraceItem, 'cpuTime' | 'wallTime' | 'outcome'>
	}> = []
	for (const event of events) {
		const marker = readCapabilityProxyCpuMarker(event)
		if (marker) {
			matched.push({ marker, event })
		}
	}
	if (matched.length === 0) return
	await Promise.all(
		matched.map(({ marker, event }) =>
			recordCapabilityProxyCpu({
				env,
				orgId: marker.orgId,
				route: marker.route,
				event,
				now: options?.now,
			}),
		),
	)
}
