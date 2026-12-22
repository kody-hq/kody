import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Tell your AI agent “Build an order form that holds Mr. Okafor’s rye until noon.” Kody keeps it running. To change it, say “Save his loaf until two on Fridays.”',
	ledger: {
		rows: [
			{
				name: 'Acuity Scheduling',
				price: 'Standard: $34/month, paid monthly',
				job: 'Booking page, reminders, deposits',
				instead:
					'Booking that keeps the slow hour for walk-ins, asks a first-timer two questions and waves your regulars through.',
			},
			{
				name: 'Homebase',
				price: 'Essentials: $30 per location per month, paid monthly',
				job: 'Staff schedules, shift swaps, time tracking',
				instead:
					'A schedule that knows who can open alone, who can’t work beside whom, and that market week needs a third pair of hands.',
			},
			{
				name: 'Jotform',
				price: 'Bronze: $39/month, 25 active forms',
				job: 'Order forms, inquiry forms, signatures',
				instead:
					'Customers send a photo or a sentence. What’s missing gets asked for, and the order lands in the sheet you already use.',
			},
			{
				name: 'Zapier',
				price: 'Team: from $69/month, billed annually, 2,000 tasks',
				job: 'Passing details from one app to the next',
				instead:
					'Your rules talk straight to your register, books and calendar, exceptions included.',
			},
		],
		keep: [
			'QuickBooks',
			'Square or Stripe',
			'Google Business Profile',
			'Gmail and Calendar',
			'Your payroll',
			'The shop phone number',
		],
		keepNote:
			'The register still takes the money and your bookkeeper still opens the same books. Kody works through the accounts you have, and what gets built on top belongs to you.',
		sources: [
			{
				label: 'Acuity Scheduling',
				href: 'https://acuityscheduling.com/pricing',
			},
			{
				label: 'Homebase',
				href: 'https://www.joinhomebase.com/pricing',
			},
			{ label: 'Jotform', href: 'https://www.jotform.com/pricing/' },
			{ label: 'Zapier', href: 'https://zapier.com/pricing' },
		],
	},
	close: {
		title: 'Start with the rule you explain to every new hire',
		growth:
			'Tell your agent how the rest of the shop works. Tomorrow’s orders can decide how much flour to buy, when to start the ovens and who gets a pickup text.',
		prompt:
			'Make an order form for my bakery. Hold one loaf of rye for Mr. Okafor until noon, then put it back on sale if he hasn’t picked it up. Let me change the cutoff by day.',
		requirements:
			'Ask for the shop timezone, opening days, inventory source, pickup policy and daily cutoff. Make the product, customer and quantity editable. Keep reserved stock out of public availability. Show the baker what is held, sold and available without exposing customer names to shoppers.',
		testCase:
			'Start with three loaves and one hold. Test pickup before noon, a missed pickup and a later Friday cutoff. Release the hold only once and never sell the same loaf twice. Leave live inventory and payments alone.',
	},
} satisfies Solution
