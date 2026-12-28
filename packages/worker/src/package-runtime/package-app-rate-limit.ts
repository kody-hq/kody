import { DurableObject } from 'cloudflare:workers'

const packageAppRateLimitBounds = {
	limitMin: 1,
	limitMax: 1_000_000,
	windowSecondsMin: 1,
	windowSecondsMax: 86_400,
	keyMaxLength: 256,
} as const

const edgeProfiles = {
	'7:60': 'PACKAGE_APP_EDGE_RATE_LIMIT_7_60',
	'20:60': 'PACKAGE_APP_EDGE_RATE_LIMIT_20_60',
	'500:60': 'PACKAGE_APP_EDGE_RATE_LIMIT_500_60',
} as const

type EdgeProfileBinding = (typeof edgeProfiles)[keyof typeof edgeProfiles]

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
const leaseDivisor = 16
const maxLeases = 10_000

type Lease = {
	windowStart: number
	limit: number
	tokens: number
	remaining: number
}

/** Tokens this isolate holds per bucket for the newest window it has seen. */
const leases = new Map<string, Lease>()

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
 * window end deletes it. A request stamped before the stored window counts
 * against the stored window, so a window never moves backwards.
 */
export class PackageAppRateLimitBucket extends DurableObject {
	async take(input: { limit: number; windowStart: number; resetAtMs: number }) {
		const stored = this.ctx.storage.kv.get<StoredWindow>(windowStorageKey)
		const current =
			stored && stored.windowStart >= input.windowStart ? stored : null
		const { windowStart, resetAtMs } = current ?? input
		const count = current?.count ?? 0
		if (count >= input.limit) return { granted: 0, count, windowStart }
		const granted = Math.max(
			1,
			Math.floor((input.limit - count) / leaseDivisor),
		)
		this.ctx.storage.kv.put(windowStorageKey, {
			windowStart,
			resetAtMs,
			count: count + granted,
		} satisfies StoredWindow)
		if (!current) await this.ctx.storage.setAlarm(resetAtMs)
		return { granted, count: count + granted, windowStart }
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
	edge?: Partial<Record<EdgeProfileBinding, RateLimit>>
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
	const profile = `${limit}:${windowSeconds}`
	const edge = Object.hasOwn(edgeProfiles, profile)
		? input.edge?.[edgeProfiles[profile as keyof typeof edgeProfiles]]
		: undefined
	if (edge) {
		const { success } = await edge.limit({
			key: `package-app:${input.packageId}:${await hashKey(input.key)}`,
		})
		return {
			allowed: success,
			remaining: 0,
			resetAt: new Date(
				(input.nowMilliseconds ?? Date.now()) + windowSeconds * 1000,
			).toISOString(),
			retryAfterSeconds: success ? null : windowSeconds,
		}
	}
	const now = Math.floor((input.nowMilliseconds ?? Date.now()) / 1000)
	const windowStart = Math.floor(now / windowSeconds) * windowSeconds
	const resetAtMs = (windowStart + windowSeconds) * 1000
	const name = await packageAppRateLimitBucketName(
		input.packageId,
		input.key,
		windowSeconds,
	)
	const result = (
		allowed: boolean,
		remaining: number,
		countedWindowStart: number,
	) => ({
		allowed,
		remaining: allowed ? remaining : 0,
		resetAt: new Date(
			(countedWindowStart + windowSeconds) * 1000,
		).toISOString(),
		retryAfterSeconds: allowed
			? null
			: Math.max(1, countedWindowStart + windowSeconds - now),
	})
	const lease = leases.get(name)
	const current =
		lease && lease.windowStart >= windowStart && lease.limit === limit
			? lease
			: null
	if (current && current.tokens > 0) {
		input.onLease?.('hit')
		current.tokens -= 1
		current.remaining = Math.max(current.tokens, current.remaining - 1)
		return result(true, current.remaining, current.windowStart)
	}
	if (current?.remaining === 0) {
		input.onLease?.('hit')
		return result(false, 0, current.windowStart)
	}
	input.onLease?.('miss')
	const taken = await input.buckets
		.getByName(name)
		.take({ limit, windowStart, resetAtMs })
	const { granted, count } = taken
	// The private limiter Worker deploys on its own, so its bucket may not
	// report the window it counted against.
	const countedWindowStart = taken.windowStart ?? windowStart
	// Overlapping checks in this isolate can each take a lease; keep every
	// leased token, since the bucket already counted them all.
	const settled = leases.get(name)
	const held =
		settled?.windowStart === countedWindowStart && settled.limit === limit
			? settled.tokens
			: 0
	const tokens = held + granted
	const remaining =
		tokens === 0 ? 0 : Math.max(tokens - 1, limit - count + tokens - 1)
	// A slow response for an older window must not drop a newer window's lease.
	if (!settled || settled.windowStart <= countedWindowStart) {
		rememberLease(name, {
			windowStart: countedWindowStart,
			limit,
			tokens: Math.max(0, tokens - 1),
			remaining,
		})
	}
	return result(tokens > 0, remaining, countedWindowStart)
}
