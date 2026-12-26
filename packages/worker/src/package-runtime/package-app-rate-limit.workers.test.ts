import { env } from 'cloudflare:workers'
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { expect, test, vi } from 'vitest'
import {
	checkPackageAppRateLimit,
	packageAppRateLimitBucketName,
} from './package-app-rate-limit.ts'

const buckets = env.PACKAGE_APP_RATE_LIMIT_BUCKET

test('edge opt-in uses a native profile without a bucket and scopes it by package', async () => {
	const packageId = `package-${crypto.randomUUID()}`
	const counts = new Map<string, number>()
	const limit = vi.fn(async ({ key }: { key: string }) => {
		const count = (counts.get(key) ?? 0) + 1
		counts.set(key, count)
		return { success: count <= 7 }
	})
	const options = {
		buckets: {
			getByName() {
				throw new Error('unexpected Durable Object call')
			},
		} as unknown as typeof buckets,
		edge: { PACKAGE_APP_EDGE_RATE_LIMIT_7_60: { limit } },
		packageId,
		key: 'private-user-key',
		limit: 7,
		windowSeconds: 60,
		nowMilliseconds: 1000,
	}
	for (let i = 0; i < 7; i++) {
		await expect(checkPackageAppRateLimit(options)).resolves.toEqual({
			allowed: true,
			remaining: 0,
			resetAt: new Date(61_000).toISOString(),
			retryAfterSeconds: null,
		})
	}
	await expect(checkPackageAppRateLimit(options)).resolves.toMatchObject({
		allowed: false,
		retryAfterSeconds: 60,
	})
	await expect(
		checkPackageAppRateLimit({ ...options, packageId: `${packageId}-b` }),
	).resolves.toMatchObject({ allowed: true })
	expect(limit).toHaveBeenCalledTimes(9)
	expect(limit.mock.calls[0]?.[0].key).not.toContain(options.key)
})

test('edge opt-in falls back for an unsupported profile or missing binding', async () => {
	const options = {
		buckets,
		packageId: `package-${crypto.randomUUID()}`,
		key: 'private-user-key',
		windowSeconds: 60,
	}
	for (const input of [
		{
			...options,
			edge: { PACKAGE_APP_EDGE_RATE_LIMIT_7_60: { limit: vi.fn() } },
			limit: 1,
		},
		{ ...options, edge: {}, key: 'missing-binding', limit: 7 },
	]) {
		await expect(checkPackageAppRateLimit(input)).resolves.toMatchObject({
			allowed: true,
			remaining: input.limit - 1,
		})
	}
})

test('package app rate limit enforces a fixed window and resets at its boundary', async () => {
	// A window that starts in the future, so its end-of-window alarm cannot
	// fire during the test.
	const windowStart = (Math.floor(Date.now() / 60_000) + 1) * 60_000
	const iso = (ms: number) => new Date(ms).toISOString()
	const options = {
		buckets,
		packageId: `package-${crypto.randomUUID()}`,
		key: 'export-task',
		limit: 2,
		windowSeconds: 60,
		nowMilliseconds: windowStart + 1,
	}

	await expect(checkPackageAppRateLimit(options)).resolves.toMatchObject({
		allowed: true,
		remaining: 1,
		resetAt: iso(windowStart + 60_000),
	})
	await expect(checkPackageAppRateLimit(options)).resolves.toMatchObject({
		allowed: true,
		remaining: 0,
	})
	await expect(checkPackageAppRateLimit(options)).resolves.toEqual({
		allowed: false,
		remaining: 0,
		resetAt: iso(windowStart + 60_000),
		retryAfterSeconds: 60,
	})
	await expect(
		checkPackageAppRateLimit({
			...options,
			nowMilliseconds: windowStart + 60_000,
		}),
	).resolves.toEqual({
		allowed: true,
		remaining: 1,
		resetAt: iso(windowStart + 120_000),
		retryAfterSeconds: null,
	})
})

test('package app rate limits isolate package ids and name buckets by a hash of the key', async () => {
	const packageId = `package-${crypto.randomUUID()}`
	const options = {
		buckets,
		packageId,
		key: 'private-user-key',
		limit: 1,
		windowSeconds: 60,
		nowMilliseconds: Date.now(),
	}

	await expect(checkPackageAppRateLimit(options)).resolves.toMatchObject({
		allowed: true,
	})
	await expect(
		checkPackageAppRateLimit({ ...options, packageId: `${packageId}-b` }),
	).resolves.toMatchObject({ allowed: true })
	await expect(checkPackageAppRateLimit(options)).resolves.toMatchObject({
		allowed: false,
	})
	const name = await packageAppRateLimitBucketName(
		packageId,
		'private-user-key',
		60,
	)
	expect(name).not.toContain('private-user-key')
	expect(name).toMatch(new RegExp(`^${packageId}:60:[0-9a-f]{64}$`))
})

test('package app rate limit counts live in the bucket Durable Object with an alarm at the window end', async () => {
	const packageId = `package-${crypto.randomUUID()}`
	const windowStart = (Math.floor(Date.now() / 60_000) + 1) * 60_000
	const options = {
		buckets,
		packageId,
		key: 'visitor',
		limit: 5,
		windowSeconds: 60,
		nowMilliseconds: windowStart + 1,
	}
	await checkPackageAppRateLimit(options)
	await checkPackageAppRateLimit(options)
	const stub = buckets.getByName(
		await packageAppRateLimitBucketName(packageId, 'visitor', 60),
	)

	const stored = await runInDurableObject(stub, async (_instance, state) => ({
		window: state.storage.kv.get<{ count: number }>('window'),
		alarm: await state.storage.getAlarm(),
	}))
	expect(stored.window?.count).toBe(2)
	expect(stored.alarm).toBe(windowStart + 60_000)
})

test('package app rate limit buckets keep their count until the window ends', async () => {
	const packageId = `package-${crypto.randomUUID()}`
	// A past alarm can fire on its own before runDurableObjectAlarm claims it.
	// Keep the real alarm in the future and advance the bucket's clock instead.
	const windowStart = (Math.floor(Date.now() / 60_000) + 1) * 60_000
	const resetAt = windowStart + 60_000
	await checkPackageAppRateLimit({
		buckets,
		packageId,
		key: 'visitor',
		limit: 5,
		windowSeconds: 60,
		nowMilliseconds: windowStart + 1,
	})
	const stub = buckets.getByName(
		await packageAppRateLimitBucketName(packageId, 'visitor', 60),
	)
	const readWindow = () =>
		runInDurableObject(stub, (_instance, state) =>
			state.storage.kv.get('window'),
		)

	using clock = vi.spyOn(Date, 'now').mockReturnValue(resetAt - 1)
	expect(await runDurableObjectAlarm(stub)).toBe(true)
	await expect(readWindow()).resolves.toMatchObject({ count: 1 })

	clock.mockReturnValue(resetAt)
	expect(await runDurableObjectAlarm(stub)).toBe(true)
	await expect(readWindow()).resolves.toBeUndefined()
})

test('package app rate limits validate the documented bounds', async () => {
	const base = {
		buckets,
		packageId: 'package-a',
		key: 'task',
		limit: 1,
		windowSeconds: 60,
	}

	for (const invalid of [
		{ limit: 0 },
		{ limit: 1_000_001 },
		{ windowSeconds: 0 },
		{ windowSeconds: 86_401 },
		{ key: 'x'.repeat(257) },
	]) {
		await expect(
			checkPackageAppRateLimit({ ...base, ...invalid }),
		).rejects.toThrow('appRateLimit received invalid arguments.')
	}
})

test('package app rate limits spend a leased share of the window without a Durable Object call per check', async () => {
	const packageId = `package-${crypto.randomUUID()}`
	const windowStart = (Math.floor(Date.now() / 60_000) + 1) * 60_000
	const options = {
		buckets,
		packageId,
		key: 'reader',
		limit: 160,
		windowSeconds: 60,
		nowMilliseconds: windowStart + 1,
	}
	const stub = buckets.getByName(
		await packageAppRateLimitBucketName(packageId, 'reader', 60),
	)
	const storedCount = () =>
		runInDurableObject(
			stub,
			(_instance, state) =>
				state.storage.kv.get<{ count: number }>('window')?.count,
		)

	for (let index = 0; index < 10; index++) {
		await expect(checkPackageAppRateLimit(options)).resolves.toMatchObject({
			allowed: true,
			remaining: 159 - index,
		})
	}
	expect(await storedCount()).toBe(10)

	await expect(checkPackageAppRateLimit(options)).resolves.toMatchObject({
		allowed: true,
		remaining: 149,
	})
	expect(await storedCount()).toBe(19)

	await expect(
		checkPackageAppRateLimit({ ...options, limit: 19 }),
	).resolves.toMatchObject({ allowed: false, remaining: 0 })
})

test('package app rate limits keep every token leased by overlapping checks in one isolate', async () => {
	const packageId = `package-${crypto.randomUUID()}`
	const windowStart = (Math.floor(Date.now() / 60_000) + 1) * 60_000
	const options = {
		buckets,
		packageId,
		key: 'burst',
		limit: 160,
		windowSeconds: 60,
		nowMilliseconds: windowStart + 1,
	}
	const stub = buckets.getByName(
		await packageAppRateLimitBucketName(packageId, 'burst', 60),
	)

	await Promise.all([
		checkPackageAppRateLimit(options),
		checkPackageAppRateLimit(options),
	])
	for (let index = 0; index < 17; index++) {
		await expect(checkPackageAppRateLimit(options)).resolves.toMatchObject({
			allowed: true,
		})
	}
	await expect(
		runInDurableObject(
			stub,
			(_instance, state) =>
				state.storage.kv.get<{ count: number }>('window')?.count,
		),
	).resolves.toBe(19)
})
