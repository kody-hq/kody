import type { Solution } from '../content.ts'

export const solution = {
	lead: '“If someone calls in sick, find a sub with the right keys.” Your AI agent can build that into your schedule with Kody. New alarm system? Ask it to check training too.',
	ledger: {
		rows: [
			{
				name: 'Swept',
				price: 'Optimize: starts at $150/mo for up to 15 locations',
				job: 'Shift scheduling, clock-ins, crew messages',
				instead:
					'Cleaners text from the phone they already have. If nobody’s clocked in at the clinic by 6:15, someone with a key hears about it.',
			},
			{
				name: 'OrangeQC',
				price: 'Standard: $500/month, 10 inspectors included',
				job: 'Inspections, tickets, client reports',
				instead:
					'Walk the floor and say what you see. The streaky mirror goes to tonight’s cleaner, and the client’s monthly report writes itself up in their format.',
			},
			{
				name: 'CleanGuru',
				price: 'Guru: $129/mo, 10 users included',
				job: 'Walkthrough notes, workloading, bids',
				instead:
					'Bids priced from how long your own crews take on carpet, tile and restrooms, with the drive between buildings counted.',
			},
			{
				name: 'Janitorial Manager',
				price: 'Small Operations: $1,000/mo starting',
				job: 'Work orders, supplies, inspections, job costs',
				instead:
					'A Friday text that says which account ate its margin this week and whether it was hours, liners or a re-clean.',
			},
		],
		keep: [
			'QuickBooks',
			'Your payroll service',
			'Google Calendar',
			'Your alarm company',
			'Your supply house',
		],
		keepNote:
			'Approved hours go to payroll, monthly contracts and extras go to QuickBooks, and the restock list goes to the supplier who already knows your account number.',
		sources: [
			{ label: 'Swept', href: 'https://www.sweptworks.com/pricing' },
			{ label: 'OrangeQC', href: 'https://www.orangeqc.com/pricing' },
			{ label: 'CleanGuru', href: 'https://cleanguru.com/pricing/' },
			{
				label: 'Janitorial Manager',
				href: 'https://janitorialmanager.com/pricing/',
			},
		],
	},
	close: {
		title: 'Plan for the next sick call',
		growth:
			'The same schedule can handle keys, proof of service and payroll. Tell your agent which details belong in a cleaner’s text and which go on the client’s invoice.',
		prompt:
			'Use our schedule and key log to suggest a backup for each building. Check alarm training and overtime before you put anyone on the list. Let me pick who to call.',
		requirements:
			'Ask which shift needs cover, which buildings it includes and where to check availability, travel time, key custody, training and approved hour limits. Rank eligible cleaners by extra travel, then hours. Show exclusions privately with reasons. Keep access codes out of messages.',
		testCase:
			'Try a cleaner with the right key but expired training, another already booked and one qualified backup. Show only the eligible person. If nobody qualifies, flag the shift for me instead of assigning it.',
	},
} satisfies Solution
