import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Tell AI how your kitchen calls the last halibut. It can build a tool with Kody that updates the menu and alerts the hosts. Want a warning at three portions? Just ask.',
	ledger: {
		rows: [
			{
				name: 'MarginEdge',
				price: '$350 per location/month, billed monthly',
				job: 'Invoice capture, food cost, ordering',
				instead:
					'Snap the invoice at the back door. Shorts, creep and the plates they touch come back as one text.',
			},
			{
				name: '7shifts',
				price: 'Premium: $134.99 per month/location with annual billing',
				job: 'Schedules, swaps, tip pools, task lists',
				instead:
					'A schedule that knows Ines can cover grill, and swaps that settle in the group text you already have.',
			},
			{
				name: 'meez',
				price: 'Pro: $119/mo, or $89/mo billed annually',
				job: 'Recipes, prep and plate costing for one kitchen',
				instead:
					'Your recipe binder, scaled to tomorrow’s covers and printed as a prep list for each station.',
			},
			{
				name: 'Marqii',
				price: 'Growth: $145/mo per location, annual contract',
				job: 'Menus, hours and reviews across listing sites',
				instead:
					'An 86 or a holiday closing goes everywhere you’re listed. Review replies sound like you, and wait for your OK.',
			},
		],
		keep: [
			'Toast or Square',
			'Resy or OpenTable',
			'QuickBooks',
			'Payroll',
			'Your produce guy',
		],
		keepNote:
			'The POS still rings the check and the book still seats the room. Kody reads covers, sales and clock-ins from them, so the floor doesn’t learn a new button on a Friday.',
		sources: [
			{ label: 'MarginEdge', href: 'https://www.marginedge.com/pricing' },
			{
				label: '7shifts',
				href: 'https://www.7shifts.com/compare/7shifts-vs-wheniwork/',
			},
			{ label: 'meez', href: 'https://www.getmeez.com/pricing' },
			{ label: 'Marqii', href: 'https://www.marqii.com/pricing' },
		],
	},
	close: {
		title: 'Start with tonight’s specials',
		growth:
			'Ask your agent to use tonight’s sales for tomorrow’s prep, margins and produce order. Your cook can get a prep list while you review a text to the supplier.',
		prompt:
			'Make a board that shows how many specials are left as orders come into Toast. Warn the host at three portions and let the kitchen confirm when a dish sells out.',
		requirements:
			'Ask for the service date, starting portions, Toast item IDs, modifiers, shared ingredients and how the kitchen handles voids and refires. Count each order event once. Show remaining portions, last update and who confirmed a sellout. Flag stale data.',
		testCase:
			'Start at five portions. Simulate an order for two, a duplicate event, a void and a sellout. Show when the host would be warned and what requires kitchen confirmation. Do not edit Toast or the public menu.',
	},
} satisfies Solution
