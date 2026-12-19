import type { SpawnSyncReturns, spawnSync } from 'node:child_process'
import { expect, test, vi } from 'vitest'
import { runBoundedGitRemoteRead } from './git-remote-read.ts'

function fakeResult(
	partial: Partial<SpawnSyncReturns<string>>,
): SpawnSyncReturns<string> {
	return {
		pid: 1,
		output: [null, partial.stdout ?? '', partial.stderr ?? ''],
		stdout: partial.stdout ?? '',
		stderr: partial.stderr ?? '',
		status: partial.status ?? 0,
		signal: partial.signal ?? null,
		error: partial.error,
	}
}

test('runBoundedGitRemoteRead retries timeouts and transient failures until success', () => {
	const sleeps: Array<number> = []
	const spawn = vi
		.fn()
		.mockReturnValueOnce(
			fakeResult({
				status: null,
				signal: 'SIGKILL',
				error: Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' }),
			}),
		)
		.mockReturnValueOnce(fakeResult({ status: 128, stderr: 'network reset' }))
		.mockReturnValueOnce(
			fakeResult({ status: 0, stdout: 'a'.repeat(40) + '\trefs/heads/main\n' }),
		)

	const result = runBoundedGitRemoteRead({
		args: ['ls-remote', '--exit-code', 'origin', 'refs/heads/main'],
		acceptableExitCodes: [0, 2],
		timeoutMs: 15_000,
		maxAttempts: 3,
		retryDelayMs: 250,
		spawn: spawn as unknown as typeof spawnSync,
		sleep: (ms) => sleeps.push(ms),
	})

	expect(result.status).toBe(0)
	expect(spawn).toHaveBeenCalledTimes(3)
	expect(sleeps).toEqual([250, 500])
	expect(spawn.mock.calls[0]?.[2]).toMatchObject({
		timeout: 15_000,
		killSignal: 'SIGKILL',
	})
})

test('runBoundedGitRemoteRead does not retry definitive missing-ref status 2', () => {
	const sleeps: Array<number> = []
	const spawn = vi.fn().mockReturnValueOnce(fakeResult({ status: 2 }))

	const result = runBoundedGitRemoteRead({
		args: ['ls-remote', '--exit-code', 'origin', 'refs/heads/missing'],
		acceptableExitCodes: [0, 2],
		maxAttempts: 3,
		spawn: spawn as unknown as typeof spawnSync,
		sleep: (ms) => sleeps.push(ms),
	})

	expect(result.status).toBe(2)
	expect(spawn).toHaveBeenCalledTimes(1)
	expect(sleeps).toEqual([])
})
