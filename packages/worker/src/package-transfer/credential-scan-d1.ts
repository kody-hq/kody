import { classifyRetryableD1Error, runD1WithRetry } from '#worker/d1-retry.ts'
import { formatErrorCauseChain } from '@kody-internal/shared/error-message.ts'

export function createCredentialScanD1(db: D1Database) {
	let backoffLeftMs = 24_000
	let lastFailure: { error: string; kind: string } | undefined
	let remainingMs: (() => number) | undefined
	let signal: AbortSignal | undefined
	const retry = async <T>(work: () => Promise<T>) => {
		const remaining = remainingMs
		const abort = signal
		let lastError: unknown
		try {
			return await runD1WithRetry(
				async () => {
					abort?.throwIfAborted()
					if (
						(abort || lastError !== undefined) &&
						(remaining?.() ?? Infinity) <= 0
					)
						throw (
							lastError ??
							new Error('Credential scan D1 read deadline exceeded')
						)
					try {
						return await work()
					} catch (error) {
						lastError = error
						throw error
					}
				},
				{
					maxAttempts: 6,
					baseDelayMs: 700,
					jitter: true,
					onRetry(delayMs) {
						abort?.throwIfAborted()
						if (
							delayMs > backoffLeftMs ||
							delayMs >= (remaining?.() ?? Infinity)
						)
							throw lastError
						backoffLeftMs -= delayMs
					},
				},
			)
		} catch (error) {
			const kind = classifyRetryableD1Error(error)
			if (kind) lastFailure ??= { error: formatErrorCauseChain(error), kind }
			throw error
		}
	}
	const wrap = (statement: D1PreparedStatement): D1PreparedStatement =>
		new Proxy(statement, {
			get(target, key) {
				if (key === 'bind')
					return (...args: Array<unknown>) => wrap(target.bind(...args))
				if (key === 'all' || key === 'first' || key === 'raw')
					return (...args: Array<never>) =>
						retry<unknown>(() => Reflect.apply(target[key], target, args))
				const value = Reflect.get(target, key)
				return typeof value === 'function' ? value.bind(target) : value
			},
		})
	return {
		db: new Proxy(db, {
			get(target, key) {
				if (key === 'prepare')
					return (sql: string) => {
						const statement = target.prepare(sql)
						const read =
							/^\s*SELECT\b/i.test(sql) ||
							(/^\s*WITH\b/i.test(sql) &&
								!/\b(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql))
						return read ? wrap(statement) : statement
					}
				const value = Reflect.get(target, key)
				return typeof value === 'function' ? value.bind(target) : value
			},
		}),
		begin(deadline?: () => number, abort?: AbortSignal) {
			lastFailure = undefined
			remainingMs = deadline
			signal = abort
		},
		failure: () => lastFailure,
	}
}
