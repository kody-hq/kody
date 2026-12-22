/**
 * Audience landing pages under `/for/*`. One registry drives the header menu,
 * the `/for/$audience` route, document heads, social images, the sitemap, and
 * related links. Page bodies live in `start/pages/for/<slug>.tsx`.
 */
export const forCategories = [
	{ id: 'companies', label: 'Companies' },
	{ id: 'teams', label: 'Teams' },
	{ id: 'builders', label: 'Builders' },
	{ id: 'agencies', label: 'Agencies and services' },
	{ id: 'trades', label: 'Trades and field work' },
	{ id: 'local', label: 'Local and commerce' },
	{ id: 'creators', label: 'Creators and education' },
] as const

export type ForCategoryId = (typeof forCategories)[number]['id']

export type ForAudience = {
	slug: string
	/** Reads naturally after "Kody for". */
	name: string
	category: ForCategoryId
	/** One line in the header menu. */
	menu: string
	/** The page `h1` and the social image title. */
	headline: string
	/** Search and social description. */
	description: string
}

export const forAudiences = [
	{
		slug: 'startups',
		name: 'Startups',
		category: 'companies',
		menu: 'Run like a company three times your size.',
		headline: 'Build the tools your startup needs next.',
		description:
			'Build the sales, support and reporting tools your team needs next. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'small-business',
		name: 'Small businesses',
		category: 'companies',
		menu: 'The back office, handled.',
		headline: 'Software that knows your regulars.',
		description:
			'Build software around the way your shop takes and fills orders. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'solo-founders',
		name: 'Solo founders',
		category: 'companies',
		menu: 'A whole company behind one person.',
		headline: 'Keep coding while the business runs.',
		description:
			'Run support, billing and sales while you build your product. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'enterprise',
		name: 'Enterprise',
		category: 'companies',
		menu: 'Every department builds. You keep control.',
		headline: 'Every team builds. You keep the keys.',
		description:
			'Let teams build their own software with access controlled by IT. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'nonprofits',
		name: 'Nonprofits',
		category: 'companies',
		menu: 'More hours for the mission.',
		headline: 'Spend the grant on the mission.',
		description:
			'Connect donations, volunteer shifts and grant reports. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'engineering',
		name: 'Engineering',
		category: 'teams',
		menu: 'Your own tools for CI and releases.',
		headline: 'Every chore becomes a pull request.',
		description:
			'Build custom checks for flaky tests, pull requests and releases. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'operations',
		name: 'Operations',
		category: 'teams',
		menu: 'Processes that run themselves.',
		headline: 'Run it the way you drew it.',
		description:
			'Turn the process on your whiteboard into working software. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'support',
		name: 'Support',
		category: 'teams',
		menu: 'Answers with the whole story attached.',
		headline: 'Read the whole story before you hit reply.',
		description:
			'Bring customer history, billing and bug reports into each ticket. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'sales',
		name: 'Sales',
		category: 'teams',
		menu: 'The CRM that fills itself in.',
		headline: 'Nobody got into sales to update fields.',
		description:
			'Turn calls into CRM updates, proposals and forecasts. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'marketing',
		name: 'Marketing',
		category: 'teams',
		menu: 'Campaigns that report on themselves.',
		headline: 'One brief. A whole campaign.',
		description:
			'Build campaigns that change with the offer and track the results. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'finance',
		name: 'Finance',
		category: 'teams',
		menu: 'A close that starts itself.',
		headline: 'Start closing the books every morning.',
		description:
			'Reconcile payouts daily and carry approved changes into reports. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'hr-recruiting',
		name: 'HR and recruiting',
		category: 'teams',
		menu: 'People work, minus the portals.',
		headline: 'Be there for the people part.',
		description:
			'Build hiring and onboarding software around your team’s routines. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'game-developers',
		name: 'Game developers',
		category: 'builders',
		menu: 'Playtests, builds and launch day, handled.',
		headline: 'Spend the hours on the game.',
		description:
			'Map playtest clips to bugs and follow fixes through release. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'indie-hackers',
		name: 'Indie hackers',
		category: 'builders',
		menu: 'Ship ten ideas. Keep the one that works.',
		headline: 'Ship the idea before you talk yourself out of it.',
		description:
			'Launch a side project with sign-in, storage and email built in. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'open-source',
		name: 'Open source maintainers',
		category: 'builders',
		menu: 'Triage, releases and thank-yous.',
		headline: 'Get back to the code you started this for.',
		description:
			'Connect issue triage, regression tests and release notes in GitHub. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'saas-teams',
		name: 'SaaS teams',
		category: 'builders',
		menu: 'The features around your product.',
		headline: 'Give support the controls they need.',
		description:
			'Give support custom account controls with approval limits. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'mobile-apps',
		name: 'Mobile app developers',
		category: 'builders',
		menu: 'Every store, build and review, looked after.',
		headline: 'Two stores. One you.',
		description:
			'Manage releases, crashes and reviews across both app stores. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'data-teams',
		name: 'Data teams',
		category: 'builders',
		menu: 'Answers that show up before the question.',
		headline: 'Retire the dashboard nobody opens.',
		description:
			'Trace a metric to its source and bring the answer back to Slack. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'software-agencies',
		name: 'Software agencies',
		category: 'agencies',
		menu: 'Reuse the work. Customize each client’s copy.',
		headline: 'Build once. Make it fit each client.',
		description:
			'Reuse software across clients and change each version independently. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'marketing-agencies',
		name: 'Marketing agencies',
		category: 'agencies',
		menu: 'Client reporting that writes itself.',
		headline: 'Twelve client reports by Friday morning.',
		description:
			'Turn each client’s numbers into reports and next steps. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'design-studios',
		name: 'Design studios',
		category: 'agencies',
		menu: 'Feedback, files and approvals, sorted.',
		headline: 'Round three should be about the design.',
		description:
			'Connect proofing, client feedback, approvals and billing. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'consultants',
		name: 'Consultants',
		category: 'agencies',
		menu: 'Put your method to work after you leave.',
		headline: 'Leave them something that runs.',
		description:
			'Turn your consulting method into software clients can keep using. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'freelancers',
		name: 'Freelancers',
		category: 'agencies',
		menu: 'Proposals, invoices and nudges, done.',
		headline: 'Do the work you’re actually hired for.',
		description:
			'Turn scope changes into quotes, invoices and payment reminders. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'it-providers',
		name: 'IT providers',
		category: 'agencies',
		menu: 'Turn a flood of alerts into one ticket.',
		headline: 'Know before the client calls.',
		description:
			'Turn alerts into tickets and fixes across client sites. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'accountants',
		name: 'Accountants and bookkeepers',
		category: 'agencies',
		menu: 'Every client’s missing receipt, chased.',
		headline: 'Tax season, without the chasing.',
		description:
			'Match receipts, chase missing documents and prepare the books for review. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'law-firms',
		name: 'Law firms',
		category: 'agencies',
		menu: 'Intake to invoice, on your terms.',
		headline: 'Keep every deadline in sight.',
		description:
			'Build intake, calendars and document tools around your firm’s rules. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'landscapers',
		name: 'Landscapers',
		category: 'trades',
		menu: 'Quotes, crews and rain days, handled.',
		headline: 'Finish the yard. The office is already done.',
		description:
			'Turn walkthroughs into quotes, crew routes and QuickBooks invoices. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'general-contractors',
		name: 'General contractors',
		category: 'trades',
		menu: 'Every sub, permit and change order.',
		headline: 'The plans changed. So did the bid.',
		description:
			'Turn job site changes into signed orders, schedules and draws. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'plumbers-hvac',
		name: 'Plumbers and HVAC',
		category: 'trades',
		menu: 'Emergency calls, routed and booked.',
		headline: 'Know which calls can wait until morning.',
		description:
			'Route night calls, prepare quotes and plan service visits. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'electricians',
		name: 'Electricians',
		category: 'trades',
		menu: 'Panel to permit to paid.',
		headline: 'The panel is labeled. So is the bill.',
		description:
			'Turn site notes into quotes, parts lists and permit paperwork. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'cleaning-companies',
		name: 'Cleaning companies',
		category: 'trades',
		menu: 'Shifts filled, keys tracked, clients happy.',
		headline: 'Find cover for the 6 a.m. shift.',
		description:
			'Cover shifts, track keys and send proof of service from one schedule. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'roofers',
		name: 'Roofers',
		category: 'trades',
		menu: 'From hail map to signed contract.',
		headline: 'Know which roofs to visit first.',
		description:
			'Turn hail maps into routes, inspections and job reports. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'auto-shops',
		name: 'Auto shops',
		category: 'trades',
		menu: 'Estimates, parts and pickups, moving.',
		headline: 'Keep the bays full and the phone quiet.',
		description:
			'Turn a mechanic’s notes into estimates, parts orders and pickup texts. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'online-stores',
		name: 'Online stores',
		category: 'local',
		menu: 'Make your store work your way.',
		headline: 'Give your store exactly what it needs.',
		description:
			'Build the shopping experience you want and keep Shopify checkout. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'restaurants',
		name: 'Restaurants',
		category: 'local',
		menu: 'Prep lists, rotas and suppliers, sorted.',
		headline: 'Out of the office before the first ticket.',
		description:
			'Connect tonight’s sales to prep lists and supplier orders. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'real-estate',
		name: 'Real estate agents',
		category: 'local',
		menu: 'Every client feels like your only one.',
		headline: 'You remembered the dog’s name.',
		description:
			'Match listings to buyers and carry showing notes through closing. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'property-managers',
		name: 'Property managers',
		category: 'local',
		menu: 'Leaks, leases and landlords, handled.',
		headline: 'Get the right help to 3B at 11 p.m.',
		description:
			'Manage repairs, vendors and owner approvals by property. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'gyms-studios',
		name: 'Gyms and studios',
		category: 'local',
		menu: 'Full classes and members who stay.',
		headline: 'Notice who stopped showing up.',
		description:
			'Connect attendance, coaching and class schedules. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'salons',
		name: 'Salons',
		category: 'local',
		menu: 'Full books and no-show gaps filled.',
		headline: 'The 2:15 canceled. It’s already filled.',
		description:
			'Fill cancellations and plan the next visit around each client. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'event-planners',
		name: 'Event planners',
		category: 'local',
		menu: 'Run-of-show that keeps itself current.',
		headline: 'The timeline changed. Everyone already knows.',
		description:
			'Keep vendors, schedules and budgets in sync when plans change. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'youtubers-podcasters',
		name: 'YouTubers and podcasters',
		category: 'creators',
		menu: 'One recording, everywhere it belongs.',
		headline: 'An hour of tape. One perfect line.',
		description:
			'Turn recordings into chapters, clips and sponsor checks. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'newsletters',
		name: 'Newsletter writers',
		category: 'creators',
		menu: 'From saved links to sent.',
		headline: 'A week of scraps. One good story.',
		description:
			'Turn notes into issues and manage sponsors from your inbox. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'course-creators',
		name: 'Course creators',
		category: 'creators',
		menu: 'Students who actually finish.',
		headline: 'Where did the class get stuck?',
		description:
			'Shape lessons, feedback and office hours around where students get stuck. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'musicians',
		name: 'Musicians',
		category: 'creators',
		menu: 'Shows, splits and releases, tracked.',
		headline: 'Get paid for all 141 tickets.',
		description:
			'Check ticket counts, split gig money and plan the next tour. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'teachers',
		name: 'Teachers',
		category: 'creators',
		menu: 'Sundays back.',
		headline: 'Take Sunday back.',
		description:
			'Adapt lessons, plan groups and draft family updates. Tell your AI agent what to build or change with Kody.',
	},
	{
		slug: 'researchers',
		name: 'Researchers',
		category: 'creators',
		menu: 'Literature, data and grants, organized.',
		headline: 'Where did that dot come from?',
		description:
			'Link figures to raw data and reuse those links in reports. Tell your AI agent what to build or change with Kody.',
	},
] as const satisfies ReadonlyArray<ForAudience>

export type ForAudienceSlug = (typeof forAudiences)[number]['slug']

export function findForAudience(slug: string) {
	return forAudiences.find((audience) => audience.slug === slug) ?? null
}

export function forAudienceHref(slug: ForAudienceSlug) {
	return `/for/${slug}` as const
}
