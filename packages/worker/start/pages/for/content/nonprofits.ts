import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Show your AI agent how the pantry tracks gifts. It can build software with Kody to follow each dollar. Ask it to draft a thank-you showing Ruth the four boxes her $120 packed.',
	ledger: {
		rows: [
			{
				name: 'Bloomerang CRM',
				price: 'Starting at $125/month, billed annually',
				job: 'Donor records, giving history, retention',
				instead:
					'A donor file that knows Ruth’s nickname, her cash gifts and what her last one paid for.',
			},
			{
				name: 'Little Green Light',
				price: '$45/month for up to 2,500 constituents',
				job: 'Gift entry, mail merges, acknowledgment letters',
				instead:
					'Letters with Saturday in them, drafted from the gift and waiting for a signature.',
			},
			{
				name: 'VolunteerHub',
				price: 'Plus: starting at $143/mo, billed annually + set up fee',
				job: 'Shift sign-ups, reminders, hour tracking',
				instead:
					'Sign-ups by text, hours read off the sheet by the door, and a heads-up when a regular goes quiet.',
			},
			{
				name: 'Instrumentl',
				price:
					'Full Lifecycle: $999/month, paid upfront annually, up to 15 users',
				job: 'Finding grants, tracking awards and deadlines',
				instead:
					'A grant calendar that starts the report a month early, using the program files you already keep.',
			},
		],
		keep: [
			'QuickBooks',
			'Stripe',
			'PayPal',
			'Google Workspace',
			'Microsoft 365',
			'Payroll',
		],
		keepNote:
			'Gifts still land in the same bank account, and your bookkeeper and auditor still work from the same books. Kody reads from them and writes back what you approve.',
		sources: [
			{ label: 'Bloomerang', href: 'https://bloomerang.com/pricing/' },
			{
				label: 'Little Green Light',
				href: 'https://www.littlegreenlight.com/pricing/',
			},
			{
				label: 'VolunteerHub',
				href: 'https://volunteerhub.com/pricing',
			},
			{
				label: 'Instrumentl',
				href: 'https://www.instrumentl.com/pricing',
			},
		],
	},
	close: {
		title: 'Start with last week’s gifts',
		growth:
			'A packing list can do more than thank a donor. Ask your agent to use it to plan Saturday’s shifts, track supplies and prepare the numbers for your grant report.',
		prompt:
			'Match last week’s donations to our packing records. Draft a note for each donor using only details we can verify. Flag anything we can’t trace.',
		requirements:
			'Ask for the reporting week, donation records, gift restrictions, refund log, packing records and donor contact preferences. Only connect a gift to specific boxes when the records support it. Distinguish pooled impact from individual attribution. Keep beneficiary details private.',
		testCase:
			'Try a restricted gift, an anonymous gift and a refunded donation. Show the evidence behind any impact claim and suppress ineligible messages. Don’t issue tax receipts or send donor mail.',
	},
} satisfies Solution
