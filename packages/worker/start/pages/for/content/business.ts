import { businessOnboardingHref } from '#universal/business-onboarding.ts'
import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Ask your AI agent to build the tool you wish your team had. Kody can run it when a deal closes, every night or whenever someone asks.',
	ledger: {
		rows: [
			{
				name: 'Zapier Team',
				price: 'From $69/month for 2,000 tasks, billed annually',
				job: 'Starting a project when a deal closes',
				instead:
					'The signed quote opens a job, names the site contact and flags any details the crew still needs.',
			},
			{
				name: 'Airtable Business',
				price: '$45 per user/month, billed annually',
				job: 'Tracking permits and insurance across jobs',
				instead:
					'A nightly check finds expired certificates and missing permits, then gives each project lead their own list.',
			},
			{
				name: 'Retool Business',
				price:
					'$50 per builder and $15 per internal user each month, billed annually',
				job: 'Building an invoice review screen',
				instead:
					'Billing gets a draft for each finished job with a matching purchase order. The crew can ask about a hold from the truck.',
			},
		],
		keep: ['QuickBooks', 'Xero', 'HubSpot', 'Google Drive', 'Gmail', 'Slack'],
		keepNote:
			'Sales can keep closing deals in HubSpot and billing can keep sending invoices from QuickBooks. You choose which records each tool can use.',
		sources: [
			{ label: 'Zapier', href: 'https://zapier.com/pricing' },
			{ label: 'Airtable', href: 'https://airtable.com/pricing' },
			{ label: 'Retool', href: 'https://retool.com/pricing' },
		],
	},
	close: {
		title: 'Try it on last month’s jobs',
		onboardingHref: businessOnboardingHref,
		growth:
			'Compare the drafts with what you actually billed. When they match, give your team access and ask your agent to run the check on the first of each month.',
		prompt:
			'Build a tool my team can use to turn completed jobs into draft invoices. Match each job to a purchase order. If anything’s missing or the amounts disagree, hold the draft and show us why.',
		requirements:
			'Ask where we keep completed jobs, purchase orders and invoices. Confirm how we match them, the billing period and who can review drafts or change the rules. Link each draft to its records. Let the team check the same results in a private app or through their own agent.',
		testCase:
			'Try a matching order, a missing order, a price change and a job we’ve already billed. Add the missing order and run the check again. Only the newly matched job should get a new draft. Never send an invoice.',
	},
} satisfies Solution
