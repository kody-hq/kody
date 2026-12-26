import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
	resetExecuteBundleMessageBatchingFlagCache,
	shouldBatchExecuteBundleMessages,
	shouldBatchPublishBundleMessages,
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

afterEach(() => {
	vi.useRealTimers()
})

/** Ask at a time on the clock the cache reads. */
async function askAt(
	time: number,
	env: { APP_DB?: D1Database },
	orgId: string,
) {
	vi.useFakeTimers({ toFake: ['Date'] })
	vi.setSystemTime(time)
	return await shouldBatchExecuteBundleMessages({ env, orgId })
}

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
	expect(await askAt(0, env, 'org-a')).toBe(true)
	enabled = 0
	expect(await askAt(30_001, env, 'org-a')).toBe(false)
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

test('audience is ignored: a global row limited to experiment opt-in still turns it on', async () => {
	const { database } = createFlagDatabase(async () => ({
		enabled: 1,
		rollout_percent: null,
		audience: 'experiments_opt_in',
		org_enabled: null,
	}))
	expect(
		await shouldBatchExecuteBundleMessages({
			env: { APP_DB: database },
			orgId: 'org-a',
		}),
	).toBe(true)
})

test('a global row that is off wins over an org override that is on', async () => {
	const { database } = createFlagDatabase(async () => ({
		enabled: 0,
		rollout_percent: null,
		audience: null,
		org_enabled: 1,
	}))
	expect(
		await shouldBatchExecuteBundleMessages({
			env: { APP_DB: database },
			orgId: 'org-a',
		}),
	).toBe(false)
})

test('an org override that is off wins over a global row that is on', async () => {
	const { database } = createFlagDatabase(async () => ({
		enabled: 1,
		rollout_percent: null,
		audience: null,
		org_enabled: 0,
	}))
	expect(
		await shouldBatchExecuteBundleMessages({
			env: { APP_DB: database },
			orgId: 'org-a',
		}),
	).toBe(false)
})

test('a rollout percent of zero is off and of one hundred is on', async () => {
	let rolloutPercent = 0
	const { database } = createFlagDatabase(async () => ({
		enabled: 1,
		rollout_percent: rolloutPercent,
		audience: null,
		org_enabled: null,
	}))
	const env = { APP_DB: database }
	expect(await askAt(0, env, 'org-a')).toBe(false)
	rolloutPercent = 100
	expect(await askAt(0, env, 'org-b')).toBe(true)
})

test('calls for one org that overlap share one read', async () => {
	let answer: (row: FlagRow | null) => void = () => {}
	const { database, first } = createFlagDatabase(
		() => new Promise<FlagRow | null>((resolve) => (answer = resolve)),
	)
	const env = { APP_DB: database }
	const calls = [
		askAt(0, env, 'org-a'),
		askAt(1, env, 'org-a'),
		askAt(2, env, 'org-a'),
	]
	await vi.waitFor(() => expect(first).toHaveBeenCalled())
	await new Promise((resolve) => setTimeout(resolve, 5))
	expect(first).toHaveBeenCalledTimes(1)
	answer({
		enabled: 1,
		rollout_percent: null,
		audience: null,
		org_enabled: null,
	})
	expect(await Promise.all(calls)).toEqual([true, true, true])
	// The shared answer is cached from when its read began.
	await askAt(29_999, env, 'org-a')
	expect(first).toHaveBeenCalledTimes(1)
	const later = askAt(30_000, env, 'org-a')
	await vi.waitFor(() => expect(first).toHaveBeenCalledTimes(2))
	answer(null)
	expect(await later).toBe(false)
})

test('calls that overlap a failed read are all off, and that answer is kept for 30 seconds', async () => {
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
	let fail: (error: Error) => void = () => {}
	const { database, first } = createFlagDatabase(
		() => new Promise<FlagRow | null>((_resolve, reject) => (fail = reject)),
	)
	const env = { APP_DB: database }
	const calls = [askAt(0, env, 'org-a'), askAt(0, env, 'org-a')]
	await vi.waitFor(() => expect(first).toHaveBeenCalled())
	fail(new Error('D1 is unavailable'))
	expect(await Promise.all(calls)).toEqual([false, false])
	expect(first).toHaveBeenCalledTimes(1)
	expect(warn).toHaveBeenCalledTimes(1)
	// The failed read is off, and off is cached like any other answer.
	expect(await askAt(29_999, env, 'org-a')).toBe(false)
	expect(first).toHaveBeenCalledTimes(1)
	// After 30 seconds the next call reads again.
	const later = askAt(30_000, env, 'org-a')
	await vi.waitFor(() => expect(first).toHaveBeenCalledTimes(2))
	fail(new Error('D1 is unavailable'))
	expect(await later).toBe(false)
	expect(warn).toHaveBeenCalledTimes(2)
	warn.mockRestore()
})

test('the cache holds 256 orgs: one more drops the oldest, which is read again', async () => {
	const { database, first } = createFlagDatabase(async () => null)
	const env = { APP_DB: database }
	for (let index = 0; index < 257; index += 1) {
		await askAt(0, env, `org-${index}`)
	}
	expect(first).toHaveBeenCalledTimes(257)
	await askAt(1, env, 'org-256')
	expect(first).toHaveBeenCalledTimes(257)
	await askAt(1, env, 'org-0')
	expect(first).toHaveBeenCalledTimes(258)
})

test('reads the flag once per org every 30 seconds', async () => {
	const { database, first } = createFlagDatabase(async () => null)
	const env = { APP_DB: database }
	await askAt(0, env, 'org-a')
	await askAt(29_999, env, 'org-a')
	expect(first).toHaveBeenCalledTimes(1)
	await askAt(29_999, env, 'org-b')
	expect(first).toHaveBeenCalledTimes(2)
	await askAt(30_000, env, 'org-a')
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

test('the publish flag reads its own key and keeps its own answer for an org', async () => {
	const keysRead: Array<unknown> = []
	const { database, first, bind } = createFlagDatabase(async () => ({
		// On for the publish flag only.
		enabled: keysRead.at(-1) === 'publish-bundle-message-batching' ? 1 : 0,
		rollout_percent: null,
		audience: null,
		org_enabled: null,
	}))
	bind.mockImplementation((...values: Array<unknown>) => {
		keysRead.push(values[0])
		return { first }
	})
	const env = { APP_DB: database }
	expect(await shouldBatchExecuteBundleMessages({ env, orgId: 'org-a' })).toBe(
		false,
	)
	expect(await shouldBatchPublishBundleMessages({ env, orgId: 'org-a' })).toBe(
		true,
	)
	expect(bind).toHaveBeenLastCalledWith(
		'publish-bundle-message-batching',
		'org-a',
	)
	// Each answer is cached under its own flag: neither is read again, and
	// neither is given out for the other.
	expect(await shouldBatchExecuteBundleMessages({ env, orgId: 'org-a' })).toBe(
		false,
	)
	expect(await shouldBatchPublishBundleMessages({ env, orgId: 'org-a' })).toBe(
		true,
	)
	expect(first).toHaveBeenCalledTimes(2)
})

test('the publish flag is off when the read fails, when there is no database and when there is no org', async () => {
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
	const { database, first } = createFlagDatabase(async () => {
		throw new Error('D1 is unavailable')
	})
	expect(
		await shouldBatchPublishBundleMessages({
			env: { APP_DB: database },
			orgId: 'org-a',
		}),
	).toBe(false)
	expect(warn).toHaveBeenCalledWith(
		'publish-bundle-message-batching-flag-read-failed',
		{ error: 'D1 is unavailable' },
	)
	expect(
		await shouldBatchPublishBundleMessages({ env: {}, orgId: 'org-a' }),
	).toBe(false)
	expect(
		await shouldBatchPublishBundleMessages({
			env: { APP_DB: database },
			orgId: '',
		}),
	).toBe(false)
	expect(first).toHaveBeenCalledTimes(1)
	warn.mockRestore()
})

test('the publish flag is off when the read is slower than two seconds', async () => {
	vi.useFakeTimers()
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
	try {
		const { database } = createFlagDatabase(() => new Promise(() => {}))
		const result = shouldBatchPublishBundleMessages({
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
