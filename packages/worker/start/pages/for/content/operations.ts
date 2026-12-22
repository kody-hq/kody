import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Take a photo of the whiteboard. Your AI agent can turn it into software that runs on Kody. When Carol takes a vacation, say “Let Neha cover for Carol up to $10,000.”',
	ledger: {
		rows: [
			{
				name: 'Zapier',
				price: 'Team: from $69/month, billed annually, 2,000 tasks',
				job: 'Passing requests between the form, Slack and the tracker',
				instead:
					'Handoffs that know the Q4 rule. When a step fails, you hear which request is stuck and what it needs.',
			},
			{
				name: 'Smartsheet',
				price: 'Business: $19 per member/month billed yearly, 3+ members',
				job: 'The request tracker, with approvals and reminders',
				instead:
					'A Google Sheet that’s true, because the process fills in the status column instead of the people.',
			},
			{
				name: 'Tallyfy',
				price: 'Full seat: $300/year. Light seat: $100/year. Billed annually',
				job: 'Running the same procedure again with assigned tasks',
				instead:
					'Each person gets the one thing they owe, in the channel they already read. There are no tasks to go check off.',
			},
			{
				name: 'Process Street',
				job: 'Checklists for onboarding, offboarding and vendor setup',
				instead:
					'The steps that software can do are done. The two that need a human arrive with the context attached.',
			},
		],
		keep: [
			'Slack',
			'Google Workspace',
			'QuickBooks',
			'Payroll',
			'DocuSign',
			'Your ERP',
		],
		keepNote:
			'POs still live in accounting, start dates still live in payroll, and contracts still get signed where Legal likes them. Kody carries the request between them and leaves a record of who said yes.',
		sources: [
			{ label: 'Zapier', href: 'https://zapier.com/pricing' },
			{ label: 'Smartsheet', href: 'https://www.smartsheet.com/pricing' },
			{ label: 'Tallyfy', href: 'https://tallyfy.com/pricing/' },
		],
	},
	close: {
		title: 'Start with a photo of the whiteboard',
		growth:
			'Ask your agent to follow a request all the way to payment. A yes in Slack could start a vendor check, reserve budget and give finance the paperwork.',
		prompt:
			'Turn this sketch into a purchase request form. Show who approves each amount, ask about missing rules and let me test a few requests without notifying anyone.',
		requirements:
			'Ask me to confirm the steps you read from the sketch, currencies, amount boundaries, substitute approvers, effective dates and exceptions. Show the selected route and rule behind every step. Keep a record of decisions. Prevent self-approval and stop on conflicting rules.',
		testCase:
			'Test amounts just below, exactly at and just above each limit. Repeat with the approver away and above the substitute’s authority. Missing coverage should go to review, never automatic approval or payment.',
	},
} satisfies Solution
