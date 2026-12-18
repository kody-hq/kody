import { runD1WithRetry } from '#worker/d1-retry.ts'

/** Prepare one batch at a time, including for reconciling an entire month.
 * Report accepted input rows as before. Unchanged upserts can be no-ops. */
export async function writeUsageRows<T>(
	db: D1Database,
	rows: Iterable<T>,
	prepare: (row: T) => D1PreparedStatement | undefined,
) {
	const pending: Array<D1PreparedStatement> = []
	let accepted = 0
	async function flush() {
		if (!pending.length) return
		const batch = pending.splice(0)
		await runD1WithRetry(() => db.batch(batch))
	}
	for (const row of rows) {
		const statement = prepare(row)
		if (!statement) continue
		pending.push(statement)
		accepted++
		if (pending.length === 50) await flush()
	}
	await flush()
	return accepted
}
