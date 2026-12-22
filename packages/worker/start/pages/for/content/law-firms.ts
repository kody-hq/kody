import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Give your AI agent the firm’s calendar rules. Ask it to build a deadline tracker with Kody. Want a second attorney to check every date? Add that step by asking.',
	ledger: {
		rows: [
			{
				name: 'Smith.ai',
				price: 'Starter: $300/month for 30 calls, then $11.50 per call',
				job: 'Call answering, lead screening, booked consults',
				instead:
					'Intake that asks your questions, knows which cases you turn away, and runs the names against your own files.',
			},
			{
				name: 'LawToolBox',
				price: '2 to 9 users: $39 per user/month, paid yearly',
				job: 'Rules-based deadlines in Outlook and Teams',
				instead:
					'Deadlines counted from the rules and standing orders you practice under, with your cushion, and the count shown.',
			},
			{
				name: 'Gavel',
				price: 'Standard: $210/mo billed annually, one builder seat',
				job: 'Turning Word forms into questionnaires',
				instead:
					'Your existing Word forms, filled from the matter. Edit a clause and the next letter has it.',
			},
			{
				name: 'Billables AI',
				price: 'Standard: $109 per user/month, billed yearly',
				job: 'Catching time across email, calls and documents',
				instead:
					'Draft entries in your voice, to each client’s billing guidelines, ready for a red pen before dinner.',
			},
		],
		keep: [
			'Clio or MyCase',
			'Microsoft 365',
			'LawPay',
			'QuickBooks',
			'Westlaw or Lexis',
			'Court e-filing',
		],
		keepNote:
			'Matters, trust accounting, research and filing stay where they are. Kody works with the systems of record you already answer for, so your bookkeeper and your paralegal keep their footing.',
		sources: [
			{
				label: 'Smith.ai',
				href: 'https://smith.ai/pricing/receptionists',
			},
			{ label: 'LawToolBox', href: 'https://lawtoolbox.com/pricing/' },
			{ label: 'Gavel', href: 'https://www.gavel.io/pricing' },
			{ label: 'Billables AI', href: 'https://billables.ai/pricing' },
		],
	},
	close: {
		title: 'Start with a matter you’ve closed',
		growth:
			'Ask your agent to carry the details you approve into intake, forms and time entries. Your team can keep working in the matter file it already uses.',
		prompt:
			'Use our firm’s rules to draft a timeline for this closed matter. Show the source and calculation for each date so I can compare it with the file. Leave the live calendar alone.',
		requirements:
			'Ask for a redacted file, jurisdiction, triggering event, service method, governing rules, court orders and holiday calendar. Use only the materials the firm approves. Show the source page, counting method and every adjustment. Keep disputed dates separate for attorney review.',
		testCase:
			'Compare the draft against a known closed timeline with a weekend or holiday. Highlight differences and missing authorities. Never infer a controlling rule, calendar a deadline or contact a client.',
	},
} satisfies Solution
