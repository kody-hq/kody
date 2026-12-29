import {
	earlyAdopterMonthlyAllowanceCents,
	monthlyCreditCapCents,
	monthlyFreeAllowanceCents,
} from '#universal/usage-credit-policy.ts'
import { nanosPerDollar } from '#universal/tracked-pricing.ts'

// One row per UTC month. The exact counter includes work that finished
// after exhaustion. Only the covered part can ever be settled.
export const nanosPerCent = nanosPerDollar / 100
export const monthlyCreditCapNanos = monthlyCreditCapCents * nanosPerCent

export function allowanceAlert(covered: number, allowanceCents: number) {
	const percent = [100, 75, 50].find(
		(threshold) => covered * 100 >= allowanceCents * nanosPerCent * threshold,
	)
	return percent ? { percent, allowanceCents } : null
}

export type UsageStop =
	| { kind: 'allowance'; slug: string; allowanceCents: number }
	| { kind: 'cap'; cost: number }

export const nanosPerMicro = 1_000
// A single retry with the same identifier must fit inside the replay window.
export const trackedWriteTimeoutMs = 10_000
const replayWindowMs = 60_000
const replayChunkSize = 256

export type TrackedDelta = {
	id: string
	at: string
	nanos: number
}

type TrackedTotals = {
	cost: number
	covered: number
}

export type TrackedSnapshot = TrackedTotals & { allowanceCents: number }

type MonthRow = TrackedTotals & {
	month: string
	recent: string
}

type Funding = {
	slug: string
	allowanceCents: number
	eligibleFrom: string
	balance: number | null
	month: string | null
	cost: number
	covered: number
	paid: number
}

export function initializeTrackedUsage(sql: SqlStorage) {
	sql.exec(`CREATE TABLE IF NOT EXISTS tracked_usage (
		month TEXT PRIMARY KEY, cost INTEGER NOT NULL,
		covered INTEGER NOT NULL, recent TEXT NOT NULL
	) WITHOUT ROWID`)
	sql.exec(`CREATE TABLE IF NOT EXISTS tracked_replay (
		created INTEGER NOT NULL, ids TEXT NOT NULL
	)`)
}

// Get the balance and posted amounts in the same read. Settlement may run
// concurrently, but moves both sides of the reservation together.
async function funding(db: D1Database, org: string, month: string) {
	const { results } = await db
		.prepare(`
		SELECT o.slug,
			CASE WHEN julianday(o.created_at) <= julianday(s.started_at)
				THEN ?3 ELSE ?4 END AS allowanceCents,
			MAX(s.started_at,
				COALESCE((SELECT MAX(completed_at) FROM org_subscription_switches WHERE org_id = o.id), ''),
				COALESCE(o.second_agent_standard_gift_expires_at, ''),
				COALESCE(o.referral_standard_credit_expires_at, '')
			) AS eligibleFrom,
			w.balance_micro_usd AS balance,
			p.month, p.cost_nanos AS cost, p.covered_nanos AS covered, p.paid_micro AS paid
		FROM orgs o CROSS JOIN tracked_usage_start s
		LEFT JOIN credit_wallets w ON w.user_id = o.id
		LEFT JOIN tracked_usage_checkpoints p ON p.org_id = o.id
			AND p.month BETWEEN strftime('%Y-%m', ?2 || '-01', '-1 month')
			                AND strftime('%Y-%m', ?2 || '-01', '+1 month')
		WHERE o.id = ?1 AND o.plan = 'free' AND o.stripe_plan IS NULL
			AND o.deleted_at IS NULL AND o.deleting_at IS NULL
	`)
		.bind(
			org,
			month,
			earlyAdopterMonthlyAllowanceCents,
			monthlyFreeAllowanceCents,
		)
		.all<Funding>()
	return results
}

function store(sql: SqlStorage, row: MonthRow) {
	sql.exec(
		`INSERT INTO tracked_usage (month, cost, covered, recent) VALUES (?, ?, ?, ?)
		ON CONFLICT(month) DO UPDATE SET cost=excluded.cost, covered=excluded.covered, recent=excluded.recent`,
		row.month,
		row.cost,
		row.covered,
		row.recent,
	)
}

function readMonth(sql: SqlStorage, month: string): MonthRow {
	return (
		sql
			.exec<MonthRow>('SELECT * FROM tracked_usage WHERE month = ?', month)
			.toArray()[0] ?? { month, cost: 0, covered: 0, recent: '[]' }
	)
}

function reconcile(
	sql: SqlStorage,
	month: string,
	checkpoints: Array<Funding>,
) {
	const row = readMonth(sql, month)
	const checkpoint = checkpoints.find((item) => item.month === month)
	if (
		checkpoint &&
		(row.cost < checkpoint.cost || row.covered < checkpoint.covered)
	) {
		console.warn('tracked-usage-restoring-checkpoint', { month })
		row.cost = Math.max(row.cost, checkpoint.cost)
		row.covered = Math.max(row.covered, checkpoint.covered)
		store(sql, row)
	}
	return row
}

function available(
	sql: SqlStorage,
	month: string,
	checkpoints: Array<Funding>,
	allowanceNanos: number,
) {
	let remaining = Math.max(0, checkpoints[0]?.balance ?? 0) * nanosPerMicro
	for (const { month: key, covered } of sql.exec<MonthRow>(
		`
		SELECT month, covered FROM tracked_usage
		WHERE month BETWEEN strftime('%Y-%m', ?1 || '-01', '-1 month')
		                AND strftime('%Y-%m', ?1 || '-01', '+1 month')
		AND covered > ?2`,
		month,
		allowanceNanos,
	)) {
		const paid = checkpoints.find((item) => item.month === key)?.paid ?? 0
		const reserved = covered - allowanceNanos
		// Sub-micro fractions expire only with a past month.
		remaining -= Math.max(
			0,
			(key < month ? reserved - (reserved % nanosPerMicro) : reserved) -
				paid * nanosPerMicro,
		)
	}
	return Math.max(0, remaining)
}

export class TrackedUsageCounter {
	private batch?: {
		deltas: Map<string, Array<TrackedDelta>>
		done: Promise<void>
	}
	private last?: Promise<void>
	private checked?: { month: string; covered: number; allowanceCents: number }

	private readonly sql: SqlStorage
	private readonly db: D1Database
	private readonly org: string
	constructor(sql: SqlStorage, db: D1Database, org: string) {
		this.sql = sql
		this.db = db
		this.org = org
	}

	async add(delta: TrackedDelta) {
		if (!this.batch) {
			const deltas = new Map<string, Array<TrackedDelta>>()
			const done = this.flush(deltas, this.last)
			this.batch = { deltas, done }
			this.last = done
		}
		const month = delta.at.slice(0, 7)
		const current = this.batch.deltas.get(month) ?? []
		current.push(delta)
		this.batch.deltas.set(month, current)
		// Each caller waits for its own durable batch, even under continuous load.
		await this.batch.done
	}

	private async flush(
		batches: Map<string, Array<TrackedDelta>>,
		previous?: Promise<void>,
	) {
		// A failed batch rejects its own RPCs. They retry with the original
		// identifiers. Never poison the next batch with that rejection.
		await previous?.catch((error: unknown) =>
			console.warn('tracked-usage-previous-flush-failed', error),
		)
		await new Promise((resolve) => setTimeout(resolve, 5))
		this.batch = undefined
		try {
			for (const [month, deltas] of batches) await this.persist(month, deltas)
		} finally {
			if (!this.batch) this.last = undefined
		}
	}

	private async persist(month: string, deltas: Array<TrackedDelta>) {
		const checkpoints = await funding(this.db, this.org, month)
		const account = checkpoints[0]
		if (!account) return
		const row = reconcile(this.sql, month, checkpoints)
		const recent: Array<string> = JSON.parse(row.recent)
		const ids = new Set(recent)
		// Keep the common case in the counter row. Under sustained load retain
		// whole chunks for longer than both RPC deadlines, even across eviction.
		const now = Date.now()
		for (const chunk of this.sql.exec<{ ids: string }>(
			'SELECT ids FROM tracked_replay WHERE created >= ?',
			now - replayWindowMs,
		)) {
			for (const id of JSON.parse(chunk.ids) as Array<string>) ids.add(id)
		}
		let cost = 0
		for (const delta of deltas) {
			if (delta.at < account.eligibleFrom || ids.has(delta.id)) continue
			ids.add(delta.id)
			recent.push(delta.id)
			cost += delta.nanos
		}
		if (!cost) return this.checkpointWithoutWallet(row, checkpoints)
		const allowanceNanos = account.allowanceCents * nanosPerCent
		const included = Math.max(0, allowanceNanos - row.covered)
		const funds =
			cost > included
				? available(this.sql, month, checkpoints, allowanceNanos)
				: 0
		row.cost += cost
		row.covered += Math.min(
			cost,
			included + funds,
			Math.max(0, monthlyCreditCapNanos - row.covered),
		)
		if (recent.length >= replayChunkSize) {
			this.sql.exec(
				'DELETE FROM tracked_replay WHERE created < ?',
				now - replayWindowMs,
			)
			this.sql.exec(
				'INSERT INTO tracked_replay VALUES (?,?)',
				now,
				JSON.stringify(recent),
			)
			recent.length = 0
		}
		row.recent = JSON.stringify(recent)
		store(this.sql, row)
		this.checked = {
			month,
			covered: row.covered,
			allowanceCents: account.allowanceCents,
		}
		await this.checkpointWithoutWallet(row, checkpoints)
	}

	// Orgs without wallets are absent from the hourly sweep. Save a recovery
	// point per whole dollar and at exhaustion, including fractional allowances.
	// If D1 fails, the RPC retry sees the persisted IDs and retries only this
	// checkpoint. A concurrent first purchase must never reset paid_micro.
	private async checkpointWithoutWallet(
		row: MonthRow,
		checkpoints: Array<Funding>,
	) {
		const account = checkpoints[0]
		if (account?.balance !== null) return
		const allowanceNanos = account.allowanceCents * nanosPerCent
		const prior = checkpoints.find((item) => item.month === row.month)
		const priorCovered = prior?.covered ?? 0
		const dollars = (nanos: number) => Math.floor(nanos / nanosPerDollar)
		if (row.covered <= priorCovered) return
		if (
			row.covered < allowanceNanos &&
			dollars(row.covered) === dollars(priorCovered)
		)
			return
		await this.db
			.prepare(`INSERT INTO tracked_usage_checkpoints
				(org_id, month, cost_nanos, covered_nanos, paid_micro)
				VALUES (?, ?, ?, ?, 0)
				ON CONFLICT(org_id, month) DO UPDATE SET
					cost_nanos=MAX(cost_nanos, excluded.cost_nanos),
					covered_nanos=excluded.covered_nanos
				WHERE covered_nanos < excluded.covered_nanos`)
			.bind(this.org, row.month, row.cost, row.covered)
			.run()
	}

	async snapshot(month: string): Promise<TrackedSnapshot> {
		await this.last
		const checkpoints = await funding(this.db, this.org, month)
		const account = checkpoints[0]
		if (!account) return { cost: 0, covered: 0, allowanceCents: 0 }
		const { cost, covered } = reconcile(this.sql, month, checkpoints)
		return { cost, covered, allowanceCents: account.allowanceCents }
	}

	async exhausted(at: string): Promise<UsageStop | null> {
		await this.last
		const month = at.slice(0, 7)
		// Reconcile before the first admission after a cold start or restore.
		if (this.checked?.month === month) {
			const { covered } = readMonth(this.sql, month)
			const { allowanceCents } = this.checked
			if (
				covered >= this.checked.covered &&
				covered < allowanceCents * nanosPerCent
			)
				return null
		}
		const checkpoints = await funding(this.db, this.org, month)
		const account = checkpoints[0]
		if (!account || at < account.eligibleFrom) return null
		const row = reconcile(this.sql, month, checkpoints)
		const { allowanceCents } = account
		const allowanceNanos = allowanceCents * nanosPerCent
		this.checked = { month, covered: row.covered, allowanceCents }
		if (row.covered < allowanceNanos) return null
		if (row.covered >= monthlyCreditCapNanos)
			return { kind: 'cap', cost: row.covered }
		return available(this.sql, month, checkpoints, allowanceNanos) > 0
			? null
			: { kind: 'allowance', slug: account.slug, allowanceCents }
	}
}
