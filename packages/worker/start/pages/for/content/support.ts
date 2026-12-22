import type { Solution } from '../content.ts'

export const solution = {
	lead: '“Show me the order, charges and past replies right next to the ticket.” Your AI agent can build that with Kody. Then ask it to include the refund policy in effect on the day of purchase.',
	ledger: {
		rows: [
			{
				name: 'Zendesk Workforce Engagement Bundle',
				price: '$50 agent/month paid yearly',
				job: 'Quality reviews and shift scheduling, added to your Zendesk plan',
				instead:
					'Closed tickets read against your own idea of a good reply, with three worth talking about ready for each one-on-one.',
			},
			{
				name: 'TextExpander',
				price: 'Business: $120 per user, billed annually',
				job: 'Shared snippets and canned replies',
				instead:
					'Drafts written from the ticket in front of you, in the voice of your best replies.',
			},
			{
				name: 'Guru',
				job: 'Internal answers and policy cards the team can search',
				instead:
					'The rule shows up on the ticket it applies to, and gets corrected the day somebody changes it.',
			},
			{
				name: 'Nicereply',
				price:
					'Essential: $119 per month, billed annually, 250 responses a month',
				job: 'CSAT, CES and NPS surveys after a ticket closes',
				instead:
					'Your own one-question survey. A bad score opens the ticket again with the thread attached.',
			},
			{
				name: 'Canny',
				price: 'Pro: starts at $79/month billed yearly',
				job: 'Collecting feature requests and closing the loop',
				instead:
					'Requests counted from real tickets, and a note to everyone who asked on the day it ships.',
			},
		],
		keep: [
			'Zendesk',
			'Intercom',
			'Help Scout',
			'Shopify',
			'Stripe',
			'Jira',
			'Slack',
		],
		keepNote:
			'Tickets stay in your helpdesk, orders in your store and bugs in your tracker. Kody reads from each and writes the answer back where your team is already working.',
		sources: [
			{ label: 'Zendesk', href: 'https://www.zendesk.com/pricing/' },
			{ label: 'TextExpander', href: 'https://textexpander.com/pricing' },
			{ label: 'Nicereply', href: 'https://www.nicereply.com/pricing' },
			{ label: 'Canny', href: 'https://canny.io/pricing' },
		],
	},
	close: {
		title: 'Start with the ticket everyone’s avoiding',
		growth:
			'Ask your agent to spot the next 40 tickets about the same bug. It can gather evidence for engineering and queue a personal reply for each customer when the fix ships.',
		prompt:
			'Pull this customer’s Shopify order, Stripe charges and past replies into one view beside the Zendesk ticket. Draft a response with links to the records for me to check.',
		requirements:
			'Ask for one Zendesk ticket and confirm how to match the customer across systems. Verify the order and payment IDs before linking. Show the timeline, source links, applicable policy and unanswered questions privately. Separate the customer reply from internal notes.',
		testCase:
			'Try two people with the same name and a paused subscription with a later charge. Stop on an uncertain match. Show a draft with no internal links or promised refund. Don’t post a reply, issue credit or change the account.',
	},
} satisfies Solution
