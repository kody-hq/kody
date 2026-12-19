/**
 * Monthly Worker compute, Rows read and CPU time include math and
 * the credits guidance shown next to those meters. Includes live on
 * {@link resolvePlanLimits}; debit rates on `credits.ts`.
 *
 * Nobody is invoiced for usage above an include. Purchasable Pro goes
 * include → credits → stop: a funded wallet is debited for it
 * (`billing/credit-debits.ts`) and an empty wallet stops new compute
 * ({@link resolvePastIncludeStop}). Accounts without a wallet are not
 * charged, bounded by their hard rate caps.
 *
 * All debit meters are customer-visible. Use their plain-language labels.
 */
import {
	creditDebitCostMicroUsd,
	creditDebitMeters,
	customerCpuDescription,
	creditDebitRates,
	type CreditDebitMeter,
} from './credits.ts'
import {
	applyLimitOverrides,
	creditsUnlockedResources,
	type CreditWalletState,
	type EntitlementLadder,
	type LimitOverride,
	type PlanName,
	type PlanLimits,
	resolvePlanLimits,
} from './plans.ts'

/**
 * Legacy Credits deep link. `/account/credits` and `/account/usage#credits`
 * redirect to the signed-in person's personal-org usage Credits section.
 * Prefer `orgUsageCreditsPath` from `#universal/org-pages.ts` when the
 * organization slug is known.
 * Remove when: legacy `/account/usage` and `/account/credits` links get no traffic.
 */
export const accountCreditsPath = '/account/usage#credits'

/**
 * Credits state for one monthly meter:
 * - `within_include` — at or under the include.
 * - `debiting_credits` — above the include; the funded wallet pays.
 * - `add_credits` — above the include on Pro with an empty wallet: new
 *   compute is stopped until credits are added.
 * - `switch_to_pro` — above the include on Free or retired Standard/Pro
 *   (no wallet; not charged).
 * - `not_charged` — above the include on an operator plan (`max`).
 */
const computeIncludeCreditsStatuses = [
	'within_include',
	'debiting_credits',
	'add_credits',
	'switch_to_pro',
	'not_charged',
] as const

export type ComputeIncludeCreditsStatus =
	(typeof computeIncludeCreditsStatuses)[number]

export type ComputeOverageWarningResource = CreditDebitMeter

/** One list for billing, account usage, rate cards, and warnings. */
export const customerFacingComputeOverageMeters = creditDebitMeters

export function isCustomerFacingComputeMeter(
	resource: string,
): resource is (typeof customerFacingComputeOverageMeters)[number] {
	return (customerFacingComputeOverageMeters as ReadonlyArray<string>).includes(
		resource,
	)
}

export const computeOverageWarningResourceLabels = {
	unique_worker_days: 'Worker compute',
	durable_object_rows_read: 'Rows read',
	customer_code_cpu_ms: 'CPU time (ms)',
} as const satisfies Record<ComputeOverageWarningResource, string>

/** Unit nouns for counts ("350 worker-compute days", "5,000,000,000 rows read"). */
export const computeOverageUnitLabels = {
	unique_worker_days: 'worker-compute days',
	durable_object_rows_read: 'rows read',
	customer_code_cpu_ms: 'CPU-ms',
} as const satisfies Record<ComputeOverageWarningResource, string>

export type ComputeOverageResourceVisibility = {
	group: 'monthly'
	kind: 'counter'
	whatCounts: string
	howToReduce: string
}

/**
 * Plain-language copy for account usage UI, `usageGet`, warning emails,
 * and compute-include denials. Keep factual and terse. Avoid Cloudflare
 * “unique worker day” / UWD jargon on customer surfaces.
 */
export const computeOverageResourceVisibility = {
	unique_worker_days: {
		group: 'monthly',
		kind: 'counter',
		whatCounts:
			'Counts each distinct worker used for your account once per UTC day, rolled up for the month. Reusing the same worker on the same UTC day does not add another unit.',
		howToReduce:
			'Keep package code stable so the same worker stays warm. For ad hoc execute, reuse the same module graph and vary args via params, or run locally with `npx -y @kodycodes/cli@latest execute` (Node 22.19+); if it is not signed in, call `api` with `cliCredentialBootstrap` and run its `cli_command`. Consolidate one-off execute runs into saved packages or jobs.',
	},
	durable_object_rows_read: {
		group: 'monthly',
		kind: 'counter',
		whatCounts:
			'SQLite rows read by your Durable Object package storage this UTC month.',
		howToReduce: 'Read less from package storage, cache repeated queries.',
	},
	customer_code_cpu_ms: {
		group: 'monthly',
		kind: 'counter',
		whatCounts: customerCpuDescription,
		howToReduce:
			'Cache repeated calculations, process smaller batches or run locally with the Kody CLI.',
	},
} as const satisfies Record<
	ComputeOverageWarningResource,
	ComputeOverageResourceVisibility
>

export type MonthlyComputeUsage = Record<CreditDebitMeter, number>

function monthlyIncludes(limits: PlanLimits): MonthlyComputeUsage {
	return {
		unique_worker_days: limits.maxUniqueWorkerDaysPerMonth,
		durable_object_rows_read: limits.maxDurableObjectRowsReadPerMonth,
		customer_code_cpu_ms: limits.maxDynamicWorkerCpuMsPerMonth,
	}
}

function nonNegativeInteger(value: number): number {
	if (!Number.isFinite(value) || value <= 0) return 0
	return Math.trunc(value)
}

/** Include-then-credits amounts for one UTC month. Only funded wallets pay. */
export function computeMonthlyOverage(input: {
	plan: PlanName
	ladder: EntitlementLadder
	creditWallet: CreditWalletState
	usage: MonthlyComputeUsage
}) {
	const included = monthlyIncludes(
		resolvePlanLimits(input.plan, input.ladder, input.creditWallet),
	)
	const billable = { ...input.usage }
	let creditsCostMicroUsd = 0
	for (const meter of creditDebitMeters) {
		billable[meter] = Math.max(
			0,
			nonNegativeInteger(input.usage[meter]) - included[meter],
		)
		creditsCostMicroUsd += creditDebitCostMicroUsd(meter, billable[meter])
	}
	return { included, billable, creditsCostMicroUsd }
}

export type PastIncludeStop = {
	resource: ComputeOverageWarningResource
	limit: number
	current: number
}

/**
 * The monthly meter that stops new compute on an empty purchasable-Pro
 * wallet, or `null` when nothing is stopped. Only `empty` stops: a funded
 * wallet pays past the include, and plans without a wallet keep their hard
 * rate caps instead. Check in rate-card order when several are past.
 *
 * Admin overrides move only the stop, never the plan include used to
 * settle funded wallets.
 */
export function resolvePastIncludeStop(input: {
	plan: PlanName
	ladder: EntitlementLadder
	creditWallet: CreditWalletState
	usage: MonthlyComputeUsage
	limitOverrides?: ReadonlyArray<LimitOverride>
	now?: Date
}): PastIncludeStop | null {
	if (input.creditWallet !== 'empty') return null
	const stopAt = resolvePastIncludeStopLimits(input)
	for (const resource of creditDebitMeters) {
		const current = nonNegativeInteger(input.usage[resource])
		if (current > stopAt[resource]) {
			return { resource, limit: stopAt[resource], current }
		}
	}
	return null
}

/**
 * Where an empty wallet stops: the plan include, or a higher admin override
 * of that monthly cap. Stop warnings and alarms compare against this so they
 * never report runs as stopped while the override still admits them.
 */
export function resolvePastIncludeStopLimits(input: {
	plan: PlanName
	ladder: EntitlementLadder
	creditWallet: CreditWalletState
	limitOverrides?: ReadonlyArray<LimitOverride>
	now?: Date
}): Record<ComputeOverageWarningResource, number> {
	const stopAt = applyLimitOverrides(
		resolvePlanLimits(input.plan, input.ladder, input.creditWallet),
		input.limitOverrides,
		input.now,
	)
	return monthlyIncludes(stopAt)
}

export function computeOverageIncludePercent(
	current: number,
	include: number,
): number | null {
	if (!Number.isFinite(current) || current < 0) return 0
	if (!Number.isFinite(include) || include <= 0) return current > 0 ? 1 : 0
	return current / include
}

export function resolveComputeIncludeCreditsStatus(input: {
	plan: PlanName
	creditWallet: CreditWalletState
	pastInclude: boolean
}): ComputeIncludeCreditsStatus {
	if (!input.pastInclude) return 'within_include'
	switch (input.creditWallet) {
		case 'funded':
			return 'debiting_credits'
		case 'empty':
			return 'add_credits'
		case 'none':
			return input.plan === 'max' ? 'not_charged' : 'switch_to_pro'
		default: {
			const exhaustive: never = input.creditWallet
			throw new Error(`Unknown credit wallet state: ${String(exhaustive)}`)
		}
	}
}

/**
 * Reduction advice plus the credits next step for one monthly meter.
 * Every non-operator account points at {@link accountCreditsPath}; Free and
 * retired plans land there on the switch-to-Pro prompt.
 */
export function buildComputeOverageHowToReduce(
	resource: ComputeOverageWarningResource,
	plan: PlanName,
	creditWallet: CreditWalletState,
): string {
	const base = computeOverageResourceVisibility[resource].howToReduce
	const guidance = buildComputeOverageCreditsGuidance(
		resource,
		plan,
		creditWallet,
	)
	return guidance ? `${base} ${guidance}` : base
}

/** The credits next step alone (empty for operator `max`). */
export function buildComputeOverageCreditsGuidance(
	resource: ComputeOverageWarningResource,
	plan: PlanName,
	creditWallet: CreditWalletState,
): string {
	const rate = creditDebitRates[resource].label
	switch (creditWallet) {
		case 'funded':
			return `Usage beyond your included amount is charged from your credits at ${rate} and stops when they run out.`
		case 'empty':
			return `With no credits left, usage beyond your included amount stops. Add credits at ${accountCreditsPath} to keep going; usage beyond your included amount is charged at ${rate}.`
		case 'none':
			if (plan === 'max') return ''
			return plan === 'free'
				? 'On Free this is informational: it never charges you or stops runs. Execute caps are your limit.'
				: `Usage above the include is not charged on your plan. Switch to Pro at ${accountCreditsPath} to add credits.`
		default: {
			const exhaustive: never = creditWallet
			throw new Error(`Unknown credit wallet state: ${String(exhaustive)}`)
		}
	}
}

/**
 * Credits only help rate/compute limits a funded wallet raises and the
 * monthly compute meters it pays for; stock, email, storage, and
 * concurrency warnings get no credits link (purchasable Pro stock is on
 * the subscription base table).
 */
export function warningOffersCredits(resource: string): boolean {
	return (
		(creditsUnlockedResources as ReadonlyArray<string>).includes(resource) ||
		(creditDebitMeters as ReadonlyArray<string>).includes(resource)
	)
}
