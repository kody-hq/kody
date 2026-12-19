/**
 * Budget counters replay committed debits. The monthly include belongs to
 * the org. Never split one meter's charges using another meter's usage.
 */
import { creditDebitCostMicroUsd, type CreditDebitMeter } from './credits.ts'

export type BudgetSpendAttributionDailyUnit = {
	day: string
	/** UTC hour retained for hosted meters with prior progress. */
	hour?: number
	/** Observed time range in UTC epoch milliseconds for ordering a mixed hour. */
	firstMs?: number
	lastMs?: number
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

type Unit = BudgetSpendAttributionDailyUnit

function subjectKey(row: Unit) {
	return row.automationSource
		? 'automation:' + row.automationSource
		: 'user:' + row.actorUserId
}

export function budgetHour(row: Unit) {
	return row.day + 'T' + String(row.hour ?? 0).padStart(2, '0')
}

// Refine only periods that cross a funding change. Later forgiveness must
// not change the proportional shares of a fully paid day or hour.
function groupByPeriod(rows: ReadonlyArray<Unit>, key: (row: Unit) => string) {
	const groups = new Map<string, Array<Unit>>()
	for (const row of rows) {
		const period = key(row)
		const group = groups.get(period) ?? []
		group.push(row)
		groups.set(period, group)
	}
	return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))
}

function chronologicalGroups(hour: Array<Unit>) {
	if (
		hour.some(
			(row) =>
				row.firstMs == null ||
				row.lastMs == null ||
				!(row.firstMs <= row.lastMs),
		)
	)
		return [hour]
	const groups: Array<Array<Unit>> = []
	let last = -Infinity
	for (const row of hour.sort((a, b) => a.firstMs! - b.firstMs!)) {
		if (row.firstMs! > last) groups.push([])
		groups.at(-1)!.push(row)
		last = Math.max(last, row.lastMs!)
	}
	return groups
}

function fundedPeriods(
	rows: ReadonlyArray<Unit>,
	paid: ReadonlyArray<BudgetDebit>,
	include: number,
	needsDetail: Set<string>,
) {
	const boundaries: Array<number> = []
	let end = 0
	for (const debit of paid) {
		if (debit.from > end) boundaries.push(end, debit.from)
		end = debit.to
	}
	boundaries.push(end)
	const debitEdges = paid.flatMap(({ from, to }) => [from, to])
	const mixed = (start: number, group: Array<Unit>, edges = boundaries) => {
		const next = start + group.reduce((sum, row) => sum + row.units, 0)
		return edges.some(
			(boundary) => boundary > Math.max(start, 0) && boundary < next,
		)
	}

	const periods: Array<Array<Unit>> = []
	let offset = -include
	const append = (group: Array<Unit>) => {
		periods.push(group)
		for (const row of group) offset += row.units
	}
	for (const [, day] of groupByPeriod(rows, (row) => row.day)) {
		if (!mixed(offset, day)) {
			append(day)
			continue
		}
		for (const [key, hour] of groupByPeriod(day, budgetHour)) {
			if (!mixed(offset, hour) || new Set(hour.map(subjectKey)).size === 1) {
				append(hour)
				continue
			}
			// Within a mixed hour, keep separate debits' rounding with the
			// subjects that incurred them. An overlap wholly inside one
			// interval can still share spend without a timing lookup.
			for (const group of chronologicalGroups(hour)) {
				if (
					group.length > 1 &&
					new Set(group.map(subjectKey)).size > 1 &&
					mixed(offset, group, debitEdges)
				)
					needsDetail.add(key)
				append(group)
			}
		}
	}
	return periods
}

/**
 * Walk one meter in time order. All usage advances the shared include.
 * Only intersections with paid ledger intervals carry budget weight.
 */
export function buildBudgetSpendActorWeights(input: {
	dailyUnits: ReadonlyArray<BudgetSpendAttributionDailyUnit>
	meter: CreditDebitMeter
	include: number
	debits: ReadonlyArray<BudgetDebit>
	/** Hosted callers can refine ambiguous hours and retry this pure replay. */
	needsDetail?: Set<string>
}): Array<BudgetSpendAttributionShare> {
	const { meter, include } = input
	const paid = [...input.debits].sort((a, b) => a.from - b.from)
	if (!paid.length) return []
	const rows = input.dailyUnits.filter(
		(row) => row.meter === meter && row.units > 0,
	)
	// A short sample cannot cover the final interval, even if rounding
	// the missing tail to microdollars would give zero.
	if (rows.reduce((sum, row) => sum + row.units, 0) - include < paid.at(-1)!.to)
		return []
	const needsDetail = input.needsDetail ?? new Set<string>()
	const periods = fundedPeriods(rows, paid, include, needsDetail)
	if (needsDetail.size) return []

	const merged = new Map<string, BudgetSpendAttributionShare>()
	let offset = -include
	let nextDebit = 0
	for (const period of periods) {
		const subjects = new Map<string, Unit>()
		for (const row of period) {
			const key = subjectKey(row)
			const prior = subjects.get(key)
			if (prior) prior.units += row.units
			else subjects.set(key, { ...row })
		}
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
	return [...merged.values()]
}
