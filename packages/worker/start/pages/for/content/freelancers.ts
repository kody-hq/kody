import type { Solution } from '../content.ts'

export const solution = {
	lead: 'You quoted six tea tins. They asked for seven. Show your AI agent how you price extras and it can build a tool with Kody to flag them. Then ask it to draft the invoice too.',
	ledger: {
		rows: [
			{
				name: 'HoneyBook',
				price: 'Essentials: $59/month billed annually, before promotions',
				job: 'Proposals, contracts, invoices, automations',
				instead:
					'Proposals drafted from the call you just had, with your deposit terms and your two-round limit already in them.',
			},
			{
				name: 'Bonsai',
				price: 'Essentials: $19/user/month, billed annually',
				job: 'Contracts, client portal, income and expense tracking',
				instead:
					'Clients get a plain email and a link to pay. Nobody has to make an account to see your sketches.',
			},
			{
				name: 'Moxie',
				price: 'Pro: $25/month USD',
				job: 'Projects, client requests, workflow automations',
				instead:
					'A forwarded email becomes a priced change, a new deadline or a polite no, according to what was signed.',
			},
			{
				name: 'Toggl Track',
				price: 'Starter: $9 per user per month at the annual rate',
				job: 'Timers, billable rates, time reports',
				instead:
					'Friday’s text says “Looks like 5.5 hours on Fennimore print files.” You reply yes, or fix it.',
			},
		],
		keep: [
			'Stripe',
			'QuickBooks',
			'Gmail',
			'Google Calendar',
			'Your bank',
			'Your accountant',
		],
		keepNote:
			'Clients keep paying the way they pay you now, and your books stay where your accountant expects them. Kody does the typing in between.',
		sources: [
			{ label: 'HoneyBook', href: 'https://www.honeybook.com/pricing' },
			{ label: 'Bonsai', href: 'https://www.hellobonsai.com/pricing' },
			{ label: 'Moxie', href: 'https://www.withmoxie.com/pricing' },
			{ label: 'Toggl Track', href: 'https://toggl.com/pricing' },
		],
	},
	close: {
		title: 'Try it on the next “small change”',
		growth:
			'Decide what a client’s yes should set in motion. It could book studio time, update the project price and put the extra work on the next Stripe invoice.',
		prompt:
			'Compare each client request with my signed proposal. Price anything extra using my rates and draft a short note asking for approval before I start.',
		requirements:
			'Ask for the signed scope, approved changes, included revision count, currency, rates and client request. Cite the clause behind each decision. Separate included work from new work, show the price calculation and call out any effect on the delivery date.',
		testCase:
			'Try six approved designs and a request for a seventh. Price only the extra design. Show what changes if it was already covered by an amendment. Never treat a request as acceptance of a fee.',
	},
} satisfies Solution
