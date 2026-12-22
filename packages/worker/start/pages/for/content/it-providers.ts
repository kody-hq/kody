import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Thirty-eight alerts, one failed switch. Show your AI agent how you traced it. With Kody it can run that check for every client. Then ask it to include the right spare on the ticket.',
	ledger: {
		rows: [
			{
				name: 'IT Glue',
				price: 'Basic: $29 per user/mo on a 36-month term, 5 user minimum',
				job: 'Client documentation, assets, runbooks',
				instead:
					'Pages that update from the ticket you just closed, in the layout your techs already think in.',
			},
			{
				name: 'MSPbots',
				price:
					'Professional Bundle: $990/mo with 10 users, then $99/mo per user',
				job: 'Dashboards, alerts and automation on PSA data',
				instead:
					'Your own triage rules, written as you’d explain them to a new tech. Imaging rings, toner waits.',
			},
			{
				name: 'ScalePad CS',
				price: 'From $250/mo; $25 per client/mo on a 12-month term',
				job: 'Roadmaps, budgets and quarterly reviews',
				instead:
					'A review for each client that opens with the decisions and keeps the ticket counts in the back.',
			},
			{
				name: 'Backup Radar',
				price: '$8 per client, 30 client minimum, plus $495 onboarding',
				job: 'Watching backup results across vendors',
				instead:
					'One morning note naming the jobs that failed, the ones that quietly stopped, and whose restore test is due.',
			},
		],
		keep: [
			'Your PSA',
			'Your RMM agent',
			'EDR and email security',
			'Microsoft 365',
			'Your backup vendor',
			'Your password vault',
			'QuickBooks',
		],
		keepNote:
			'Agents stay on the endpoints, tickets stay in the PSA and security tools keep doing security. Kody reads from them and writes back, so your techs still work the same board.',
		sources: [
			{ label: 'IT Glue', href: 'https://www.itglue.com/pricing/' },
			{ label: 'MSPbots', href: 'https://www.mspbots.ai/pricing' },
			{
				label: 'ScalePad CS',
				href: 'https://www.scalepad.com/cs/pricing',
			},
			{
				label: 'Backup Radar',
				href: 'https://www.scalepad.com/backup-radar/pricing',
			},
		],
	},
	close: {
		title: 'Start with your noisiest client',
		growth:
			'Put each fix to work across the other offices you manage. Ask your agent to update the inventory, check for the same risk elsewhere and draft each client’s report.',
		prompt:
			'Group yesterday’s alerts by site and likely cause. Show me one ticket per outage with the affected devices, the last known configuration and the spare we should bring.',
		requirements:
			'Ask for the client, site, local date, monitoring feed, inventory and ticket system. Correlate alerts by device dependencies and time. Link evidence, separate facts from likely causes and check spare compatibility and stock. Exclude secrets from ticket text.',
		testCase:
			'Replay a switch failure with downstream alerts and a separate incident at another site. Draft two tickets, preserve the original alerts and flag stale inventory. Never change devices or dispatch a technician.',
	},
} satisfies Solution
