import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Tell your AI agent what each buyer cares about. It can build a search with Kody that checks every listing. Ned adopted Biscuit? “Flag yards without a four-foot fence.”',
	ledger: {
		rows: [
			{
				name: 'Follow Up Boss',
				price: 'Grow: $69 per user/month, billed monthly',
				job: 'Lead inbox, contact history, follow-up plans',
				instead:
					'Follow-up that starts from what the buyer said in your car, and drops the drip campaign the minute they’re under contract.',
			},
			{
				name: 'ShowingTime',
				price: '$25/month for agents',
				job: 'Showing requests, routes and feedback forms',
				instead:
					'One question per showing, about the thing buyers are stuck on, and a Sunday note your seller will read.',
			},
			{
				name: 'ListedKit',
				price: 'Solo: $99/month billed monthly, 10 active closings',
				job: 'Contract dates, tasks and closing checklists',
				instead:
					'Dates from the signed contract, a message to whoever is up next, and a warning when two of them get too close.',
			},
			{
				name: 'Highnote',
				price: 'Individual: $39/month billed monthly',
				job: 'Listing presentations and shareable packets',
				instead:
					'A listing page about this seller’s house, made from your walkthrough and your comps before you’ve driven home.',
			},
			{
				name: 'Homebot',
				price: 'Solo agent: $50/month plus a one-time $50 setup fee',
				job: 'Monthly home value emails to past clients',
				instead:
					'A note when something on their street or in their inspection report is worth a text from you.',
			},
		],
		keep: [
			'Your MLS',
			'Lockboxes',
			'Your brokerage’s forms and e-signature',
			'Gmail and Google Calendar',
			'Your phone number',
		],
		keepNote:
			'Listings live in the MLS, contracts get signed where your broker wants them, and escrow stays with title. Kody works around all of it, and clients keep texting the number they already have.',
		sources: [
			{
				label: 'Follow Up Boss',
				href: 'https://www.followupboss.com/pricing',
			},
			{ label: 'ShowingTime', href: 'https://showingtime.com/pricing' },
			{ label: 'ListedKit', href: 'https://listedkit.com/pricing' },
			{ label: 'Highnote', href: 'https://highnote.io/pricing' },
			{ label: 'Homebot', href: 'https://www.homebot.ai/pricing' },
		],
	},
	close: {
		title: 'Start with one buyer',
		growth:
			'Use those same notes all the way to closing. Ask your agent to draft the offer checklist, track dates and remind you about Biscuit when you write the anniversary card.',
		prompt:
			'Turn my showing notes into a checklist for this buyer. Compare it with new listings and flag anything we need to confirm with the listing agent before a visit.',
		requirements:
			'Confirm the buyer’s must-haves, preferences, budget, listing source and search area. Use property features only. For each criterion show a match, a conflict or an unknown, with the source and date. Keep private buyer notes out of any draft questions.',
		testCase:
			'Compare a confirmed four-foot fence, an unspecified fence and a listing without a yard. Show what passes, what fails and what needs confirmation. Don’t infer missing facts from photos or book showings.',
	},
} satisfies Solution
