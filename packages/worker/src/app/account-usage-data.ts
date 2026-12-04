import { utcMonthKey } from '@kody-internal/shared/date-keys.ts'
import { parseStoredPlanName, parseStripePlanName } from '#universal/plans.ts'
import {
	canBuyCreditsForUser,
	loadAccountUsageCredits,
} from '#app/account-credits-data.ts'
import type { BillingPageOrg } from '#app/account-billing-data.ts'
import {
	loadAccountUsageStory,
	presentAccountComputeStory,
} from '#app/account-usage-story.ts'
import { isBillingConfigured } from '#worker/billing/billing-config.ts'
import { resolveGiftTrialCheckout } from '#worker/billing/gift-trial-checkout.ts'
import {
	readCreditWallet,
	sumCreditAutoRefillCents,
} from '#worker/billing/credit-wallet.ts'
import { reconcileSignupWelcomeCreditsIfPending } from '#worker/billing/signup-welcome-credits.ts'
import {
	readAccountComputeOverage,
	toAccountComputeOverage,
} from '#worker/billing/compute-overage-account.ts'
import { readMonthlyComputeUsage } from '#worker/billing/compute-overage-usage.ts'
import {
	isPayingForCreditsPro,
	resolveUserEntitlementFromRow,
	resolveUserPlanFromRow,
	userEntitlementColumnsSql,
	type UserEntitlementRow,
} from '#worker/entitlements/service.ts'
import { readEntitlementUsageSnapshot } from '#worker/entitlements/usage-snapshot.ts'
import {
	ownerIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import type {
	AccountUsageEntitlementConsumption,
	AccountUsageLoaderData,
	AccountUsageWeekWindow,
} from '#universal/loader-data.ts'
import {
	buildCreditAttributionSpend,
	loadCreditAttributionBreakdown,
	loadCreditAttributionSources,
} from '#worker/usage/credit-attribution.ts'
import { orgBillingPath } from '#universal/org-pages.ts'
import type { WorkspaceBilling } from '#universal/workspace-charts.ts'

type PersonalUsageRow = UserEntitlementRow & {
	id: number
	stable_user_id: string
	personal_org_id: string | null
	org_id: string
	username: string
	stripe_customer_id: string | null
}

type TeamUsageRow = UserEntitlementRow & {
	slug: string
	display_name: string | null
	stripe_customer_id: string | null
}

type ResolvedUsageOrg = {
	usageUserId: OwnerId
	username: string
	stripeCustomerId: string | null
	row: UserEntitlementRow
}

async function readPersonalUsageOrg(
	env: Env,
	userId: number,
): Promise<ResolvedUsageOrg | null> {
	const row = await env.APP_DB.prepare(
		`SELECT u.id, u.stable_user_id, u.personal_org_id, o.id AS org_id,
		        u.username, o.stripe_customer_id, ${userEntitlementColumnsSql('o')}
		 FROM users u
		 INNER JOIN orgs o ON o.id = COALESCE(NULLIF(TRIM(u.personal_org_id), ''), u.stable_user_id)
		 WHERE u.id = ?${andLiveDeletedAtSql('u')}${andLiveDeletedAtSql('o')}`,
	)
		.bind(userId)
		.first<PersonalUsageRow>()
	if (!row) return null
	const orgId =
		row.org_id?.trim() ||
		row.personal_org_id?.trim() ||
		row.stable_user_id.trim()
	return {
		// Usage / wallets / welcome credits are owner-keyed (personal org id).
		usageUserId: ownerIdFromStored(orgId),
		username: row.username,
		stripeCustomerId: row.stripe_customer_id?.trim() || null,
		row,
	}
}

async function readTeamUsageOrg(
	env: Env,
	org: BillingPageOrg,
): Promise<ResolvedUsageOrg | null> {
	const row = await env.APP_DB.prepare(
		`SELECT slug, display_name, stripe_customer_id, ${userEntitlementColumnsSql()}
		 FROM orgs
		 WHERE id = ?${andLiveDeletedAtSql()}`,
	)
		.bind(org.id)
		.first<TeamUsageRow>()
	if (!row) return null
	return {
		usageUserId: org.id,
		username: row.slug.trim() || org.slug,
		stripeCustomerId: row.stripe_customer_id?.trim() || null,
		row,
	}
}

/**
 * Load one org's Usage page: plan, entitlement consumption, and Credits.
 *
 * For the smaller Overview card, see {@link loadAccountBillingSummary}.
 */
export async function loadAccountUsageData(input: {
	env: Env
	/** `users.id` of the signed-in person (personal-org overlays). */
	userId: number
	org: BillingPageOrg
	now?: Date
	notice?: string
	error?: string
}): Promise<AccountUsageLoaderData | null> {
	const now = input.now ?? new Date()
	const resolved = input.org.personal
		? await readPersonalUsageOrg(input.env, input.userId)
		: await readTeamUsageOrg(input.env, input.org)
	if (!resolved) return null

	const { usageUserId, username, stripeCustomerId, row } = resolved
	const manualPlan = parseStoredPlanName(row.plan)
	const stripePlan = parseStripePlanName(row.stripe_plan)
	const giftTrialCheckout =
		manualPlan === 'free' && stripePlan === null
			? resolveGiftTrialCheckout(row.second_agent_standard_gift_expires_at, now)
			: null
	// Best-effort: retry a creation-time welcome grant that failed earlier.
	// No-ops unless signup_welcome_credits_pending is set (no pre-ship backfill).
	// Team orgs never receive the signup welcome grant.
	if (input.org.personal) {
		await reconcileSignupWelcomeCreditsIfPending({
			db: input.env.APP_DB,
			userId: usageUserId,
			now,
		})
	}
	const { creditsEligible } = resolveUserPlanFromRow(row, now)
	// One credit_wallets read for entitlement balance + Credits section.
	const wallet = creditsEligible
		? await readCreditWallet(input.env.APP_DB, usageUserId)
		: null
	const entitlement = await resolveUserEntitlementFromRow({
		db: input.env.APP_DB,
		stableUserId: usageUserId,
		row,
		now,
		...(wallet ? { balanceMicroUsd: wallet.balanceMicroUsd } : {}),
	})
	const [snapshot, computeOverage] = await Promise.all([
		readEntitlementUsageSnapshot({
			db: input.env.APP_DB,
			env: input.env,
			usageUserId,
			entitlement,
			now,
		}),
		readAccountComputeOverage({
			db: input.env.APP_DB,
			stableUserId: usageUserId,
			plan: entitlement.plan,
			ladder: entitlement.ladder,
			creditWallet: entitlement.creditWallet,
			limitOverrides: entitlement.limitOverrides,
			now,
		}),
	])
	const canBuyCredits = canBuyCreditsForUser({
		row,
		entitlement,
		stripeCustomerId,
	})
	const hasPaidProSubscription = isPayingForCreditsPro(row)
	const billingHref = orgBillingPath(input.org.slug)
	const { credits, wallet: creditsWallet } = await loadAccountUsageCredits({
		env: input.env,
		stableUserId: usageUserId,
		entitlement,
		canBuyCredits,
		hasPaidProSubscription,
		computeOverage,
		now,
		billingHref,
		...(wallet ? { wallet } : {}),
	})
	const [story, whereItWent] = await Promise.all([
		loadAccountUsageStory({
			db: input.env.APP_DB,
			stableUserId: usageUserId,
			plan: entitlement.plan,
			creditWallet: entitlement.creditWallet,
			canBuyCredits: canBuyCredits && isBillingConfigured(input.env),
			hasPaidProSubscription,
			computeOverage,
			now,
			...(creditsWallet ? { wallet: creditsWallet } : {}),
		}),
		loadCreditAttributionBreakdown({
			db: input.env.APP_DB,
			stableUserId: usageUserId,
			username,
			computeOverage,
			now,
		}),
	])

	return {
		ok: true,
		plan: snapshot.plan,
		manualPlan,
		stripePlan,
		...(giftTrialCheckout ? { giftTrialCheckout } : {}),
		today: snapshot.today,
		weekStart: snapshot.weekStart,
		entitlementConsumption: snapshot.resources.map(toAccountUsageRow),
		// Monthly include pressure is the credits alarm (`creditsAlarm`), not a
		// warning row, so the page raises it once.
		warnings: snapshot.warnings.map(toAccountUsageRow),
		computeOverage,
		canBuyCredits,
		...story,
		whereItWent,
		credits,
		...(input.notice ? { notice: input.notice } : {}),
		...(input.error ? { error: input.error } : {}),
	}
}

function toAccountUsageRow(row: {
	resource: string
	label: string
	group: AccountUsageEntitlementConsumption['group']
	kind: AccountUsageEntitlementConsumption['kind']
	whatCounts: string
	howToReduce: string
	current: number
	limit: number
	percentOfLimit: number | null
	overEightyPercent: boolean
	week?: AccountUsageWeekWindow
	storageByKind?: AccountUsageEntitlementConsumption['storageByKind']
}): AccountUsageEntitlementConsumption {
	return {
		resource: row.resource,
		label: row.label,
		group: row.group,
		kind: row.kind,
		whatCounts: row.whatCounts,
		howToReduce: row.howToReduce,
		current: row.current,
		limit: row.limit,
		percentOfLimit: row.percentOfLimit,
		overEightyPercent: row.overEightyPercent,
		...(row.week ? { week: row.week } : {}),
		...(row.storageByKind ? { storageByKind: row.storageByKind } : {}),
	}
}

/**
 * Load the Overview billing card: credit attribution, included compute, and
 * the credits alarm.
 *
 * For usage meters and Credits details, see {@link loadAccountUsageData}.
 */
export async function loadAccountBillingSummary(input: {
	env: Env
	/** `users.id` of the signed-in person (personal-org overlays). */
	userId: number
	org: BillingPageOrg
	now?: Date
}): Promise<WorkspaceBilling | null> {
	const now = input.now ?? new Date()
	const resolved = input.org.personal
		? await readPersonalUsageOrg(input.env, input.userId)
		: await readTeamUsageOrg(input.env, input.org)
	if (!resolved) return null
	const { usageUserId, username, stripeCustomerId, row } = resolved
	const db = input.env.APP_DB
	const month = utcMonthKey(now)
	const { creditsEligible } = resolveUserPlanFromRow(row, now)
	// Every read below depends only on the org row, so they share one round
	// trip of depth (plus the package labels after the daily units).
	const walletRead = creditsEligible ? readCreditWallet(db, usageUserId) : null
	const [entitlement, wallet, usage, refilledThisMonthCents, sources] =
		await Promise.all([
			resolveUserEntitlementFromRow({
				db,
				stableUserId: usageUserId,
				row,
				now,
				...(walletRead
					? { balanceMicroUsd: walletRead.then((w) => w.balanceMicroUsd) }
					: {}),
			}),
			walletRead,
			readMonthlyComputeUsage({ db, stableUserId: usageUserId, month }),
			creditsEligible
				? sumCreditAutoRefillCents({ db, userId: usageUserId, month })
				: 0,
			loadCreditAttributionSources({
				db,
				stableUserId: usageUserId,
				username,
				month,
			}),
		])
	const computeOverage = toAccountComputeOverage({
		usage,
		plan: entitlement.plan,
		ladder: entitlement.ladder,
		creditWallet: entitlement.creditWallet,
		limitOverrides: entitlement.limitOverrides,
	})
	const canBuyCredits = canBuyCreditsForUser({
		row,
		entitlement,
		stripeCustomerId,
	})
	const story = presentAccountComputeStory({
		plan: entitlement.plan,
		creditWallet: entitlement.creditWallet,
		canBuyCredits: canBuyCredits && isBillingConfigured(input.env),
		hasPaidProSubscription: isPayingForCreditsPro(row),
		computeOverage,
		wallet:
			wallet && entitlement.creditWallet !== 'none'
				? {
						balanceMicroUsd: wallet.balanceMicroUsd,
						autoRefill: { ...wallet.autoRefill, refilledThisMonthCents },
					}
				: null,
	})
	return {
		whereItWent: buildCreditAttributionSpend({ sources, computeOverage }),
		includedCompute: story.includedCompute,
		creditsAlarm: story.creditsAlarm,
	}
}
