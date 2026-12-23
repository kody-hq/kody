import { expect, test, vi } from 'vitest'
import {
	classifyRetryableD1Error,
	isBareRetryableD1LockSentryEvent,
	isRetryableD1StorageUnavailabilityError,
	readD1RetryAttempts,
	runD1WithRetry,
	isBrowserRetryableD1LockSentryEvent,
	transientDatabaseUnavailableMessage,
} from './d1-retry.ts'

function exceptionEvent(...values: Array<string>) {
	return {
		exception: {
			values: values.map((value) => ({ type: 'Error', value })),
		},
	}
}

test('isBareRetryableD1LockSentryEvent drops bare export locks and keeps wrappers', () => {
	expect(
		isBareRetryableD1LockSentryEvent(
			exceptionEvent('D1_ERROR: Currently processing a long-running export.'),
		),
	).toBe(true)
	expect(
		isBareRetryableD1LockSentryEvent(
			exceptionEvent(transientDatabaseUnavailableMessage),
		),
	).toBe(false)
	expect(
		isBareRetryableD1LockSentryEvent(
			exceptionEvent(
				'serveMcp could not recover after retries',
				'D1_ERROR: Currently processing a long-running export.',
			),
		),
	).toBe(false)
})

test('isBrowserRetryableD1LockSentryEvent also drops remapped storage-unavailable messages', () => {
	expect(
		isBrowserRetryableD1LockSentryEvent(
			exceptionEvent('D1_ERROR: Currently processing a long-running export.'),
		),
	).toBe(true)
	expect(
		isBrowserRetryableD1LockSentryEvent(
			exceptionEvent(transientDatabaseUnavailableMessage),
		),
	).toBe(true)
	expect(
		isBrowserRetryableD1LockSentryEvent(
			exceptionEvent(`Error: ${transientDatabaseUnavailableMessage}`),
		),
	).toBe(true)
	expect(
		isBrowserRetryableD1LockSentryEvent(
			exceptionEvent(
				transientDatabaseUnavailableMessage,
				'D1_ERROR: Currently processing a long-running export.',
			),
		),
	).toBe(true)
	expect(
		isBrowserRetryableD1LockSentryEvent(
			exceptionEvent(
				'Package page failed',
				transientDatabaseUnavailableMessage,
			),
		),
	).toBe(false)
})

test('classifyRetryableD1Error names the D1 kind and ignores query mistakes', () => {
	expect(
		classifyRetryableD1Error(
			new Error('wrapped', {
				cause: new Error(
					'D1_ERROR: Currently processing a long-running export',
				),
			}),
		),
	).toBe('export')
	expect(classifyRetryableD1Error(new Error('D1_ERROR: SQLITE_BUSY'))).toBe(
		'lock',
	)
	expect(
		classifyRetryableD1Error(new Error('internal error; reference = abc123')),
	).toBe('internal')
	expect(
		classifyRetryableD1Error(
			new Error('Durable Object reset because its code was updated.'),
		),
	).toBe('do_reset')
	expect(
		classifyRetryableD1Error(
			new Error(
				'D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.',
			),
		),
	).toBe('overloaded')
	expect(
		classifyRetryableD1Error(
			new Error('D1_ERROR: no such table: missing: SQLITE_ERROR'),
		),
	).toBeNull()
})

test('a D1 DB storage timeout reset is retried as D1 storage unavailability', async () => {
	const message =
		'D1_ERROR: D1 DB storage operation exceeded timeout which caused object to be reset.'
	const cause = new Error(message)
	const operation = vi
		.fn()
		.mockRejectedValueOnce(cause)
		.mockResolvedValueOnce('ok')
	const wrapped = new Error('query failed', { cause })

	expect(isRetryableD1StorageUnavailabilityError(wrapped)).toBe(true)
	expect(classifyRetryableD1Error(wrapped)).toBe('do_reset')
	await expect(
		runD1WithRetry(operation, { maxAttempts: 2, baseDelayMs: 0 }),
	).resolves.toBe('ok')
	expect(operation).toHaveBeenCalledTimes(2)

	const lookalike = new Error(`query failed: ${message}`)
	expect(isRetryableD1StorageUnavailabilityError(lookalike)).toBe(false)
	expect(classifyRetryableD1Error(lookalike)).toBeNull()
})

test('readD1RetryAttempts reports how many tries runD1WithRetry made', async () => {
	const busy = new Error('D1_ERROR: SQLITE_BUSY')
	const thrown = await runD1WithRetry(
		async () => {
			throw busy
		},
		{ maxAttempts: 3, baseDelayMs: 0 },
	).catch((error: unknown) => error)
	expect(thrown).toBe(busy)
	expect(readD1RetryAttempts(new Error('outer', { cause: busy }))).toBe(3)

	const badSql = new Error('D1_ERROR: near "SELEC": syntax error')
	await runD1WithRetry(async () => {
		throw badSql
	}).catch(() => undefined)
	expect(readD1RetryAttempts(badSql)).toBeNull()
})

test('runD1WithRetry jitter keeps each backoff within its upper half', async () => {
	vi.useFakeTimers()
	const random = vi.spyOn(Math, 'random').mockReturnValue(0)
	try {
		let attempts = 0
		const result = runD1WithRetry(
			async () => {
				attempts += 1
				if (attempts < 3) throw new Error('D1_ERROR: SQLITE_BUSY')
				return 'ok'
			},
			{ maxAttempts: 3, baseDelayMs: 100, jitter: true },
		)
		await vi.advanceTimersByTimeAsync(49)
		expect(attempts).toBe(1)
		await vi.advanceTimersByTimeAsync(1)
		expect(attempts).toBe(2)
		await vi.advanceTimersByTimeAsync(100)
		await expect(result).resolves.toBe('ok')
		expect(attempts).toBe(3)
	} finally {
		random.mockRestore()
		vi.useRealTimers()
	}
})

const accountOverloaded =
	'D1_ERROR: Your account is generating too much load on D1 DBs. Please back off and try again later.'

test('account-level D1 load throttle is an overloaded blip and similar wording is not', () => {
	for (const message of [
		accountOverloaded,
		`Error: ${accountOverloaded}`,
		'Your account is generating too much load on D1 DBs. Please back off and try again later',
	]) {
		expect(classifyRetryableD1Error(new Error(message))).toBe('overloaded')
		expect(isBareRetryableD1LockSentryEvent(exceptionEvent(message))).toBe(true)
	}
	for (const message of [
		'Your account is generating too much load. Please back off and try again later.',
		'Your account is generating too much load on R2. Please back off and try again later.',
		`sync failed: ${accountOverloaded}`,
		'Please back off and try again later.',
	]) {
		expect(classifyRetryableD1Error(new Error(message))).toBeNull()
		expect(isBareRetryableD1LockSentryEvent(exceptionEvent(message))).toBe(
			false,
		)
	}
})

test('runD1WithRetry backs off the account load throttle with jitter, then succeeds', async () => {
	vi.useFakeTimers()
	const random = vi.spyOn(Math, 'random').mockReturnValue(0)
	try {
		let attempts = 0
		const result = runD1WithRetry(
			async () => {
				attempts += 1
				if (attempts < 3) throw new Error(accountOverloaded)
				return 'ok'
			},
			{ maxAttempts: 3, baseDelayMs: 100 },
		)
		await vi.advanceTimersByTimeAsync(49)
		expect(attempts).toBe(1)
		await vi.advanceTimersByTimeAsync(1)
		expect(attempts).toBe(2)
		await vi.advanceTimersByTimeAsync(100)
		await expect(result).resolves.toBe('ok')
		expect(attempts).toBe(3)
	} finally {
		random.mockRestore()
		vi.useRealTimers()
	}
})

test('runD1WithRetry surfaces a persistent account load throttle after bounded attempts', async () => {
	const throttled = new Error(accountOverloaded)
	let attempts = 0
	const thrown = await runD1WithRetry(
		async () => {
			attempts += 1
			throw throttled
		},
		{ maxAttempts: 4, baseDelayMs: 0 },
	).catch((error: unknown) => error)
	expect(thrown).toBe(throttled)
	expect(attempts).toBe(4)
	expect(readD1RetryAttempts(throttled)).toBe(4)

	const lookalike = new Error(
		'Your account is generating too much load on R2. Please back off and try again later.',
	)
	let lookalikeAttempts = 0
	await runD1WithRetry(async () => {
		lookalikeAttempts += 1
		throw lookalike
	}).catch(() => undefined)
	expect(lookalikeAttempts).toBe(1)
})
