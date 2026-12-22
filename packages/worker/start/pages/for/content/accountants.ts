import type { Solution } from '../content.ts'

export const solution = {
	lead: '“Match receipts to QuickBooks and tell me what’s missing.” Your AI agent can build that with Kody for every client. Want one Friday email and a $25 cutoff? Just say so.',
	ledger: {
		rows: [
			{
				name: 'Karbon',
				price: 'Team: $79/month per user, paid annually',
				job: 'Client work, deadlines, email and recurring checklists',
				instead:
					'A deadline list built from what’s actually in each client’s folder, sorted by who’s closest to done.',
			},
			{
				name: 'Uncat',
				price: '$9/month/client',
				job: 'Asking clients about uncategorized transactions',
				instead:
					'One short text the day a mystery charge posts, and an answer that lands on the right line of the ledger.',
			},
			{
				name: 'Liscio',
				price: 'Liscio Platform: $49 per user/month, billed annually',
				job: 'Client portal, organizers, document requests, messages',
				instead:
					'Clients send files however they like, even as nine separate texts. Each one is named, checked and filed your way.',
			},
			{
				name: 'Dext',
				price: 'Per client per month, with a minimum of 10 clients',
				job: 'Receipt capture and publishing to the ledger',
				instead:
					'Receipts read from photos, forwards and scans, turned right side up and matched to the charge.',
			},
		],
		keep: [
			'QuickBooks',
			'Xero',
			'Your tax software',
			'Payroll',
			'Excel',
			'Google Drive or SharePoint',
		],
		keepNote:
			'The books stay in the ledger and returns still go out through the tax software you file with. Kody works around them, so the trial balance you open is the same one you opened yesterday.',
		sources: [
			{ label: 'Karbon', href: 'https://karbonhq.com/pricing/' },
			{ label: 'Uncat', href: 'https://www.uncat.com/' },
			{ label: 'Liscio', href: 'https://www.liscio.me/pricing' },
			{
				label: 'Dext',
				href: 'https://help.dext.com/en/articles/273220-dext-plans-for-accountants-and-bookkeepers',
			},
		],
	},
	close: {
		title: 'Start with one client’s shoebox',
		growth:
			'Ask your AI agent to build on that same client history. It could spot a missing statement in February and have the year’s review notes waiting in March.',
		prompt:
			'Match this client’s receipts to QuickBooks each Friday. Show me unmatched charges over $25 in one draft email. Leave anything you’re unsure about for me to review.',
		requirements:
			'Ask which QuickBooks company, bank or card accounts, receipt folder and Friday cutoff to use. Match by amount, currency, merchant and date using a date window I confirm. Keep clients separate. Link each charge to its evidence. Put uncertain matches in my review list, never in the client email.',
		testCase:
			'Try a duplicate photo, two equal charges and a receipt that arrives late. Only a confirmed missing receipt above $25 should make the draft. Show that rerunning removes resolved items without repeating requests.',
	},
} satisfies Solution
