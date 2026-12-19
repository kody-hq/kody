/**
 * Per-org rolling 60-second CPU window for capability-proxy work
 * (`POST /v1/capability-proxy/call` and `POST /v1/apps/fetch`).
 *
 * Stored in `UserMeter` (one Durable Object per billing org), never in
 * Worker isolate memory. Uses 1-second buckets so memory stays bounded
 * (at most ~60 entries) regardless of request rate.
 */

export const defaultCapabilityProxyCpuBudgetLimitMs = 5_000
export const defaultCapabilityProxyCpuBudgetWindowMs = 60_000
const bucketDurationMs = 1_000
// KV accepts one write per key per second. Leave a second for RPC and
// delivery jitter across writers. A dropped write can retry on a later sample.
const cacheWriteSpacingMs = 2_000

export type CapabilityProxyCpuBudgetStatus = {
	exceeded: boolean
	cpuMsInWindow: number
	limitMs: number
	windowMs: number
	/** Milliseconds until the rolling sum drops below `limitMs` (0 when under budget). */
	retryAfterMs: number
	/** Only participating recorders receive this hint. Older meters omit it. */
	cacheWriteReserved?: boolean
}

export class CapabilityProxyCpuWindow {
	private readonly buckets = new Map<number, number>()
	private nextCacheWriteMs = 0

	record(input: {
		nowMs: number
		cpuMs: number
		limitMs?: number
		windowMs?: number
		reserveCacheWrite?: boolean
	}): CapabilityProxyCpuBudgetStatus {
		const nowMs = sanitizeTimestamp(input.nowMs)
		const limitMs = sanitizePositive(
			input.limitMs,
			defaultCapabilityProxyCpuBudgetLimitMs,
		)
		const windowMs = sanitizePositive(
			input.windowMs,
			defaultCapabilityProxyCpuBudgetWindowMs,
		)
		this.prune(nowMs, windowMs)

		const recorded = Number.isFinite(input.cpuMs) && input.cpuMs > 0
		if (recorded) {
			const bucketStart =
				Math.floor(nowMs / bucketDurationMs) * bucketDurationMs
			this.buckets.set(
				bucketStart,
				(this.buckets.get(bucketStart) ?? 0) + input.cpuMs,
			)
		}

		const status = this.summarize(nowMs, limitMs, windowMs)
		if (input.reserveCacheWrite && status.exceeded) {
			// All writers for this org share the resident meter. Space reservations
			// by receipt time because samples can arrive late or out of order.
			const receivedAtMs = Date.now()
			status.cacheWriteReserved =
				recorded && receivedAtMs >= this.nextCacheWriteMs
			if (status.cacheWriteReserved) {
				this.nextCacheWriteMs = receivedAtMs + cacheWriteSpacingMs
			}
		}
		return status
	}

	check(input: {
		nowMs: number
		limitMs?: number
		windowMs?: number
	}): CapabilityProxyCpuBudgetStatus {
		const nowMs = sanitizeTimestamp(input.nowMs)
		const limitMs = sanitizePositive(
			input.limitMs,
			defaultCapabilityProxyCpuBudgetLimitMs,
		)
		const windowMs = sanitizePositive(
			input.windowMs,
			defaultCapabilityProxyCpuBudgetWindowMs,
		)
		this.prune(nowMs, windowMs)
		const status = this.summarize(nowMs, limitMs, windowMs)
		// A recovered half-open probe clears the KV entry. Let a new crossing
		// recreate it even when the previous reservation was very recent.
		if (!status.exceeded) this.nextCacheWriteMs = 0
		return status
	}

	private prune(nowMs: number, windowMs: number): void {
		const cutoff = nowMs - windowMs
		for (const bucketStart of this.buckets.keys()) {
			if (bucketStart <= cutoff) {
				this.buckets.delete(bucketStart)
			}
		}
	}

	private summarize(
		nowMs: number,
		limitMs: number,
		windowMs: number,
	): CapabilityProxyCpuBudgetStatus {
		let total = 0
		for (const cpuMs of this.buckets.values()) {
			total += cpuMs
		}
		if (total < limitMs) {
			return {
				exceeded: false,
				cpuMsInWindow: total,
				limitMs,
				windowMs,
				retryAfterMs: 0,
			}
		}

		const sorted = [...this.buckets.entries()].sort((a, b) => a[0] - b[0])
		let remaining = total
		let releaseAtMs = nowMs + bucketDurationMs
		for (const [bucketStart, cpuMs] of sorted) {
			remaining -= cpuMs
			releaseAtMs = bucketStart + windowMs
			if (remaining < limitMs) {
				break
			}
		}

		return {
			exceeded: true,
			cpuMsInWindow: total,
			limitMs,
			windowMs,
			retryAfterMs: Math.max(bucketDurationMs, releaseAtMs - nowMs),
		}
	}
}

function sanitizeTimestamp(value: number): number {
	return Number.isFinite(value) && value >= 0 ? value : Date.now()
}

function sanitizePositive(value: number | undefined, fallback: number): number {
	return typeof value === 'number' && Number.isFinite(value) && value > 0
		? value
		: fallback
}
