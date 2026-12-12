import { env } from 'cloudflare:workers'
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { expect, test } from 'vitest'
import {
	checkPackageAppRateLimit,
	packageAppRateLimitBucketName,
	packageAppRateLimitStorageName,
	type PackageAppRateLimitTake,
} from './package-app-rate-limit.ts'

const getBucket = (name: string) =>
	env.STORAGE_RUNNER.getByName(packageAppRateLimitStorageName(name))
const take = (name: string, input: PackageAppRateLimitTake) =>
	getBucket(name).takePackageAppRateLimit(input)

test('package app rate limit enforces a fixed window and resets at its boundary', async () => {
	// A window that starts in the future, so its end-of-window alarm cannot
	// fire during the test.
	const windowStart = (Math.floor(Date.now() / 60_000) + 1) * 60_000
	const iso = (ms: number) => new Date(ms).toISOString()
	const options = {
		take,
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
		take,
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

test('package app rate limit reports local and bucket acquisitions without changing its result', async () => {
	const observed: Array<string> = []
	const options = {
		take,
		packageId: `package-${crypto.randomUUID()}`,
		key: 'visitor',
		limit: 32,
		windowSeconds: 60,
		nowMilliseconds: Date.now(),
		onLease: (lease: string) => observed.push(lease),
	}
	const first = await checkPackageAppRateLimit(options)
	const second = await checkPackageAppRateLimit(options)
	expect(first).toEqual({
		allowed: true,
		remaining: 31,
		resetAt: expect.any(String),
		retryAfterSeconds: null,
	})
	expect(second).toEqual({ ...first, remaining: 30 })
	expect(observed).toEqual(['miss', 'hit'])
})

test('package app rate limit counts live in the bucket Durable Object with an alarm at the window end', async () => {
	const packageId = `package-${crypto.randomUUID()}`
	const windowStart = (Math.floor(Date.now() / 60_000) + 1) * 60_000
	const options = {
		take,
		packageId,
		key: 'visitor',
		limit: 5,
		windowSeconds: 60,
		nowMilliseconds: windowStart + 1,
	}
	await checkPackageAppRateLimit(options)
	await checkPackageAppRateLimit(options)
	const stub = getBucket(
		await packageAppRateLimitBucketName(packageId, 'visitor', 60),
	)

	const stored = await runInDurableObject(stub, async (_instance, state) => ({
		window: state.storage.kv.get<{ count: number }>('window'),
		alarm: await state.storage.getAlarm(),
	}))
	expect(stored.window?.count).toBe(2)
	expect(stored.alarm).toBe(windowStart + 60_000)
})

test('package app rate limit buckets delete their count once the window has ended', async () => {
	const packageId = `package-${crypto.randomUUID()}`
	await checkPackageAppRateLimit({
		take,
		packageId,
		key: 'visitor',
		limit: 5,
		windowSeconds: 60,
		nowMilliseconds: Date.now() - 120_000,
	})
	const stub = getBucket(
		await packageAppRateLimitBucketName(packageId, 'visitor', 60),
	)

	await runInDurableObject(stub, async (_instance, state) => {
		await state.storage.setAlarm(Date.now() + 60_000)
	})
	await runDurableObjectAlarm(stub)
	await expect(
		runInDurableObject(stub, (_instance, state) =>
			state.storage.kv.get('window'),
		),
	).resolves.toBeUndefined()
})

test('limiter storage and expiry cannot operate on a package storage bucket', async () => {
	const stub = env.STORAGE_RUNNER.getByName(
		JSON.stringify(['org-example', `package:${crypto.randomUUID()}`]),
	)
	await stub.setValue({ key: 'window', value: 'app data' })
	await runInDurableObject(stub, async (instance) => {
		await expect(
			instance.takePackageAppRateLimit({
				limit: 5,
				windowStart: 0,
				resetAtMs: 1000,
			}),
		).rejects.toThrow('Expected a package app rate limit bucket.')
		await instance.alarm()
	})
	await expect(stub.getValue({ key: 'window' })).resolves.toEqual({
		key: 'window',
		value: 'app data',
	})
})

test('package app rate limits validate the documented bounds', async () => {
	const base = {
		take,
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
		take,
		packageId,
		key: 'reader',
		limit: 160,
		windowSeconds: 60,
		nowMilliseconds: windowStart + 1,
	}
	const stub = getBucket(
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
		take,
		packageId,
		key: 'burst',
		limit: 160,
		windowSeconds: 60,
		nowMilliseconds: windowStart + 1,
	}
	const stub = getBucket(
		await packageAppRateLimitBucketName(packageId, 'burst', 60),
	)

	const overlapping = await Promise.all([
		checkPackageAppRateLimit(options),
		checkPackageAppRateLimit(options),
	])
	expect(overlapping.map(({ remaining }) => remaining).sort()).toEqual([
		158, 159,
	])
	await expect(
		runInDurableObject(
			stub,
			(_instance, state) =>
				state.storage.kv.get<{ count: number }>('window')?.count,
		),
	).resolves.toBe(10)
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
