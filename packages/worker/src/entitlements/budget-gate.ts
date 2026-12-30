import { utcMonthKey } from '@kody-internal/shared/date-keys.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	buildBudgetSpendActorWeights,
	type BudgetDebit,
	type BudgetSpendAttributionDailyUnit,
	type BudgetSpendAttributionInclude,
} from '#universal/budget-spend-attribution.ts'
import {
	addBudgetSpend,
	type BudgetSpend,
	type BudgetLedgerSpend,
} from './budget-ledger-spend.ts'
import { refineBudgetHours } from '#worker/usage/budget-hour-detail.ts'
import type { UsageAggregationEnv } from '#worker/usage/aggregate-rollups.ts'
import { creditDebitMeters, type CreditDebitMeter } from '#universal/credits.ts'
import {
	backgroundRunBilledActor,
	type RequestSource,
} from '#worker/request-context/request-context.ts'
import type { TransactionalEmailEnv } from '#worker/email/sender-config.ts'
import { reportConsumerWarning } from '#worker/outbound/consumer-errors.ts'
import { sendBudgetHitEmail } from '#worker/billing/org-budget-hit-emails.ts'
import { resolveEffectiveUserBudgetMicroUsd } from '#worker/orgs/billing.ts'
import { isBudgetLimitError, type BudgetLimitError } from './errors.ts'
import {
	checkUserMeterBudgetAndRecord,
	type UserMeterEnv,
	userMeterRpc,
} from './user-meter-client.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { deferWork } from '#worker/deferred-work.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

type OrgBudgetHitEmailEnv = Pick<
	Env,
	| 'BUNDLE_ARTIFACTS_KV'
	| 'CLOUDFLARE_ACCOUNT_ID'
	| 'CLOUDFLARE_API_BASE_URL'
	| 'CLOUDFLARE_API_TOKEN'
> &
	TransactionalEmailEnv

export type OrgBudgetGateContext = {
	orgId: OwnerId
	orgSlug?: string | null
	actorUserId?: string | null
	actorUsername?: string | null
	automationSource?: string | null
}

/** Missing or deleted org rows skip the gate. Query errors propagate so a D1 fault never disables budget enforcement. */
async function orgBudgetEnforcementAvailable(
	db: D1Database,
	orgId: OwnerId,
): Promise<boolean> {
	const row = await db
		.prepare(
			`SELECT 1 AS ok FROM orgs WHERE id = ?${andLiveDeletedAtSql()} LIMIT 1`,
		)
		.bind(orgId)
		.first<{ ok: number }>()
	return row != null
}

async function loadBudgetLimits(input: {
	db: D1Database
	orgId: OwnerId
	actorUserId: string | null
}): Promise<{
	userBudgetMicroUsd: number | null
	automationBudgetMicroUsd: number | null
} | null> {
	// Check existence, defaults and any personal override in one snapshot.
	// A deleted override must leave the org default in force.
	const row = await input.db
		.prepare(
			`SELECT o.default_user_budget_micro_usd, o.automation_budget_micro_usd,
		        b.monthly_budget_micro_usd
		 FROM orgs o
		 LEFT JOIN org_user_budgets b ON b.org_id = o.id AND b.user_id = ?
		   AND b.deleted_at IS NULL
		 WHERE o.id = ?${andLiveDeletedAtSql('o')}`,
		)
		.bind(input.actorUserId, input.orgId)
		.first<{
			default_user_budget_micro_usd: number | null
			automation_budget_micro_usd: number | null
			monthly_budget_micro_usd: number | null
		}>()
	if (!row) return null
	return {
		userBudgetMicroUsd: resolveEffectiveUserBudgetMicroUsd({
			individualBudget: row.monthly_budget_micro_usd,
			orgDefaultBudget: row.default_user_budget_micro_usd,
		}),
		automationBudgetMicroUsd: row.automation_budget_micro_usd,
	}
}

function orgSlugLabel(orgSlug: string | null | undefined) {
	const trimmed = orgSlug?.trim()
	return trimmed && trimmed.length > 0 ? trimmed : 'org'
}

/**
 * Real-time org budget gate backed by the org-scoped UserMeter durable object
 * (name key is org id; personal org ids match the owner user id).
 */
function notifyBudgetHitFireAndForget(input: {
	env: UserMeterEnv & OrgBudgetHitEmailEnv
	db: D1Database
	orgId: OwnerId
	actorUserId: string | null
	budgetError: BudgetLimitError
	now?: Date
}) {
	deferWork('org-budget-hit-email-failed', () =>
		sendBudgetHitEmail({
			env: input.env,
			db: input.db,
			orgId: input.orgId,
			details: input.budgetError.details,
			actorUserId: input.actorUserId,
			now: input.now,
		}).catch((error: unknown) => {
			console.warn('org-budget-hit-email-failed', error)
		}),
	)
}

export async function assertWithinOrgBudget(input: {
	db: D1Database
	env: UserMeterEnv
	orgId: OwnerId
	orgSlug?: string | null
	actorUserId: string | null
	automationSource: string | null
	actorUsername?: string | null
	estimatedDeltaMicroUsd: number
	now?: Date
}): Promise<void> {
	const actorUserId = input.actorUserId
	const isAutomation = actorUserId == null && input.automationSource != null
	const limits = await loadBudgetLimits({
		db: input.db,
		orgId: input.orgId,
		actorUserId: isAutomation ? null : actorUserId,
	})
	if (!limits) return
	const userBudget = isAutomation ? null : limits.userBudgetMicroUsd
	const automationBudget = isAutomation ? limits.automationBudgetMicroUsd : null
	if (userBudget == null && automationBudget == null) {
		return
	}
	const month = utcMonthKey(input.now ?? new Date())
	try {
		await checkUserMeterBudgetAndRecord({
			env: input.env,
			userId: input.orgId,
			check: {
				month,
				actorUserId: isAutomation ? null : actorUserId,
				automationSource: input.automationSource,
				deltaMicroUsd: input.estimatedDeltaMicroUsd,
				userBudgetMicroUsd: userBudget,
				automationBudgetMicroUsd: automationBudget,
				actorUsername: input.actorUsername,
				orgSlug: orgSlugLabel(input.orgSlug),
			},
		})
	} catch (error) {
		if (isBudgetLimitError(error)) {
			notifyBudgetHitFireAndForget({
				env: input.env as UserMeterEnv & OrgBudgetHitEmailEnv,
				db: input.db,
				orgId: input.orgId,
				actorUserId: isAutomation ? null : actorUserId,
				budgetError: error,
				now: input.now,
			})
		}
		throw error
	}
}

/** Whether MTD budget counters should move for this UTC month (live gate month only). */
export function shouldMutateBudgetMtdForMonth(
	month: string,
	now: Date,
): boolean {
	const current = utcMonthKey(now)
	return month === current
}

/**
 * Map a background run (job, webhook, subscription) to its org budget gate
 * context. Enablement runs and inherited runs bill their person; legacy
 * Automation bills the org's automation budget.
 * Permanent: legacy equal-id orgs stay keyed at their stable user id indefinitely (ADR 0063).
 */
export function orgBudgetForJobExecution(input: {
	orgId: OwnerId
	orgSlug: string | null
	source: RequestSource
}): OrgBudgetGateContext {
	const actor = backgroundRunBilledActor(input.source)
	if (actor?.userId) {
		return {
			orgId: input.orgId,
			orgSlug: input.orgSlug,
			actorUserId: actor.userId,
			actorUsername: actor.username ?? null,
		}
	}
	const automationSource =
		input.source.kind === 'schedule'
			? 'schedule'
			: input.source.kind === 'webhook'
				? 'webhook'
				: input.source.kind === 'inbound-email'
					? 'email'
					: input.source.kind === 'platform-event'
						? 'event'
						: 'schedule'
	return {
		orgId: input.orgId,
		orgSlug: input.orgSlug,
		automationSource,
		actorUserId: null,
	}
}

/** Record metered spend without re-checking limits (ledger reconciliation). */
export async function recordOrgBudgetSpend(input: {
	db: D1Database
	env: UserMeterEnv
	orgId: OwnerId
	orgSlug?: string | null
	actorUserId: string | null
	automationSource: string | null
	deltaMicroUsd: number
	now?: Date
	/** Defaults to the UTC month of `now`; past months skip MTD mutation. */
	month?: string
}): Promise<void> {
	const delta = Math.max(0, Math.floor(Number(input.deltaMicroUsd)))
	if (delta === 0) return
	if (!(await orgBudgetEnforcementAvailable(input.db, input.orgId))) {
		return
	}
	const now = input.now ?? new Date()
	const month = input.month ?? utcMonthKey(now)
	if (!shouldMutateBudgetMtdForMonth(month, now)) {
		console.info('org_budget_spend_skip_past_month', {
			orgId: input.orgId,
			month,
			currentMonth: utcMonthKey(now),
		})
		return
	}
	const actorUserId = input.actorUserId
	const isAutomation = actorUserId == null && input.automationSource != null
	await checkUserMeterBudgetAndRecord({
		env: input.env,
		userId: input.orgId,
		check: {
			month,
			actorUserId: isAutomation ? null : actorUserId,
			automationSource: input.automationSource,
			deltaMicroUsd: delta,
			userBudgetMicroUsd: null,
			automationBudgetMicroUsd: null,
			orgSlug: orgSlugLabel(input.orgSlug),
		},
	})
}

export function orgBudgetFromGateContext(
	userId: OwnerId,
	context?: OrgBudgetGateContext | null,
): Required<
	Pick<
		OrgBudgetGateContext,
		'orgId' | 'orgSlug' | 'actorUserId' | 'actorUsername' | 'automationSource'
	>
> {
	return {
		orgId: context?.orgId ?? userId,
		orgSlug: context?.orgSlug ?? null,
		actorUserId: context?.automationSource
			? null
			: (context?.actorUserId ?? userId),
		actorUsername: context?.actorUsername ?? null,
		automationSource: context?.automationSource ?? null,
	}
}

/**
 * Idempotent org budget MTD sync from committed `credit_ledger_entries`
 * debits. Uses UserMeter `replaceBudgetSpendFromLedger` (absolute replace)
 * so a failed post-debit write is repaired on the next settle without
 * double-counting. Source of truth is the ledger; attribution weights are
 * overage-only.
 */
export async function syncOrgBudgetSpendFromCreditLedger(input: {
	db: D1Database
	env: UserMeterEnv & Partial<UsageAggregationEnv>
	orgId: OwnerId
	month: string
	includes?: ReadonlyArray<BudgetSpendAttributionInclude>
	/** Hosted sweeps supply the split before D1 groups subjects by package. */
	dailyUnits?: ReadonlyArray<BudgetSpendAttributionDailyUnit>
	now?: Date
}): Promise<void> {
	const now = input.now ?? new Date()
	if (!shouldMutateBudgetMtdForMonth(input.month, now)) {
		return
	}
	if (!(await orgBudgetEnforcementAvailable(input.db, input.orgId))) {
		return
	}
	const debits = await loadBudgetDebits(input)
	if (debits.size === 0) return
	const dailyUnits = input.dailyUnits ?? (await loadBudgetDailyUnits(input))
	const byMeter: NonNullable<BudgetLedgerSpend['byMeter']> = {}
	const totals: BudgetSpend = { users: {}, automation: 0 }
	let incomplete = false
	for (const [meter, paid] of debits) {
		const totalDebited = paid.reduce((sum, debit) => sum + debit.microUsd, 0)
		const replay = {
			dailyUnits,
			meter,
			include: input.includes?.find((row) => row.meter === meter)?.include ?? 0,
			debits: paid,
		}
		const needsDetail = new Set<string>()
		let shares = buildBudgetSpendActorWeights({ ...replay, needsDetail })
		if (input.dailyUnits && needsDetail.size) {
			const refined = await refineBudgetHours({
				env: input.env,
				orgId: input.orgId,
				dailyUnits,
				meter,
				hours: needsDetail,
			}).catch((error: unknown) => {
				// Do not let a timing lookup block the other complete meters.
				reportConsumerWarning('org-budget-hour-detail-failed', {
					meter,
					name: error instanceof Error ? error.name : 'unknown',
				})
				return null
			})
			if (refined)
				shares = buildBudgetSpendActorWeights({
					...replay,
					dailyUnits: refined,
				})
		}
		const totalWeight = shares.reduce((sum, share) => sum + share.weight, 0)
		if (totalWeight <= 0) {
			// A missing row is not anonymous usage. Only covered local and
			// hosted rows can contribute to a verified split.
			incomplete = true
			continue
		}
		// Normalize each complete meter to its own committed ledger amount.
		const split: BudgetSpend = { users: {}, automation: 0 }
		byMeter[meter] = split
		let allocated = 0
		for (let index = 0; index < shares.length; index += 1) {
			const share = shares[index]!
			const isLast = index === shares.length - 1
			const slice = isLast
				? totalDebited - allocated
				: Math.floor((totalDebited * share.weight) / totalWeight)
			allocated += slice
			if (slice <= 0) continue
			addBudgetSpend(split, share.actorUserId, slice)
			addBudgetSpend(totals, share.actorUserId, slice)
		}
	}

	if (!Object.keys(byMeter).length) return
	const meter = userMeterRpc({ env: input.env, userId: input.orgId })
	const spend = { month: input.month, ...totals, byMeter }
	// On a partial replay UserMeter adds the missing meters' last confirmed
	// shares before raising each counter. A full replay replaces estimates.
	await withDeadline(
		{
			label: incomplete
				? 'meter.recompute_budget_spend'
				: 'meter.replace_budget_spend_from_ledger',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() =>
			incomplete
				? meter.recomputeBudgetSpend(spend)
				: meter.replaceBudgetSpendFromLedger(spend),
	)
}

/** The ledger key records where a charge began. Progress alone also
 * includes usage forgiven during wallet creation, top-up and settlement. */
async function loadBudgetDebits(input: {
	db: D1Database
	orgId: OwnerId
	month: string
}) {
	const { results } = await input.db
		.prepare(
			`SELECT id, meter, units, -amount_micro_usd AS micro_usd
			 FROM credit_ledger_entries
			 WHERE user_id = ?
			   AND month = ?
			   AND kind = 'debit'`,
		)
		.bind(input.orgId, input.month)
		.all<{ id: string; meter: string; units: number; micro_usd: number }>()
	const debits = new Map<CreditDebitMeter, Array<BudgetDebit>>()
	for (const row of results) {
		const meter = asCreditDebitMeter(row.meter)
		if (!meter) continue
		const from = Number(row.id.slice(row.id.lastIndexOf(':') + 1))
		if (
			!Number.isSafeInteger(from) ||
			from < 0 ||
			!(row.units > 0) ||
			!(row.micro_usd > 0)
		) {
			throw new Error('Invalid credit debit interval')
		}
		const paid = debits.get(meter) ?? []
		paid.push({ from, to: from + row.units, microUsd: row.micro_usd })
		debits.set(meter, paid)
	}
	return debits
}

async function loadBudgetDailyUnits(input: {
	db: D1Database
	orgId: OwnerId
	month: string
}): Promise<Array<BudgetSpendAttributionDailyUnit>> {
	const monthPrefix = `${input.month}-`
	const meterList = creditDebitMeters.map((meter) => `'${meter}'`).join(', ')
	try {
		const { results } = await input.db
			.prepare(
				`SELECT
					day,
					meter,
					COALESCE(actor_user_id, '') AS actor_user_id,
					COALESCE(automation_source, '') AS automation_source,
					SUM(units) AS units
				 FROM usage_attribution_daily
				 WHERE user_id = ?
				   AND day >= ?
				   AND day < ?
				   AND meter IN (${meterList})
				 GROUP BY day, meter,
					COALESCE(actor_user_id, ''),
					COALESCE(automation_source, '')`,
			)
			.bind(
				input.orgId,
				`${monthPrefix}01`,
				// Exclusive upper bound: first day of next month (month is YYYY-MM).
				nextUtcMonthDay(input.month),
			)
			.all<{
				day: string
				meter: string
				actor_user_id: string
				automation_source: string
				units: number
			}>()
		const dailyUnits = []
		for (const row of results ?? []) {
			const meter = asCreditDebitMeter(row.meter)
			if (!meter) continue
			const units = Number(row.units)
			if (!Number.isFinite(units) || units <= 0) continue
			dailyUnits.push({
				day: row.day,
				meter,
				// Only observed units without a subject belong to the org.
				actorUserId: row.actor_user_id || input.orgId,
				automationSource: row.automation_source,
				units,
			})
		}
		return dailyUnits
	} catch (error) {
		console.error('org-budget-spend-shares-failed', {
			orgId: input.orgId,
			month: input.month,
			error,
		})
		throw error
	}
}

function asCreditDebitMeter(meter: string): CreditDebitMeter | null {
	return (creditDebitMeters as ReadonlyArray<string>).includes(meter)
		? (meter as CreditDebitMeter)
		: null
}

function nextUtcMonthDay(month: string): string {
	const [yearText, monthText] = month.split('-')
	const year = Number(yearText)
	const monthIndex = Number(monthText)
	if (!Number.isFinite(year) || !Number.isFinite(monthIndex)) {
		return `${month}-32`
	}
	if (monthIndex >= 12) {
		return `${year + 1}-01-01`
	}
	return `${year}-${String(monthIndex + 1).padStart(2, '0')}-01`
}
