import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Give your AI agent the scoring sheet from your last project. Ask it to build a tool with Kody that ranks Monday’s work. When fuel prices jump, tell it how to adjust the scores.',
	ledger: {
		rows: [
			{
				name: 'Pointerpro',
				price: 'Core: $279/month or $2,799/year, 1 user',
				job: 'Client assessments that generate a branded report',
				instead:
					'Your diagnostic, scored your way, that keeps re-scoring as the client’s numbers change.',
			},
			{
				name: 'ScoreApp',
				price: 'Business: $99/month billed monthly, 3 users',
				job: 'Quiz-style scorecards that bring in leads',
				instead:
					'A short version of your real diagnostic on your site. You walk into the first call already knowing where it hurts.',
			},
			{
				name: 'Dovetail',
				job: 'Transcripts, tags and themes from interviews',
				instead:
					'Interviews sorted into your issue tree, with the quote, the role and the dissent attached to every finding.',
			},
			{
				name: 'Miro',
				price: 'Business: $20/month per member, billed yearly',
				job: 'Workshop boards, sticky notes, 2x2 templates',
				instead:
					'A prioritization session that ends as a scored list with owners. No photographing the wall.',
			},
		],
		keep: [
			'PowerPoint',
			'Excel',
			'Google Workspace',
			'Microsoft 365',
			'Zoom',
			'QuickBooks',
		],
		keepNote:
			'The steering committee still gets slides, the model still lives in Excel, and your invoices still go out of QuickBooks. Kody works through all of it, including whatever system your client already runs.',
		sources: [
			{ label: 'Pointerpro', href: 'https://pointerpro.com/pricing/' },
			{ label: 'ScoreApp', href: 'https://www.scoreapp.com/pricing/' },
			{ label: 'Miro', href: 'https://miro.com/pricing/' },
		],
	},
	close: {
		title: 'Start with the slide clients keep asking about',
		growth:
			'Ask your agent to carry the priorities into staffing and budgets. The client can keep working in their spreadsheet while your method keeps working after you leave.',
		prompt:
			'Turn my priority matrix into a tool my client can use every Monday. Let them enter current fuel costs and see which projects move up the list and why.',
		requirements:
			'Ask for my scoring matrix, units, weights, tie rules, fuel price source and an example ranking I trust. Keep the original model intact. Let the client compare two scenarios with the inputs, score breakdown and reason for each change visible.',
		testCase:
			'Reproduce my original ranking first. Change only fuel cost and show which scores moved and why. If a weight or unit is missing, identify it and stop the calculation.',
	},
} satisfies Solution
