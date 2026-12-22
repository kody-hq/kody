import type { Solution } from '../content.ts'

export const solution = {
	lead: 'One app, two stores, your rollout rules. Tell your AI agent when a crash should pause a release. Kody can run the checks. Next release, ask it to watch the widget separately.',
	ledger: {
		rows: [
			{
				name: 'Runway',
				price: 'Team: priced per app',
				job: 'Release checklists, release pilots, rollouts',
				instead:
					'Your release checklist, run by software that knows Fridays are off limits and who has to approve 20%.',
			},
			{
				name: 'Appbot',
				price: 'Large: from $166/mo billed annually, 7+ users',
				job: 'Review alerts, sentiment, replying from Slack or the app',
				instead:
					'Reviews matched to the crash behind them, answered in your voice when the fix reaches that store.',
			},
			{
				name: 'Appfigures',
				price: 'Monitor: $44.99/mo billed monthly, 5 connected apps',
				job: 'Downloads, revenue, subscriptions and keyword ranks',
				instead:
					'A Monday note with trials, renewals and refunds from both stores, counted the way you count them.',
			},
			{
				name: 'AppScreens',
				price: 'Pro: $8.25/mo, billed annually at $99, 10 apps',
				job: 'Store screenshots, localized and uploaded',
				instead:
					'Screenshots taken from the build you’re about to submit, in every size and language you support.',
			},
		],
		keep: [
			'App Store Connect',
			'Google Play Console',
			'RevenueCat',
			'Crashlytics',
			'GitHub',
		],
		keepNote:
			'The stores still review, sell and pay you. Your purchases, crash reports and code stay put too. What you build with Kody reads from them and does the running back and forth that’s been your job.',
		sources: [
			{ label: 'Runway', href: 'https://www.runway.team/pricing' },
			{ label: 'Appbot', href: 'https://appbot.co/plans/' },
			{ label: 'Appfigures', href: 'https://appfigures.com/pricing' },
			{ label: 'AppScreens', href: 'https://appscreens.com/pricing' },
		],
	},
	close: {
		title: 'Start with your next release',
		growth:
			'Ask your agent to carry a fix through both stores, from new screenshots to a reply for each reviewer when their version is live.',
		prompt:
			'Track each rollout against our last stable build in Crashlytics. If crashes spike, show me the trace and which store is affected. Ask me before pausing a rollout.',
		requirements:
			'Confirm app IDs, build numbers, release tracks, stable comparisons, crash metric, minimum sample size, observation window and threshold. Compare each store separately with its own baseline. Show affected versions, sample counts and a link to a redacted trace.',
		testCase:
			'Simulate a spike on one store and low traffic on the other. Recommend a pause only where the agreed threshold and sample size are met. Keep rollout controls read-only and suppress duplicate warnings.',
	},
} satisfies Solution
