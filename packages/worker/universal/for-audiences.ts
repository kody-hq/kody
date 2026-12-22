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
		headline: 'Your next ten hires can wait.',
		description:
			'Startups describe how the company should run and their agents build it: the CRM, the investor updates, the onboarding, the back office. No stack to assemble.',
	},
	{
		slug: 'small-business',
		name: 'Small businesses',
		category: 'companies',
		menu: 'The back office, handled.',
		headline: 'Your odd rules are the business.',
		description:
			'Small businesses tell their agent how they work, and the scheduling, quoting, follow-up and reporting happens behind the scenes with Kody.',
	},
	{
		slug: 'solo-founders',
		name: 'Solo founders',
		category: 'companies',
		menu: 'A whole company behind one person.',
		headline: 'A company of one, with everyone on it.',
		description:
			'Solo founders use Kody to give their agents the memory, access and software to run sales, support, billing and operations.',
	},
	{
		slug: 'enterprise',
		name: 'Enterprise',
		category: 'companies',
		menu: 'Every department builds. You keep control.',
		headline: 'Every team gets its own software. You keep the keys.',
		description:
			'Enterprises let every department build the software it needs with AI agents, while access, credentials and approvals stay in one place on Kody.',
	},
	{
		slug: 'nonprofits',
		name: 'Nonprofits',
		category: 'companies',
		menu: 'More hours for the mission.',
		headline: 'Spend the grant on the mission.',
		description:
			'Nonprofits replace donor, volunteer and grant software with tools shaped around their programs, built and run by their agents on Kody.',
	},
	{
		slug: 'engineering',
		name: 'Engineering',
		category: 'teams',
		menu: 'The platform team you never staffed.',
		headline: 'Every chore becomes a pull request.',
		description:
			'Engineering teams turn release chores, flaky tests, on-call handoffs and dependency work into software their agents build once and Kody keeps running.',
	},
	{
		slug: 'operations',
		name: 'Operations',
		category: 'teams',
		menu: 'Processes that run themselves.',
		headline: 'The process is the product. Ship it.',
		description:
			'Operations teams describe a process once and get software that runs it: intake, approvals, handoffs, exceptions and reporting, without a workflow builder.',
	},
	{
		slug: 'support',
		name: 'Support',
		category: 'teams',
		menu: 'Answers with the whole story attached.',
		headline: 'Read the whole story before you hit reply.',
		description:
			'Support teams get tools that gather the account, order and bug history behind every ticket, built around their own policies by agents on Kody.',
	},
	{
		slug: 'sales',
		name: 'Sales',
		category: 'teams',
		menu: 'The CRM that fills itself in.',
		headline: 'Nobody got into sales to update fields.',
		description:
			'Sales teams get research, follow-up, deal reviews and forecasting that happen around the conversation instead of inside another tab.',
	},
	{
		slug: 'marketing',
		name: 'Marketing',
		category: 'teams',
		menu: 'Campaigns that report on themselves.',
		headline: 'Launch it Tuesday. Know by Wednesday.',
		description:
			'Marketing teams turn briefs into launches, reporting and repurposing pipelines built around their own channels and brand by agents on Kody.',
	},
	{
		slug: 'finance',
		name: 'Finance',
		category: 'teams',
		menu: 'A close that starts itself.',
		headline: 'Close the books on day one.',
		description:
			'Finance teams get software for reconciliations, approvals, collections and board reporting shaped around their own chart of accounts and controls.',
	},
	{
		slug: 'hr-recruiting',
		name: 'HR and recruiting',
		category: 'teams',
		menu: 'People work, minus the portals.',
		headline: 'Be there for the people part.',
		description:
			'People teams replace portals and checklists with onboarding, reviews, time off and hiring workflows that meet employees where they already talk.',
	},
	{
		slug: 'game-developers',
		name: 'Game developers',
		category: 'builders',
		menu: 'Playtests, builds and launch day, handled.',
		headline: 'Spend the hours on the game.',
		description:
			'Game developers get their own playtest pipeline, build distribution, community triage and launch tools, built around their game by agents on Kody.',
	},
	{
		slug: 'indie-hackers',
		name: 'Indie hackers',
		category: 'builders',
		menu: 'Ship ten ideas. Keep the one that works.',
		headline: 'Ship the idea before you talk yourself out of it.',
		description:
			'Indie hackers go from idea to a live app with accounts, data, scheduled jobs and a domain in one conversation with their agent.',
	},
	{
		slug: 'open-source',
		name: 'Open source maintainers',
		category: 'builders',
		menu: 'Triage, releases and thank-yous.',
		headline: 'Get back to the code you started this for.',
		description:
			'Open source maintainers get issue triage, reproduction, release notes, sponsor care and contributor onboarding that know their project.',
	},
	{
		slug: 'saas-teams',
		name: 'SaaS teams',
		category: 'builders',
		menu: 'The features around your product.',
		headline: 'Stay in the room customers pay for.',
		description:
			'SaaS teams get the admin panel, onboarding, churn alerts, changelog and customer reporting around their product without buying a tool for each.',
	},
	{
		slug: 'mobile-apps',
		name: 'Mobile app developers',
		category: 'builders',
		menu: 'Every store, build and review, looked after.',
		headline: 'Two stores. One you.',
		description:
			'Mobile app developers get store listings, phased rollouts, crash triage, review replies and subscription reporting run by software built for their app.',
	},
	{
		slug: 'data-teams',
		name: 'Data teams',
		category: 'builders',
		menu: 'Answers that show up before the question.',
		headline: 'Retire the dashboard nobody opens.',
		description:
			'Data teams deliver answers, alerts and definitions where decisions happen, with pipelines and checks their agents build and Kody runs.',
	},
	{
		slug: 'software-agencies',
		name: 'Software agencies',
		category: 'agencies',
		menu: 'A delivery platform for every client.',
		headline: 'Every client gets a platform. You build it once.',
		description:
			'Software agencies give each client a separate home for tools, credentials and automation, and reuse what they build on the next engagement.',
	},
	{
		slug: 'marketing-agencies',
		name: 'Marketing agencies',
		category: 'agencies',
		menu: 'Client reporting that writes itself.',
		headline: 'Twelve client reports, done by Friday coffee.',
		description:
			'Marketing agencies replace reporting, approval and client portal tools with software shaped to each account and run by agents on Kody.',
	},
	{
		slug: 'design-studios',
		name: 'Design studios',
		category: 'agencies',
		menu: 'Feedback, files and approvals, sorted.',
		headline: 'Round three should be about the design.',
		description:
			'Design studios get feedback rounds, asset delivery, scope tracking and client approvals that fit how the studio actually works.',
	},
	{
		slug: 'consultants',
		name: 'Consultants',
		category: 'agencies',
		menu: 'Leave clients with software, not slides.',
		headline: 'Leave them something that runs.',
		description:
			'Consultants turn their method into working software for each client, from discovery and analysis to a system that keeps running after the engagement.',
	},
	{
		slug: 'freelancers',
		name: 'Freelancers',
		category: 'agencies',
		menu: 'Proposals, invoices and nudges, done.',
		headline: 'Do the work you’re actually hired for.',
		description:
			'Freelancers get proposals, contracts, time, invoicing and polite follow-up handled by software that learned how they work.',
	},
	{
		slug: 'it-providers',
		name: 'IT providers',
		category: 'agencies',
		menu: 'One pane for every client you protect.',
		headline: 'Know before the client calls.',
		description:
			'IT providers and MSPs get alert triage, onboarding, patch reporting and client reviews built around their own runbooks and tools.',
	},
	{
		slug: 'accountants',
		name: 'Accountants and bookkeepers',
		category: 'agencies',
		menu: 'Every client’s missing receipt, chased.',
		headline: 'Tax season, without the chasing.',
		description:
			'Accountants and bookkeepers get document collection, transaction questions, deadline tracking and review prep that run themselves around their ledger.',
	},
	{
		slug: 'law-firms',
		name: 'Law firms',
		category: 'agencies',
		menu: 'Intake to invoice, on your terms.',
		headline: 'The matter gets your attention. The admin doesn’t.',
		description:
			'Law firms get intake, conflict checks, deadline tracking, document assembly and billing prep shaped to their practice and kept under their control.',
	},
	{
		slug: 'landscapers',
		name: 'Landscapers',
		category: 'trades',
		menu: 'Quotes, crews and rain days, handled.',
		headline: 'Finish the yard. The office is already done.',
		description:
			'Landscapers describe the job from the truck and the quote, crew schedule, rain-day reshuffle and invoice take care of themselves on Kody.',
	},
	{
		slug: 'general-contractors',
		name: 'General contractors',
		category: 'trades',
		menu: 'Every sub, permit and change order.',
		headline: 'Build the house. Not the binder.',
		description:
			'General contractors get change orders, daily logs, sub coordination, permits and draw requests assembled from what already gets said on site.',
	},
	{
		slug: 'plumbers-hvac',
		name: 'Plumbers and HVAC',
		category: 'trades',
		menu: 'Emergency calls, routed and booked.',
		headline: 'The 2 a.m. call, already booked.',
		description:
			'Plumbing and HVAC companies get call intake, dispatch, maintenance plans and parts lookup that work the way their techs do.',
	},
	{
		slug: 'electricians',
		name: 'Electricians',
		category: 'trades',
		menu: 'Panel to permit to paid.',
		headline: 'Pull wire, not paperwork.',
		description:
			'Electricians get load calculations, permit packets, inspection scheduling, material lists and invoices prepared from what they see on site.',
	},
	{
		slug: 'cleaning-companies',
		name: 'Cleaning companies',
		category: 'trades',
		menu: 'Shifts filled, keys tracked, clients happy.',
		headline: 'The sick text at 6 a.m. handles itself.',
		description:
			'Cleaning companies get shift coverage, checklists, supplies, quality checks and recurring billing run by software built around their clients.',
	},
	{
		slug: 'roofers',
		name: 'Roofers',
		category: 'trades',
		menu: 'From hail map to signed contract.',
		headline: 'The storm passed. You’re already booked.',
		description:
			'Roofers get storm-driven leads, inspection reports, insurance supplements, crew scheduling and material orders moving before the competition knocks.',
	},
	{
		slug: 'auto-shops',
		name: 'Auto shops',
		category: 'trades',
		menu: 'Estimates, parts and pickups, moving.',
		headline: 'Keep the bays full and the phone quiet.',
		description:
			'Auto repair shops get estimates, approvals, parts chasing, customer updates and service reminders built around how their shop runs.',
	},
	{
		slug: 'online-stores',
		name: 'Online stores',
		category: 'local',
		menu: 'The app stack, replaced.',
		headline: 'Uninstall eleven apps.',
		description:
			'Online stores replace a pile of plugins with their own software for reviews, returns, restocks, bundles and customer care, built by agents on Kody.',
	},
	{
		slug: 'restaurants',
		name: 'Restaurants',
		category: 'local',
		menu: 'Prep lists, rotas and suppliers, sorted.',
		headline: 'Out of the office before the first ticket.',
		description:
			'Restaurants get prep lists, ordering, rotas, review replies and nightly numbers prepared by software that knows their menu and their regulars.',
	},
	{
		slug: 'real-estate',
		name: 'Real estate agents',
		category: 'local',
		menu: 'Every client feels like your only one.',
		headline: 'You remembered the dog’s name.',
		description:
			'Real estate agents get listing prep, showing feedback, transaction deadlines and personal follow-up that never lets a client go quiet.',
	},
	{
		slug: 'property-managers',
		name: 'Property managers',
		category: 'local',
		menu: 'Leaks, leases and landlords, handled.',
		headline: 'The leak is fixed. You hear about it at breakfast.',
		description:
			'Property managers get maintenance dispatch, leasing, rent follow-up, inspections and owner reports that keep moving for every door.',
	},
	{
		slug: 'gyms-studios',
		name: 'Gyms and studios',
		category: 'local',
		menu: 'Full classes and members who stay.',
		headline: 'Notice who stopped showing up.',
		description:
			'Gyms and fitness studios get class booking, waitlists, retention check-ins, instructor pay and challenges shaped to their own community.',
	},
	{
		slug: 'salons',
		name: 'Salons',
		category: 'local',
		menu: 'Full books and no-show gaps filled.',
		headline: 'The 2:15 canceled. It’s already filled.',
		description:
			'Salons and barbershops get bookings, waitlists, color formulas, rebooking and commissions run by software that knows every client in the chair.',
	},
	{
		slug: 'event-planners',
		name: 'Event planners',
		category: 'local',
		menu: 'Run-of-show that keeps itself current.',
		headline: 'The timeline changed. Everyone already knows.',
		description:
			'Event planners get living timelines, vendor coordination, guest lists, seating and budgets that update everyone when one thing moves.',
	},
	{
		slug: 'youtubers-podcasters',
		name: 'YouTubers and podcasters',
		category: 'creators',
		menu: 'One recording, everywhere it belongs.',
		headline: 'Hit stop. The rest is already moving.',
		description:
			'YouTubers and podcasters get clips, show notes, sponsor tracking, guest booking and publishing handled from the moment recording ends.',
	},
	{
		slug: 'newsletters',
		name: 'Newsletter writers',
		category: 'creators',
		menu: 'From saved links to sent.',
		headline: 'You write. It finds everything else.',
		description:
			'Newsletter writers get research, link collection, sponsor booking, growth reporting and archives built around their own voice and schedule.',
	},
	{
		slug: 'course-creators',
		name: 'Course creators',
		category: 'creators',
		menu: 'Students who actually finish.',
		headline: 'Build the course. Keep the margin.',
		description:
			'Course creators replace course platforms with their own lessons, cohorts, feedback, certificates and student check-ins built by agents on Kody.',
	},
	{
		slug: 'musicians',
		name: 'Musicians',
		category: 'creators',
		menu: 'Shows, splits and releases, tracked.',
		headline: 'Play the show. Someone settled up.',
		description:
			'Musicians and bands get gig booking, settlements, release plans, split sheets, setlists and fan lists run by software made for them.',
	},
	{
		slug: 'teachers',
		name: 'Teachers',
		category: 'creators',
		menu: 'Sundays back.',
		headline: 'Take Sunday back.',
		description:
			'Teachers get lesson adaptations, feedback drafts, family updates and classroom tools made for their own students, built by describing what they need.',
	},
	{
		slug: 'researchers',
		name: 'Researchers',
		category: 'creators',
		menu: 'Literature, data and grants, organized.',
		headline: 'More discovery. Less drudgery.',
		description:
			'Researchers get literature watches, data pipelines, lab inventory, reproducible analysis and grant reporting built around their own questions.',
	},
] as const satisfies ReadonlyArray<ForAudience>

export type ForAudienceSlug = (typeof forAudiences)[number]['slug']

export function findForAudience(slug: string) {
	return forAudiences.find((audience) => audience.slug === slug) ?? null
}

export function forAudienceHref(slug: ForAudienceSlug) {
	return `/for/${slug}` as const
}
