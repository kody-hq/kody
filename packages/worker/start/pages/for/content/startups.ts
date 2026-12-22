import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Tell your AI agent what keeps you up at night. It can build software with Kody to track deals, triage bugs or get new customers started. Change any of it just by asking.',
	ledger: {
		rows: [
			{
				name: 'Attio',
				price:
					'Pro: $100/mo per workspace billed annually with 1 seat, then $79/mo per seat',
				job: 'CRM that fills in from email, reporting, sequences',
				instead:
					'A pipeline with your own definition of “qualified” that updates from calls, and has no seats to count.',
			},
			{
				name: 'Visible',
				price: 'Core: $129 per month, billed annually',
				job: 'Investor updates, metrics dashboards, data rooms',
				instead:
					'An update in your format, with the awkward number explained and an ask that names a name.',
			},
			{
				name: 'Dock',
				price: 'Standard: $350 per month',
				job: 'Deal rooms and customer onboarding plans',
				instead:
					'A page per customer built from what you promised them, which notices when they stop making progress.',
			},
			{
				name: 'Zapier',
				price: 'Team: from $69/month, billed annually',
				job: 'The glue between everything else',
				instead:
					'Software that can read an odd case and decide what to do, instead of dropping it because a field got renamed.',
			},
		],
		keep: [
			'QuickBooks',
			'Stripe',
			'Gusto',
			'Google Workspace',
			'Slack',
			'GitHub',
			'Your cap table',
		],
		keepNote:
			'Diligence will ask for these, so they stay the source of truth. Kody works through them, and when your fractional CFO logs in, the books look like books.',
		sources: [
			{ label: 'Attio', href: 'https://attio.com/pricing' },
			{ label: 'Visible', href: 'https://visible.vc/pricing' },
			{ label: 'Dock', href: 'https://www.dock.us/pricing' },
			{ label: 'Zapier', href: 'https://zapier.com/pricing' },
		],
	},
	close: {
		title: 'Start with the deals in your inbox',
		growth:
			'As the team grows, ask your agent to turn those same deals into a forecast, a customer onboarding plan and the first draft of your investor update.',
		prompt:
			'Build a sales tracker from my recent emails and calendar. Show the next step for each deal and remind me on Friday if I owe anyone a reply.',
		requirements:
			'Confirm the inbox, calendar, date range, sales stages and Friday reminder time. Link each deal to the conversations behind it. Track company, contact, owner, stage, last touch, next action and due date. Separate commitments I made from replies I’m waiting for.',
		testCase:
			'Try two threads for one deal, two separate deals at one company and a meeting that was rescheduled. Show a deduplicated Friday list of only the follow-ups I owe, with missing dates clearly marked.',
	},
} satisfies Solution
