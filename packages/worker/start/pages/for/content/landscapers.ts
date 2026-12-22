import type { Solution } from '../content.ts'

export const solution = {
	lead: '“Turn my voice notes into QuickBooks estimates.” Tell your AI agent once and Kody keeps doing it. Change the rules anytime, from wheelbarrow time at narrow gates to rain delays for the whole crew.',
	ledger: {
		rows: [
			{
				name: 'Jobber',
				price: 'Grow: $149/mo billed annually, one user, then $29 per user',
				job: 'Quotes, scheduling, texting, job costing',
				instead:
					'Quotes from a walkthrough, in your prices. The crew texts like they already do.',
			},
			{
				name: 'LMN',
				price: 'From $297/mo plus an onboarding fee',
				job: 'Estimating from budgets, crew time, job costing',
				instead:
					'Every estimate learns from what the last job really took, gate width included.',
			},
			{
				name: 'Service Autopilot',
				price: 'Pro: $199/mo billed annually plus a sign-up fee',
				job: 'Routes, recurring visits, automations',
				instead:
					'Routes that check the forecast and your own rules before anyone starts a truck.',
			},
			{
				name: 'SingleOps',
				price: 'From $220/mo billed monthly',
				job: 'Proposals and scheduling for tree and landscape work',
				instead:
					'Proposals that follow up on themselves and become a schedule once they’re signed.',
			},
		],
		keep: ['QuickBooks', 'Stripe', 'Google Calendar', 'Your phone number'],
		keepNote:
			'Your books, payments and calendar stay where they are. Kody works through them, so your accountant and your customers never notice a switch.',
		sources: [
			{ label: 'Jobber', href: 'https://www.getjobber.com/pricing/' },
			{ label: 'LMN', href: 'https://granum.com/lmn/pricing/' },
			{
				label: 'Service Autopilot',
				href: 'https://serviceautopilot.com/pricing/',
			},
			{
				label: 'SingleOps',
				href: 'https://granum.com/singleops/pricing/',
			},
		],
	},
	close: {
		title: 'Try it on the next yard you walk',
		growth:
			'Once a quote gets a yes, ask your agent to plan the route, text crews when rain changes it and draft the QuickBooks invoice when they text “done.”',
		prompt:
			'Use my prices to turn a voice note into a QuickBooks estimate. Ask about gate width and haul-away, then show me labor and materials before I send it.',
		requirements:
			'Ask for my price list, crew rates, minimum charge, tax rules and QuickBooks company. Extract quantities and units from the walkthrough. Confirm access, equipment, disposal and any uncertain measurements. Show labor hours × rate, materials, haul-away and total in a draft estimate.',
		testCase:
			'Price the same yard twice, once with loader access and once with a narrow gate. Use my hand-work rate and show the difference. Leave missing prices open. A corrected voice note should revise the same draft.',
	},
} satisfies Solution
