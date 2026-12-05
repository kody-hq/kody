import { DurableObject } from 'cloudflare:workers'

export const packageAppRateLimitBounds = {
	limitMin: 1,
	limitMax: 1_000_000,
	windowSecondsMin: 1,
	windowSecondsMax: 86_400,
	keyMaxLength: 256,
} as const

async function hashKey(key: string) {
	const digest = await crypto.subtle.digest(
		'SHA-256',
		new TextEncoder().encode(key),
	)
	return [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, '0'))
		.join('')
}

/** Durable Object name for one (package, window length, hashed key) bucket. */
export async function packageAppRateLimitBucketName(
	packageId: string,
	key: string,
	windowSeconds: number,
) {
	return `${packageId}:${windowSeconds}:${await hashKey(key)}`
}

type StoredWindow = { windowStart: number; resetAtMs: number; count: number }

const windowStorageKey = 'window'

/**
 * One fixed-window counter for `kody.appRateLimit`. Each bucket is its own
 * Durable Object, so it is created next to the first caller (usually the
 * visitor's colo) and every later check is a local hop instead of a D1
 * primary write. The count is stored, so eviction does not reset a window,
 * and an alarm at the window end deletes it.
 */
export class PackageAppRateLimitBucket extends DurableObject {
	async take(input: { limit: number; windowStart: number; resetAtMs: number }) {
		const stored = this.ctx.storage.kv.get<StoredWindow>(windowStorageKey)
		const current = stored?.windowStart === input.windowStart ? stored : null
		const count = current?.count ?? 0
		if (count >= input.limit) return { allowed: false, count }
		this.ctx.storage.kv.put(windowStorageKey, {
			windowStart: input.windowStart,
			resetAtMs: input.resetAtMs,
			count: count + 1,
		} satisfies StoredWindow)
		if (!current) await this.ctx.storage.setAlarm(input.resetAtMs)
		return { allowed: true, count: count + 1 }
	}

	async alarm() {
		const stored = this.ctx.storage.kv.get<StoredWindow>(windowStorageKey)
		if (stored && stored.resetAtMs > Date.now()) {
			await this.ctx.storage.setAlarm(stored.resetAtMs)
			return
		}
		await this.ctx.storage.deleteAll()
	}
}

export async function checkPackageAppRateLimit(input: {
	buckets: DurableObjectNamespace<PackageAppRateLimitBucket>
	packageId: string
	key: unknown
	limit: unknown
	windowSeconds: unknown
	nowMilliseconds?: number
}) {
	if (
		typeof input.key !== 'string' ||
		input.key.length > packageAppRateLimitBounds.keyMaxLength ||
		!Number.isInteger(input.limit) ||
		(input.limit as number) < packageAppRateLimitBounds.limitMin ||
		(input.limit as number) > packageAppRateLimitBounds.limitMax ||
		!Number.isInteger(input.windowSeconds) ||
		(input.windowSeconds as number) <
			packageAppRateLimitBounds.windowSecondsMin ||
		(input.windowSeconds as number) > packageAppRateLimitBounds.windowSecondsMax
	) {
		throw new Error('appRateLimit received invalid arguments.')
	}
	const limit = input.limit as number
	const windowSeconds = input.windowSeconds as number
	const now = Math.floor((input.nowMilliseconds ?? Date.now()) / 1000)
	const windowStart = Math.floor(now / windowSeconds) * windowSeconds
	const resetAtMs = (windowStart + windowSeconds) * 1000
	const bucket = input.buckets.getByName(
		await packageAppRateLimitBucketName(
			input.packageId,
			input.key,
			windowSeconds,
		),
	)
	const { allowed, count } = await bucket.take({
		limit,
		windowStart,
		resetAtMs,
	})
	return {
		allowed,
		remaining: allowed ? Math.max(0, limit - count) : 0,
		resetAt: new Date(resetAtMs).toISOString(),
		retryAfterSeconds: allowed
			? null
			: Math.max(1, windowStart + windowSeconds - now),
	}
}
