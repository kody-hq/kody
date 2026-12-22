import type { Solution } from '../content.ts'

export const solution = {
	lead: '“Map the hail over our customer list and give each rep a route.” Your AI agent can build that with Kody. To change the plan, say “Put past customers first on every street.”',
	ledger: {
		rows: [
			{
				name: 'HailTrace',
				price: '$229 one time for a single storm map',
				job: 'Finding out where the hail fell, and how big',
				instead:
					'Public radar and storm reports laid over your own customer list, so the first knock is a roof you know.',
			},
			{
				name: 'SalesRabbit',
				price: 'Pro: $75 per user per month, billed monthly',
				job: 'Turf, door pins, rep tracking',
				instead:
					'Each rep gets a street and a map on their phone. “Not home, dog, try after five” is a text, and it sticks to the address.',
			},
			{
				name: 'CompanyCam',
				price:
					'Core: $63/month billed annually, 1 user, additional users $29 each',
				job: 'Job photos and photo reports',
				instead:
					'Photos land under the right address and slope, and the missing one gets asked for before the rep drives off.',
			},
			{
				name: 'Roofr',
				price: 'Essentials: $249/mo billed monthly',
				job: 'Measurements, proposals, job board',
				instead:
					'A proposal from your measurement, your waste factor and your steep charge, with the color line filled in.',
			},
			{
				name: 'AccuLynx',
				job: 'Roofing CRM, production calendar, material orders',
				instead:
					'Jobs move when something real happens: a signature, a permit, a dry forecast, a clean magnet.',
			},
		],
		keep: [
			'QuickBooks',
			'Xactimate',
			'Your supplier account',
			'Google Calendar',
			'Your phone number',
		],
		keepNote:
			'Estimates still go out in the format adjusters read. Materials still come from the branch that knows your name. Kody carries the details between them.',
		sources: [
			{
				label: 'HailTrace',
				href: 'https://hailtrace.com/hail-maps/04-04-2025/tx/blossom',
			},
			{ label: 'SalesRabbit', href: 'https://salesrabbit.com/pricing/' },
			{ label: 'CompanyCam', href: 'https://companycam.com/pricing' },
			{ label: 'Roofr', href: 'https://roofr.com/pricing' },
		],
	},
	close: {
		title: 'Replay last month’s storm',
		growth:
			'Ask your agent to follow each roof from first knock to final payment. A rep’s photos can become the inspection report, the crew’s material list and the owner’s update.',
		prompt:
			'Map last month’s hail against our customer addresses. Group inspections by street and give each rep a route to review. Keep booked inspections off the list.',
		requirements:
			'Ask for the storm dates, hail data source, service area, customer list, bookings and rep capacity. Map only confirmed addresses and label the observation time and hail estimate. Separate reported weather from verified roof damage. Exclude opt-outs and existing appointments.',
		testCase:
			'Try a duplicate address, a booked customer and a location outside the storm area. Show a route per rep with no repeats, a reason for each exclusion and a review list for uncertain matches. Don’t contact homeowners.',
	},
} satisfies Solution
