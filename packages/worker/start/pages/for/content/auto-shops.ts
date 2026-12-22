import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Tell your AI agent how you quote a repair. It can build a tool with Kody that turns a tech’s voice note into an estimate. Then ask it to add photos and a pickup time.',
	ledger: {
		rows: [
			{
				name: 'Tekmetric',
				price: 'Start: $199/month, or $179/month billed annually',
				job: 'Repair orders, digital inspections, estimates and approvals',
				instead:
					'The tech talks, the ticket fills in, and the inspection covers what your shop checks.',
			},
			{
				name: 'AutoLeap',
				price: 'Pro: $349/month, or $309/month billed annually',
				job: 'Work board, parts lookup, two-way texting for five users',
				instead:
					'One screen on the shop wall with what’s in each bay and which car is waiting on what.',
			},
			{
				name: 'Steer',
				price: 'Essentials: $479/month, per location',
				job: 'Service reminders, text campaigns, reviews, online booking',
				instead:
					'Reminders that come from the last inspection, with that car’s measurements in them.',
			},
			{
				name: 'WickedFile',
				price: 'Grow: $299 a month',
				job: 'Catching missed core credits and parts billing errors',
				instead:
					'A photo of the invoice, matched to the ticket, then to the supplier’s statement.',
			},
		],
		keep: [
			'QuickBooks',
			'Your card terminal',
			'ALLDATA or Mitchell 1',
			'PartsTech and your suppliers',
			'The shop’s phone number',
		],
		keepNote:
			'Labor times, torque specs, parts ordering, books and payments stay with the services that do them well. Your software works through them, and customers keep texting the number on the sign.',
		sources: [
			{ label: 'Tekmetric', href: 'https://www.tekmetric.com/pricing' },
			{ label: 'AutoLeap', href: 'https://autoleap.com/pricing/' },
			{ label: 'Steer', href: 'https://steer.io/pricing' },
			{ label: 'WickedFile', href: 'https://www.wickedfile.com/' },
		],
	},
	close: {
		title: 'Try it on the car in bay two',
		growth:
			'Once the customer says yes, ask Kody to check parts, reserve a bay and text a pickup time. Your tech can do the whole job from the shop phone.',
		prompt:
			'Turn my tech’s notes and photos into a repair estimate using our labor rates. Separate what needs fixing now from what can wait. Show me the text before it goes out.',
		requirements:
			'Ask for the vehicle, technician’s findings, approved labor guide, parts prices, markup and tax rules. Show hours × rate, parts, fees and total by repair. Use only urgency labels the technician supplied. Include a pickup estimate only when parts availability and bay time are confirmed.',
		testCase:
			'Try a brake job with an optional repair and a missing parts price. Show the confirmed subtotal, flag the missing price and leave the pickup time open. Never treat a draft as repair authorization.',
	},
} satisfies Solution
