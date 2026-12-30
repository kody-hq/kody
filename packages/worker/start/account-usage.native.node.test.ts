import { createElement as jsx } from 'react'
import { renderStartPage as renderToString } from './test-support/render-start-page.ts'
import { expect, test } from 'vitest'
import type { SessionInfo } from '#client/session.ts'
import type {
	AccountUsageComputeOverage,
	AccountUsageEntitlementConsumption,
	AccountUsageLoaderData,
} from '#universal/loader-data.ts'
import { orgUsagePath } from '#universal/org-pages.ts'
import {
	includedComputeSummary,
	presentIncludedCompute,
	resolveCreditsAlarm,
	toAccountActivity,
} from '#universal/usage-presentation.ts'
import {
	AccountUsagePage,
	formatEntitlementUsedPercent,
	hotterUsagePercent,
} from './pages/account-usage.tsx'
import { creditsActionForWallet } from '#client/routes/account-usage-shared.ts'

function entitlement(
	overrides: Partial<AccountUsageEntitlementConsumption> = {},
): AccountUsageEntitlementConsumption {
	return {
		resource: 'execute_unique_workers_per_day',
		label: 'unique execute workers per day',
		group: 'daily',
		kind: 'counter',
		whatCounts: 'Execute calls today (UTC).',
		howToReduce: 'Run fewer execute calls today or this week.',
		current: 30,
		limit: 150,
		percentOfLimit: 0.2,
		overEightyPercent: false,
		...overrides,
	}
}

function overage(
	overrides: Partial<AccountUsageComputeOverage> & {
		percentOfLimit?: number
	},
): AccountUsageComputeOverage {
	const { percentOfLimit = 0.9, ...rest } = overrides
	return {
		meters: [
			{
				resource: 'unique_worker_days',
				label: 'Unique worker-days',
				whatCounts: 'Counts each distinct worker once per UTC day.',
				howToReduce: 'Keep package code stable.',
				current: 45,
				include: 50,
				percentOfLimit,
				overEightyPercent: percentOfLimit >= 0.8,
				creditsStatus: percentOfLimit >= 1 ? 'add_credits' : 'within_include',
			},
			{
				resource: 'durable_object_rows_read',
				label: 'Rows read',
				whatCounts: 'SQLite rows read by Durable Object package storage.',
				howToReduce: 'Read less from package storage.',
				current: 450_000_000,
				include: 500_000_000,
				percentOfLimit: Math.min(percentOfLimit, 0.9),
				overEightyPercent: percentOfLimit >= 0.8,
				creditsStatus: 'within_include',
			},
		],
		creditWallet: 'empty',
		creditsStatus: 'within_include',
		creditsCostMicroUsd: 0,
		...rest,
	}
}

const week = (current: number, limit: number) => ({
	current,
	limit,
	percentOfLimit: current / limit,
	overEightyPercent: current / limit >= 0.8,
})

test('credits action follows the wallet: add, switch, manage, or nothing', () => {
	const creditsHref = '/@danj/-/usage#credits'
	const add = { label: 'Add credits', href: creditsHref }
	const switchToPro = { label: 'Switch to Pro', href: creditsHref }
	const manage = {
		label: 'Manage credits',
		href: creditsHref,
	}
	const cases = [
		['empty', 'pro', true, add],
		['none', 'standard', false, switchToPro],
		['none', 'pro', false, switchToPro],
		['empty', 'pro', false, manage],
		['funded', 'pro', true, null],
		['none', 'max', false, null],
	] as const
	expect(
		cases.map(([wallet, plan, canBuy]) => [
			wallet,
			plan,
			canBuy,
			creditsActionForWallet(wallet, plan, canBuy, creditsHref),
		]),
	).toEqual(cases)
})

test('hotterUsagePercent and formatEntitlementUsedPercent use the closer of daily and weekly windows', () => {
	const hotWeek = entitlement({ week: week(360, 400) })
	expect(hotterUsagePercent(entitlement())).toBe(0.2)
	expect(hotterUsagePercent(hotWeek)).toBe(0.9)
	expect(
		hotterUsagePercent(
			entitlement({ percentOfLimit: 0.95, week: week(100, 400) }),
		),
	).toBe(0.95)
	expect(
		hotterUsagePercent(entitlement({ percentOfLimit: null, week: undefined })),
	).toBeNull()
	expect(formatEntitlementUsedPercent(entitlement())).toBe('20%')
	expect(formatEntitlementUsedPercent(hotWeek)).toBe(
		'20% today · 90% this week',
	)
})

const session: SessionInfo = {
	email: 'danj@example.com',
	emailVerified: true,
	emailVerificationDelivery: null,
	username: 'danj',
	avatarUrl: null,
	roles: [],
	permissions: [],
	featureFlags: {} as SessionInfo['featureFlags'],
}

function usagePage(input: {
	plan: AccountUsageLoaderData['plan']
	computeOverage: AccountUsageComputeOverage
	balanceMicroUsd?: number
	canBuyCredits?: boolean
	entitlementConsumption?: Array<AccountUsageEntitlementConsumption>
	warnings?: Array<AccountUsageEntitlementConsumption>
}): AccountUsageLoaderData {
	const includedCompute = presentIncludedCompute({
		plan: input.plan,
		creditWallet: input.computeOverage.creditWallet,
		meters: input.computeOverage.meters,
	})
	const canBuyCredits = input.canBuyCredits ?? false
	return {
		ok: true,
		plan: input.plan,
		manualPlan: input.plan,
		stripePlan: null,
		today: '2026-09-27',
		weekStart: '2026-09-21',
		entitlementConsumption: input.entitlementConsumption ?? [entitlement()],
		warnings: input.warnings ?? [],
		computeOverage: input.computeOverage,
		canBuyCredits,
		activity: toAccountActivity({
			month: '2026-09',
			counts: { execute: 140, job_run: 3 },
		}),
		includedCompute,
		includedComputeSummary: includedComputeSummary({
			plan: input.plan,
			creditWallet: input.computeOverage.creditWallet,
			meters: includedCompute,
		}),
		creditsAlarm: resolveCreditsAlarm({
			creditWallet: input.computeOverage.creditWallet,
			meters: includedCompute,
			balanceMicroUsd: input.balanceMicroUsd ?? 0,
			canBuyCredits,
			autoRefill: null,
		}),
		whereItWent: {
			month: '2026-09',
			totalCreditsMicroUsd: 0,
			rows: [],
		},
		credits: null,
	}
}

async function renderUsagePage(
	accountUsage: AccountUsageLoaderData,
	orgSlug = session.username,
) {
	const html = await renderToString(
		jsx(AccountUsagePage, {
			orgSlug,
			queryKey: ['page', null, 'loadUsagePage', orgUsagePath(session.username)],
			payload: accountUsage,
			currentHref: orgUsagePath(session.username),
		}),
		orgUsagePath(session.username),
		session,
	)
	const text = html
		.replaceAll(/<style[\s\S]*?<\/style>/g, ' ')
		.replaceAll(/<script[\s\S]*?<\/script>/g, ' ')
		.replaceAll(/<[^>]+>/g, ' ')
	return { html, text }
}

const overHundredPercent = /\b(?:1(?:0[1-9]|[1-9]\d)|[2-9]\d\d|\d{4,})%/

test('Free usage page: activity and execute caps lead; Unique worker-days is informational, never a mega-%', async () => {
	const freeOverage = overage({
		creditWallet: 'none',
		creditsStatus: 'switch_to_pro',
	})
	freeOverage.meters[0] = {
		...freeOverage.meters[0]!,
		current: 517,
		include: 50,
		percentOfLimit: 517 / 50,
		overEightyPercent: true,
		creditsStatus: 'switch_to_pro',
	}
	const { html, text } = await renderUsagePage(
		usagePage({ plan: 'free', computeOverage: freeOverage }),
	)
	expect(text).toContain('Activity this month')
	expect(text).toContain('Code executions')
	expect(text).toMatch(/Runs\s+\$0\.02 of credit per 1,000 runs/)
	expect(text).toContain(
		'Each execute, job, trigger or webhook that creates a run record',
	)
	expect(text).toContain(
		'Package app HTTP requests are billed separately for requests and worker time',
	)
	expect(text).toContain(
		'Storage and app state writes by your code also use credits',
	)
	expect(text).toContain('Included credit this month')
	expect(text).toContain('Unavailable')
	expect(text).toMatch(/Purchased and other credit\s+\$0\.00/)
	expect(text).toContain(
		'Each organization gets $10 in free credits each calendar month.',
	)
	expect(text).toContain('Unused allowance doesn’t roll over.')
	expect(text).not.toMatch(/early adopter|at launch|\$15|tracked cost|\b5x\b/i)
	expect(text).toContain('$2,500 monthly usage cap')
	expect(text).toContain('including manual top-ups')
	expect(text).toContain('Behind the scenes')
	expect(text).toContain('517 unique worker-days this month')
	expect(text).toContain(
		'See how your runs use workers, CPU time and storage reads',
	)
	expect(html).not.toContain('data-included-compute-bar')
	expect(html).not.toContain('data-credits-alarm')
	expect(text).not.toMatch(overHundredPercent)
	expect(html.indexOf('Activity this month')).toBeLessThan(
		html.indexOf('Behind the scenes'),
	)
})

test('Free usage shows prepaid credit before launch and uses both live balances once metered', async () => {
	const usage = usagePage({ plan: 'free', computeOverage: overage({}) })
	usage.credits = {
		eligible: false,
		canSwitchToPro: false,
		billingHref: '/billing',
		balanceMicroUsd: 12_345_678,
	}
	const pending = await renderUsagePage(usage)
	expect(pending.text).toMatch(/Purchased and other credit\s+\$12\.34/)
	expect(pending.text).toContain('Unavailable')
	const live = await renderUsagePage({
		...usage,
		creditBalances: {
			allowanceCents: 1500,
			remainingCents: 307,
			prepaidMicroUsd: 0,
		},
	})
	expect(live.text).toContain('$3.07 of $15.00 remaining')
	expect(live.text).toMatch(/Purchased and other credit\s+\$0\.00/)
	expect(live.text).not.toContain('Unavailable')
	expect(live.text).toContain(
		'Unused included credit expires at the end of each month.',
	)
	expect(live.text).not.toContain('$12.34')
})

test.each([
	[0, '0 this month · $0.00'],
	[1, '1 this month · $0.00002'],
	[1250, '1,250 this month · $0.025'],
] as const)(
	'Free usage shows the run count and credit cost for %i runs',
	async (monthlyRuns, expected) => {
		const { text } = await renderUsagePage({
			...usagePage({ plan: 'free', computeOverage: overage({}) }),
			monthlyRuns,
		})
		expect(text.replaceAll(/\s+/g, ' ')).toContain(
			`Runs ${expected} $0.02 of credit per 1,000 runs`,
		)
	},
)

test('Pro usage page past include matches credits: capped bar, dollars on credits, no alarm', async () => {
	const fundedOverage = overage({
		creditWallet: 'funded',
		creditsStatus: 'debiting_credits',
		creditsCostMicroUsd: 167_072_000,
	})
	fundedOverage.meters[0] = {
		...fundedOverage.meters[0]!,
		current: 43_768,
		include: 2_000,
		percentOfLimit: 43_768 / 2_000,
		overEightyPercent: true,
		creditsStatus: 'debiting_credits',
	}
	const { html, text } = await renderUsagePage(
		usagePage({
			plan: 'pro',
			computeOverage: fundedOverage,
			balanceMicroUsd: 40_000_000,
			canBuyCredits: true,
		}),
	)
	expect(text).toContain('Monthly includes')
	expect(html).toContain('data-included-compute-bar="100"')
	expect(text).toContain('Include used · $167.07 on credits')
	expect(text).toContain('43,768 of 2,000 unique worker-days included')
	expect(html).not.toContain('data-credits-alarm')
	expect(text).not.toMatch(overHundredPercent)
})

test('usage links use the explicit route organization instead of the presentation href', async () => {
	const { html } = await renderUsagePage(
		usagePage({ plan: 'free', computeOverage: overage({}) }),
		'selected-team',
	)
	expect(html).toContain('href="/@selected-team/-/billing"')
})
