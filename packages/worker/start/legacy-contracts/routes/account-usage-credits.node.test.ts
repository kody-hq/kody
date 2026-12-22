import { jsx } from 'react/jsx-runtime'
import { renderStartPage as renderToString } from '../../test-support/render-start-page.ts'
import { expect, test } from 'vitest'
import { AccountUsagePage } from '../../pages/account-usage.tsx'
import type { SessionInfo } from '#client/session.ts'
import type {
	AccountUsageCredits,
	AccountUsageCreditsWallet,
	AccountUsageLoaderData,
} from '#universal/loader-data.ts'
import { orgUsagePath } from '#universal/org-pages.ts'
import {
	includedComputeSummary,
	presentIncludedCompute,
	resolveCreditsAlarm,
	toAccountActivity,
} from '#universal/usage-presentation.ts'

const session: SessionInfo = {
	email: 'jane@example.com',
	emailVerified: true,
	emailVerificationDelivery: null,
	username: 'jane',
	avatarUrl: null,
	roles: [],
	permissions: [],
	featureFlags: {} as SessionInfo['featureFlags'],
}

const sampleDebitMeters: AccountUsageCreditsWallet['debitMeters'] = [
	{
		meter: 'unique_worker_days',
		label: 'Unique worker-days',
		unitRateLabel: '$0.004 per unique worker-day',
		include: 2_000,
		used: 3_645,
		pastInclude: 1_645,
		percentOfInclude: 3_645 / 2_000,
		estCreditsMicroUsd: 6_580_000,
	},
	{
		meter: 'durable_object_rows_read',
		label: 'Rows read',
		unitRateLabel: '$0.002 per million rows read',
		include: 5_000_000_000,
		used: 1_200_000_000,
		pastInclude: 0,
		percentOfInclude: 1_200_000_000 / 5_000_000_000,
		estCreditsMicroUsd: 0,
	},
	{
		meter: 'customer_code_cpu_ms',
		label: 'CPU time (ms)',
		unitRateLabel: '$0.04 per million CPU-ms',
		include: 50_000_000,
		used: 1_000_000,
		pastInclude: 0,
		percentOfInclude: 0.02,
		estCreditsMicroUsd: 0,
	},
]

const pastIncludeFunded = presentIncludedCompute({
	plan: 'pro',
	creditWallet: 'funded',
	meters: [
		{ resource: 'unique_worker_days', current: 3_645, include: 2_000 },
		{
			resource: 'durable_object_rows_read',
			current: 1_200_000_000,
			include: 5_000_000_000,
		},
		{
			resource: 'customer_code_cpu_ms',
			current: 1_000_000,
			include: 50_000_000,
		},
	],
})

function wallet(
	overrides: Partial<AccountUsageCreditsWallet> = {},
): AccountUsageCreditsWallet {
	return {
		eligible: true,
		configured: true,
		canSwitchToPro: true,
		canBuyCredits: true,
		hasPaidProSubscription: true,
		balanceMicroUsd: 18_420_000,
		hasCredits: true,
		packsCents: [1_000, 2_500, 5_000],
		customMinCents: 500,
		customMaxCents: 50_000,
		autoRefill: {
			enabled: false,
			thresholdCents: null,
			amountCents: null,
			monthlyCapCents: null,
			minThresholdCents: 500,
			refilledThisMonthCents: 0,
			hasPaymentMethod: false,
		},
		notify: { autoRefilled: true, monthlyCap: true, lowBalance: true },
		limits: [
			{
				resource: 'execute_unique_workers_per_day',
				label: 'Unique execute workers per day',
				included: 500,
				creditsCeiling: 25_000,
			},
		],
		debitMeters: sampleDebitMeters,
		chatDebitedMicroUsd: 529,
		recent: [
			{
				id: 'entry-1',
				kind: 'top_up',
				amountMicroUsd: 25_000_000,
				description: 'Top-up',
				createdAt: '2026-09-20T10:00:00.000Z',
			},
			{
				id: 'small-cpu-debit',
				kind: 'debit',
				amountMicroUsd: -1,
				description: 'CPU time · 25 ms',
				createdAt: '2026-09-21T11:00:00.000Z',
			},
			{
				id: 'entry-2',
				kind: 'debit',
				amountMicroUsd: -6_580_000,
				description: 'Unique worker-days (1,645)',
				createdAt: '2026-09-21T10:00:00.000Z',
			},
		],
		...overrides,
	}
}

function usage(
	overrides: Partial<AccountUsageLoaderData> & {
		credits?: AccountUsageCredits | null
	} = {},
): AccountUsageLoaderData {
	return {
		ok: true,
		plan: 'pro',
		manualPlan: 'free',
		stripePlan: 'pro',
		today: '2026-09-27',
		weekStart: '2026-09-21',
		entitlementConsumption: [
			{
				resource: 'execute_unique_workers_per_day',
				label: 'Execute calls',
				group: 'daily',
				kind: 'counter',
				whatCounts: 'Execute calls today (UTC).',
				howToReduce: 'Run fewer execute calls today or this week.',
				current: 30,
				limit: 25_000,
				percentOfLimit: 30 / 25_000,
				overEightyPercent: false,
			},
		],
		warnings: [],
		computeOverage: {
			meters: [],
			creditWallet: 'funded',
			creditsStatus: 'debiting_credits',
			creditsCostMicroUsd: 6_580_000,
		},
		canBuyCredits: true,
		activity: toAccountActivity({
			month: '2026-09',
			counts: {
				execute: 4_812,
				job_run: 96,
				workflow_run: 12,
				package_export: 310,
			},
		}),
		includedCompute: pastIncludeFunded,
		includedComputeSummary: includedComputeSummary({
			plan: 'pro',
			creditWallet: 'funded',
			meters: pastIncludeFunded,
		}),
		creditsAlarm: null,
		whereItWent: {
			month: '2026-09',
			totalCreditsMicroUsd: 0,
			rows: [],
		},
		credits: wallet(),
		...overrides,
	}
}

async function renderUsagePage(accountUsage: AccountUsageLoaderData) {
	const html = await renderToString(
		jsx(AccountUsagePage, {
			orgSlug: session.username,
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

const missing = (html: string, parts: Array<string>) =>
	parts.filter((part) => !html.includes(part))

test('Pro Usage renders the wallet, rate card, and credit history while plan limits wait for visibility', async () => {
	const { html } = await renderUsagePage(usage())
	expect(html).toMatch(
		/<a(?=[^>]*href="\/@jane\/-\/usage")(?=[^>]*aria-current="page")[^>]*>/,
	)
	const order = [
		'Activity this month',
		'Monthly includes',
		'data-page-section="Plan limits"',
		'id="credits"',
		'How far credits go',
		'How credits are charged',
		'Credit history',
	].map((marker) => html.indexOf(marker))
	for (const index of order) expect(index).toBeGreaterThan(-1)
	expect(order).toEqual([...order].sort((a, b) => a - b))
	expect(html).not.toContain('Daily rates')
	// Activity and included compute render once, not again inside Credits.
	expect(html.split('Activity this month')).toHaveLength(2)
	expect(
		html.split('data-included-compute-meter="unique_worker_days"'),
	).toHaveLength(2)

	expect(
		missing(html, [
			'$18.42',
			'Usage past your monthly include is charged from these credits.',
			'>$10<',
			'>$25<',
			'>$50<',
			'Custom amount ($)',
			'>Included<',
			'On credits, up to',
			'25,000',
			'data-credits-rate-card',
			'data-credits-rate-card-stack',
			'<table',
			'@media (max-width: 640px)',
			'$0.004 per unique worker-day',
			'$0.002 per million rows read',
			'$0.04 per million CPU-ms',
			'data-credits-debit-meter="customer_code_cpu_ms"',
			'data-credits-debit-meter="chat_r2"',
			'Chat attachments use credits only on eligible Pro plans with a positive balance.',
			'$0.000529',
			'5% above Cloudflare R2 Standard',
			'$0.01575 per GB-month',
			'$0.019425',
			'$4.725 per million',
			'$0.378 per million',
			'data-included-compute-meter="customer_code_cpu_ms"',
			'1,000,000 of 50,000,000 CPU-ms included',
			'Waiting for I/O, local execution',
			'Monthly include',
			'Used this period',
			'Past include',
			'Est. credits this period',
			'1,645',
			'$6.58',
			'+$25.00',
			'−$6.58',
			'CPU time · 25 ms',
			'−$0.000001',
			'Unique worker-days (1,645)',
			'Auto-refill',
			'Balance at or below $5',
		]),
	).toEqual([])
	expect(html).not.toContain('Hit monthly cap')
})

test('rate card keeps sub-cent estimated credits visible', async () => {
	const { html } = await renderUsagePage(
		usage({
			credits: wallet({
				debitMeters: [
					{
						meter: 'unique_worker_days',
						label: 'Unique worker-days',
						unitRateLabel: '$0.004 per unique worker-day',
						include: 2_000,
						used: 2_001,
						pastInclude: 1,
						percentOfInclude: 2_001 / 2_000,
						estCreditsMicroUsd: 4_000,
					},
				],
				recent: [],
			}),
		}),
	)
	expect(html).toContain('>$0.004<')
	expect(html).toContain('No credit activity yet.')
})

test('the Chat line is independent of the compute breakdown and recent ledger page', async () => {
	const { html } = await renderUsagePage(
		usage({
			credits: wallet({
				chatDebitedMicroUsd: 11,
				debitMeters: [],
				recent: [],
			}),
		}),
	)
	expect(html.match(/data-credits-debit-meter="chat_r2"/g)).toHaveLength(1)
	expect(html).toContain('$0.000011')
})

test('auto-refill on shows its settings, cap notices, and the card note', async () => {
	const { html } = await renderUsagePage(
		usage({
			credits: wallet({
				balanceMicroUsd: -120_000,
				hasCredits: false,
				autoRefill: {
					enabled: true,
					thresholdCents: 500,
					amountCents: 2_500,
					monthlyCapCents: 10_000,
					minThresholdCents: 500,
					refilledThisMonthCents: 2_500,
					hasPaymentMethod: false,
				},
			}),
		}),
	)
	expect(
		missing(html, [
			'−$0.12',
			'With no credits left, usage past your monthly include stops. Add credits to keep going.',
			'value="25"',
			'value="100"',
			'Auto-refilled',
			'Hit monthly cap',
			'Auto-refill starts after your first top-up saves a card.',
		]),
	).toEqual([])
	expect(html).not.toContain('Balance at or below $5')
})

test('eligible wallet that cannot buy explains paid subscription, not purchase UI', async () => {
	const { html, text } = await renderUsagePage(
		usage({
			credits: wallet({
				canBuyCredits: false,
				hasPaidProSubscription: false,
			}),
		}),
	)
	expect(text).toContain('Buying credits requires a paid Pro subscription.')
	expect(text).toContain(
		'A plan grant covers Pro limits and an eligible wallet, but not self-serve top-ups or auto-refill.',
	)
	expect(text).toContain(
		'Start a Pro subscription if you want to buy credits yourself.',
	)
	expect(html).toContain('>Start a Pro subscription<')
	expect(html).not.toContain('Custom amount ($)')
	expect(html).not.toContain('>$25<')
})

test('paid Pro without customer does not claim a plan grant', async () => {
	const { html, text } = await renderUsagePage(
		usage({
			credits: wallet({
				canBuyCredits: false,
				hasPaidProSubscription: true,
				canSwitchToPro: true,
			}),
		}),
	)
	expect(text).toContain(
		'Buying credits is currently unavailable for this account.',
	)
	expect(text).toContain(
		'Top-ups need a linked Stripe customer on your Pro subscription.',
	)
	expect(html).not.toContain('>Start a Pro subscription<')
	expect(html).not.toContain('Custom amount ($)')
})

test('unconfigured billing does not blame a missing Stripe customer', async () => {
	const { text, html } = await renderUsagePage(
		usage({
			credits: wallet({
				configured: false,
				canBuyCredits: false,
				hasPaidProSubscription: true,
				canSwitchToPro: false,
			}),
		}),
	)
	expect(text).toContain(
		'Buying credits is currently unavailable for this account.',
	)
	expect(text).toContain('Billing is not configured on this deployment.')
	expect(text).not.toContain(
		'Top-ups need a linked Stripe customer on your Pro subscription.',
	)
	expect(html).not.toContain('>Start a Pro subscription<')
})

test('Free sees one short credits CTA with no balance or purchase UI', async () => {
	const { html, text } = await renderUsagePage(
		usage({
			plan: 'free',
			manualPlan: 'free',
			stripePlan: null,
			canBuyCredits: false,
			computeOverage: {
				meters: [],
				creditWallet: 'none',
				creditsStatus: 'within_include',
				creditsCostMicroUsd: 0,
			},
			credits: {
				eligible: false,
				canSwitchToPro: true,
				billingHref: '/account/billing',
			},
		}),
	)
	expect(html).toContain('id="credits"')
	expect(text).toContain('Credits are available on Pro.')
	expect(html).toContain('>Switch to Pro<')
	// A Pro trial pays here too: pick the interval and enter a promo code.
	expect(text).toContain('Promo code (optional)')
	expect(text).toContain('Annual')
	// A subscriber switching plans keeps its subscription, so no promo code.
	const subscriber = await renderUsagePage(
		usage({
			plan: 'pro',
			manualPlan: 'free',
			stripePlan: 'pro',
			credits: {
				eligible: false,
				canSwitchToPro: true,
				billingHref: '/account/billing',
			},
		}),
	)
	expect(subscriber.html).toContain('>Switch to Pro<')
	expect(subscriber.text).not.toContain('Promo code (optional)')
	expect(
		[
			'data-credits-balance',
			'Add credits',
			'Custom amount',
			'Auto-refill',
			'How far credits go',
			'How credits are charged',
			'Credit history',
		].filter((purchase) => html.includes(purchase)),
	).toEqual([])
	expect(text).not.toMatch(overHundredPercent)

	const { html: noCheckout } = await renderUsagePage(
		usage({
			plan: 'free',
			canBuyCredits: false,
			credits: {
				eligible: false,
				canSwitchToPro: false,
				billingHref: '/account/billing',
			},
		}),
	)
	expect(noCheckout).toMatch(/href="\/account\/billing"[^>]*>Go to billing</)
	expect(noCheckout).not.toContain('>Switch to Pro<')
})

test('operator plans have no credits section', async () => {
	const { html, text } = await renderUsagePage(
		usage({ plan: 'max', manualPlan: 'max', stripePlan: null, credits: null }),
	)
	expect(html).not.toContain('id="credits"')
	expect(text).not.toContain('Credits are available on Pro.')
})

test('credits alarm shows once, above the Credits section, linking into it', async () => {
	const pastIncludeEmpty = presentIncludedCompute({
		plan: 'pro',
		creditWallet: 'empty',
		meters: [
			{ resource: 'unique_worker_days', current: 2_050, include: 2_000 },
		],
	})
	const { html, text } = await renderUsagePage(
		usage({
			includedCompute: pastIncludeEmpty,
			creditsAlarm: resolveCreditsAlarm({
				creditWallet: 'empty',
				meters: pastIncludeEmpty,
				balanceMicroUsd: 0,
				canBuyCredits: true,
				autoRefill: null,
			}),
			credits: wallet({ balanceMicroUsd: 0, hasCredits: false }),
		}),
	)
	expect(html.split('data-credits-alarm=')).toHaveLength(2)
	expect(html).toContain('data-credits-alarm="include_used_no_credits"')
	expect(text).toContain('Runs beyond your included amount are stopped')
	expect(html).toMatch(/href="#credits"[^>]*>Add credits</)
	expect(html.indexOf('data-credits-alarm')).toBeLessThan(
		html.indexOf('id="credits"'),
	)
	expect(html).toContain('data-included-compute-tone="attention"')
	expect(text).not.toMatch(overHundredPercent)
})
