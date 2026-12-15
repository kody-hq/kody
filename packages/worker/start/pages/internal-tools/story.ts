/**
 * Copy and scene data for `/for/internal-tools`. Present-tense Kody claims here
 * must match shipped behavior (see docs/guides): credentials injected at the
 * request boundary for approved hosts, package repos and publishes, Use /
 * Contribute / Manage grants, teams, publish approval, triggers, Activity,
 * and apps hosted on `{package}--{org}.kody.run` or a custom domain.
 */

export const internalToolsOnboardingHref =
	'/onboarding?business=true&utm_source=kody.codes&utm_medium=internal-tools-page&utm_campaign=internal-tools'

/** Ambient "tools" drifting behind the hero. Names are illustrative. */
export const heroTools = [
	'refunds-admin',
	'quote-calculator',
	'churn-dashboard',
	'pto-tracker',
	'deal-desk',
	'invoice-matcher',
	'on-call-rota',
	'lead-router',
	'kpi-digest',
	'access-review',
	'vendor-intake',
	'warehouse-sync',
	'payroll-check',
	'renewals-radar',
	'ticket-triage',
	'commission-calc',
	'launch-tracker',
	'expense-audit',
] as const

export type FloodTool = {
	name: string
	when: string
	who: string
	agent: string
	stack: string
	host: string
	secret: string
}

/** One week of tools, each built a different way, deployed somewhere else. */
export const floodTools: ReadonlyArray<FloodTool> = [
	{
		name: 'refunds-admin',
		when: 'Mon 9:14',
		who: 'Support eng',
		agent: 'Claude Code',
		stack: 'Next.js',
		host: 'Personal Vercel',
		secret: 'Stripe key in .env, committed',
	},
	{
		name: 'churn-dashboard',
		when: 'Mon 2:40',
		who: 'Data team',
		agent: 'Cursor',
		stack: 'Streamlit',
		host: 'A VM nobody owns',
		secret: 'Prod DB password in a Slack DM',
	},
	{
		name: 'quote-calculator',
		when: 'Tue 11:02',
		who: 'Sales ops',
		agent: 'ChatGPT',
		stack: 'Apps Script',
		host: 'A shared Google Sheet',
		secret: 'Salesforce token pasted in chat',
	},
	{
		name: 'on-call-rota',
		when: 'Tue 4:55',
		who: 'Platform',
		agent: 'Codex',
		stack: 'Python + cron',
		host: "Someone's laptop",
		secret: 'PagerDuty key hardcoded',
	},
	{
		name: 'lead-router',
		when: 'Wed 10:30',
		who: 'Growth',
		agent: 'App builder',
		stack: 'Generated React',
		host: 'Builder subdomain, public',
		secret: 'HubSpot admin login, shared',
	},
	{
		name: 'invoice-matcher',
		when: 'Wed 3:12',
		who: 'Finance',
		agent: 'Claude',
		stack: 'One HTML file',
		host: 'Emailed as an attachment',
		secret: 'API key in the source',
	},
	{
		name: 'access-review',
		when: 'Thu 9:48',
		who: 'IT',
		agent: 'Copilot',
		stack: 'Flask',
		host: 'localhost:5000, screen-shared',
		secret: 'Okta admin token in a notebook',
	},
	{
		name: 'pto-tracker',
		when: 'Thu 1:20',
		who: 'People team',
		agent: 'Gemini',
		stack: 'No framework',
		host: 'Replit, personal plan',
		secret: 'HRIS export in a public link',
	},
	{
		name: 'kpi-digest',
		when: 'Fri 8:05',
		who: 'Exec ops',
		agent: 'Claude Code',
		stack: 'Node script',
		host: 'GitHub Action on a fork',
		secret: 'Five keys in repo secrets',
	},
]

export type XrayFlag = { line: number; title: string; body: string }

export const xrayCode = [
	"import Stripe from 'stripe'",
	'',
	"const stripe = new Stripe('sk_live_51Hx…q9Z')",
	'',
	'// TODO: add auth before launch',
	"app.post('/refund', async (req, res) => {",
	'  const { charge, amount } = req.body',
	'  await stripe.refunds.create({ charge, amount })',
	'  res.json({ ok: true })',
	'})',
	'',
	"app.listen(3000) // deployed from jess's account",
] as const

export const xrayFlags: ReadonlyArray<XrayFlag> = [
	{
		line: 2,
		title: 'A live key, in the source',
		body: 'Now it is in git history, the agent’s context, and every fork.',
	},
	{
		line: 4,
		title: 'No sign-in',
		body: 'Anyone with the URL can issue a refund.',
	},
	{
		line: 7,
		title: 'No record',
		body: 'Nobody can say who refunded what, or when.',
	},
	{
		line: 11,
		title: 'One owner, who left',
		body: 'It runs on a personal account that is about to be closed.',
	},
]

export type Persona = {
	team: string
	name: string
	ask: string
	reality: string
	tone: string
}

export const personas: ReadonlyArray<Persona> = [
	{
		team: 'Sales',
		name: 'Maya, account executive',
		ask: 'Build me a discount approval calculator that pulls our pricing from Salesforce.',
		reality: 'Her agent asks for a Salesforce token. She pastes her own.',
		tone: '#ff8a5c',
	},
	{
		team: 'Support',
		name: 'Dev, support lead',
		ask: 'I need a screen that looks up a customer’s orders and issues refunds.',
		reality: 'An engineer shares the Stripe admin login so he can test it.',
		tone: '#f6c35b',
	},
	{
		team: 'Marketing',
		name: 'Rosa, lifecycle marketer',
		ask: 'Make a dashboard that joins HubSpot and our product analytics.',
		reality:
			'She connects her personal Google account. It gets the whole Drive.',
		tone: '#c49bff',
	},
	{
		team: 'People',
		name: 'Sam, HR partner',
		ask: 'Turn our PTO spreadsheet into a tracker managers can use.',
		reality: 'The salary column ships too. The link is “anyone can view.”',
		tone: '#6fd3ff',
	},
	{
		team: 'Finance',
		name: 'Priya, controller',
		ask: 'Email the execs a cash report every Monday at 7.',
		reality: 'It runs on her laptop. When she is on vacation, it doesn’t.',
		tone: '#7be0a8',
	},
]

export type Pillar = {
	id: string
	kicker: string
	title: string
	body: string
}

export const pillars: ReadonlyArray<Pillar> = [
	{
		id: 'agents',
		kicker: 'Any agent',
		title: 'Keep the agents your people already use.',
		body: 'Claude Code, Cursor, Codex, ChatGPT, and the rest connect over MCP. Whatever builds the tool, it lands in Kody as a package with its own repo, versions, and published releases.',
	},
	{
		id: 'credentials',
		kicker: 'Credentials',
		title: 'The agent can use the key. It never sees it.',
		body: 'API keys and OAuth connections live in Kody. Kody adds the value to the outgoing request, only for hosts you approve. Agents, packages, and logs never see it.',
	},
	{
		id: 'access',
		kicker: 'Access',
		title: 'Access that matches your org chart.',
		body: 'Organizations, teams, and grants decide who can use a tool, who can change it, and who can manage it. Running a tool never hands over its credentials.',
	},
	{
		id: 'apps',
		kicker: 'Hosting',
		title: 'Hosted in one place, not wherever it was built.',
		body: 'Every tool can ship an app with a stable URL on kody.run or your own domain, behind Kody sign-in. Publishes can wait for approval before they go live.',
	},
	{
		id: 'triggers',
		kicker: 'Automation',
		title: 'Runs when nobody is watching.',
		body: 'Schedules, webhooks, and email start a tool without a chat open or a laptop awake. It runs as the person who turned it on, with their access.',
	},
	{
		id: 'activity',
		kicker: 'Activity',
		title: 'A record of everything that runs.',
		body: 'Activity shows every run, failure, and change. When someone leaves, their tools stay with the org, and so does the history.',
	},
]

export const activityLines = [
	['09:02', 'Maya', 'ran', 'discount-calculator'],
	['09:05', 'Kody', 'added the Salesforce key for', 'api.salesforce.com'],
	['09:11', 'Dev', 'published', 'refunds-admin v1.4'],
	['09:11', 'Sam', 'approved the publish of', 'refunds-admin v1.4'],
	['09:30', 'Schedule', 'ran', 'kpi-digest'],
	[
		'09:31',
		'Kody',
		'blocked a request from',
		'payroll-check to an unapproved host',
	],
	['09:44', 'Rosa', 'was given Use on', 'campaign-dashboard'],
] as const

export const compareRows: ReadonlyArray<{
	label: string
	diy: string
	builders: string
	kody: string
}> = [
	{
		label: 'Who can build',
		diy: 'Whoever has an agent',
		builders: 'Builders with seats',
		kody: 'Developers and everyone else',
	},
	{
		label: 'How it’s built',
		diy: 'Any agent, any framework',
		builders: 'The vendor’s editor and components',
		kody: 'Any agent, real code in a repo',
	},
	{
		label: 'Where keys live',
		diy: '.env files, chats, DMs',
		builders: 'Per-app resource configs',
		kody: 'In Kody, added at the request',
	},
	{
		label: 'Where it runs',
		diy: 'Anywhere, untracked',
		builders: 'The vendor runtime',
		kody: 'One home, with stable URLs',
	},
	{
		label: 'Who can use it',
		diy: 'Anyone with the link',
		builders: 'App-level roles',
		kody: 'Org, team, and per-tool grants',
	},
	{
		label: 'When it runs',
		diy: 'When a laptop is awake',
		builders: 'When someone opens it',
		kody: 'On demand, schedule, webhook, email',
	},
]

export const surveySource = {
	label: 'Retool and Wynter survey of 307 CTOs, CIOs, and CISOs, June 2026',
	href: 'https://retool.com/newsroom/retool-extends-enterprise-governance-to-vibe-coded-apps',
}

export const surveyStats = [
	{
		value: 93,
		suffix: '%',
		label: 'of tech leaders are concerned about AI-built apps in production',
	},
	{
		value: 5,
		suffix: '%',
		label: 'are very confident they can see all their internal tools',
	},
	{
		value: 59,
		suffix: '%',
		label: 'can’t tell whether an AI-built tool has caused an incident',
	},
] as const
