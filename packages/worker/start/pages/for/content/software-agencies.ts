import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Give your AI agent one client’s order sync. With Kody you can reuse it for every shop, keep their data separate and change one store’s return rules with a sentence.',
	ledger: {
		rows: [
			{
				name: 'Zapier Team',
				price: 'From $69/month, billed annually, for 2,000 tasks',
				job: 'The quick automation that quietly became client infrastructure',
				instead:
					'Automations kept with the client they serve, in code your team can review, fork and hand over.',
			},
			{
				name: 'Retool Business',
				price:
					'$50/mo per builder and $15/mo per internal user, billed annually',
				job: 'Client admin panels, on the plan that lets outside users in',
				instead:
					'The one returns queue Pell’s warehouse needed, sized for the phone Dot carries.',
			},
			{
				name: 'Assembly Professional',
				price: '$149/month billed yearly, 3 internal users included',
				job: 'A branded portal for files, contracts and invoices',
				instead:
					'Staging links, sign-offs and invoices land in the thread Beatriz already answers.',
			},
			{
				name: 'Harvest Teams',
				price: 'From $9 per seat/month, billed annually',
				job: 'Timers, project budgets and billable hours',
				instead:
					'Hours drafted from commits, calls and tickets for you to correct, with a nudge before a retainer runs dry.',
			},
		],
		keep: [
			'GitHub',
			'Slack',
			'Linear or Jira',
			'1Password',
			'Stripe',
			'Xero or QuickBooks',
			'Your clients’ cloud accounts',
		],
		keepNote:
			'Code still ships through your repos and your reviews, and clients keep the hosting and payment accounts they own. Kody works through all of it on each client’s own access.',
		sources: [
			{ label: 'Zapier', href: 'https://zapier.com/pricing' },
			{ label: 'Retool', href: 'https://retool.com/pricing' },
			{ label: 'Assembly', href: 'https://assembly.com/pricing' },
			{ label: 'Harvest', href: 'https://www.getharvest.com/pricing' },
		],
	},
	close: {
		title: 'Start with the job you’ve built twice',
		growth:
			'Ask your agent to add onboarding, support and monthly reports to the same software. Each client can get a different experience while your team maintains one shared version.',
		prompt:
			'Turn this order sync into a tool I can set up for each client. Keep credentials and run history separate. Show me how to change one client’s return rules without affecting the others.',
		requirements:
			'Ask for a sample sync, source and destination schemas, client access rules, order identifiers and return policies. Separate shared logic from per-client settings. Scope credentials, records, logs and retries to one client. Show field mappings and a preview of proposed writes.',
		testCase:
			'Use two test clients with the same order ID and different return rules. Replay a failed import and change just one policy. Verify no duplicate orders, cross-client access or changes to the other client.',
	},
} satisfies Solution
