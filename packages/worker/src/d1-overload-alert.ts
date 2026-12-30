import {
	classifyRetryableD1Error,
	d1AccountOverloadedMessage,
	d1DbOverloadedMessage,
	d1DbOverloadedResourceWindowMessage,
	d1DbOverloadedTooManyQueuedMessage,
} from '@kody-internal/shared/d1-retry.ts'
import { checkD1PrimaryPressure } from '#worker/d1-primary-pressure.ts'
import { isProductionRuntime } from '#app/deployment-env.ts'
import {
	asRecord,
	queryWorkerObservability,
	workerEventRequestId,
} from '#mcp/cloudflare/worker-observability.ts'
import {
	buildOpsAlertEvent,
	dispatchOpsAlert,
	readOpsAlertCooldown,
} from '#worker/ops-alert.ts'

const productionWorkers = new Set([
	'kody-production',
	'kody-platform',
	'kody-runtime',
	'kody-package-app-front',
	'kody-app-state',
	'kody-api',
	'kody-jobs',
])
const overloads = [
	d1AccountOverloadedMessage,
	d1DbOverloadedResourceWindowMessage,
	d1DbOverloadedTooManyQueuedMessage,
	d1DbOverloadedMessage,
]
const phrases = overloads
	.map((reason) => reason.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
	.join('|')
// Match complete phrases before the provider's event cap as well as locally.
const overloadPattern = String.raw`\b(${phrases})\b`
const embeddedOverload = new RegExp(
	String.raw`\bD1_ERROR:\s*${overloadPattern}`,
)
const runtimeStorageEvent = 'runtime_storage_unavailable'
const apiFailureEvents = [
	'open-api-operation-failed',
	'open-api-request-failed',
]
const alert = 'd1_overload'
const minimumRequests = 5
const intervalMs = 10_000
const limit = 100

function isOverload(message: unknown, source: Record<string, unknown> | null) {
	// A structured failure can quote another error in its message.
	// Only trust the classification recorded for this request.
	if (source?.event === runtimeStorageEvent)
		return source.errorClass === 'overloaded'
	if (
		typeof source?.event === 'string' &&
		apiFailureEvents.includes(source.event)
	)
		return source.status === 503 && source.errorClass === 'overloaded'
	return (
		typeof message === 'string' &&
		(classifyRetryableD1Error(message) === 'overloaded' ||
			embeddedOverload.test(message))
	)
}

/** Count distinct requests in rolling windows. Keep all raw log fields local. */
function peakOverloads(events: Array<unknown>, fromMs: number, toMs: number) {
	const hits: Array<{ time: number; id: string }> = []
	for (const event of events) {
		const row = asRecord(event)
		const time = row?.timestamp
		const metadata = asRecord(row?.$metadata)
		const service = metadata?.service
		const id = workerEventRequestId(row)
		if (
			typeof time !== 'number' ||
			!Number.isFinite(time) ||
			time < fromMs ||
			time >= toMs ||
			typeof service !== 'string' ||
			!productionWorkers.has(service) ||
			(metadata?.level !== 'error' && metadata?.level !== 'warn') ||
			!id ||
			!isOverload(metadata.message, asRecord(row?.source))
		)
			continue
		hits.push({ time, id })
	}
	hits.sort((a, b) => a.time - b.time)
	let peak = 0
	let startedAt = 0
	for (const start of hits) {
		const requests = new Set<string>()
		for (const hit of hits) {
			if (hit.time >= start.time + intervalMs) break
			if (hit.time >= start.time) requests.add(hit.id)
		}
		if (requests.size > peak) {
			peak = requests.size
			startedAt = start.time
		}
	}
	return { peak, startedAt }
}

/** The five-minute replica check also looks back ten minutes for short overloads. */
export async function checkD1OverloadAndAlert(input: { env: Env; now: Date }) {
	const { env, now } = input
	if (!isProductionRuntime(env))
		return { status: 'skipped', reason: 'non_production' }
	const toMs = now.getTime()
	const fromMs = toMs - 10 * 60_000
	// Runtime and Open API 503s can have only a sanitized message.
	// Filter their structured fields before the provider caps the results.
	const pairs = [
		[{ key: '$metadata.message', operation: 'regex', value: overloadPattern }],
		[
			{
				key: 'event',
				operation: 'regex',
				value: `^(${[runtimeStorageEvent, ...apiFailureEvents].join('|')})$`,
			},
			{ key: 'errorClass', operation: 'eq', value: 'overloaded' },
		],
	] as const
	const feeds = await Promise.allSettled(
		pairs.map((filters, index) =>
			queryWorkerObservability({
				env,
				queryId: `d1-overload-${toMs}-${index}`,
				fromMs,
				toMs,
				limit,
				filters: [
					{
						key: '$metadata.service',
						operation: 'regex',
						type: 'string',
						value: `^(${[...productionWorkers].join('|')})$`,
					},
					{
						key: '$metadata.level',
						operation: 'regex',
						type: 'string',
						value: '^(warn|error)$',
					},
					...filters.map((filter) => ({ ...filter, type: 'string' as const })),
				],
			}),
		),
	)
	const events: Array<unknown> = []
	let unavailable: 'not_configured' | 'query_failed' | undefined
	let failedStatus: number | undefined
	for (const feed of feeds) {
		if (feed.status === 'rejected') {
			unavailable = 'query_failed'
		} else if (feed.value.kind === 'ok') {
			events.push(...feed.value.events.slice(0, limit))
		} else if (feed.value.kind === 'query_failed') {
			unavailable = 'query_failed'
			failedStatus = feed.value.status
		} else {
			unavailable ??= 'not_configured'
		}
	}
	if (unavailable === 'query_failed') {
		console.warn('d1-overload-alert-query-failed', { status: failedStatus })
	}
	const { peak, startedAt } = peakOverloads(events, fromMs, toMs)
	if (peak < minimumRequests) {
		if (!unavailable) return { status: 'below_threshold', peak }
		const pressure = await checkD1PrimaryPressure(input)
		if (pressure) return pressure
		if (unavailable === 'not_configured')
			console.warn('d1-overload-alert-no-feed')
		return { status: 'skipped', reason: unavailable }
	}
	if ((await readOpsAlertCooldown(env, alert)) !== null)
		return { status: 'cooldown', peak }
	const instant = new Date(startedAt).toISOString()
	const status = await dispatchOpsAlert({
		env,
		event: buildOpsAlertEvent({
			alert,
			incident: instant.slice(0, 13),
			title: `D1 overload on at least ${peak} requests in ten seconds`,
			summary: `Sampled production Worker logs show D1 overloads starting at ${instant}.`,
			threshold: `${minimumRequests} distinct requests in ten seconds`,
			currentValue: `${peak} distinct requests in ten seconds in the sample`,
			firstAction:
				'Check D1 analytics by database and primary versus replica around this window. Compare batches, writes and query duration with Worker traffic and scheduled jobs before retrying work.',
			details: {
				sampled_peak_requests: peak,
				window_start: instant,
				window_ms: intervalMs,
			},
			now,
		}),
		cooldown: { key: alert, seconds: 3600 },
		source: 'd1-overload-alert',
	})
	return { status, peak }
}
