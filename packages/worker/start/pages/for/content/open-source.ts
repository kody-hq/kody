import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Ask your AI agent to build a triage bot with Kody using your contribution guide. When the backlog grows, tell it “Group duplicates, but always show me new regressions first.”',
	ledger: {
		rows: [
			{
				name: 'Dosu',
				price: 'Pro: $16/month ($192 billed upfront)',
				job: 'Answers on issues, docs that keep up with the code',
				instead:
					'Answers that follow your labels, your tone and your list of things never to promise.',
			},
			{
				name: 'kapa.ai',
				job: 'An “Ask AI” box for docs, plus Slack and Discord bots',
				instead:
					'Discord, docs and issues share one memory, and a repeated question becomes a docs pull request.',
			},
			{
				name: 'Headway',
				price: 'Pro: $29/month',
				job: 'A public changelog page on your own domain',
				instead:
					'A changelog written from your merged pull requests, crediting reporters as well as committers.',
			},
			{
				name: 'The stale action',
				job: 'By default, labels a quiet issue after 60 days and closes it 7 days later',
				instead:
					'Every quiet issue gets re-tested on the current release before anyone decides its fate.',
			},
		],
		keep: [
			'GitHub',
			'npm, PyPI or crates.io',
			'Your CI',
			'Discord',
			'GitHub Sponsors',
			'Open Collective',
		],
		keepNote:
			'Contributors keep filing, forking and chatting exactly where they do today. Your code, your packages and your sponsors’ money stay put, and Kody works through the accounts you connect.',
		sources: [
			{ label: 'Dosu', href: 'https://dosu.dev/pricing' },
			{ label: 'Headway', href: 'https://headwayapp.co' },
			{ label: 'kapa.ai', href: 'https://www.kapa.ai/pricing' },
			{
				label: 'actions/stale',
				href: 'https://github.com/actions/stale',
			},
		],
	},
	close: {
		title: 'Try it on 50 open issues',
		growth:
			'Teach your agent how you ship. An issue can lead to a failing test, a patch for review and a thank-you in the release notes, all in GitHub.',
		prompt:
			'Group 50 open GitHub issues by likely cause. Suggest links to original reports for duplicates and draft replies using our docs. Leave closing and posting to me.',
		requirements:
			'Ask which repository, labels and contribution guide apply. Start with the 50 oldest open issues, excluding pull requests. Link each proposed duplicate to the strongest matching report and cite the evidence. Keep regressions and uncertain cases separate for a maintainer.',
		testCase:
			'Try two reports with the same cause, a similar title with a different cause and a possible regression. Show your grouping and draft replies. Don’t post, label, close or run code from issue reports.',
	},
} satisfies Solution
