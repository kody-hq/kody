import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Forward a link, a voice memo and a photo. Tell your AI agent how to turn them into a draft every Thursday. Kody keeps it running. You can change the format with a sentence.',
	ledger: {
		rows: [
			{
				name: 'Sponsy',
				price:
					'Pro: $49/month for up to 10 booked slots a month, $5 each after',
				job: 'Sponsor calendar, ad copy, approvals and reports',
				instead:
					'A slot calendar that answers sponsors by email, chases Tuesday’s copy and writes the recap.',
			},
			{
				name: 'SparkLoop referral programs',
				price: '$2,000/year add-on',
				job: 'Rewards for readers who bring in friends',
				instead:
					'Referral links and rewards on your terms, down to a handwritten card at ten friends.',
			},
			{
				name: 'Mailgun Inspect, once Email on Acid',
				price: 'Premium: $199/mo for 2,000 previews a month',
				job: 'Inbox previews, link and image checks',
				instead:
					'A cold read of every issue that opens each link and checks names, dates and sponsor tags.',
			},
			{
				name: 'Readwise',
				price: 'Full Readwise: $9.99 per month, billed yearly',
				job: 'Saving articles and highlights to read later',
				instead:
					'Text a link from the bus. It’s read, summarized and filed under the issue it belongs in.',
			},
		],
		keep: ['beehiiv', 'Substack', 'Kit', 'Ghost', 'Stripe', 'Gmail'],
		keepNote:
			'Your list, your sending reputation and your paid subscriptions stay on the platform you already use. Finished issues land there as drafts, and you press send.',
		sources: [
			{ label: 'Sponsy', href: 'https://getsponsy.com/pricing' },
			{ label: 'SparkLoop', href: 'https://sparkloop.app/pricing' },
			{
				label: 'Mailgun Inspect',
				href: 'https://www.emailonacid.com/pricing/',
			},
			{ label: 'Readwise', href: 'https://readwise.io/pricing' },
		],
	},
	close: {
		title: 'Try it with this week’s scraps',
		growth:
			'Ask your agent to keep the sponsor calendar, find past stories and watch renewals. You can run the whole publication from the inbox you write in.',
		prompt:
			'Collect the notes I forward during the week. Every Thursday, group them into stories with links to the originals and leave space for my intro and the sponsor.',
		requirements:
			'Ask for the collection inbox, cutoff, timezone, preferred issue structure and sponsor commitments. Preserve the author and source of each excerpt, link and voice note. Merge duplicates, flag facts to check and keep private reader details out of the draft.',
		testCase:
			'Try the same link twice, an unclear recording and a late submission. Show one linked story, one question and an item for next week. Keep my opening blank and leave the issue unpublished.',
	},
} satisfies Solution
