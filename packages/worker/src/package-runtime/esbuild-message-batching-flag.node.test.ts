import { beforeEach, expect, test, vi } from 'vitest'
import {
	resetExecuteBundleMessageBatchingFlagCache,
	shouldBatchExecuteBundleMessages,
} from './esbuild-message-batching-flag.ts'

type FlagRow = {
	enabled: number | null
	rollout_percent: number | null
	audience: string | null
	org_enabled: number | null
}

function createFlagDatabase(read: () => Promise<FlagRow | null>) {
	const first = vi.fn(read)
	const bind = vi.fn((..._values: Array<unknown>) => ({ first }))
	const database = {
		prepare: () => ({ bind }),
	} as unknown as D1Database
	return { database, first, bind }
}

beforeEach(() => {
	resetExecuteBundleMessageBatchingFlagCache()
})

test('off without a flag row, and the read names the flag and the org', async () => {
	const { database, bind } = createFlagDatabase(async () => null)
	expect(
		await shouldBatchExecuteBundleMessages({
			env: { APP_DB: database },
			orgId: 'org-a',
		}),
	).toBe(false)
	expect(bind).toHaveBeenCalledWith('execute-bundle-message-batching', 'org-a')
})

test('on with the global row on, and off again when it is turned off', async () => {
	let enabled = 1
	const { database } = createFlagDatabase(async () => ({
		enabled,
		rollout_percent: null,
		audience: null,
		org_enabled: null,
	}))
	const env = { APP_DB: database }
	expect(
		await shouldBatchExecuteBundleMessages({ env, orgId: 'org-a', now: 0 }),
	).toBe(true)
	enabled = 0
	expect(
		await shouldBatchExecuteBundleMessages({
			env,
			orgId: 'org-a',
			now: 30_001,
		}),
	).toBe(false)
})

test('an org override turns it on for that org alone', async () => {
	const { database } = createFlagDatabase(async () => ({
		enabled: null,
		rollout_percent: null,
		audience: null,
		org_enabled: 1,
	}))
	expect(
		await shouldBatchExecuteBundleMessages({
			env: { APP_DB: database },
			orgId: 'org-a',
		}),
	).toBe(true)
})

test('reads the flag once per org every 30 seconds', async () => {
	const { database, first } = createFlagDatabase(async () => null)
	const env = { APP_DB: database }
	await shouldBatchExecuteBundleMessages({ env, orgId: 'org-a', now: 0 })
	await shouldBatchExecuteBundleMessages({ env, orgId: 'org-a', now: 29_999 })
	expect(first).toHaveBeenCalledTimes(1)
	await shouldBatchExecuteBundleMessages({ env, orgId: 'org-b', now: 29_999 })
	expect(first).toHaveBeenCalledTimes(2)
	await shouldBatchExecuteBundleMessages({ env, orgId: 'org-a', now: 30_000 })
	expect(first).toHaveBeenCalledTimes(3)
})

test('off when the read fails, when there is no database and when there is no org', async () => {
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
	const { database, first } = createFlagDatabase(async () => {
		throw new Error('D1 is unavailable')
	})
	expect(
		await shouldBatchExecuteBundleMessages({
			env: { APP_DB: database },
			orgId: 'org-a',
		}),
	).toBe(false)
	expect(warn).toHaveBeenCalledTimes(1)
	expect(
		await shouldBatchExecuteBundleMessages({ env: {}, orgId: 'org-a' }),
	).toBe(false)
	expect(
		await shouldBatchExecuteBundleMessages({
			env: { APP_DB: database },
			orgId: '',
		}),
	).toBe(false)
	expect(first).toHaveBeenCalledTimes(1)
	warn.mockRestore()
})

test('off when the read is slower than two seconds', async () => {
	vi.useFakeTimers()
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
	try {
		const { database } = createFlagDatabase(() => new Promise(() => {}))
		const result = shouldBatchExecuteBundleMessages({
			env: { APP_DB: database },
			orgId: 'org-a',
		})
		await vi.advanceTimersByTimeAsync(2_000)
		expect(await result).toBe(false)
	} finally {
		warn.mockRestore()
		vi.useRealTimers()
	}
})
