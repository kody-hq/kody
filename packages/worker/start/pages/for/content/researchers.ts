import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Choose a fish below the plot to see its original image. Ask your AI agent to build that link for every figure with Kody. Add the tank logs and you can see why fish 19 stands out.',
	ledger: {
		rows: [
			{
				name: 'GraphPad Prism',
				price: 'Standard, academic personal: $265 per year',
				job: 'Statistics and publication graphs',
				instead:
					'Figures in your lab’s house style, redrawn from raw data whenever a fish, a test or a journal changes.',
			},
			{
				name: 'Quartzy',
				price: 'Academia: $50/month billed annually, 3 users included',
				job: 'Lab inventory and order requests',
				instead:
					'A freezer map that updates by text and knows which tube went into which experiment.',
			},
			{
				name: 'protocols.io',
				price:
					'Single Workspace: $347.88 per user, annually, before promotions',
				job: 'Private protocols with version history',
				instead:
					'Protocols that point to every sample they touched, and pick up edits from the bench.',
			},
			{
				name: 'ResearchRabbit+',
				price: '$10 per month on the annual plan',
				job: 'Finding and following related papers',
				instead:
					'A short weekly read chosen against your aims, with what it means for your next experiment.',
			},
			{
				name: 'Covidence',
				price: 'Single: $339 USD per year for one review',
				job: 'Screening and extraction for systematic reviews',
				instead:
					'Two-person screening with your own criteria, conflicts and extraction form, reusable on the next review.',
			},
		],
		keep: [
			'Your lab notebook',
			'Zotero',
			'Overleaf',
			'GitHub',
			'R and Python',
			'PubMed',
			'University purchasing',
		],
		keepNote:
			'Your notebook stays the official record, your references stay in Zotero and your code stays in its repository. Kody connects them, so a line in one can answer a question about another.',
		sources: [
			{
				label: 'GraphPad Prism',
				href: 'https://www.graphpad.com/how-to-buy/',
			},
			{ label: 'Quartzy', href: 'https://www.quartzy.com/pricing' },
			{
				label: 'protocols.io',
				href: 'https://www.protocols.io/plans/academia',
			},
			{
				label: 'ResearchRabbit',
				href: 'https://www.researchrabbit.ai/pricing',
			},
			{
				label: 'Covidence',
				href: 'https://www.covidence.org/pricing/',
			},
		],
	},
	close: {
		title: 'Start with one figure',
		growth:
			'Ask your agent to carry the same source links into new analyses, figures and grant reports. A reviewer’s question can take you straight back to the original record.',
		prompt:
			'Link each point in this figure to the source file, sample ID and analysis script. Let me click through to the originals. Mark missing links instead of guessing.',
		requirements:
			'Ask for the figure version, sample key, source files, processing steps and analysis revision. Trace each point through transformations to the original data. Capture file paths, parameters, units and version IDs. Mark aggregates as linked to all contributing samples.',
		testCase:
			'Check one known point, one duplicate sample ID and one missing source. Show the full path for the known point and explicit gaps for the others. Preserve originals and do not infer a cause from a correlation.',
	},
} satisfies Solution
