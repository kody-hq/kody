import { expect, test, vi } from 'vitest'
import {
	isRetryableCloudflareFailure,
	isRetryableD1MigrationFailure,
	isRetryableWranglerDeployFailure,
	runWranglerDeployWithRetry,
	wranglerD1MigrationsRetryBaseDelayMs,
	wranglerD1MigrationsRetryMaxAttempts,
	type WranglerDeployRun,
} from './retry-classifiers.ts'

const d1Overload =
	'D1 DB is overloaded. Too many resources consumed within a 10 second window. [code: 7429]'

function applyMigrations(
	run: WranglerDeployRun,
	sleep: (ms: number) => Promise<void>,
) {
	return runWranglerDeployWithRetry({
		command: 'wrangler',
		args: ['d1', 'migrations', 'apply', 'APP_DB', '--remote'],
		maxAttempts: wranglerD1MigrationsRetryMaxAttempts,
		baseDelayMs: wranglerD1MigrationsRetryBaseDelayMs,
		isRetryable: isRetryableD1MigrationFailure,
		run,
		sleep,
		log: () => {},
	})
}

test('D1 migrations retry overload after ten seconds without widening Worker retries', async () => {
	const run = vi
		.fn<WranglerDeployRun>()
		.mockReturnValueOnce({ status: 1, output: d1Overload, errorMessage: '' })
		.mockReturnValueOnce({ status: 0, output: '', errorMessage: '' })
	const sleep = vi.fn(async () => {})

	expect((await applyMigrations(run, sleep)).status).toBe(0)
	expect(run).toHaveBeenCalledTimes(2)
	expect(sleep.mock.calls).toEqual([[10_000]])
	expect(isRetryableWranglerDeployFailure(d1Overload)).toBe(false)
	expect(isRetryableCloudflareFailure(d1Overload)).toBe(false)
})

test.each([
	'Authentication error [code: 10000]',
	'near "CREATE": syntax error: SQLITE_ERROR',
	'no such table: accounts: SQLITE_ERROR',
])('D1 migrations fail immediately on %s', async (output) => {
	const run = vi.fn(() => ({ status: 1, output, errorMessage: '' }))
	const sleep = vi.fn(async () => {})

	expect(await applyMigrations(run, sleep)).toMatchObject({ status: 1, output })
	expect(run).toHaveBeenCalledOnce()
	expect(sleep).not.toHaveBeenCalled()
})
