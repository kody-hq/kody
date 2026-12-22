import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Ask your AI agent to build a quoting tool with Kody around your panel photos and price book. When an inspector wants a new form, tell it to add that form to every local job.',
	ledger: {
		rows: [
			{
				name: 'Kopperfield',
				price: 'Residential Pro: $44.99/mo billed annually, 3 users included',
				job: 'Load calcs, line diagrams, panel schedules from photos',
				instead:
					'The calc starts from your panel photo and carries straight on into the quote, the permit packet and the directory on the door.',
			},
			{
				name: 'TurboBid',
				price:
					'Electrical estimating: $165 monthly subscription plus a $350 setup fee',
				job: 'Takeoffs, assemblies and labor units',
				instead:
					'Your assemblies and your labor units, corrected by what the last crawlspace really took.',
			},
			{
				name: 'CompanyCam',
				price: 'Core: $63/mo billed annually, 1 user included',
				job: 'Job photos, sorted by address',
				instead:
					'Rough-in photos filed by room before the drywall goes up, so “where’s that box?” has an answer two years later.',
			},
			{
				name: 'Housecall Pro',
				price: 'Essentials: $149/mo billed annually, 5 users included',
				job: 'Scheduling, dispatch, estimates and invoices',
				instead:
					'A schedule built around inspection windows and power shutoffs, sent to your crew as a text.',
			},
		],
		keep: [
			'QuickBooks',
			'Stripe',
			'Google Calendar',
			'Your supply house account',
			'The city’s permit portal',
			'Your phone number',
		],
		keepNote:
			'Your books, card payments, supplier pricing and permit accounts stay put. Kody works through them, and your customers keep calling the number on the truck.',
		sources: [
			{
				label: 'Kopperfield',
				href: 'https://www.kopperfield.com/pricing',
			},
			{
				label: 'TurboBid',
				href: 'https://www.turbobid.com/products/turbobid-electrical-estimating-monthly-subscription',
			},
			{ label: 'CompanyCam', href: 'https://companycam.com/pricing' },
			{
				label: 'Housecall Pro',
				href: 'https://www.housecallpro.com/pricing/',
			},
		],
	},
	close: {
		title: 'Start with one charger quote',
		growth:
			'Tell your agent what happens after a quote is accepted. It can prepare a parts list, pull together permit paperwork and turn your final notes into a bill.',
		prompt:
			'Make a draft EV charger quote from my site notes, photos and rates. Ask for missing measurements and leave load calculations and the final signoff to me.',
		requirements:
			'Ask for the job address, charger model, measured run, site conditions, labor rates, price book and local permit fees. List confirmed quantities, rates and exclusions separately. Leave electrical capacity, equipment sizing and compliance decisions to the licensed electrician.',
		testCase:
			'Use a job with a missing measurement and an unreadable panel label. Show what still needs verification and keep the quote incomplete. Never file a permit or treat a photo as approval to proceed.',
	},
} satisfies Solution
