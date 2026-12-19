import { spawnSync, type SpawnSyncReturns } from 'node:child_process'

export const defaultGitRemoteReadTimeoutMs = 30_000
export const defaultGitRemoteReadMaxAttempts = 3
export const defaultGitRemoteReadRetryDelayMs = 1_000

const sleepBuffer = new Int32Array(new SharedArrayBuffer(4))

function sleepSync(ms: number) {
	if (ms <= 0) return
	Atomics.wait(sleepBuffer, 0, 0, ms)
}

export type BoundedGitRemoteReadOptions = {
	args: Array<string>
	/** Exit statuses that represent a definitive (non-retryable) answer. */
	acceptableExitCodes?: Array<number>
	timeoutMs?: number
	maxAttempts?: number
	retryDelayMs?: number
	stdio?: ['ignore', 'pipe', 'inherit'] | ['ignore', 'pipe', 'pipe']
	spawn?: typeof spawnSync
	sleep?: (ms: number) => void
}

/**
 * Run a read-only remote git command (`ls-remote`, `fetch`) with a per-attempt
 * timeout and bounded retries so a stalled GitHub TCP connection fails fast
 * instead of hanging a deploy or freeze check for 5+ minutes.
 */
export function runBoundedGitRemoteRead(
	options: BoundedGitRemoteReadOptions,
): SpawnSyncReturns<string> {
	const timeoutMs = options.timeoutMs ?? defaultGitRemoteReadTimeoutMs
	const maxAttempts = Math.max(
		1,
		options.maxAttempts ?? defaultGitRemoteReadMaxAttempts,
	)
	const retryDelayMs = options.retryDelayMs ?? defaultGitRemoteReadRetryDelayMs
	const acceptable = new Set(options.acceptableExitCodes ?? [0])
	const runSpawn = options.spawn ?? spawnSync
	const wait = options.sleep ?? sleepSync

	let lastResult: SpawnSyncReturns<string> | undefined
	for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
		const result = runSpawn('git', options.args, {
			encoding: 'utf8',
			stdio: options.stdio ?? ['ignore', 'pipe', 'inherit'],
			timeout: timeoutMs,
			killSignal: 'SIGKILL',
			maxBuffer: 32 * 1024 * 1024,
		}) as SpawnSyncReturns<string>
		lastResult = result
		const timedOut =
			(result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT'
		if (!timedOut && result.status !== null && acceptable.has(result.status)) {
			return result
		}
		if (attempt < maxAttempts) {
			wait(retryDelayMs * attempt)
		}
	}
	return lastResult!
}
