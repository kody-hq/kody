const wrappedDatabases = new WeakMap<D1Database, D1Database>()

export function recordWrappedDatabase(wrapper: D1Database, db: D1Database) {
	wrappedDatabases.set(wrapper, db)
}

/**
 * The database an admission wrapper was built around, or `db` itself, for use
 * as a cache key only. `withPackageAppAdmissionWrites` builds a new `APP_DB`
 * object for each queue batch and package app call, so a cache keyed by that
 * object starts empty every time. Run queries through the caller's own `db`,
 * whose writes flush in that caller's `waitUntil`.
 *
 * Do not key account-state checks (suspension, deletion) this way: those must
 * read fresh in each request.
 *
 * It removes one layer. A database routed by `installD1ReplicaReads` keeps its
 * own entries, so a replica read never fills another request's cache.
 */
export function wrappedDatabase(db: D1Database): D1Database {
	return wrappedDatabases.get(db) ?? db
}
