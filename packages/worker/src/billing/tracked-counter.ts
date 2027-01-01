import {
	earlyAdopterMonthlyAllowanceCents,
	includedCreditsForMonth,
	monthlyCreditCapCents,
	monthlyFreeAllowanceCents,
} from '#universal/usage-credit-policy.ts'
import { nanosPerDollar } from '#universal/tracked-pricing.ts'

// One row per UTC month. The exact counter includes work that finished
// after exhaustion. Only the covered part can ever be settled.
// Daily fetch counts include subscription traffic even when billing excludes its cost.
export const fetchBilling = { chargeLegacyFetches: false }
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
export const trackedWriteTimeoutMs = 10_000
const fundingCacheTtlMs = 60_000
const deliveryWindowMs = 60_000
const replayChunkSize = 256

export type TrackedDelta = {
	id: string
	sentAtMs: number
	at: string
	nanos: number
	overhead?: boolean
	fetchCount?: number
}

type TrackedTotals = {
	cost: number
	covered: number
}

export type TrackedSnapshot = TrackedTotals & {
	allowanceCents: number
	legacyDebitNanos?: number
	prepaidMicroUsd?: number
	creditFunding?: { eligibleFrom: string; remainingNanos: number }
}

type MonthRow = TrackedTotals & {
	month: string
	recent: string
	fetches: string
}

type Funding = {
	slug: string
	startedAt: string
	legacyDebitMicro: number
	cohortCents: number
	firstMonth: string
	eligibleFrom: string | null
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
	if (
		!sql
			.exec(
				"SELECT 1 FROM pragma_table_info('tracked_usage') WHERE name='fetches'",
			)
			.toArray().length
	) {
		sql.exec(
			"ALTER TABLE tracked_usage ADD COLUMN fetches TEXT NOT NULL DEFAULT '{}'",
		)
	}
	sql.exec(`CREATE TABLE IF NOT EXISTS tracked_replay (
		created INTEGER NOT NULL, ids TEXT NOT NULL
	)`)
}

// Get the balance and posted amounts in the same read. Settlement may run
// concurrently, but moves both sides of the reservation together.
// Bind the same owner in the ledger sum and the outer query so SQLite
// computes the sum once, even when several checkpoints match.
async function funding(db: D1Database, org: string, month: string) {
	const { results } = await db
		.prepare(`
		SELECT o.slug, s.started_at AS startedAt,
			(SELECT COALESCE(-SUM(l.amount_micro_usd), 0)
			 FROM credit_ledger_entries l
			 WHERE l.user_id = ?1 AND l.month = ?2 AND l.kind = 'debit'
			   AND l.meter <> 'tracked_cost' AND l.amount_micro_usd < 0
			   AND l.created_at >= ?2 || '-01') AS legacyDebitMicro,
			CASE WHEN julianday(o.created_at) <= julianday(s.started_at)
				THEN ?3 ELSE ?4 END AS cohortCents,
			strftime('%Y-%m', max(julianday(o.created_at), julianday(s.started_at),
				COALESCE((SELECT MAX(julianday(completed_at)) FROM org_subscription_switches WHERE org_id = o.id), 0)
			)) AS firstMonth,
			CASE WHEN o.plan = 'free' AND o.stripe_plan IS NULL THEN MAX(s.started_at, o.created_at,
				COALESCE((SELECT MAX(completed_at) FROM org_subscription_switches WHERE org_id = o.id), ''),
				COALESCE(o.second_agent_standard_gift_expires_at, ''),
				COALESCE(o.referral_standard_credit_expires_at, '')
			) END AS eligibleFrom,
			w.balance_micro_usd AS balance,
			p.month, p.cost_nanos AS cost, p.covered_nanos AS covered, p.paid_micro AS paid
		FROM orgs o CROSS JOIN tracked_usage_start s
		LEFT JOIN credit_wallets w ON w.user_id = o.id
		LEFT JOIN tracked_usage_checkpoints p ON p.org_id = o.id
			AND p.month BETWEEN strftime('%Y-%m', ?2 || '-01', '-1 month')
			                AND strftime('%Y-%m', ?2 || '-01', '+1 month')
		WHERE o.id = ?1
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

function allowanceFor(account: Funding, month: string) {
	if (!account.eligibleFrom && !fetchBilling.chargeLegacyFetches) return 0
	return includedCreditsForMonth(account.cohortCents, account.firstMonth, month)
}

// Read Pro overage from its existing ledger at face value. Never persist
// this sum in the usage checkpoint: a restore would count those debits twice.
function capRemaining(account: Funding, cost: number) {
	return monthlyCreditCapNanos - cost - account.legacyDebitMicro * nanosPerMicro
}

function store(sql: SqlStorage, row: MonthRow) {
	sql.exec(
		`INSERT INTO tracked_usage (month, cost, covered, recent, fetches) VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(month) DO UPDATE SET cost=excluded.cost, covered=excluded.covered, recent=excluded.recent, fetches=excluded.fetches`,
		row.month,
		row.cost,
		row.covered,
		row.recent,
		row.fetches,
	)
}

function readMonth(sql: SqlStorage, month: string): MonthRow {
	return (
		sql
			.exec<MonthRow>('SELECT * FROM tracked_usage WHERE month = ?', month)
			.toArray()[0] ?? {
			month,
			cost: 0,
			covered: 0,
			recent: '[]',
			fetches: '{}',
		}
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
) {
	const account = checkpoints[0]
	if (!account?.balance) return 0
	// A restore can lose the neighboring month's local row while its
	// checkpoint still reserves funds awaiting settlement.
	for (const checkpoint of checkpoints) {
		if (checkpoint.month && checkpoint.month !== month && checkpoint.covered)
			reconcile(sql, checkpoint.month, checkpoints)
	}
	let remaining = account.balance * nanosPerMicro
	for (const { month: key, covered } of sql.exec<MonthRow>(
		`
		SELECT month, covered FROM tracked_usage
		WHERE month BETWEEN strftime('%Y-%m', ?1 || '-01', '-1 month')
		                AND strftime('%Y-%m', ?1 || '-01', '+1 month')
		AND covered > 0`,
		month,
	)) {
		const paid = checkpoints.find((item) => item.month === key)?.paid ?? 0
		const reserved = covered - allowanceFor(account, key) * nanosPerCent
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
	private fundingCache?: {
		month: string
		fetchedAtMs: number
		checkpoints: Array<Funding>
	}

	private readonly sql: SqlStorage
	private readonly db: D1Database
	private readonly org: string
	constructor(sql: SqlStorage, db: D1Database, org: string) {
		this.sql = sql
		this.db = db
		this.org = org
	}

	async add(delta: TrackedDelta) {
		// Both attempts share a send time independent of the age of the event.
		// Reject an ambiguous late arrival before it can enter a new batch.
		const received = Date.now()
		if (!(Math.abs(received - delta.sentAtMs) <= deliveryWindowMs)) {
			throw new Error('Tracked usage delivery outside the replay window')
		}
		if (!this.batch) {
			const deltas = new Map<string, Array<TrackedDelta>>()
			// Two accepted deliveries can arrive up to two windows apart with
			// clock skew. Freeze the cutoff before any queue or database waits.
			const replayFrom = received - 2 * deliveryWindowMs
			const done = this.flush(deltas, replayFrom, this.last)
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
		replayFrom: number,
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
			for (const [month, deltas] of batches)
				await this.persist(month, deltas, replayFrom)
		} finally {
			if (!this.batch) this.last = undefined
		}
	}

	private async loadFunding(
		month: string,
		force = false,
	): Promise<{ checkpoints: Array<Funding>; cached: boolean }> {
		const now = Date.now()
		if (
			!force &&
			this.fundingCache?.month === month &&
			now - this.fundingCache.fetchedAtMs < fundingCacheTtlMs
		) {
			return { checkpoints: this.fundingCache.checkpoints, cached: true }
		}
		const checkpoints = await funding(this.db, this.org, month)
		if (checkpoints.length > 0) {
			this.fundingCache = { month, fetchedAtMs: now, checkpoints }
		} else {
			this.fundingCache = undefined
		}
		return { checkpoints, cached: false }
	}

	private async persist(
		month: string,
		deltas: Array<TrackedDelta>,
		replayFrom: number,
	) {
		let { checkpoints, cached } = await this.loadFunding(month)
		let account = checkpoints[0]
		if (!account) return
		let row = reconcile(this.sql, month, checkpoints)
		const recent: Array<string> = JSON.parse(row.recent)
		const ids = new Set(recent)
		// Serialized batches prune only chunks older than their first arrival's
		// cutoff, so a stalled flush cannot erase a queued retry's history.
		for (const chunk of this.sql.exec<{ ids: string }>(
			'SELECT ids FROM tracked_replay WHERE created >= ?',
			replayFrom,
		)) {
			for (const id of JSON.parse(chunk.ids) as Array<string>) ids.add(id)
		}
		// All plans share one monthly ceiling, including across a switch.
		// Only the post-switch portion can draw allowance or reserve a wallet.
		const daily: Record<string, number> = JSON.parse(row.fetches)
		let fetchCount = 0
		let creditFetchCount = 0
		let creditFetchNanos = 0
		let legacyFetchNanos = 0
		let cost = 0
		let billable = 0
		for (const delta of deltas) {
			if (delta.at < account.startedAt || ids.has(delta.id)) continue
			ids.add(delta.id)
			recent.push(delta.id)
			const eligible = account.eligibleFrom && delta.at >= account.eligibleFrom
			if (delta.fetchCount) {
				const day = delta.at.slice(0, 10)
				daily[day] = (daily[day] ?? 0) + delta.fetchCount
				fetchCount += delta.fetchCount
				if (eligible) {
					creditFetchCount += delta.fetchCount
					creditFetchNanos += delta.nanos
				} else {
					if (!fetchBilling.chargeLegacyFetches) continue
					legacyFetchNanos += delta.nanos
				}
			}
			cost += delta.nanos
			if (!delta.overhead && (eligible || delta.fetchCount))
				billable += delta.nanos
		}
		if (!cost && !fetchCount) return this.checkpointIfNeeded(row, checkpoints)
		let allowanceCents = allowanceFor(account, month)
		let allowanceNanos = allowanceCents * nanosPerCent
		let included = Math.max(0, allowanceNanos - row.covered)
		let funds =
			billable > included ? available(this.sql, month, checkpoints) : 0
		let capSpace = Math.max(
			0,
			capRemaining(account, row.cost + cost - billable),
		)
		if (
			cached &&
			((billable > included && funds < billable - included) ||
				capSpace < billable)
		) {
			;({ checkpoints } = await this.loadFunding(month, true))
			account = checkpoints[0]
			if (!account) return
			row = reconcile(this.sql, month, checkpoints)
			allowanceCents = allowanceFor(account, month)
			allowanceNanos = allowanceCents * nanosPerCent
			included = Math.max(0, allowanceNanos - row.covered)
			funds = billable > included ? available(this.sql, month, checkpoints) : 0
			capSpace = Math.max(0, capRemaining(account, row.cost + cost - billable))
		}
		const covered = Math.min(billable, included + funds, capSpace)
		row.covered += covered
		row.cost += cost
		if (recent.length >= replayChunkSize) {
			this.sql.exec('DELETE FROM tracked_replay WHERE created < ?', replayFrom)
			this.sql.exec(
				'INSERT INTO tracked_replay VALUES (?,?)',
				Date.now(),
				JSON.stringify(recent),
			)
			recent.length = 0
		}
		row.recent = JSON.stringify(recent)
		if (fetchCount) row.fetches = JSON.stringify(daily)
		store(this.sql, row)
		if (fetchCount)
			console.info('tracked-outbound-fetch', {
				creditFetchCount,
				legacyFetchCount: fetchCount - creditFetchCount,
				chargeLegacyFetches: fetchBilling.chargeLegacyFetches,
				creditFetchNanos,
				legacyFetchNanos,
				// Attribute limited funding to non-fetch units first in mixed batches.
				coveredFetchNanos: Math.max(
					0,
					covered - (billable - creditFetchNanos - legacyFetchNanos),
				),
			})
		await this.checkpointIfNeeded(row, checkpoints)
	}

	// Orgs without wallets are absent from the hourly sweep. Save a recovery
	// point per whole dollar and at exhaustion, including fractional allowances.
	// If D1 fails, the RPC retry sees the persisted IDs and retries only this
	// checkpoint. A concurrent first purchase must never reset paid_micro.
	private async checkpointIfNeeded(row: MonthRow, checkpoints: Array<Funding>) {
		const account = checkpoints[0]
		if (!account) return
		const allowanceNanos = allowanceFor(account, row.month) * nanosPerCent
		const prior = checkpoints.find((item) => item.month === row.month)
		const priorCovered = prior?.covered ?? 0
		const dollars = (nanos: number) => Math.floor(nanos / nanosPerDollar)
		const priorCost = prior?.cost ?? 0
		const reachedCap =
			capRemaining(account, priorCost) > 0 &&
			capRemaining(account, row.cost) <= 0
		const exhausted =
			priorCovered < allowanceNanos && row.covered >= allowanceNanos
		const swept = account.eligibleFrom && account.balance !== null
		if (
			!reachedCap &&
			(swept || (!exhausted && dollars(row.cost) <= dollars(priorCost)))
		)
			return
		await this.db
			.prepare(`INSERT INTO tracked_usage_checkpoints
				(org_id, month, cost_nanos, covered_nanos, paid_micro)
				VALUES (?, ?, ?, ?, 0)
				ON CONFLICT(org_id, month) DO UPDATE SET
					cost_nanos=MAX(cost_nanos, excluded.cost_nanos),
					covered_nanos=MAX(covered_nanos,excluded.covered_nanos)
				WHERE cost_nanos < excluded.cost_nanos OR covered_nanos < excluded.covered_nanos`)
			.bind(this.org, row.month, row.cost, row.covered)
			.run()
		if (prior) {
			prior.cost = Math.max(prior.cost, row.cost)
			prior.covered = Math.max(prior.covered, row.covered)
		} else {
			checkpoints.push({
				...account,
				month: row.month,
				cost: row.cost,
				covered: row.covered,
				paid: 0,
			})
		}
	}

	async snapshot(month: string): Promise<TrackedSnapshot> {
		await this.last
		const { checkpoints } = await this.loadFunding(month, true)
		const account = checkpoints[0]
		if (!account) return { cost: 0, covered: 0, allowanceCents: 0 }
		const { cost, covered } = reconcile(this.sql, month, checkpoints)
		const allowanceCents = allowanceFor(account, month)
		// Keep sub-micro credit for scheduling decisions. The Usage display
		// rounds down, but admission can still spend the last fraction.
		const prepaid = account.eligibleFrom
			? available(this.sql, month, checkpoints)
			: 0
		const included = Math.max(0, allowanceCents * nanosPerCent - covered)
		return {
			cost,
			covered,
			allowanceCents,
			// Match admission even while last month's wallet debit is pending.
			...(account.eligibleFrom || fetchBilling.chargeLegacyFetches
				? {
						prepaidMicroUsd: Math.floor(prepaid / nanosPerMicro),
						...(account.eligibleFrom
							? {
									creditFunding: {
										eligibleFrom: account.eligibleFrom,
										remainingNanos: included + prepaid,
									},
								}
							: {}),
					}
				: {}),
			...(account.legacyDebitMicro
				? { legacyDebitNanos: account.legacyDebitMicro * nanosPerMicro }
				: {}),
		}
	}

	private checkExhausted(
		at: string,
		month: string,
		outboundFetch: boolean,
		checkpoints: Array<Funding>,
	): UsageStop | null {
		const account = checkpoints[0]
		if (!account || at < account.startedAt) return null
		const row = reconcile(this.sql, month, checkpoints)
		const remaining = capRemaining(account, row.cost)
		if (remaining <= 0)
			return { kind: 'cap', cost: monthlyCreditCapNanos - remaining }
		if (
			!(outboundFetch && fetchBilling.chargeLegacyFetches) &&
			(!account.eligibleFrom || at < account.eligibleFrom)
		)
			return null
		const allowanceCents = allowanceFor(account, month)
		const allowanceNanos = allowanceCents * nanosPerCent
		if (row.covered < allowanceNanos) return null
		return available(this.sql, month, checkpoints) > 0
			? null
			: { kind: 'allowance', slug: account.slug, allowanceCents }
	}

	async exhausted(
		at: string,
		outboundFetch = false,
	): Promise<UsageStop | null> {
		await this.last
		const month = at.slice(0, 7)
		const { checkpoints, cached } = await this.loadFunding(month)
		const stop = this.checkExhausted(at, month, outboundFetch, checkpoints)
		if (!stop || !cached) return stop
		// Never serve a cached stop: a wallet top-up or plan change should unblock immediately.
		const fresh = await this.loadFunding(month, true)
		return this.checkExhausted(at, month, outboundFetch, fresh.checkpoints)
	}
}
