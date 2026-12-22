import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Ask your AI agent to build an after-hours booking tool with Kody. Tell it what wakes the on-call plumber and what waits until morning. Changing the rotation? Send it the new schedule.',
	ledger: {
		rows: [
			{
				name: 'ServiceTitan',
				job: 'Dispatch board, price book, memberships, reporting for bigger shops',
				instead:
					'A board that already knows who’s on call, who can braze and who lives closest. Your techs work from a text.',
			},
			{
				name: 'Housecall Pro',
				price: 'Essentials: $149/mo billed annually, 5 users included',
				job: 'Scheduling, estimates, invoices, customer texts',
				instead:
					'Booking, reminders and invoices that follow your trip charge, your windows and your warranty rules.',
			},
			{
				name: 'Smith.ai receptionists',
				price: 'Starter: $300/month for 30 calls, then $11.50 per call',
				job: 'Someone to pick up when you can’t',
				instead:
					'Calls sorted by your rules, with the customer’s equipment and last visit already in hand.',
			},
			{
				name: 'Profit Rhino',
				job: 'A flat-rate price book for HVAC and plumbing',
				instead:
					'Your own book, repriced when the supply house raises copper, and options written from what the tech saw.',
			},
			{
				name: 'Ply',
				price: 'Priced by number of stock locations, trucks plus warehouses',
				job: 'Truck and warehouse stock, purchase orders',
				instead:
					'A count that keeps itself from closed jobs and a counter order that’s waiting when the doors open.',
			},
		],
		keep: [
			'QuickBooks',
			'Stripe',
			'Google Calendar',
			'Your phone number',
			'Your supply house account',
			'Your financing lender',
		],
		keepNote:
			'Money still lands in the same bank account and the books still close in QuickBooks. The number on the side of the van is the one people call.',
		sources: [
			{
				label: 'Housecall Pro',
				href: 'https://www.housecallpro.com/pricing/',
			},
			{
				label: 'Smith.ai',
				href: 'https://smith.ai/pricing/receptionists',
			},
			{ label: 'Ply', href: 'https://www.getply.com/pricing/' },
		],
	},
	close: {
		title: 'Start with last night’s calls',
		growth:
			'Tell your agent what the crew needs next. A photo from the customer can help prepare a parts list, a quote and a reminder for next year’s service.',
		prompt:
			'Make an after-hours form that collects the address, issue and a photo. Use my on-call rules to suggest who gets each job. Let me test it on last week’s calls.',
		requirements:
			'Ask for service areas, on-call rotation, timezone, escalation policy and the fields dispatch requires. Make the photo optional. Separate urgent calls from next-day bookings using only our written rules. Show the proposed technician, reason and fallback when nobody is available.',
		testCase:
			'Replay a routine call, an urgent call during a shift change and an incomplete address. Escalate uncertainty to the dispatcher. Don’t give repair instructions, promise an arrival time or contact a technician.',
	},
} satisfies Solution
