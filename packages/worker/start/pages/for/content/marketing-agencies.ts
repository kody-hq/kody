import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Ask your AI agent to build a reporting tool with Kody from your best client deck. Use it for all twelve accounts. Then say “For Ray, count booked jobs instead of leads.”',
	ledger: {
		rows: [
			{
				name: 'AgencyAnalytics',
				price: '$20 per client, per month, billed annually',
				job: 'Client dashboards and scheduled reports',
				instead:
					'Reports written for the person who opens them, using the lead count you and the client agreed on.',
			},
			{
				name: 'Whatagraph',
				price: 'Max: from €699 per month, billed annually',
				job: 'Blended channel data and white-label reports',
				instead:
					'Google, Meta, LinkedIn and Shopify matched up your way, double-claimed sales called out, in your own deck.',
			},
			{
				name: 'Planable',
				price: 'Pro: $49 per workspace per month',
				job: 'Content calendars and client approval',
				instead:
					'Clients approve by answering an email or a text. No login for them to lose, and a dated yes for you.',
			},
			{
				name: 'Teamwork.com',
				price: 'Accelerate: $24.99 per user/month, billed yearly',
				job: 'Client work, time budgets and retainers',
				instead:
					'A running count on every retainer, and a polite price for the ask that crosses the line.',
			},
		],
		keep: [
			'Google Ads',
			'Meta Ads Manager',
			'Google Analytics',
			'HubSpot',
			'Slack',
			'Google Slides',
			'QuickBooks',
		],
		keepNote:
			'Campaigns still run in the ad platforms and invoices still go out of your books. Kody reads from them and writes back to them, so your media buyers keep the screens they’re fast in.',
		sources: [
			{
				label: 'AgencyAnalytics',
				href: 'https://agencyanalytics.com/pricing',
			},
			{ label: 'Whatagraph', href: 'https://whatagraph.com/pricing' },
			{ label: 'Planable', href: 'https://planable.io/pricing/' },
			{
				label: 'Teamwork.com',
				href: 'https://www.teamwork.com/pricing/',
			},
		],
	},
	close: {
		title: 'Start with the deck you dread',
		growth:
			'Ask your agent to follow the work behind each chart too. A client’s email can approve a creative, change next month’s plan or flag work outside the retainer.',
		prompt:
			'Fill our Google Slides template from this client’s ad spend and HubSpot bookings each month. Flag any change over 20% and ask me for context before drafting the summary.',
		requirements:
			'Confirm the client, accounts, reporting month, currency, attribution window, booking definition and comparison period. Use HubSpot for confirmed bookings. Deduplicate bookings, reconcile ad spend by channel and link each chart to its source. Work on a private copy of the template.',
		testCase:
			'Compare two complete months. Show how a 38% increase gets flagged, how an exact 20% change is handled and how a zero baseline is labeled. Leave unverified causes out of the narrative and keep other clients’ data out.',
	},
} satisfies Solution
