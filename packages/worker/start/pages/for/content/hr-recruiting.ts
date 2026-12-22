import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Walk your AI agent through a new hire’s first week. It can build the checklist with Kody and assign each task. Hiring remotely? Ask it to move laptop orders up a week.',
	ledger: {
		rows: [
			{
				name: 'Workable',
				price: 'Standard: $299/month',
				job: 'Job posts, candidate stages, interview scorecards',
				instead:
					'A pipeline shaped like your interviews, with scorecards collected in Slack and no candidate left without a reply.',
			},
			{
				name: 'Donut',
				price: 'Premium: starts at $119 per month, billed annually',
				job: 'New hire intros and onboarding journeys',
				instead:
					'Intros you’d have made yourself, picked by who Anjali will work with and who else just moved to Denver.',
			},
			{
				name: 'Lattice',
				price:
					'Performance: $10 seat/month, with a $4,000 minimum annual agreement',
				job: 'Reviews, one-on-ones, feedback',
				instead:
					'Your review questions, on your calendar, starting from notes managers already made.',
			},
			{
				name: 'Vacation Tracker',
				price: 'Core: $2 per user per month, billed monthly',
				job: 'Time off requests, balances, approvals',
				instead:
					'People ask for days in a sentence. The approver sees who else is out before saying yes.',
			},
		],
		keep: [
			'Your HRIS',
			'Payroll',
			'Benefits provider',
			'Slack or Teams',
			'Google Workspace',
		],
		keepNote:
			'Employee records, pay and benefits stay in the systems that hold them today. Kody reads and updates them for you, so there’s still one true start date for Anjali.',
		sources: [
			{ label: 'Workable', href: 'https://www.workable.com/pricing' },
			{ label: 'Donut', href: 'https://www.donut.com/pricing/' },
			{ label: 'Lattice', href: 'https://lattice.com/pricing' },
			{
				label: 'Vacation Tracker',
				href: 'https://vacationtracker.io/pricing/',
			},
		],
	},
	close: {
		title: 'Start with your next hire',
		growth:
			'Ask your agent to follow the employee from the offer through their first review. A change to the start date can move every task and reminder with it.',
		prompt:
			'Make a first-week checklist from our handbook. Assign a person and a due date to each step. For remote hires, work backward from the laptop delivery date.',
		requirements:
			'Ask for the role, location, start date, work calendar, handbook version, responsible teams and equipment lead times. Track owner, dependency, due date and completion for each task. Keep payroll and personal details out of shared checklists.',
		testCase:
			'Compare an office hire with a remote hire starting after a holiday. Move the start date and show which open tasks shift. Preserve completed work and flag impossible delivery dates. Don’t order hardware or provision access.',
	},
} satisfies Solution
