import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Ask your AI agent to build a signup check with Kody. It can trace a dip back to a missing event in dbt. Need the SQL in every Slack alert? Ask for it.',
	ledger: {
		rows: [
			{
				name: 'Metabase',
				price: 'Pro: $575/month + $12 per user/month, first 10 included',
				job: 'Dashboards, saved questions, scheduled reports',
				instead:
					'The three numbers each person reads, sent to where they read them, and a chart when a chart helps.',
			},
			{
				name: 'Hex',
				price: 'Team: $75 per Editor/month',
				job: 'Notebooks, published data apps, scheduled runs',
				instead:
					'One-off analysis your agent runs and saves with its SQL, plus small apps shaped to one decision.',
			},
			{
				name: 'Monte Carlo',
				price: 'Pay per monitor',
				job: 'Freshness, volume and schema monitoring, incident triage',
				instead:
					'Checks that know a normal Monday for your tables, trace a miss upstream and open the pull request.',
			},
			{
				name: 'Secoda',
				job: 'Data catalog, lineage, documentation',
				instead:
					'Definitions that sit beside the models and show up under the answer, where someone will read them.',
			},
		],
		keep: ['Snowflake', 'BigQuery', 'dbt', 'Airflow', 'GitHub', 'Slack'],
		keepNote:
			'Your warehouse still holds the data, dbt still builds the models, and every change still goes through your review. Kody works through them with the access you give it.',
		sources: [
			{ label: 'Metabase', href: 'https://www.metabase.com/pricing/' },
			{ label: 'Hex', href: 'https://hex.tech/pricing/' },
			{
				label: 'Monte Carlo',
				href: 'https://montecarlo.ai/request-for-pricing',
			},
			{ label: 'Secoda', href: 'https://www.secoda.co/pricing' },
		],
	},
	close: {
		title: 'Start with the number you had to explain last week',
		growth:
			'Once the check knows which tables depend on each other, ask it to warn the people using bad numbers and prepare a fix for review in GitHub.',
		prompt:
			'After each dbt run, compare signups with the last four matching weekdays. Break out iPhone events and show me the query behind any unusual drop.',
		requirements:
			'Confirm the dbt job, warehouse, signup definition, unique key, timezone, event mapping and alert threshold. Compare equivalent completed intervals, including a separate iPhone breakdown. Show counts, baseline, percentage change, freshness, source tables and read-only SQL.',
		testCase:
			'Replay a normal day, a late data load and a renamed iPhone event. Distinguish missing data from a real drop. Flag a zero baseline without dividing by it. Produce one draft alert per affected run.',
	},
} satisfies Solution
