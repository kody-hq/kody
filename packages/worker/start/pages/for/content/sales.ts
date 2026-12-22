import type { Solution } from '../content.ts'

export const solution = {
	lead: '“Fill in Salesforce from my calls.” Your AI agent can build that with Kody. Then go further. “If the quote exceeds their signing limit, draft a smaller option too.”',
	ledger: {
		rows: [
			{
				name: 'Gong',
				price: 'Priced per user, plus a platform fee based on users',
				job: 'Call recording, coaching, deal and forecast reviews',
				instead:
					'A deal review built on the questions your manager really asks, with the minute the buyer answered each one.',
			},
			{
				name: 'Avoma',
				price:
					'Startup: $19 per recorder seat per month, billed annually. Revenue Intelligence adds $29 per seat',
				job: 'Meeting notes, CRM updates, deal risk alerts',
				instead:
					'Notes in your team’s own shorthand, filed under your own fields, including the odd ones finance insisted on.',
			},
			{
				name: 'Scratchpad',
				price: '$20 a user per month billed monthly, or $16 billed annually',
				job: 'Editing Salesforce faster than Salesforce lets you',
				instead:
					'Text “Kestrel slipped two weeks, their legal is swamped.” The date, the reason and the next step change.',
			},
			{
				name: 'Mixmax',
				price:
					'$29 per user per month for 100 recipients, billed yearly before tax',
				job: 'Email sequences, tracking and scheduling from Gmail',
				instead:
					'Follow-ups that quote the last conversation and stop the second somebody replies or goes on leave.',
			},
		],
		keep: [
			'Salesforce or HubSpot',
			'Gmail or Outlook',
			'Your calendar',
			'Zoom',
			'Slack',
			'DocuSign',
		],
		keepNote:
			'The CRM is still the record, and RevOps keeps its reports and its rules. You talk, email and sign contracts the way you do now, and the record keeps up.',
		sources: [
			{ label: 'Gong', href: 'https://www.gong.io/pricing' },
			{ label: 'Avoma', href: 'https://www.avoma.com/pricing' },
			{ label: 'Scratchpad', href: 'https://www.scratchpad.com/pricing' },
			{ label: 'Mixmax', href: 'https://www.mixmax.com/pricing' },
		],
	},
	close: {
		title: 'Start with the call you just finished',
		growth:
			'Tell your agent how you follow a deal from first call to signature. Your notes can drive proposals, reminders and the weekly forecast without another round of data entry.',
		prompt:
			'Turn this transcript into a Salesforce update and a follow-up email. Include the buyer’s signing limit and who approves a bigger deal. Let me review both drafts.',
		requirements:
			'Confirm the Salesforce account, opportunity, required fields, currency and quote rules. Cite transcript timestamps for budget, signing authority, next steps and dates. Show proposed field changes beside current values. Leave unsupported fields unchanged and keep internal notes out of the email.',
		testCase:
			'Try a quote above the buyer’s stated limit. Show what needs a second approver and draft an option within the limit only if our price rules allow it. Don’t guess the approver, update Salesforce or send the email.',
	},
} satisfies Solution
