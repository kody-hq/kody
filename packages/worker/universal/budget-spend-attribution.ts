/**
 * Budget counters replay committed debits. The monthly include belongs to
 * the org. Never split one meter's charges using another meter's usage.
 */
import { creditDebitCostMicroUsd, type CreditDebitMeter } from './credits.ts'

export type BudgetSpendAttributionDailyUnit = {
	day: string
	/** UTC hour retained for hosted meters with prior progress. */
	hour?: number
	meter: CreditDebitMeter
	actorUserId: string
	automationSource: string
	units: number
}

export type BudgetUnitsByOrg = ReadonlyMap<
	string,
	ReadonlyArray<BudgetSpendAttributionDailyUnit>
>

export type BudgetSpendAttributionInclude = {
	meter: CreditDebitMeter
	include: number
}

export type BudgetSpendAttributionShare = {
	actorUserId: string | null
	automationSource: string | null
	weight: number
}

export type BudgetDebit = {
	/** Paid interval in the meter's past-include units, [from, to). */
	from: number
	to: number
	microUsd: number
}

// Only refine days that straddle a funding change. Forgiving later usage
// must not change how members shared an earlier, fully paid day.
function mixedFundingDays(
	rows: ReadonlyArray<BudgetSpendAttributionDailyUnit>,
	paid: ReadonlyArray<BudgetDebit>,
	include: number,
) {
	const totals = new Map<string, number>()
	for (const row of rows)
		totals.set(row.day, (totals.get(row.day) ?? 0) + row.units)
	const boundaries: Array<number> = []
	let end = 0
	for (const debit of paid) {
		if (debit.from > end) boundaries.push(end, debit.from)
		end = debit.to
	}
	boundaries.push(end)

	const mixed = new Set<string>()
	let offset = -include
	for (const day of [...totals.keys()].sort()) {
		const next = offset + totals.get(day)!
		if (
			boundaries.some(
				(boundary) => boundary > Math.max(offset, 0) && boundary < next,
			)
		)
			mixed.add(day)
		offset = next
	}
	return mixed
}

/**
 * Walk a single meter in time order. Every unit advances the shared include
 * and offset, but only intersections with paid ledger intervals carry weight.
 * Keep daily sharing for continuously paid usage. An uncharged gap needs the
 * hourly split so an earlier member cannot absorb a later top-up's spend.
 */
export function buildBudgetSpendActorWeights(input: {
	dailyUnits: ReadonlyArray<BudgetSpendAttributionDailyUnit>
	meter: CreditDebitMeter
	include: number
	debits: ReadonlyArray<BudgetDebit>
}): Array<BudgetSpendAttributionShare> {
	const { meter, include } = input
	const paid = [...input.debits].sort((a, b) => a.from - b.from)
	if (!paid.length) return []
	const rows = input.dailyUnits.filter(
		(row) => row.meter === meter && row.units > 0,
	)
	const hourly = mixedFundingDays(rows, paid, include)
	const periods = new Map<
		string,
		Map<string, BudgetSpendAttributionDailyUnit>
	>()
	for (const row of rows) {
		const period = hourly.has(row.day)
			? row.day + 'T' + String(row.hour ?? 0).padStart(2, '0')
			: row.day
		const subjects =
			periods.get(period) ?? new Map<string, BudgetSpendAttributionDailyUnit>()
		const key = row.automationSource
			? 'automation:' + row.automationSource
			: 'user:' + row.actorUserId
		const prior = subjects.get(key)
		if (prior) prior.units += row.units
		else subjects.set(key, { ...row })
		periods.set(period, subjects)
	}

	const merged = new Map<string, BudgetSpendAttributionShare>()
	let offset = -include
	let nextDebit = 0
	for (const period of [...periods.keys()].sort()) {
		const subjects = periods.get(period)!
		const total = [...subjects.values()].reduce(
			(sum, row) => sum + row.units,
			0,
		)
		const end = offset + total
		let credits = 0
		while (nextDebit < paid.length) {
			const debit = paid[nextDebit]!
			if (debit.from >= end) break
			const from = Math.max(offset, debit.from)
			const to = Math.min(end, debit.to)
			credits +=
				creditDebitCostMicroUsd(meter, to) -
				creditDebitCostMicroUsd(meter, from)
			if (debit.to > end) break
			nextDebit++
		}
		offset = end
		if (credits <= 0) continue

		let allocated = 0
		let remaining = subjects.size
		for (const [key, row] of subjects) {
			const weight =
				--remaining === 0
					? credits - allocated
					: Math.floor((credits * row.units) / total)
			allocated += weight
			if (weight <= 0 || (!row.automationSource && !row.actorUserId)) continue
			const share = merged.get(key)
			if (share) {
				share.weight += weight
				continue
			}
			merged.set(key, {
				actorUserId: row.automationSource ? null : row.actorUserId,
				automationSource: row.automationSource || null,
				weight,
			})
		}
	}
	// Sampling can revise a month down after a debit was posted. A
	// positive subtotal is not evidence that the final interval was seen.
	// Compare units even if the missing tail costs less than a microdollar.
	return nextDebit === paid.length ? [...merged.values()] : []
}
