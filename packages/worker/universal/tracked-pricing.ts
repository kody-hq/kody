import {
	customerCodeCpuUsdPerMs,
	dynamicWorkerUsdPerUniqueDay,
} from './dynamic-worker-cost.ts'
import { usageRollupMetric, type UsageEventType } from './usage-event-types.ts'

// Apply markup once, at accrual. Deposits and subscription conversions are
// already denominated in credits and never pass through this calculation.
export const usageCreditMultiplier = 5
export const cloudflareRowsReadUsdPerMillion = 0.001
export const outboundFetchUsdPerThousand = 0.0036
export const runUsdPerThousand = 0.004
export const nanosPerDollar = 1_000_000_000
export const writeUsdPerMillion = 1

export function usageCreditNanos(event: {
	eventType: UsageEventType
	surface?: string | null
	cpuMs?: number | null
	eventCount?: number | null
}) {
	const rows = event.eventCount ?? 0
	let usd: number
	switch (usageRollupMetric(event.eventType, event.surface)) {
		case 'outbound_fetch':
			usd = ((event.eventCount ?? 1) * outboundFetchUsdPerThousand) / 1_000
			break
		case 'run_created':
			usd = ((event.eventCount ?? 1) * runUsdPerThousand) / 1_000
			break
		case 'dynamic_worker_day':
			usd = dynamicWorkerUsdPerUniqueDay
			break
		case 'customer_code_cpu_ms':
			usd = (event.cpuMs ?? 0) * customerCodeCpuUsdPerMs
			break
		case 'durable_object_rows_read':
		case 'durable_object_platform_rows_read':
			usd = (rows * cloudflareRowsReadUsdPerMillion) / 1_000_000
			break
		case 'durable_object_rows_written':
			usd = (rows * writeUsdPerMillion) / 1_000_000
			break
		default:
			return 0
	}
	const nanos = Math.round(usd * nanosPerDollar * usageCreditMultiplier)
	return Number.isSafeInteger(nanos) && nanos > 0 ? nanos : 0
}
