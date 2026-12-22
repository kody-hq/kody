import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Tell your AI agent how you fill a cancellation. It can build a waitlist with Kody that checks service length and stylist. Then say “Check who can get here in time, too.”',
	ledger: {
		rows: [
			{
				name: 'Vagaro',
				price: 'Standard: regularly $30/mo, extra calendars $10 each up to 7',
				job: 'Booking, reminders, checkout',
				instead:
					'A book that knows Yuki can take a fringe trim during foils and Bettina can’t.',
			},
			{
				name: 'GlossGenius',
				price: 'Gold: $56/mo on monthly billing, for businesses of up to 9',
				job: 'Waitlist, rebooking reminders, forms',
				instead:
					'One text to the right person on the waitlist, and rebooking timed to the haircut.',
			},
			{
				name: 'Mangomint',
				price: '$120/mo per location plus $10 per user',
				job: 'Scheduling and front desk for growing salons',
				instead:
					'The front desk’s judgment, written down, for the days nobody’s at the front desk.',
			},
			{
				name: 'SalonScale',
				price: 'Signature: $149/mo billed monthly, 4 to 7 stylists',
				job: 'Color cost by the gram',
				instead:
					'Grams saved with the formula, taken off the shelf count and out of the right paycheck.',
			},
		],
		keep: [
			'Square or Stripe',
			'QuickBooks',
			'Google Calendar',
			'Your payroll service',
			'Your salon’s phone number',
		],
		keepNote:
			'The card reader stays on the counter and the money lands where it always has. Kody works with those accounts, so nobody at the shampoo bowl has to learn a new checkout.',
		sources: [
			{ label: 'Vagaro', href: 'https://www.vagaro.com/pro/pricing' },
			{ label: 'GlossGenius', href: 'https://glossgenius.com/pricing' },
			{ label: 'Mangomint', href: 'https://www.mangomint.com/pricing/' },
			{ label: 'SalonScale', href: 'https://www.salonscale.com/pricing' },
		],
	},
	close: {
		title: 'Try the next opening in your book',
		growth:
			'Ask your agent to remember formulas, time the next booking and calculate each stylist’s share. You can run the chair from the calendar you already check.',
		prompt:
			'Compare my waitlist with gaps in Google Calendar. Match the stylist, service length and travel time. Show me who fits and draft the first text.',
		requirements:
			'Ask which calendars, service durations, cleanup buffers, stylist skills and waitlist priorities to use. Check availability, client preferences, contact consent and stated travel time. List eligible clients in order with reasons. Recheck the opening before any offer.',
		testCase:
			'Try a cancellation where one person needs a longer service, one can’t arrive in time and one fits. Show a single draft offer. If someone fills the gap, withdraw the draft without contacting anyone or moving a booking.',
	},
} satisfies Solution
