import type { Solution } from '../content.ts'

export const solution = {
	lead: '“Tell our growers before the first frost.” Your AI agent can build that with Kody. Start with a weather check and an email. Add local advice for each garden just by asking.',
	ledger: {
		rows: [
			{
				name: 'UTM.io',
				price: 'Professional: $69/month',
				job: 'Tracking links and naming rules',
				instead:
					'Every link in a launch is tagged when it’s made, and your naming rules live where people already ask for links.',
			},
			{
				name: 'Unbounce',
				price: 'Experiment: $149/month billed monthly, three users',
				job: 'Landing pages and A/B tests',
				instead:
					'A page per campaign on your own domain, built from the brief, with the second headline ready to test.',
			},
			{
				name: 'CoSchedule',
				price: 'Professional: $49/month billed annually, two seats',
				job: 'The marketing calendar and social scheduling',
				instead:
					'A calendar that moves the emails, posts and ads together when the ship date slips a week.',
			},
			{
				name: 'Jasper',
				price: 'Pro: $59/month per seat billed yearly',
				job: 'Drafting copy in a brand voice',
				instead:
					'A voice learned from your actual edits, used by whichever AI your team likes to write with.',
			},
			{
				name: 'Supermetrics',
				price: 'Growth: $177/month billed yearly, two users',
				job: 'Pulling ad and analytics numbers into Sheets',
				instead:
					'The numbers land in your sheet and your deck with the odd one already explained.',
			},
		],
		keep: [
			'HubSpot',
			'Google Analytics',
			'Google Ads',
			'LinkedIn Ads',
			'Google Slides',
			'Slack',
		],
		keepNote:
			'Your contacts, ad accounts and history stay put. Kody works through them, so sales still sees every lead in HubSpot and nobody has to move a list the week of a launch.',
		sources: [
			{ label: 'UTM.io', href: 'https://web.utm.io/pricing/' },
			{ label: 'Unbounce', href: 'https://unbounce.com/pricing/' },
			{ label: 'CoSchedule', href: 'https://coschedule.com/pricing' },
			{ label: 'Jasper', href: 'https://www.jasper.ai/pricing' },
			{ label: 'Supermetrics', href: 'https://supermetrics.com/pricing' },
		],
	},
	close: {
		title: 'Try one brief',
		growth:
			'Tell your agent which results matter. It can follow a campaign from the first draft to a sale and put the lesson back into your next brief.',
		prompt:
			'Turn this brief into a landing page, two ads and an email. Keep the offer in one place so I can change it everywhere. Give me a private preview before publishing.',
		requirements:
			'Ask for the audience, approved claims, channels, offer, deadline, timezone, destination URL and brand examples. Use one editable offer for the page, ads and email. Include subject line, calls to action and tracking links. Show which claims still need evidence.',
		testCase:
			'Change the discount and end date once. Show all four previews with matching terms and working links. Flag any length or approval problem. Do not publish, contact subscribers or spend ad budget.',
	},
} satisfies Solution
