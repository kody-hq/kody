import { AsyncLocalStorage } from 'node:async_hooks'

type RecordWrites = (rows: number) => void

// Native storage methods require the original receiver, not a Proxy.
function intercept<T extends object>(
	target: T,
	overrides: Record<string, unknown>,
): T {
	return new Proxy(target, {
		get(target, key) {
			if (typeof key === 'string' && Object.hasOwn(overrides, key))
				return overrides[key]
			const value = Reflect.get(target, key, target)
			return typeof value === 'function' ? value.bind(target) : value
		},
	})
}

function keyCount(key: string | Record<string, unknown>) {
	return typeof key === 'string' ? 1 : Object.keys(key).length
}

function observeAsyncWrites(
	storage: DurableObjectStorage | DurableObjectTransaction,
	record: RecordWrites,
) {
	return {
		async put(...args: [string | Record<string, unknown>, ...Array<unknown>]) {
			await Reflect.apply(storage.put, storage, args)
			record(keyCount(args[0]))
		},
		async delete(...args: Array<unknown>) {
			const deleted = await Reflect.apply(storage.delete, storage, args)
			record(Number(deleted))
			return deleted
		},
		async setAlarm(...args: Parameters<DurableObjectStorage['setAlarm']>) {
			await storage.setAlarm(...args)
			record(1)
		},
		async deleteAlarm(
			...args: Parameters<DurableObjectStorage['deleteAlarm']>
		) {
			await storage.deleteAlarm(...args)
			record(1)
		},
	}
}

/**
 * Wrap state after super() accepts the native DurableObjectState. The runtime
 * rejects a Proxy as a constructor argument, even when it wraps real state.
 * SQL cursors include index mutations. KV exposes only affected keys.
 */
export function observeDurableObjectWrites<State extends DurableObjectState>(
	ctx: State,
	onWrites: RecordWrites,
): State {
	const storage = ctx.storage
	const transactions = new AsyncLocalStorage<{
		count: number
		aborted: boolean
	}>()
	let pending: number | undefined
	function record(count: number) {
		if (!(count > 0)) return
		if (pending !== undefined) {
			pending += count
			return
		}
		const attempt = transactions.getStore()
		if (attempt) {
			attempt.count += count
			return
		}
		try {
			onWrites(count)
		} catch (error) {
			console.debug('durable-object-write-meter-failed', error)
		}
	}
	const sql = storage.sql
	const kv = storage.kv
	const metered = intercept(storage, {
		...observeAsyncWrites(storage, record),
		async deleteAll(...args: Parameters<DurableObjectStorage['deleteAll']>) {
			await storage.deleteAll(...args)
			// No affected-key count is exposed for a bulk reset.
			record(1)
		},
		sql: intercept(sql, {
			exec(...args: Parameters<SqlStorage['exec']>) {
				const cursor = sql.exec(...args)
				record(cursor.rowsWritten)
				return cursor
			},
		}),
		kv: intercept(kv, {
			put(...args: Parameters<typeof kv.put>) {
				const result = kv.put(...args)
				record(1)
				return result
			},
			delete(...args: Parameters<typeof kv.delete>) {
				const deleted = kv.delete(...args)
				record(Number(deleted))
				return deleted
			},
		}),
		transactionSync<T>(work: () => T) {
			const parent = pending
			pending = 0
			try {
				const result = storage.transactionSync(work)
				const count = pending
				pending = parent
				record(count)
				return result
			} catch (error) {
				pending = parent
				throw error
			}
		},
		async transaction<T>(work: (tx: DurableObjectTransaction) => Promise<T>) {
			let committed = 0
			const result = await storage.transaction((tx) => {
				const attempt = { count: 0, aborted: false }
				return transactions.run(attempt, async () => {
					const value = await work(
						intercept(tx, {
							...observeAsyncWrites(tx, record),
							rollback() {
								attempt.aborted = true
								tx.rollback()
							},
						}),
					)
					committed = attempt.aborted ? 0 : attempt.count
					return value
				})
			})
			record(committed)
			return result
		},
	})
	return intercept(ctx, { storage: metered })
}
