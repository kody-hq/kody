import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Describe your ideal wedding timeline to your AI agent. It can build it with Kody. On the day, text “Shuttle’s late. Move the toasts, but keep sunset photos at 7:08.”',
	ledger: {
		rows: [
			{
				name: 'Aisle Planner',
				price: 'Up to 15 Projects: $74.99/mo, plus applicable tax',
				job: 'Leads, proposals, checklists, guest lists, timelines',
				instead:
					'A workspace per event in the order you plan, whether it’s your ninth wedding this year or your fortieth.',
			},
			{
				name: 'Timeline Genius',
				price: 'Unlimited Monthly: $54.95 per month',
				job: 'Building timelines, shifting times, vendor versions',
				instead:
					'A run of show that knows your buffers, takes changes by text and updates the vendors it affects.',
			},
			{
				name: 'Social Tables',
				price:
					'Standard: $49 billed monthly, one user, 15 events, 12-month commitment',
				job: 'Floor plans, seating, attendee lists',
				instead:
					'Seating that follows the RSVPs and your family-politics notes, with chair and meal counts attached.',
			},
			{
				name: 'HoneyBook',
				price: 'Essentials: $59/month billed annually, before promotions',
				job: 'Inquiries, contracts, invoices, client portal',
				instead:
					'Inquiry replies that check your open Saturdays, proposals in your packages, and deposits collected through Stripe.',
			},
		],
		keep: [
			'QuickBooks',
			'Stripe',
			'Gmail',
			'Google Calendar',
			'Google Drive',
			'Your cell number',
		],
		keepNote:
			'Contracts stay in your Drive, deposits still land through Stripe, and vendors keep texting the number they’ve had for years. Kody works through all of it, so no florist has to make a login.',
		sources: [
			{
				label: 'Aisle Planner',
				href: 'https://www.aisleplanner.com/pricing',
			},
			{
				label: 'Timeline Genius',
				href: 'https://www.timelinegenius.com/pricing',
			},
			{
				label: 'Social Tables',
				href: 'https://www.socialtables.com/pricing/',
			},
			{ label: 'HoneyBook', href: 'https://www.honeybook.com/pricing' },
		],
	},
	close: {
		title: 'Try a delay on your next timeline',
		growth:
			'Ask your agent to connect the seating plan, loading dock and budget. Adding one table could update the caterer’s count and flag an extra rental before you say yes.',
		prompt:
			'Make a timeline from my vendor list and schedule. Show me what moves if the shuttle runs late, keep sunset photos fixed and draft a separate update for each vendor.',
		requirements:
			'Ask for the event date, timezone, venue travel times, vendor contacts, hard deadlines and which events can move or shorten. Keep the original plan. Show each affected start, finish, dependency and reason for moving it. Give each vendor only their own changes.',
		testCase:
			'Model a 20-minute shuttle delay. Keep the agreed photo window fixed. If the remaining events cannot fit, show the conflict and let me choose what to shorten. Do not edit calendars or send messages.',
	},
} satisfies Solution
