import { arePaidPurchasesClosed } from '#worker/billing/paid-purchases.ts'
import { allowanceRenewal } from '#universal/usage-credit-policy.ts'
import {
	buildMonthlySafetyCapMessage,
	buildMonthlySafetyCapNextStep,
	monthlySafetyCapErrorCode,
	monthlySafetyCaps,
	type MonthlySafetyCapErrorDetails,
} from '#universal/monthly-safety-caps.ts'
import { orgCreditsPath, orgBillingPath } from '#universal/org-pages.ts'
import {
	accountCreditsPath,
	buildComputeOverageCreditsGuidance,
	computeOverageResourceVisibility,
	computeOverageUnitLabels,
	computeOverageWarningResourceLabels,
	type ComputeIncludeCreditsStatus,
	type ComputeOverageWarningResource,
} from '#universal/compute-overage.ts'
import {
	nextUtcDayStart,
	nextUtcWeekStart,
} from '@kody-internal/shared/date-keys.ts'
import { preferLocalExecuteLimitGuidance } from '#universal/prefer-local-cli-execute.ts'
import { routes } from '#universal/routes.ts'
import {
	entitlementResourceLabels,
	entitlementResourceWindows,
	formatMinJobInterval,
	hasHigherPublicPlan,
	isCreditsUnlockedResource,
	isWeeklyComputeWindowResource,
	type CreditWalletState,
	parsePlanName,
	weeklyEntitlementResourceLabel,
	type EntitlementResource,
	type EntitlementResourceWindow,
	type PlanName,
	type WeeklyComputeWindowResource,
} from '#universal/plans.ts'

export const entitlementLimitErrorCode = 'entitlement_limit_exceeded' as const

export type EntitlementLimitWindow = 'day' | 'week'

export type EntitlementLimitErrorDetails = {
	code: typeof entitlementLimitErrorCode
	resource: EntitlementResource
	/** Always a known plan name (including `max` when plan lookup short-circuits). */
	plan: PlanName
	limit: number
	current: number
	upgradeHint: string
	/** Which hard window blocked. Omit for stock/count resources. */
	window?: EntitlementLimitWindow
	/**
	 * Org whose plan/meter was charged. Present when the denial path could
	 * resolve the org; omitted from older stored messages.
	 */
	orgSlug?: string
	/** Absolute reset instant for metered windows (ISO). Derived from the calendar, not hard-coded. */
	resetAt?: string
}

/**
 * Offer credits for eligible resources when purchases are open. A null
 * result lets the hint builder fall back to any available plan upgrade.
 */
export function entitlementCreditsOffer(
	resource: EntitlementResource,
	plan: PlanName,
	creditWallet: CreditWalletState,
): string | null {
	if (!isCreditsUnlockedResource(resource) || plan === 'max') return null
	if (arePaidPurchasesClosed()) return null
	switch (creditWallet) {
		case 'empty':
			return `add credits at ${accountCreditsPath} to keep going past your include`
		case 'funded':
			return null
		case 'none':
			return hasHigherPublicPlan(plan)
				? null
				: `Pro with prepaid credits at ${accountCreditsPath} runs past its include`
		default: {
			const exhaustive: never = creditWallet
			throw new Error(`Unknown credit wallet state: ${String(exhaustive)}`)
		}
	}
}

/**
 * Next step appended to every entitlement denial, derived from the
 * resource's window: metered windows say when they reset, standing counts
 * say what to remove. Purchase offers depend on the credits gate and
 * the availability of a higher public plan.
 */
export function buildEntitlementUpgradeHint(input: {
	resource: EntitlementResource
	plan: PlanName
	creditWallet?: CreditWalletState
	billingPath?: string
	/** Org Usage page for the charged org; preferred recovery link. */
	usagePath?: string
	/** Which hard window blocked a `utc_day` resource. Defaults to `day`. */
	window?: EntitlementLimitWindow
	now?: Date
}) {
	const resourceWindow = entitlementResourceWindows[input.resource]
	const reset = buildWindowResetSentence({
		resourceWindow,
		deniedWindow: input.window ?? 'day',
		now: input.now ?? new Date(),
	})
	const usageSentence = input.usagePath
		? `See usage at ${input.usagePath}.`
		: null
	const creditsOffer = entitlementCreditsOffer(
		input.resource,
		input.plan,
		input.creditWallet ?? 'none',
	)
	const upgradeOffer = hasHigherPublicPlan(input.plan)
		? `upgrade your plan at ${input.billingPath ?? '/@<slug>/-/billing'}`
		: null
	const actions = [
		reduceGuidance(input.resource, resourceWindow),
		creditsOffer ?? upgradeOffer,
	].filter((action) => action !== null)
	const actionSentence =
		actions.length > 0 ? capitalizeSentence(actions.join(', or ')) : null
	return [reset, usageSentence, actionSentence]
		.filter((part) => part !== null)
		.join(' ')
}

/** Absolute reset instant for a metered entitlement window, or null when standing. */
function entitlementLimitResetAt(input: {
	resource: EntitlementResource
	window?: EntitlementLimitWindow
	now?: Date
}): string | null {
	const resourceWindow = entitlementResourceWindows[input.resource]
	const now = input.now ?? new Date()
	switch (resourceWindow) {
		case 'utc_day': {
			const resetAt =
				input.window === 'week' ? nextUtcWeekStart(now) : nextUtcDayStart(now)
			return resetAt.toISOString()
		}
		case 'utc_minute': {
			const resetAt = new Date(now)
			resetAt.setUTCSeconds(0, 0)
			resetAt.setUTCMinutes(resetAt.getUTCMinutes() + 1)
			return resetAt.toISOString()
		}
		case 'standing':
		case 'per_item':
			return null
		default: {
			const exhaustive: never = resourceWindow
			throw new Error(`Unknown resource window: ${String(exhaustive)}`)
		}
	}
}

function reduceGuidance(
	resource: EntitlementResource,
	resourceWindow: EntitlementResourceWindow,
): string | null {
	switch (resourceWindow) {
		case 'standing':
			if (resource === 'storage_bytes') {
				return 'Delete package or job storage you no longer need, or discard active repo sessions with repoDiscardSession'
			}
			return `Remove or finish existing ${entitlementResourceLabels[resource]} you no longer need`
		case 'per_item':
			return `Use fewer ${entitlementResourceLabels[resource]}`
		case 'utc_day':
			return resource === 'execute_unique_workers_per_day'
				? `Rerun code you already ran today and vary params; repeats are free. ${preferLocalExecuteLimitGuidance}`
				: null
		case 'utc_minute':
			return null
		default: {
			const exhaustive: never = resourceWindow
			throw new Error(`Unknown resource window: ${String(exhaustive)}`)
		}
	}
}

function buildWindowResetSentence(input: {
	resourceWindow: EntitlementResourceWindow
	deniedWindow: EntitlementLimitWindow
	now: Date
}): string | null {
	switch (input.resourceWindow) {
		case 'utc_day': {
			if (input.deniedWindow === 'week') {
				const resetAt = nextUtcWeekStart(input.now)
				return `This weekly limit resets Monday 00:00 UTC, in ${formatTimeUntil(input.now, resetAt)}.`
			}
			const resetAt = nextUtcDayStart(input.now)
			return `This daily limit resets at 00:00 UTC, in ${formatTimeUntil(input.now, resetAt)}.`
		}
		case 'utc_minute':
			return 'This limit resets when the next minute starts.'
		case 'standing':
		case 'per_item':
			return null
		default: {
			const exhaustive: never = input.resourceWindow
			throw new Error(`Unknown resource window: ${String(exhaustive)}`)
		}
	}
}

const minuteMs = 60 * 1000

/** Compact countdown such as `45m`, `1h 26m`, or `2d 5h 3m` (rounded up). */
function formatTimeUntil(now: Date, resetAt: Date) {
	const totalMinutes = Math.max(
		1,
		Math.ceil((resetAt.getTime() - now.getTime()) / minuteMs),
	)
	const days = Math.floor(totalMinutes / (24 * 60))
	const hours = Math.floor((totalMinutes % (24 * 60)) / 60)
	const minutes = totalMinutes % 60
	if (days > 0) return `${days}d ${hours}h ${minutes}m`
	if (hours > 0) return `${hours}h ${minutes}m`
	return `${minutes}m`
}

function capitalizeSentence(text: string) {
	return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`
}

/**
 * The one user-facing message format for every entitlement denial, across
 * MCP and UI surfaces. Keep changes here only; enforcement points must not
 * compose their own messages. Messages always name Kody so they are not
 * mistaken for a provider (GitHub, etc.) auth or rate-limit failure.
 */
function entitlementLimitLabel(
	resource: EntitlementResource,
	window: EntitlementLimitWindow | undefined,
) {
	if (window === 'week' && isWeeklyComputeWindowResource(resource)) {
		return weeklyEntitlementResourceLabel(resource)
	}
	return entitlementResourceLabels[resource]
}

export function buildEntitlementLimitMessage(
	details: EntitlementLimitErrorDetails,
) {
	const label = entitlementLimitLabel(details.resource, details.window)
	const orgPart = details.orgSlug ? ` for @${details.orgSlug}` : ''
	return `Kody plan limit reached${orgPart}: your "${details.plan}" plan allows at most ${details.limit} ${label} and you currently have ${details.current}. ${details.upgradeHint}`
}

export function parseEntitlementLimitMessage(
	message: string,
): EntitlementLimitErrorDetails | null {
	const weeklyLabels = (
		['execute_unique_workers_per_day', 'outbound_fetches_per_day'] as const
	).map((resource) => ({
		resource: resource satisfies WeeklyComputeWindowResource,
		label: weeklyEntitlementResourceLabel(resource),
		window: 'week' as const,
	}))
	const dailyLabels = (
		Object.entries(entitlementResourceLabels) as Array<
			[EntitlementResource, string]
		>
	).map(([resource, label]) => ({
		resource,
		label,
		window: undefined as EntitlementLimitWindow | undefined,
	}))
	// Weekly labels first so "this week" is not swallowed by "per day".
	// Accept both the current "Kody plan limit…" form and older stored
	// "Plan limit reached…" messages (jobs / activity history).
	const prefixes = [
		'^Kody plan limit reached(?: for @([^ :]+))?:',
		'^Plan limit reached:',
	]
	for (const entry of [...weeklyLabels, ...dailyLabels]) {
		for (const prefix of prefixes) {
			const match = new RegExp(
				`${prefix} your "([^"]+)" plan allows at most (\\d+) ${escapeRegex(entry.label)} and you currently have (\\d+)\\. (.+)$`,
			).exec(message)
			if (!match) continue

			const orgSlug =
				prefix.startsWith('^Kody') && match[1] ? match[1] : undefined
			const planIndex = prefix.startsWith('^Kody') ? 2 : 1
			const plan = parsePlanName(match[planIndex])
			if (!plan) return null
			const limit = Number(match[planIndex + 1])
			const current = Number(match[planIndex + 2])
			const upgradeHint = match[planIndex + 3] ?? ''
			if (!Number.isSafeInteger(limit) || !Number.isSafeInteger(current)) {
				return null
			}

			const usageMatch = /See usage at (\/@([^/\s]+)\/-\/usage)\./.exec(
				upgradeHint,
			)
			const parsedOrgSlug = orgSlug ?? usageMatch?.[2]

			return {
				code: entitlementLimitErrorCode,
				resource: entry.resource,
				plan,
				limit,
				current,
				upgradeHint,
				...(entry.window ? { window: entry.window } : {}),
				...(parsedOrgSlug ? { orgSlug: parsedOrgSlug } : {}),
			}
		}
	}
	return null
}

export class EntitlementLimitError extends Error {
	readonly details: EntitlementLimitErrorDetails

	constructor(
		details: Omit<EntitlementLimitErrorDetails, 'code' | 'now'> & {
			now?: Date
		},
	) {
		const { now, ...rest } = details
		const resetAt =
			rest.resetAt ??
			entitlementLimitResetAt({
				resource: rest.resource,
				window: rest.window,
				now,
			}) ??
			undefined
		const fullDetails: EntitlementLimitErrorDetails = {
			code: entitlementLimitErrorCode,
			...rest,
			...(resetAt ? { resetAt } : {}),
		}
		super(buildEntitlementLimitMessage(fullDetails))
		this.name = 'EntitlementLimitError'
		this.details = fullDetails
	}
}

export type ExecutionContextLimitScope = 'seat' | 'org'

/** Org-wide registration cap; separate from the per-person cap. */
export function executionContextOrgLimit(input: {
	plan: PlanName
	perSeat: number
	seats: number
}) {
	return input.plan === 'free'
		? input.perSeat
		: input.perSeat * Math.max(1, input.seats)
}

/** Format a registration refusal for the cap that blocked it. */
export function buildExecutionContextLimitMessage(input: {
	scope: ExecutionContextLimitScope
	plan: PlanName
	perSeat: number
	seats: number
	current: number
	orgSlug: string
}) {
	const seats = Math.max(1, input.seats)
	const limit =
		input.scope === 'seat'
			? input.perSeat
			: executionContextOrgLimit({ ...input, seats })
	const label =
		input.scope === 'seat'
			? `${limit} live execution contexts per person in this organization`
			: input.plan === 'free'
				? `${limit} live execution contexts in this organization (one pool on Free)`
				: `${limit} live execution contexts in this organization (${input.perSeat} per seat x ${seats} ${seats === 1 ? 'seat' : 'seats'})`
	const holder =
		input.scope === 'seat' ? 'you have registered' : 'the organization has'
	const page = routes.orgExecutionContexts.href({ orgSlug: input.orgSlug })
	const next = hasHigherPublicPlan(input.plan)
		? `upgrade your plan at ${orgBillingPath(input.orgSlug)}`
		: 'contact support at /support for a higher limit'
	return `Kody plan limit reached for @${input.orgSlug}: your "${input.plan}" plan allows at most ${label} and ${holder} ${input.current}. Revoke an unused context with \`kody context revoke <name>\` or on the execution contexts page at ${page}, or ${next}.`
}

export function isEntitlementLimitError(
	error: unknown,
): error is EntitlementLimitError {
	return (
		error instanceof EntitlementLimitError ||
		(error instanceof Error &&
			'details' in error &&
			typeof error.details === 'object' &&
			error.details !== null &&
			'code' in error.details &&
			error.details.code === entitlementLimitErrorCode)
	)
}

export const jobIntervalFloorErrorCode = 'job_interval_floor' as const

export type JobIntervalFloorErrorDetails = {
	code: typeof jobIntervalFloorErrorCode
	plan: PlanName
	minIntervalMs: number
	upgradeHint: string
}

/** Free and Pro share the 15-minute floor, so there is no upgrade offer. */
const jobIntervalFloorUpgradeHint = 'Space this job out.'

export function buildJobIntervalFloorMessage(
	details: JobIntervalFloorErrorDetails,
) {
	const interval = formatMinJobInterval(details.minIntervalMs)
	return `Your "${details.plan}" plan cannot run jobs more often than every ${interval}. ${details.upgradeHint}`
}

export function parseJobIntervalFloorMessage(
	message: string,
): JobIntervalFloorErrorDetails | null {
	const match =
		/^Your "([^"]+)" plan cannot run jobs more often than every (.*?)\. (.*)$/.exec(
			message,
		)
	if (!match) return null
	const plan = parsePlanName(match[1])
	if (!plan) return null
	const minIntervalMs = parseFormattedMinJobInterval(match[2] ?? '')
	if (minIntervalMs === null) return null
	return {
		code: jobIntervalFloorErrorCode,
		plan,
		minIntervalMs,
		upgradeHint: match[3] ?? '',
	}
}

function parseFormattedMinJobInterval(interval: string) {
	if (interval === 'None') return 0
	if (interval === '1 hour') return 60 * 60 * 1000
	if (interval === '1 minute') return 60 * 1000
	const hours = /^(\d+) hours$/.exec(interval)
	if (hours) {
		const value = Number(hours[1])
		if (!Number.isSafeInteger(value) || value < 1) return null
		return value * 60 * 60 * 1000
	}
	const minutes = /^(\d+) minutes$/.exec(interval)
	if (minutes) {
		const value = Number(minutes[1])
		if (!Number.isSafeInteger(value) || value < 1) return null
		return value * 60 * 1000
	}
	const milliseconds = /^(\d+) ms$/.exec(interval)
	if (milliseconds) {
		const value = Number(milliseconds[1])
		if (!Number.isSafeInteger(value) || value < 1) return null
		return value
	}
	return null
}

export const computeOverageLimitErrorCode =
	'compute_overage_include_reached' as const

export type ComputeOverageLimitErrorDetails = {
	code: typeof computeOverageLimitErrorCode
	resource: ComputeOverageWarningResource | 'tracked_cost_cents'
	creditsPath?: string
	plan: PlanName
	limit: number
	current: number
	whatCounts: string
	upgradeHint: string
	creditsStatus: ComputeIncludeCreditsStatus
}

function creditWalletForStatus(
	status: ComputeIncludeCreditsStatus,
): CreditWalletState {
	switch (status) {
		case 'debiting_credits':
			return 'funded'
		case 'add_credits':
			return 'empty'
		case 'within_include':
		case 'switch_to_pro':
		case 'not_charged':
			return 'none'
		default: {
			const exhaustive: never = status
			throw new Error(`Unknown credits status: ${String(exhaustive)}`)
		}
	}
}

/**
 * User-facing stop when a Pro org with an empty wallet exceeds a monthly
 * compute include. Enforcement points use this shared message.
 */
function buildComputeOverageLimitMessage(
	details: ComputeOverageLimitErrorDetails,
) {
	if (details.resource === 'tracked_cost_cents') {
		const interval = allowanceRenewal === 'monthly' ? 'Monthly' : 'One-time'
		return `${interval} $${details.limit / 100} usage allowance exhausted. ${details.upgradeHint}`
	}
	const label = computeOverageWarningResourceLabels[details.resource]
	const unit = computeOverageUnitLabels[details.resource]
	return `${label} include used up: your "${details.plan}" plan includes ${formatCount(details.limit)} ${unit} this UTC month and you have used ${formatCount(details.current)}. ${details.upgradeHint}`
}

export function parseComputeOverageLimitMessage(
	message: string,
): ComputeOverageLimitErrorDetails | null {
	const allowance =
		/^(?:Monthly|One-time) \$(\d+(?:\.\d{1,2})?) usage allowance exhausted\. /.exec(
			message,
		)
	if (allowance) {
		const limit = Math.round(Number(allowance[1]) * 100)
		if (!Number.isSafeInteger(limit)) return null
		return {
			...trackedCostDenial,
			limit,
			current: limit,
			upgradeHint: message.slice(allowance[0].length),
		}
	}
	const names: Array<{
		resource: ComputeOverageWarningResource
		label: string
		unit: string
	}> = (
		Object.keys(
			computeOverageWarningResourceLabels,
		) as Array<ComputeOverageWarningResource>
	).map((resource) => ({
		resource,
		label: computeOverageWarningResourceLabels[resource],
		unit: computeOverageUnitLabels[resource],
	}))
	// Keep the old label and unit for 30-day run-record replay.
	names.push({
		resource: 'unique_worker_days',
		label: 'Worker compute',
		unit: 'worker-compute days',
	})
	for (const { resource, label, unit } of names) {
		const match = new RegExp(
			`^${escapeRegex(label)} include used up: your "([^"]+)" plan includes ([\\d,]+) ${escapeRegex(unit)} this UTC month and you have used ([\\d,]+)\\. (.+)$`,
		).exec(message)
		if (!match) continue

		const plan = parsePlanName(match[1])
		if (!plan) return null
		const limit = parseCount(match[2])
		const current = parseCount(match[3])
		if (limit === null || current === null) return null
		return {
			code: computeOverageLimitErrorCode,
			resource,
			plan,
			limit,
			current,
			whatCounts: computeOverageResourceVisibility[resource].whatCounts,
			upgradeHint: match[4] ?? '',
			creditsStatus: 'add_credits',
		}
	}
	return null
}

function formatCount(value: number) {
	return value.toLocaleString('en-US')
}

function parseCount(value: string | undefined) {
	const count = Number((value ?? '').replaceAll(',', ''))
	return Number.isSafeInteger(count) ? count : null
}

const trackedCostDenial = {
	code: computeOverageLimitErrorCode,
	resource: 'tracked_cost_cents',
	plan: 'free',
	creditsStatus: 'add_credits',
	whatCounts:
		'Worker days, verified customer CPU and Durable Object rows read and written.',
} as const

export class ComputeOverageLimitError extends Error {
	readonly details: ComputeOverageLimitErrorDetails

	static trackedCost(slug: string, allowanceCents: number) {
		const renewalHint =
			allowanceRenewal === 'monthly' ? ' or wait for the next UTC month' : ''
		return new ComputeOverageLimitError({
			...trackedCostDenial,
			limit: allowanceCents,
			current: allowanceCents,
			creditsPath: orgCreditsPath(slug),
			upgradeHint: `No prepaid credits remain. Buy credits at https://kody.codes${orgCreditsPath(slug)}${renewalHint}.`,
		})
	}

	constructor(
		details: Omit<
			ComputeOverageLimitErrorDetails,
			'code' | 'whatCounts' | 'upgradeHint'
		> & {
			whatCounts?: string
			upgradeHint?: string
		},
	) {
		if (details.resource === 'tracked_cost_cents') {
			const denial = {
				...trackedCostDenial,
				limit: details.limit,
				current: details.current,
				...(details.creditsPath ? { creditsPath: details.creditsPath } : {}),
				upgradeHint:
					details.upgradeHint ?? 'Buy credits in organization billing.',
			}
			super(buildComputeOverageLimitMessage(denial))
			this.name = 'ComputeOverageLimitError'
			this.details = denial
			return
		}
		const visibility = computeOverageResourceVisibility[details.resource]
		const guidance = arePaidPurchasesClosed()
			? null
			: buildComputeOverageCreditsGuidance(
					details.resource,
					details.plan,
					creditWalletForStatus(details.creditsStatus),
				)
		const fullDetails: ComputeOverageLimitErrorDetails = {
			code: computeOverageLimitErrorCode,
			resource: details.resource,
			plan: details.plan,
			limit: details.limit,
			current: details.current,
			whatCounts: details.whatCounts ?? visibility.whatCounts,
			upgradeHint:
				details.upgradeHint ??
				(guidance
					? `${guidance} ${visibility.howToReduce}`
					: visibility.howToReduce),
			creditsStatus: details.creditsStatus,
		}
		super(buildComputeOverageLimitMessage(fullDetails))
		this.name = 'ComputeOverageLimitError'
		this.details = fullDetails
	}
}

export function isComputeOverageLimitError(
	error: unknown,
): error is ComputeOverageLimitError {
	return (
		error instanceof ComputeOverageLimitError ||
		(error instanceof Error &&
			'details' in error &&
			typeof error.details === 'object' &&
			error.details !== null &&
			'code' in error.details &&
			error.details.code === computeOverageLimitErrorCode)
	)
}

export class JobIntervalFloorError extends Error {
	readonly details: JobIntervalFloorErrorDetails

	constructor(
		details: Omit<JobIntervalFloorErrorDetails, 'code' | 'upgradeHint'> & {
			upgradeHint?: string
		},
	) {
		const fullDetails: JobIntervalFloorErrorDetails = {
			code: jobIntervalFloorErrorCode,
			upgradeHint: details.upgradeHint ?? jobIntervalFloorUpgradeHint,
			plan: details.plan,
			minIntervalMs: details.minIntervalMs,
		}
		super(buildJobIntervalFloorMessage(fullDetails))
		this.name = 'JobIntervalFloorError'
		this.details = fullDetails
	}
}

export function isJobIntervalFloorError(
	error: unknown,
): error is JobIntervalFloorError {
	return (
		error instanceof JobIntervalFloorError ||
		(error instanceof Error &&
			'details' in error &&
			typeof error.details === 'object' &&
			error.details !== null &&
			'code' in error.details &&
			error.details.code === jobIntervalFloorErrorCode)
	)
}

function escapeRegex(value: string) {
	return value.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)
}

export const budgetLimitErrorCode = 'org_budget_limit_exceeded' as const

export type BudgetLimitKind = 'user' | 'automation'

export type BudgetLimitErrorDetails = {
	code: typeof budgetLimitErrorCode
	kind: BudgetLimitKind
	orgSlug: string
	actorUsername?: string
	spentMicroUsd: number
	budgetMicroUsd: number
}

function formatBudgetMicroUsd(microUsd: number) {
	return `$${(microUsd / 1_000_000).toFixed(2)}`
}

export function buildBudgetLimitMessage(details: BudgetLimitErrorDetails) {
	const orgLabel = `@${details.orgSlug}`
	switch (details.kind) {
		case 'user': {
			const actorLabel = details.actorUsername
				? `@${details.actorUsername}`
				: 'This member'
			const spent = formatBudgetMicroUsd(details.spentMicroUsd)
			const budget = formatBudgetMicroUsd(details.budgetMicroUsd)
			return `${actorLabel} reached their monthly budget in org ${orgLabel} (${spent} of ${budget}). An org Owner or Billing member can raise it.`
		}
		case 'automation':
			return `Automation in org ${orgLabel} reached its monthly budget. An org Owner or Billing member can raise it.`
		default: {
			const exhaustive: never = details.kind
			throw new Error(`Unknown budget limit kind: ${String(exhaustive)}`)
		}
	}
}

export class BudgetLimitError extends Error {
	readonly details: BudgetLimitErrorDetails

	constructor(details: Omit<BudgetLimitErrorDetails, 'code'>) {
		const fullDetails: BudgetLimitErrorDetails = {
			code: budgetLimitErrorCode,
			...details,
		}
		super(buildBudgetLimitMessage(fullDetails))
		this.name = 'BudgetLimitError'
		this.details = fullDetails
	}
}

export function isBudgetLimitError(error: unknown): error is BudgetLimitError {
	return (
		error instanceof BudgetLimitError ||
		(error instanceof Error &&
			'details' in error &&
			typeof error.details === 'object' &&
			error.details !== null &&
			'code' in error.details &&
			error.details.code === budgetLimitErrorCode)
	)
}

/**
 * Usage refusals a counted entry point raises before any work runs: plan
 * limits, the past-include stop, and org budgets. Callers that pre-claimed
 * an idempotency key release it so a retry can succeed once usage allows.
 */
export function isPreRunUsageDenial(error: unknown): boolean {
	return (
		isEntitlementLimitError(error) ||
		isComputeOverageLimitError(error) ||
		isBudgetLimitError(error)
	)
}

/**
 * A meter reached 100% of its monthly per-org safety cap
 * (`#universal/monthly-safety-caps.ts`). The message is parseable so the
 * denial survives Durable Object and Worker RPC.
 */
export class MonthlySafetyCapError extends Error {
	readonly details: MonthlySafetyCapErrorDetails

	constructor(
		details: Pick<
			MonthlySafetyCapErrorDetails,
			'meter' | 'current' | 'cap' | 'month' | 'resetAt'
		>,
	) {
		const definition = monthlySafetyCaps[details.meter]
		const fullDetails: MonthlySafetyCapErrorDetails = {
			code: monthlySafetyCapErrorCode,
			meter: details.meter,
			label: definition.label,
			unit: definition.unit,
			current: details.current,
			cap: details.cap,
			month: details.month,
			resetAt: details.resetAt,
			nextStep: buildMonthlySafetyCapNextStep(details.resetAt),
		}
		super(buildMonthlySafetyCapMessage(fullDetails))
		this.name = 'MonthlySafetyCapError'
		this.details = fullDetails
	}
}

export function isMonthlySafetyCapError(
	error: unknown,
): error is MonthlySafetyCapError {
	return (
		error instanceof MonthlySafetyCapError ||
		(error instanceof Error &&
			'details' in error &&
			typeof error.details === 'object' &&
			error.details !== null &&
			'code' in error.details &&
			error.details.code === monthlySafetyCapErrorCode)
	)
}
