import { expect, test } from 'vitest'
import { buildBudgetSpendActorWeights } from './budget-spend-attribution.ts'

const meter = 'unique_worker_days'
const member = { actorUserId: 'member', automationSource: '' }
const day = '2026-10-01'

test('a single org include is used before the first paid day', () => {
	const shares = buildBudgetSpendActorWeights({
		meter,
		include: 10,
		debits: [{ from: 0, to: 5, microUsd: 20_000 }],
		dailyUnits: [
			{ day, meter, ...member, units: 10 },
			{
				day: '2026-10-02',
				meter,
				...member,
				actorUserId: 'member-b',
				units: 5,
			},
		],
	})
	expect(shares).toEqual([
		{ actorUserId: 'member-b', automationSource: null, weight: 20_000 },
	])
})

test('automation takes precedence over a recorded actor', () => {
	expect(
		buildBudgetSpendActorWeights({
			meter,
			include: 0,
			debits: [{ from: 0, to: 2, microUsd: 8_000 }],
			dailyUnits: [
				{ day, meter, ...member, automationSource: 'schedule', units: 2 },
			],
		}),
	).toEqual([
		{ actorUserId: null, automationSource: 'schedule', weight: 8_000 },
	])
})

test('a meter without a debit has no weights even if usage exceeds its include', () => {
	const dailyUnits = [{ day, meter, ...member, units: 5 }] as const
	for (const include of [0, 100]) {
		expect(
			buildBudgetSpendActorWeights({ meter, include, dailyUnits, debits: [] }),
		).toEqual([])
	}
})

test('monthly CPU weights carry the same rounding as the wallet', () => {
	const meter = 'customer_code_cpu_ms'
	const shares = buildBudgetSpendActorWeights({
		meter,
		include: 50_000_000,
		debits: [{ from: 24, to: 25, microUsd: 1 }],
		dailyUnits: [
			{ day, meter, ...member, units: 50_000_024 },
			{ day: '2026-10-02', meter, ...member, actorUserId: 'last', units: 1 },
		],
	})
	expect(shares).toEqual([
		{ actorUserId: 'last', automationSource: null, weight: 1 },
	])
})

test('one missing CPU-ms invalidates a paid interval even when the price is unchanged', () => {
	const meter = 'customer_code_cpu_ms'
	const weights = (units: number) =>
		buildBudgetSpendActorWeights({
			meter,
			include: 50_000_000,
			debits: [
				{ from: 50, to: 76, microUsd: 1 },
				{ from: 0, to: 25, microUsd: 1 },
			],
			dailyUnits: [{ day, meter, ...member, units }],
		})
	expect(weights(50_000_075)).toEqual([])
	expect(weights(50_000_076)).toEqual([
		{ actorUserId: 'member', automationSource: null, weight: 2 },
	])
})

test('fully funded days keep proportional sharing when an hour crosses the include', () => {
	const shares = buildBudgetSpendActorWeights({
		meter,
		include: 4,
		debits: [
			{ from: 1, to: 2, microUsd: 4_000 },
			{ from: 0, to: 1, microUsd: 4_000 },
		],
		dailyUnits: [
			{ day, hour: 2, meter, ...member, units: 2 },
			{ day, hour: 4, meter, ...member, actorUserId: 'later', units: 3 },
			{ day, hour: 5, meter, ...member, units: 1 },
			// Forgiveness on a later day must not rewrite these shares.
			{
				day: '2026-10-02',
				hour: 1,
				meter,
				...member,
				actorUserId: 'forgiven',
				units: 2,
			},
		],
	})
	expect(shares).toEqual([
		{ actorUserId: 'member', automationSource: null, weight: 4_000 },
		{ actorUserId: 'later', automationSource: null, weight: 4_000 },
	])
})

test('funded intervals skip forgiven members between charges, across midnight and after the last debit', () => {
	const meter = 'durable_object_rows_read'
	const later = '2026-10-02'
	const shares = buildBudgetSpendActorWeights({
		meter,
		include: 500,
		debits: [
			{ from: 2500, to: 3500, microUsd: 2 },
			{ from: 0, to: 1500, microUsd: 3 },
		],
		dailyUnits: [
			{
				day: later,
				hour: 3,
				meter,
				...member,
				actorUserId: 'forgiven',
				units: 500,
			},
			{
				day: later,
				hour: 2,
				meter,
				...member,
				actorUserId: 'paid',
				units: 1000,
			},
			{
				day: later,
				hour: 1,
				meter,
				...member,
				actorUserId: 'forgiven',
				units: 1000,
			},
			{ day: later, hour: 0, meter, ...member, actorUserId: 'carry', units: 1 },
			{ day, hour: 23, meter, ...member, units: 1999 },
			{
				day,
				meter: 'customer_code_cpu_ms',
				...member,
				actorUserId: 'other-meter',
				units: 999_999_999,
			},
		],
	})
	expect(shares).toEqual([
		{ actorUserId: 'member', automationSource: null, weight: 2 },
		{ actorUserId: 'carry', automationSource: null, weight: 1 },
		{ actorUserId: 'paid', automationSource: null, weight: 2 },
	])
})

test('a mixed hour preserves the rounding of each paid entry when automation runs on both sides of a member', () => {
	const meter = 'durable_object_rows_read'
	const hour = 7
	const automated = {
		day,
		meter,
		hour,
		actorUserId: '',
		automationSource: 'schedule',
	} as const
	const forgiven = {
		...automated,
		...member,
		actorUserId: 'forgiven',
		firstMs: 0,
		lastMs: 999,
		units: 1_050,
	}
	const human = {
		...automated,
		...member,
		firstMs: 2_000,
		lastMs: 2_999,
		units: 8_692,
	}
	const debits = [
		{ from: 1_050, to: 11_115, microUsd: 20 },
		{ from: 11_115, to: 19_807, microUsd: 17 },
		{ from: 19_807, to: 21_567, microUsd: 4 },
	]
	const needsDetail = new Set<string>()
	expect(
		buildBudgetSpendActorWeights({
			meter,
			include: 0,
			debits,
			needsDetail,
			dailyUnits: [
				forgiven,
				human,
				{ ...automated, firstMs: 1_000, lastMs: 3_999, units: 11_825 },
			],
		}),
	).toEqual([])
	expect([...needsDetail]).toEqual([day + 'T07'])
	expect(
		buildBudgetSpendActorWeights({
			meter,
			include: 0,
			debits,
			dailyUnits: [
				forgiven,
				human,
				{ ...automated, firstMs: 3_000, lastMs: 3_999, units: 1_760 },
				{ ...automated, firstMs: 1_000, lastMs: 1_999, units: 10_065 },
			],
		}),
	).toEqual([
		{ actorUserId: null, automationSource: 'schedule', weight: 24 },
		{ actorUserId: 'member', automationSource: null, weight: 17 },
	])
})
