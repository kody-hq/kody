import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Show your AI agent how you match payouts to invoices. Kody can run that check every morning. To change it, say “Send unbooked fees to me for approval.”',
	ledger: {
		rows: [
			{
				name: 'FloQast',
				job: 'Close checklist, account recs, sign-offs',
				instead:
					'A close list that ticks itself off as accounts tie, and tells you which three don’t.',
			},
			{
				name: 'ApprovalMax',
				price: 'Advanced: $79.20 per month per organisation if billed yearly',
				job: 'Bill and PO approvals on top of QuickBooks or Xero',
				instead:
					'Your approval matrix, answered in Slack or email, with delegates for vacations.',
			},
			{
				name: 'Expensify',
				price: 'Control: $18 per included member/month, billed annually',
				job: 'Receipts, expense reports, coding to the GL',
				instead:
					'A text on the day of the charge. The photo that comes back is coded and attached to the card line.',
			},
			{
				name: 'Chaser',
				price: 'Compact: from $259 per month',
				job: 'Overdue invoice reminders and collections',
				instead:
					'Follow-ups that know Northgate always pays on the 40th day, and stop when there’s a dispute.',
			},
			{
				name: 'Fathom',
				price: 'Pro: $59/month for one company',
				job: 'Management reports, KPIs, forecasts',
				instead:
					'Your existing board pack and forecast file, refilled from the trial balance every time it changes.',
			},
		],
		keep: [
			'QuickBooks, Xero or NetSuite',
			'Your bank',
			'Payroll',
			'Corporate cards',
			'Tax filing',
			'Excel and Google Sheets',
		],
		keepNote:
			'The GL stays the record and the bank still moves the money. Kody reads from them, drafts entries for them and works by the access and approval limits you set.',
		sources: [
			{ label: 'FloQast', href: 'https://www.floqast.com/pricing' },
			{
				label: 'ApprovalMax',
				href: 'https://approvalmax.com/pricing/approvalmax-for-quickbooks-online',
			},
			{
				label: 'Expensify',
				href: 'https://help.expensify.com/articles/new-expensify/billing-and-subscriptions/explore-plans-subscriptions-and-pricing/Understand-Expensify-Pricing',
			},
			{ label: 'Chaser', href: 'https://www.chaserhq.com/pricing' },
			{ label: 'Fathom', href: 'https://www.fathomhq.com/pricing' },
		],
	},
	close: {
		title: 'Start with one messy payout',
		growth:
			'Extend the same rules to accruals, approvals and board reports. When one entry changes, ask your agent to update every number it touches and show you the difference.',
		prompt:
			'Match deposits in our operating account to QuickBooks invoices each morning. Show the fees separately and leave any difference for me to approve before posting.',
		requirements:
			'Confirm the company, bank account, currency, settlement reports, cutoff and allowed matching tolerance. Reconcile gross payments minus fees, refunds and other adjustments to the net deposit. Show invoice IDs, source links and remaining difference. Don’t force uncertain matches.',
		testCase:
			'Try one payout covering two invoices with a fee, a duplicate import and an unexplained $45 difference. Balance the first, ignore the duplicate and put the difference in my review queue. Do not post journal entries.',
	},
} satisfies Solution
