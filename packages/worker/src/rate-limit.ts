export type RateLimitConfig = {
	maxRequests: number
	windowSeconds: number
}

type RateLimitWindow = RateLimitConfig & { key: string }

export type RateLimitResult = {
	allowed: boolean
	retryAfterSeconds: number | null
}

async function createRateLimitTable(db: D1Database) {
	await db.batch([
		db.prepare(
			`CREATE TABLE IF NOT EXISTS _rate_limits (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				key TEXT NOT NULL,
				ts INTEGER NOT NULL
			)`,
		),
		db.prepare(
			`CREATE INDEX IF NOT EXISTS idx_rate_limits_key_ts ON _rate_limits (key, ts)`,
		),
		db.prepare(
			`CREATE INDEX IF NOT EXISTS idx_rate_limits_ts ON _rate_limits (ts)`,
		),
	])
}

/**
 * No migration creates `_rate_limits`, so the first use of a new database
 * does. Every later call skips the setup round trip. A batch that failed on
 * the missing table recorded nothing, so running it again cannot count twice.
 */
async function withRateLimitTable<Result>(
	db: D1Database,
	run: () => Promise<Result>,
): Promise<Result> {
	try {
		return await run()
	} catch (error) {
		if (!String(error).includes('no such table: _rate_limits')) throw error
		await createRateLimitTable(db)
		return await run()
	}
}

/**
 * D1-backed rate limiter. Uses a conditional INSERT inside a single
 * batch transaction so the count check and the row write are atomic
 * — no TOCTOU gap for concurrent requests to exploit. Blocked
 * requests do not insert rows.
 */
export async function checkRateLimit(
	db: D1Database,
	key: string,
	config: RateLimitConfig,
): Promise<RateLimitResult> {
	const now = Math.floor(Date.now() / 1000)
	const windowStart = now - config.windowSeconds

	const results = await withRateLimitTable(db, () =>
		db.batch([
			db
				.prepare(`DELETE FROM _rate_limits WHERE key = ? AND ts <= ?`)
				.bind(key, windowStart),
			db
				.prepare(
					`INSERT INTO _rate_limits (key, ts)
					SELECT ?, ?
					WHERE (SELECT COUNT(*) FROM _rate_limits WHERE key = ? AND ts > ?) < ?`,
				)
				.bind(key, now, key, windowStart, config.maxRequests),
		]),
	)

	const insertMeta = results[1]?.meta
	const inserted = (insertMeta?.changes ?? 0) > 0

	if (!inserted) {
		return {
			allowed: false,
			retryAfterSeconds: config.windowSeconds,
		}
	}

	return { allowed: true, retryAfterSeconds: null }
}

/**
 * Take one slot from both windows, or none. The single INSERT adds a row per
 * window only when both have room: SQLite evaluates the counts before it adds
 * either row, and D1 runs the batch as one transaction, so concurrent requests
 * cannot pass either limit and a refusal leaves nothing to refund.
 * Returns the window that refused (`first` when both are full), or null.
 */
export async function checkRateLimitPair(
	db: D1Database,
	first: RateLimitWindow,
	second: RateLimitWindow,
): Promise<RateLimitWindow | null> {
	const now = Math.floor(Date.now() / 1000)
	const firstStart = now - first.windowSeconds
	const secondStart = now - second.windowSeconds

	const results = await withRateLimitTable(db, () =>
		db.batch<{ first_full: number }>([
			db
				.prepare(
					`DELETE FROM _rate_limits
					WHERE (key = ? AND ts <= ?) OR (key = ? AND ts <= ?)`,
				)
				.bind(first.key, firstStart, second.key, secondStart),
			db
				.prepare(
					`SELECT COUNT(*) >= ? AS first_full
					FROM _rate_limits WHERE key = ? AND ts > ?`,
				)
				.bind(first.maxRequests, first.key, firstStart),
			db
				.prepare(
					`INSERT INTO _rate_limits (key, ts)
					SELECT column1, column2 FROM (VALUES (?, ?), (?, ?))
					WHERE (SELECT COUNT(*) FROM _rate_limits WHERE key = ? AND ts > ?) < ?
						AND (SELECT COUNT(*) FROM _rate_limits WHERE key = ? AND ts > ?) < ?`,
				)
				.bind(
					first.key,
					now,
					second.key,
					now,
					first.key,
					firstStart,
					first.maxRequests,
					second.key,
					secondStart,
					second.maxRequests,
				),
		]),
	)

	if ((results[2]?.meta.changes ?? 0) > 0) return null
	return results[1]?.results[0]?.first_full ? first : second
}

/**
 * Refund the most recent slot consumed for `key`. Use when the
 * rate-limited operation itself failed, so transient downstream errors
 * do not eat into the caller's allowance.
 */
export async function releaseRateLimit(db: D1Database, key: string) {
	await withRateLimitTable(db, () =>
		db
			.prepare(
				`DELETE FROM _rate_limits
				 WHERE id = (
					SELECT id FROM _rate_limits WHERE key = ? ORDER BY id DESC LIMIT 1
				 )`,
			)
			.bind(key)
			.run(),
	)
}
