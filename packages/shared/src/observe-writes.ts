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

/** SQL cursors include index mutations. KV exposes only affected keys. */
export function observeDurableObjectWrites(
	ctx: DurableObjectState,
	onWrites: RecordWrites,
): DurableObjectState {
	const storage = ctx.storage
	let pending: number | undefined
	function record(count: number) {
		if (!(count > 0)) return
		if (pending !== undefined) pending += count
		else {
			try {
				onWrites(count)
			} catch (error) {
				console.debug('durable-object-write-meter-failed', error)
			}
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
			let count = 0
			let aborted = false
			const result = await storage.transaction((tx) => {
				count = 0
				aborted = false
				return work(
					intercept(tx, {
						...observeAsyncWrites(tx, (n) => {
							count += n
						}),
						rollback() {
							aborted = true
							tx.rollback()
						},
					}),
				)
			})
			if (!aborted) record(count)
			return result
		},
	})
	return intercept(ctx, { storage: metered })
}
