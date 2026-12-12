import { DurableObject } from 'cloudflare:workers'
import { PromiseLruCache } from '#worker/package-registry/published-package-cache.ts'

const packageAppRateLimitBounds = {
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
export type PackageAppRateLimitTake = {
	limit: number
	windowStart: number
	resetAtMs: number
}

const storageBucketPrefix = 'package-app-rate-limit:'

export function packageAppRateLimitStorageName(bucketName: string) {
	return `${storageBucketPrefix}${bucketName}`
}

export function isPackageAppRateLimitStorageName(name: string | undefined) {
	return name?.startsWith(storageBucketPrefix) === true
}

const windowStorageKey = 'window'
const leaseDivisor = 16
const maxLeases = 10_000

type Lease = {
	windowStart: number
	limit: number
	tokens: number
	remaining: number
}

/** Tokens this isolate holds per bucket for the current window. */
const leases = new Map<string, Lease>()
const leaseRefills = new PromiseLruCache<void>({
	limit: maxLeases,
	retainSettled: false,
})

function rememberLease(name: string, lease: Lease) {
	leases.delete(name)
	leases.set(name, lease)
	if (leases.size > maxLeases) {
		const oldest = leases.keys().next().value
		if (oldest !== undefined) leases.delete(oldest)
	}
}

/**
 * One fixed-window counter for `kody.appRateLimit`. Each bucket is its own
 * Durable Object, created near its first caller, so it replaces a D1 primary
 * write. `take` grants the caller a lease of tokens (one sixteenth of what is
 * left, at least one) and counts the whole lease, so the window can never go
 * over its limit while isolates spend leased tokens without a remote hop. The
 * count is stored, so eviction does not reset a window, and an alarm at the
 * window end deletes it.
 */
export class PackageAppRateLimitBucket extends DurableObject {
	async take(input: PackageAppRateLimitTake) {
		return await takePackageAppRateLimit(this.ctx, input)
	}

	async alarm() {
		await expirePackageAppRateLimit(this.ctx.storage)
	}
}

export async function takePackageAppRateLimit(
	ctx: DurableObjectState,
	input: PackageAppRateLimitTake,
) {
	const stored = ctx.storage.kv.get<StoredWindow>(windowStorageKey)
	const current = stored?.windowStart === input.windowStart ? stored : null
	const count = current?.count ?? 0
	if (count >= input.limit) return { granted: 0, count }
	const granted = Math.max(1, Math.floor((input.limit - count) / leaseDivisor))
	ctx.storage.kv.put(windowStorageKey, {
		windowStart: input.windowStart,
		resetAtMs: input.resetAtMs,
		count: count + granted,
	} satisfies StoredWindow)
	if (!current) await ctx.storage.setAlarm(input.resetAtMs)
	return { granted, count: count + granted }
}

export async function expirePackageAppRateLimit(storage: DurableObjectStorage) {
	const stored = storage.kv.get<StoredWindow>(windowStorageKey)
	if (stored && stored.resetAtMs > Date.now()) {
		await storage.setAlarm(stored.resetAtMs)
		return
	}
	await storage.deleteAll()
}

export async function checkPackageAppRateLimit(input: {
	take: (
		name: string,
		input: PackageAppRateLimitTake,
	) => Promise<{ granted: number; count: number }>
	packageId: string
	key: unknown
	limit: unknown
	windowSeconds: unknown
	nowMilliseconds?: number
	onLease?: (lease: 'hit' | 'miss') => void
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
	const name = await packageAppRateLimitBucketName(
		input.packageId,
		input.key,
		windowSeconds,
	)
	const result = (allowed: boolean, remaining: number) => ({
		allowed,
		remaining: allowed ? remaining : 0,
		resetAt: new Date(resetAtMs).toISOString(),
		retryAfterSeconds: allowed
			? null
			: Math.max(1, windowStart + windowSeconds - now),
	})
	const currentLease = () => {
		const lease = leases.get(name)
		return lease?.windowStart === windowStart && lease.limit === limit
			? lease
			: null
	}
	const cacheKey = JSON.stringify([name, windowStart, limit])
	let waitedForRefill = false
	for (;;) {
		const current = currentLease()
		if (current && current.tokens > 0) {
			input.onLease?.(waitedForRefill ? 'miss' : 'hit')
			current.tokens -= 1
			current.remaining = Math.max(current.tokens, current.remaining - 1)
			return result(true, current.remaining)
		}
		if (current?.remaining === 0) {
			input.onLease?.(waitedForRefill ? 'miss' : 'hit')
			return result(false, 0)
		}
		waitedForRefill = true
		await leaseRefills.getOrCreate({
			cacheKey,
			create: async () => {
				const existing = currentLease()
				if (existing && (existing.tokens > 0 || existing.remaining === 0))
					return
				const { granted, count } = await input.take(name, {
					limit,
					windowStart,
					resetAtMs,
				})
				const tokens = (currentLease()?.tokens ?? 0) + granted
				rememberLease(name, {
					windowStart,
					limit,
					tokens,
					remaining: tokens > 0 ? Math.max(tokens, limit - count + tokens) : 0,
				})
			},
		})
	}
}
