import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Ask your AI agent to build a bot with Kody that investigates flaky tests. Start with the failing runs. Then tell it to open a PR when it can reproduce the bug.',
	ledger: {
		rows: [
			{
				name: 'LinearB',
				price: 'Essentials: $29 per user/month, billed annually',
				job: 'Cycle time, review metrics, workflow rules on pull requests',
				instead:
					'The three numbers your team argues about in retro, and a nudge to the reviewer who’s holding things up.',
			},
			{
				name: 'BuildPulse Test Intelligence',
				price: 'Team: $249/month, $2,988 billed yearly',
				job: 'Flaky-test detection, quarantine, coverage',
				instead:
					'A record of every failure on every commit, plus a pull request that fixes the cause.',
			},
			{
				name: 'LaunchNotes',
				price: 'Growth: $799 per month, billed annually, 2 users',
				job: 'Announcements, public roadmap, release communication',
				instead:
					'Notes drafted from merged work and published on your own docs site, in your own voice.',
			},
			{
				name: 'Geekbot',
				price: 'Basic: $2.50 per participant/month on the annual plan',
				job: 'Async standups in Slack',
				instead:
					'A standup written from commits, reviews and tickets. People only add what git can’t see, like being stuck.',
			},
			{
				name: 'Port',
				price: 'Basic: starting at $30 per month/seat, billed annually',
				job: 'Service catalog, scorecards, self-service actions',
				instead:
					'A page that knows who owns each service because it reads CODEOWNERS and the on-call schedule.',
			},
		],
		keep: [
			'GitHub',
			'Your CI',
			'PagerDuty',
			'Slack',
			'Linear or Jira',
			'Sentry',
			'Datadog',
		],
		keepNote:
			'Code, builds, pages and tickets stay where your team already looks. Kody listens to them and answers in the same places: a pull request, a thread, a comment on the issue.',
		sources: [
			{ label: 'LinearB', href: 'https://linearb.io/pricing' },
			{ label: 'BuildPulse', href: 'https://buildpulse.io/pricing' },
			{ label: 'LaunchNotes', href: 'https://launchnotes.com/pricing' },
			{ label: 'Geekbot', href: 'https://geekbot.com/pricing/' },
			{ label: 'Port', href: 'https://www.port.io/pricing' },
		],
	},
	close: {
		title: 'Start with the test everyone reruns',
		growth:
			'Keep handing off the chores between a commit and a release. Your agent can build the checks, update the docs and bring the decisions back to the pull request.',
		prompt:
			'Find tests that passed on a rerun with no code change in the last month of GitHub Actions. Group failures by cause and show me how to reproduce the most common one.',
		requirements:
			'Ask which repository, workflows, branches and date range to analyze. Pair runs only when commit, test, environment and relevant inputs match. Count unique failures, link logs and record runtime versions. Separate likely infrastructure problems from test failures and mark guesses.',
		testCase:
			'Show one confirmed rerun pair and one passing run after a code change that must be excluded. Give me a local reproduction command and say whether you actually reproduced it. Don’t rerun CI or change the repo.',
	},
} satisfies Solution
