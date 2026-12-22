import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Ask your AI agent to give support a button to extend trials by two weeks. Kody keeps track of who used it. Need longer trials? Ask for a manager approval step.',
	ledger: {
		rows: [
			{
				name: 'Userpilot',
				price:
					'Starter: $299/mo billed annually, up to 2,000 monthly active users',
				job: 'Product tours, checklists, in-app messages',
				instead:
					'First-run steps that know the plan, the role and what they already imported, built from your own components.',
			},
			{
				name: 'Beamer',
				price: 'Pro: $99/month on yearly billing. NPS add-on: $99/month',
				job: 'Changelog, announcements, NPS',
				instead:
					'Release notes drafted from merged work, sent first to the accounts that asked for it.',
			},
			{
				name: 'Statuspage',
				price: 'Startup: $99/month, 1,000 subscribers',
				job: 'Incident updates and uptime history',
				instead:
					'A status page on your domain, updated from the incident channel, that writes only to affected accounts.',
			},
			{
				name: 'Churnkey',
				price:
					'Starter: $250 per month billed yearly, for under $5k/mo churn volume',
				job: 'Cancel flows and failed-payment recovery',
				instead:
					'A cancel page that has read the account’s history, and card reminders in your own voice.',
			},
			{
				name: 'Retool',
				price:
					'Business: $50/mo per builder and $15/mo per internal user, billed annually',
				job: 'Internal admin panels',
				instead:
					'The five screens support really opens, with your refund limits and a record of who did what.',
			},
		],
		keep: ['GitHub', 'Stripe', 'Slack', 'Your CRM', 'Your database'],
		keepNote:
			'Code, subscriptions, conversations and customer records stay put. Kody reads from them and writes back, so MRR is still whatever Stripe says it is.',
		sources: [
			{ label: 'Userpilot', href: 'https://userpilot.com/pricing/' },
			{ label: 'Beamer', href: 'https://www.getbeamer.com/pricing' },
			{
				label: 'Statuspage',
				href: 'https://www.atlassian.com/software/statuspage/pricing',
			},
			{ label: 'Churnkey', href: 'https://churnkey.co/pricing' },
			{ label: 'Retool', href: 'https://retool.com/pricing' },
		],
	},
	close: {
		title: 'Start with one support request',
		growth:
			'Give your agent the next request support sends engineering. Build the controls into the screens you already use, with the same permissions and history for every change.',
		prompt:
			'Give support a tool to extend a trial by up to 14 days. Show the old and new dates, require a reason and log who approved it. Start with a test account.',
		requirements:
			'Ask which test environment and roles to use, how the 14-day cap applies across repeat requests and how to handle expired or paid accounts. Check permissions on each action. Record account, actor, reason, old and new expiry, approval and time.',
		testCase:
			'Show a permitted extension, a 15-day request, a repeated click and a user without access. Reject or route exceptions for review and prevent double extensions. Do not touch live accounts or billing.',
	},
} satisfies Solution
