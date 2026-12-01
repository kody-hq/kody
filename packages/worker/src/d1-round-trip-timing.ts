import { getRequestContext } from '#worker/request-context.ts'
import type { ServerTimingEntry } from '#worker/server-timing.ts'
import { beginRoundTrip } from '#worker/binding-round-trip-timing.ts'

/**
 * Measurement only: what a request's D1 round trips cost as the Worker sees
 * them (wall time) next to what D1 says the SQL took and which database
 * instance answered. The difference is time spent getting to D1 and back,
 * which is the number that decides whether read replicas would help.
 *
 * Every call is forwarded unchanged and its result returned as is.
 *
 * Remove when: the D1 read replication plan (factory plan
 * plan_b06be7edb75a49ef) is shipped to everyone or dropped.
 */
export type D1RoundTripTotals = {
	calls: number
	wallMs: number
	/** Calls whose result carried D1 `meta` (`all`, `run`, `batch`). */
	reportedCalls: number
	reportedWallMs: number
	reportedSqlMs: number
	servedBy: Set<string>
}

const realStatements = new WeakMap<object, D1PreparedStatement>()
const timedDatabases = new WeakSet<object>()

function totalsForCurrentRequest() {
	const context = getRequestContext()
	if (!context) return undefined
	context.d1 ??= {
		calls: 0,
		wallMs: 0,
		reportedCalls: 0,
		reportedWallMs: 0,
		reportedSqlMs: 0,
		servedBy: new Set(),
	}
	return context.d1
}

function metaOf(result: unknown): Array<D1Meta> {
	const results = Array.isArray(result) ? result : [result]
	return results.flatMap((entry) => {
		const meta = (entry as { meta?: D1Meta } | null)?.meta
		return meta && typeof meta === 'object' ? [meta] : []
	})
}

function servedByToken(meta: D1Meta) {
	if (!meta.served_by_region) return undefined
	const role =
		meta.served_by_primary === undefined
			? undefined
			: meta.served_by_primary
				? 'primary'
				: 'replica'
	return [meta.served_by_region, meta.served_by_colo, role]
		.filter(Boolean)
		.join('-')
}

const tablePattern = /\b(?:from|into|update|join)\s+["`[]?([a-z_]\w*)/i

/** `D1 <first table>`: a name for the deepest-chain trace, never SQL text. */
function d1Label(query: string | undefined) {
	const table = query ? tablePattern.exec(query)?.[1] : undefined
	return table ? `D1 ${table}` : 'D1'
}

function timed<Result>(
	roundTrip: Promise<Result>,
	label: () => string,
): Promise<Result> {
	const totals = totalsForCurrentRequest()
	if (!totals) return roundTrip
	const startedAt = Date.now()
	const settle = beginRoundTrip(null, label)
	return roundTrip.then(
		(result) => {
			settle()
			const wallMs = Date.now() - startedAt
			totals.calls += 1
			totals.wallMs += wallMs
			const metas = metaOf(result)
			if (metas.length === 0) return result
			totals.reportedCalls += 1
			totals.reportedWallMs += wallMs
			for (const meta of metas) {
				totals.reportedSqlMs += meta.timings?.sql_duration_ms ?? meta.duration
				const servedBy = servedByToken(meta)
				if (servedBy) totals.servedBy.add(servedBy)
			}
			return result
		},
		(error: unknown) => {
			settle()
			totals.calls += 1
			totals.wallMs += Date.now() - startedAt
			throw error
		},
	)
}

function timeStatement(
	real: D1PreparedStatement,
	query?: string,
): D1PreparedStatement {
	const label = () => d1Label(query)
	const run =
		(method: 'first' | 'all' | 'run' | 'raw') =>
		(...args: Array<unknown>) =>
			timed(
				(real[method] as (...methodArgs: Array<unknown>) => Promise<unknown>)(
					...args,
				),
				label,
			)
	const statement = {
		bind: (...values: Array<unknown>) =>
			timeStatement(real.bind(...values), query),
		first: run('first'),
		all: run('all'),
		run: run('run'),
		raw: run('raw'),
	} as unknown as D1PreparedStatement
	realStatements.set(statement, real)
	return statement
}

function timeQueries<Source extends D1Database | D1DatabaseSession>(
	real: Source,
) {
	return {
		prepare: (query: string) => timeStatement(real.prepare(query), query),
		batch: (statements: Array<D1PreparedStatement>) =>
			timed(
				real.batch(
					statements.map(
						(statement) => realStatements.get(statement) ?? statement,
					),
				),
				() => `D1 batch(${statements.length})`,
			),
	}
}

/** A `D1Database` that forwards to `real` and records each round trip. */
export function timeD1RoundTrips(real: D1Database): D1Database {
	if (timedDatabases.has(real)) return real
	const database = {
		...timeQueries(real),
		exec: (query: string) => timed(real.exec(query), () => d1Label(query)),
		dump: () => real.dump(),
		withSession: (
			constraintOrBookmark?: D1SessionBookmark | D1SessionConstraint,
		) => {
			const session = real.withSession(constraintOrBookmark)
			return {
				...timeQueries(session),
				getBookmark: () => session.getBookmark(),
			}
		},
	} as unknown as D1Database
	timedDatabases.add(database)
	return database
}

/**
 * `d1` is every round trip; `d1-reported` the ones D1 returned `meta` for;
 * `d1-sql` the SQL time D1 reported for those, described by who served them
 * (`WNAM-SJC-primary`). `d1-reported` minus `d1-sql` is time outside SQL.
 */
export function d1RoundTripServerTiming(
	totals: D1RoundTripTotals | undefined,
): Array<ServerTimingEntry> {
	if (!totals || totals.calls === 0) return []
	const entries: Array<ServerTimingEntry> = [
		{ name: 'd1', durationMs: totals.wallMs, desc: `${totals.calls}` },
	]
	if (totals.reportedCalls === 0) return entries
	const servedBy = [...totals.servedBy].sort().join('_')
	entries.push(
		{
			name: 'd1-reported',
			durationMs: totals.reportedWallMs,
			desc: `${totals.reportedCalls}`,
		},
		{
			name: 'd1-sql',
			durationMs: totals.reportedSqlMs,
			...(servedBy ? { desc: servedBy } : {}),
		},
	)
	return entries
}
