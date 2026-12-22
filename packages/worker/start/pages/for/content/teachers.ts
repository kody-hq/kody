import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Tell your AI agent how you teach fractions. It can build a lesson planner with Kody. Then say “Keep the brownie problem, shorten the sentences and add a challenge.”',
	ledger: {
		rows: [
			{
				name: 'MagicSchool Plus',
				price: '$12.99/month, or $99.96/year, plus tax if applicable',
				job: 'A menu of generators for plans, rubrics and emails',
				instead:
					'No menu and no form asking for your grade level again. It starts from your unit and your kids.',
			},
			{
				name: 'Diffit',
				price:
					'Premium Access: $14.99 per month, or $149.99 per year billed annually',
				job: 'Leveled readings and the activities that go with them',
				instead:
					'Versions made for Noor’s table and for Philippa’s folder, printed in the order you hand them out.',
			},
			{
				name: 'CoGrader',
				price:
					'Individual: $19/month, or $15/month billed annually, 350 submissions a month',
				job: 'First-pass feedback on student writing',
				instead:
					'Notes drafted from five essays you marked yourself, with the grade left for you.',
			},
			{
				name: 'ReportRemarks',
				price: 'Starter: $7.99 once for 120 comments, valid 180 days',
				job: 'Report card comments',
				instead:
					'Comments made from what you saw in October, in words the family will recognize as yours.',
			},
			{
				name: 'Planbook',
				price: 'Individual teacher: $20.00 for one year',
				job: 'The weekly plan grid, standards and bumping lessons',
				instead:
					'A fire drill eats math, you say so, and the rest of the week shifts with the copies.',
			},
		],
		keep: [
			'Google Classroom',
			'Canvas',
			'Google Docs',
			'The school gradebook',
			'ParentSquare',
		],
		keepNote:
			'Assignments still get posted where students look for them, and official grades live where the school keeps them. Kody works through them, so families and students have no new site to sign in to.',
		sources: [
			{
				label: 'MagicSchool',
				href: 'https://help.magicschool.ai/en/articles/9940218-what-are-the-costs-for-magicschool-enterprise-and-magicschool-plus',
			},
			{
				label: 'Diffit',
				href: 'https://web.diffit.me/individual-teacher-subscription',
			},
			{ label: 'CoGrader', href: 'https://cograder.com/pricing' },
			{
				label: 'ReportRemarks',
				href: 'https://www.reportremarks.com/en',
			},
			{ label: 'Planbook', href: 'https://www.planbook.com/pricing' },
		],
	},
	close: {
		title: 'Try Monday’s math lesson',
		growth:
			'Tell your agent how you run the week. Monday’s work can shape Tuesday’s groups, a substitute’s plan and a draft note home, all in the folders you already use.',
		prompt:
			'Turn my fractions lesson into three versions with the same learning goal. Use shorter sentences in one and add a challenge to another. Show them side by side before I print.',
		requirements:
			'Ask for the grade, learning goal, original worksheet, reading needs and lesson length. Use anonymous examples. Keep the same core math and context across all versions. Include a separate answer key, show the calculations and explain which wording or difficulty changed.',
		testCase:
			'Check each answer against the original goal. Preview the standard, shorter and challenge versions as a student, with no answer key or student identifiers visible. Leave classroom folders and grades untouched.',
	},
} satisfies Solution
