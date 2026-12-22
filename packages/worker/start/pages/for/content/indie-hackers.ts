import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Tell your AI agent “Build a site where neighbors can lend tools.” Kody already has sign-in, storage and email. Need overdue reminders? Just ask.',
	ledger: {
		rows: [
			{
				name: 'ShipFast',
				price: 'Starter: $299 one-time, before promotions',
				job: 'A Next.js boilerplate with sign-in, payments and email wired up',
				instead:
					'Your agent starts from the parts your last project already uses, sign-in included, and skips the ones this idea doesn’t need.',
			},
			{
				name: 'Waitlister',
				price: 'Launch: $19/mo billed monthly',
				job: 'A pre-launch page, referrals and emails to the list',
				instead:
					'A working first version at the domain, with a sign-up list behind it that belongs to you.',
			},
			{
				name: 'Loops',
				price: 'Growth: $49/month for up to 5,000 subscribed contacts',
				job: 'Welcome emails, product emails, launch announcements',
				instead:
					'Welcome notes that know what each person tried, and a hello from you to the ones who came back twice.',
			},
			{
				name: 'Plausible',
				price: 'Starter: $9/month, one site, up to 10k monthly pageviews',
				job: 'Seeing if anyone showed up',
				instead:
					'A Monday note across every idea you have live: who came, who returned, and which one went quiet.',
			},
			{
				name: 'Canny',
				price: 'Pro: $79/mo billed yearly',
				job: 'Feature requests, votes and a public roadmap',
				instead:
					'Requests gathered from replies, threads and DMs. When one ships, the person who asked hears first.',
			},
		],
		keep: ['Stripe', 'GitHub', 'Your registrar', 'Your editor', 'Your agent'],
		keepNote:
			'Stripe still takes the money, GitHub still holds your repos, and your domains stay where you bought them at 2 a.m. The first real customer doesn’t mean a rewrite.',
		sources: [
			{ label: 'ShipFast', href: 'https://shipfa.st/' },
			{ label: 'Waitlister', href: 'https://waitlister.me/pricing' },
			{ label: 'Loops', href: 'https://loops.so/pricing' },
			{ label: 'Plausible', href: 'https://plausible.io/' },
			{ label: 'Canny', href: 'https://canny.io/pricing' },
		],
	},
	close: {
		title: 'Try the idea you bought a domain for',
		growth:
			'A neighbor wants to reserve a saw for Saturday. Ask your agent for reservations, then a repair fund or a pickup map. The site can grow with the neighborhood.',
		prompt:
			'Build a site where neighbors list tools and request a pickup date. Start with one street. Let me try both sides of a loan before we invite anyone.',
		requirements:
			'Ask how neighbors join, how long loans last and what details can be shared. Include sign-in, item availability, pickup and return dates, owner approval and a way to cancel or mark an item returned. Hide home addresses and contact details from public listings.',
		testCase:
			'Using two test accounts, list a ladder, request it, approve the loan and return it. Block overlapping approvals and make the ladder available again after return. Keep the site private and invitations off.',
	},
} satisfies Solution
