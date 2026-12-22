import type { Solution } from '../content.ts'

export const solution = {
	lead: '“Turn my voice notes into change orders the owner can sign.” Your AI agent can build that with Kody. Want each change to show days added to the job? Just ask.',
	ledger: {
		rows: [
			{
				name: 'JobTread',
				price: '$199 per month + $20/month per internal user',
				job: 'Estimates, budgets, change orders, job costing',
				instead:
					'Budgets in your own cost codes, updated by the text that changed them.',
			},
			{
				name: 'Buildertrend',
				job: 'Schedules, client portal, selections, sub portal',
				instead:
					'Owners get a Friday note with photos and the two decisions you need from them. Subs get a text.',
			},
			{
				name: 'CompanyCam',
				price: 'Crew: $149 per month billed monthly, 3 users included',
				job: 'Time-stamped photos filed by job',
				instead:
					'Photos texted from the site, filed by room, and found when someone asks what’s behind that wall.',
			},
			{
				name: 'Raken',
				price: 'Basic: $23 per user per month billed annually, 3 user minimum',
				job: 'Daily reports from the field',
				instead:
					'A log written from your voice memo, with the weather and the crew count filled in.',
			},
		],
		keep: [
			'QuickBooks',
			'Google Drive',
			'Your lender’s draw portal',
			'The county permit office',
			'Your cell number',
		],
		keepNote:
			'Your bookkeeper still closes the month in QuickBooks and the lender still gets the draw its way. Your agent works with what they already use and carries the paper between them.',
		sources: [
			{ label: 'JobTread', href: 'https://www.jobtread.com/pricing' },
			{
				label: 'Buildertrend (quote only)',
				href: 'https://buildertrend.com/pricing/',
			},
			{
				label: 'CompanyCam',
				href: 'https://www.companycam.com/pricing',
			},
			{ label: 'Raken', href: 'https://www.rakenapp.com/pricing' },
		],
	},
	close: {
		title: 'Try the last change an owner asked for',
		growth:
			'Tell your agent who needs to know when the owner signs. That one signature could update the budget, move the drywall crew and change Friday’s draw.',
		prompt:
			'Turn my job site notes into a change order with labor, materials and days added. Show me the draft before it goes to the owner for a signature.',
		requirements:
			'Ask for the current signed scope, plan revision, rates, markup, taxes and schedule constraints. Identify the change from the original plan. Show additions and credits, revised total, dependencies and proposed finish date. Keep the old contract intact.',
		testCase:
			'Try moving a pantry door after framing. Include rework, credit unused materials and flag any unconfirmed subcontractor cost. A repeated note must update the draft without creating another charge or authorizing work.',
	},
} satisfies Solution
