import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Describe a review round to your AI agent. It can build a proofing tool with Kody that groups comments by artwork. Then say “Flag conflicting edits before they reach the designer.”',
	ledger: {
		rows: [
			{
				name: 'Ziflow',
				price: 'Standard: $199/mo billed annually',
				job: 'Online proofs, review stages, version compare',
				instead:
					'Clients scribble on the PDF or reply to the email. You still get one merged list per version.',
			},
			{
				name: 'MarkUp.io',
				price: 'Pro: $79/mo for 50 MarkUps a month',
				job: 'Pinned comments on websites, images and PDFs',
				instead:
					'Notes pinned to the right spot on the layout, with the duplicates merged and the arguments flagged.',
			},
			{
				name: 'ManyRequests',
				price: 'Pro: $99/mo billed monthly, 5 seats included',
				job: 'Client portal, request queue, creative proofing',
				instead:
					'A plain page per client with the current proof, the round you’re on and a button to approve it.',
			},
			{
				name: 'Bonsai',
				price: 'Premium: $29/user/mo billed annually',
				job: 'Proposals, contracts, time tracking, project budgets',
				instead:
					'Your proposal is the thing every request gets checked against, down to the number of rounds.',
			},
			{
				name: 'Air',
				job: 'Asset library, versions and client delivery',
				instead:
					'The approved file exported, named and filed in the client’s Drive folder, with the rejects archived.',
			},
		],
		keep: [
			'Figma',
			'Adobe Creative Cloud',
			'Slack',
			'Google Drive',
			'Xero or QuickBooks',
		],
		keepNote:
			'You design where you design now, the files stay in your folders and the invoices stay in your books. Kody works between them, so your clients keep replying the way they always have.',
		sources: [
			{ label: 'Ziflow', href: 'https://www.ziflow.com/pricing' },
			{ label: 'MarkUp.io', href: 'https://www.markup.io/pricing/' },
			{
				label: 'ManyRequests',
				href: 'https://manyrequests.com/pricing',
			},
			{ label: 'Bonsai', href: 'https://www.hellobonsai.com/pricing' },
		],
	},
	close: {
		title: 'Start with the proof in your inbox',
		growth:
			'Tell your agent what counts as approval. That same reply can unlock the print files, archive the proof and put any extra rounds on the invoice.',
		prompt:
			'Put the comments on this proof next to the artwork they refer to. Combine repeats, flag contradictions and give me one question to send the client.',
		requirements:
			'Ask for the exact proof version, approved feedback channels and final decision maker. Record the page or artboard, location, author, date and source link for each note. Keep earlier versions separate. Distinguish a request, a question and explicit approval.',
		testCase:
			'Try two people requesting the same edit, a conflicting direction and a note on an old proof. Show one combined edit with both sources, one decision for the client and a separate stale note.',
	},
} satisfies Solution
