import type { Solution } from '../content.ts'

export const solution = {
	lead: '“Put every Discord clip on the map where it happened.” Your AI agent can build that with Kody. Next playtest, ask it to hide anything fixed in Friday’s build.',
	ledger: {
		rows: [
			{
				name: 'Codecks',
				price: 'Plus: €6 per user / month, billed yearly',
				job: 'Task cards for game teams, with player reports from Discord',
				instead:
					'A board sorted by room, chapter and build, filled in from the channel your testers already post in.',
			},
			{
				name: 'BugSplat',
				price: 'Starter: $24/mo, $290 billed yearly, 5 user logins',
				job: 'Collecting and grouping crash reports',
				instead:
					'Crashes grouped by cause, matched to the commit that started them and to the testers who hit them.',
			},
			{
				name: 'Gridly',
				price:
					'TMS Basic: from €50/month, 1 seat included, additional seats €29/month',
				job: 'Managing game text and translations',
				instead:
					'Your string sheet, with a screenshot of every line in the game and a warning when one won’t fit.',
			},
			{
				name: 'IMPRESS Coverage Bot',
				price: 'From $24/mo',
				job: 'Finding streams, videos and articles about your game',
				instead:
					'A Discord ping when somebody goes live with your game, and a note when three streamers quit in the same room.',
			},
		],
		keep: ['Unity', 'Unreal', 'Godot', 'Steam', 'itch.io', 'Discord', 'GitHub'],
		keepNote:
			'Your engine, your repo, your store pages and your community stay exactly where they are. So does your translator, who finally gets context with the strings.',
		sources: [
			{ label: 'Codecks', href: 'https://www.codecks.io/pricing/' },
			{ label: 'BugSplat', href: 'https://www.bugsplat.com/pricing/' },
			{ label: 'Gridly', href: 'https://www.gridly.com/pricing/' },
			{ label: 'IMPRESS', href: 'https://impress.games/pricing' },
		],
	},
	close: {
		title: 'Start with one playtest channel',
		growth:
			'Ask your agent to follow each fix through the next build. It can draft patch notes and put the right clip back in front of the tester on Discord.',
		prompt:
			'Make a bug map from the last two weeks of #playtest. Group duplicate reports by room and build. Link the clips and keep “I got lost” separate from bugs.',
		requirements:
			'Ask for the Discord server, channel, reporting window, build list and room map. Capture build, room, platform, observed behavior, steps and a link to the original clip with timestamp. Keep reports with missing context visible. Group only matching symptoms, preserving every source.',
		testCase:
			'Try two clips of one bug, a different bug in the same room and a navigation complaint. Show two bugs and one design note. A newer build alone is not evidence that a bug is fixed.',
	},
} satisfies Solution
