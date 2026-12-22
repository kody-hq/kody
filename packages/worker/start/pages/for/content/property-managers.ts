import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Tell your AI agent how you handle a leak at night. It can build that into a repair desk with Kody. Different owner, different rules? “For 3B, ask before spending over $400.”',
	ledger: {
		rows: [
			{
				name: 'Property Meld',
				price: 'Ops: $2.00 per unit/mo, $300/month minimum',
				job: 'Maintenance requests, vendor scheduling, tenant updates',
				instead:
					'Tenants text a photo to the number they already have. Your vendors get the job in the order you’d call them, and the next one is asked if the first doesn’t pick up.',
			},
			{
				name: 'LeadSimple',
				price: 'One: $199/month with 50 doors, then $2.49 per door',
				job: 'Checklists for renewals, move-outs and new owners',
				instead:
					'Your move-out process, told the way you’d tell a new hire. It does the steps it can and brings you the ones that need a person.',
			},
			{
				name: 'Tenant Turner',
				price:
					'Pro: annual plans starting at $1.17 per unit, or $42.50 per listing',
				job: 'Answering rental inquiries and booking showings',
				instead:
					'Every “still available?” gets a reply and a time that suits your drive, whether you have one vacancy or eleven.',
			},
			{
				name: 'RentCheck',
				job: 'Photo inspections at move-in, move-out and in between',
				instead:
					'Walk and talk. The report writes itself in your room order, with the move-in photo beside today’s.',
			},
		],
		keep: [
			'AppFolio or Buildium',
			'QuickBooks',
			'Your trust account',
			'Your office number',
		],
		keepNote:
			'Leases, tenant ledgers and owner money stay in the system your bookkeeper reconciles. Kody works through it, so tenants pay where they always have and call the number on the fridge.',
		sources: [
			{
				label: 'Property Meld',
				href: 'https://propertymeld.com/pricing/',
			},
			{ label: 'LeadSimple', href: 'https://www.leadsimple.com/pricing' },
			{
				label: 'Tenant Turner',
				href: 'https://tenantturner.com/pricing/',
			},
		],
	},
	close: {
		title: 'Test it on the last leak',
		growth:
			'Ask your agent to follow a repair through to the owner’s statement. A vendor’s “done” text could start the inspection, collect the invoice and update the tenant.',
		prompt:
			'Make a repair request form for tenants. Look up the unit’s spending limit and approved vendors in AppFolio. Show me who needs to approve the work before dispatch.',
		requirements:
			'Ask which properties to include and confirm the owner rules, spending thresholds, emergency procedures and vendor list for each. Match the tenant to the unit, collect the issue and optional photo, then show the approval path. Keep entry codes and unrelated tenant data private.',
		testCase:
			'Try a quote at the limit, one above it and a leak without a price. Use the owner’s actual boundary rule. Escalate missing information and urgent cases for human review without dispatching or committing funds.',
	},
} satisfies Solution
