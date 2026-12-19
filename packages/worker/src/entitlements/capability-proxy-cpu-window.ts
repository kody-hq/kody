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

export type CapabilityProxyCpuCheck = {
	nowMs: number
	limitMs?: number
	windowMs?: number
	/** Coordinate cleanup, delayed refreshes and post-expiry writes. */
	cacheRecovery?:
		| 'begin'
		| 'refresh'
		| { written: string }
		| {
				completed: string
				/** Set only after KV confirms a delete. Older probes omit it. */
				deletedAtMs?: number
		  }
}

export type CapabilityProxyCpuBudgetStatus = {
	exceeded: boolean
	cpuMsInWindow: number
	limitMs: number
	windowMs: number
	/** Milliseconds until the rolling sum drops below `limitMs` (0 when under budget). */
	retryAfterMs: number
	/** Only participating recorders receive this hint. Older meters omit it. */
	cacheWriteReserved?: boolean
	/** Only a grant that overlaps an expired recovery needs confirmation. */
	cacheWriteId?: string
	/** Acknowledge this recovery after the existing KV delete settles. */
	cacheRecoveryId?: string
	/** The final recovery schedules a fresh budget check after KV has cooled. */
	cacheRefreshAfterMs?: number
}

export class CapabilityProxyCpuWindow {
	private readonly buckets = new Map<number, number>()
	// Meter receipt time of a write reservation or a recovery completion.
	private lastCacheAttemptMs?: number
	private recovery?: {
		id: string
		pending: number
		expiresAt: number
		writeId?: string
	}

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
			status.cacheWriteReserved = recorded && this.reserveCacheWrite(status)
		}
		return status
	}

	private reserveCacheWrite(status: CapabilityProxyCpuBudgetStatus) {
		// Space reservations by receipt time. Samples can arrive out of order.
		const now = Date.now()
		if (this.recovery && now < this.recovery.expiresAt) return false
		if (
			this.lastCacheAttemptMs !== undefined &&
			now - this.lastCacheAttemptMs < cacheWriteSpacingMs
		) {
			return false
		}
		// A grant can still be skipped locally or fail at KV. Keep the late
		// cleanup available until the latest writer confirms a successful put.
		if (this.recovery) {
			this.recovery.writeId = crypto.randomUUID()
			status.cacheWriteId = this.recovery.writeId
		}
		this.lastCacheAttemptMs = now
		return true
	}

	check(input: CapabilityProxyCpuCheck): CapabilityProxyCpuBudgetStatus {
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
		const recovery = input.cacheRecovery
		const now = Date.now()
		const holding = this.recovery && now < this.recovery.expiresAt
		if (recovery === 'begin' && !status.exceeded) {
			// A fresh probe after expiry starts its own recovery.
			if (!this.recovery || !holding) {
				this.recovery = { id: crypto.randomUUID(), pending: 0, expiresAt: 0 }
			}
			this.recovery.pending++
			this.recovery.expiresAt = now + cacheWriteSpacingMs
			status.cacheRecoveryId = this.recovery.id
		} else if (recovery === 'refresh') {
			// Use the live total and compete with ordinary samples for one write.
			if (status.exceeded) {
				status.cacheWriteReserved = this.reserveCacheWrite(status)
			}
		} else if (typeof recovery === 'object') {
			if ('written' in recovery) {
				// A stale confirmation cannot clear a newer hold or grant.
				if (this.recovery?.writeId === recovery.written) {
					this.recovery = undefined
				}
				return status
			}
			if (this.recovery?.id === recovery.completed) {
				// After expiry do not wait for another possibly lost completion.
				if (--this.recovery.pending > 0 && holding) return status
			} else if (
				holding ||
				recovery.deletedAtMs === undefined ||
				(this.lastCacheAttemptMs !== undefined &&
					recovery.deletedAtMs <= this.lastCacheAttemptMs)
			) {
				// A superseded delete matters only if it succeeded after the
				// new writer. It must never release an active recovery.
				return status
			}
			this.recovery = undefined
			// A slow delete can finish just after a crossing wrote the same
			// key. Space the next attempt from this completion, even if that
			// crossing has already aged out. Samples still count in the gap.
			this.lastCacheAttemptMs = now
			status.cacheRefreshAfterMs = cacheWriteSpacingMs
		}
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
