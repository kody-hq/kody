import type { Solution } from '../content.ts'

export const solution = {
	lead: 'Each team can describe the software it needs to an AI agent. Kody runs it with the access you grant. Legal can ask for a new review step without waiting for the next IT rollout.',
	ledger: {
		rows: [
			{
				name: 'Ironclad',
				job: 'Contract intake, review and signature workflows',
				instead:
					'A contract desk that starts from sales’ emails and knows your playbook, fallbacks and signing limits.',
			},
			{
				name: 'Microsoft Power Apps Premium',
				price: '$20.00 user/month, paid yearly',
				job: 'Departmental apps on top of company data',
				instead:
					'The app, described by the plant supervisor who needs it and changed by her on the next shift.',
			},
			{
				name: 'Retool Business',
				price:
					'$50/mo per builder and $15/mo per internal user, billed annually',
				job: 'Internal admin panels and approval screens',
				instead:
					'A small screen when one helps. An email with approve and decline when it doesn’t.',
			},
			{
				name: 'Airtable Business',
				price: '$45/user/month when billed annually',
				job: 'The trackers that outgrew a spreadsheet',
				instead:
					'Trackers that chase their own updates, for everyone on the program, with IT’s rules already on.',
			},
		],
		keep: [
			'SAP',
			'Workday',
			'Salesforce',
			'ServiceNow',
			'Microsoft 365',
			'Okta',
		],
		keepNote:
			'The foundations stay poured. Orders, people, customers and identity live where they live now, and each department’s tools read and write through the access you grant.',
		sources: [
			{ label: 'Ironclad', href: 'https://ironcladapp.com/pricing/' },
			{
				label: 'Microsoft Power Apps',
				href: 'https://www.microsoft.com/en-us/power-platform/products/power-apps/pricing',
			},
			{ label: 'Retool', href: 'https://retool.com/pricing' },
			{ label: 'Airtable', href: 'https://airtable.com/pricing' },
		],
	},
	close: {
		title: 'Pick one request in the IT queue',
		growth:
			'A new department can describe its own process and reuse the access rules IT already set. Staff can approve work right where they receive the request.',
		prompt:
			'Build a returns desk for our service team. Show order history from SAP, let staff draft a return and require a manager’s approval before anything changes in SAP.',
		requirements:
			'Confirm the SAP environment, order fields, return policy, permitted sites and role assignments. Check access on each request. Require an independent manager to review order, quantity, reason and amount. Keep an audit trail of decisions. In the prototype, simulate all SAP writes.',
		testCase:
			'Use test orders to show a valid return, a user trying to approve their own request and a cross-site lookup. Block the latter two. A repeated approval must never issue a second return or refund.',
	},
} satisfies Solution
