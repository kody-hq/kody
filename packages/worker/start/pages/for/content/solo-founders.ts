import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Ask your AI agent to build a support inbox with Kody from the answers you already send. Let it draft replies while you code. Then tell it “Interrupt me only when a customer can’t pay.”',
	ledger: {
		rows: [
			{
				name: 'Crisp',
				price: 'Mini: $45 per month, per workspace',
				job: 'Chat widget, shared inbox, canned replies',
				instead:
					'Tickets answered from your docs and your past replies. You only see the ones that need a founder.',
			},
			{
				name: 'folk',
				price: 'Standard: $24 per user/month, billed yearly',
				job: 'Contacts, pipeline, follow-up campaigns',
				instead:
					'A pipeline that fills itself in from your email and calendar, and tells you who you owe a reply.',
			},
			{
				name: 'Baremetrics',
				price: 'Launch: $49/mo for $0–360K ARR. Payment Recovery: +$129/mo',
				job: 'MRR, churn, failed-payment emails',
				instead:
					'Friday’s numbers in a text, from Stripe, with the reason behind each cancellation. Failed cards chased by your rules.',
			},
			{
				name: 'Zapier',
				price: 'Professional: from $19.99/mo billed annually, 750 tasks/mo',
				job: 'The glue between everything above',
				instead:
					'Say what should happen when a trial ends. Your agent writes it, Kody runs it, and you change it with another sentence.',
			},
		],
		keep: ['Stripe', 'QuickBooks', 'Gmail', 'GitHub', 'Your bank'],
		keepNote:
			'Money still moves through Stripe, the books stay in QuickBooks and your code stays on GitHub. Kody works through the accounts you already have, so there’s nothing to migrate on a Sunday night.',
		sources: [
			{ label: 'Crisp', href: 'https://crisp.chat/en/pricing/' },
			{ label: 'folk', href: 'https://www.folk.app/pricing' },
			{ label: 'Baremetrics', href: 'https://baremetrics.com/pricing' },
			{ label: 'Zapier', href: 'https://zapier.com/pricing' },
		],
	},
	close: {
		title: 'Start with the job that interrupts you most',
		growth:
			'Teach your agent how you handle the rest of the business. A support thread could become a bug report, a billing adjustment for review or a lead worth calling.',
		prompt:
			'Build an inbox that groups repeat questions and drafts replies from my help docs. Show me which source each answer uses. Flag payment failures for me right away.',
		requirements:
			'Ask which support inbox, help articles and payment signals to use. Group similar questions while keeping each customer’s conversation separate. Link drafts to current sources and route unsupported answers to me. Redact payment details and keep account actions manual.',
		testCase:
			'Try two customers asking the same question, an outdated article and a failed payment. Show separate replies, flag the outdated source and preview one urgent alert without sending it or changing billing.',
	},
} satisfies Solution
