import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'

export const domainDescriptor = {
	name: capabilityDomainNames.account,
	description:
		'Self-service account export, backup, migration, entitlement usage, daily usage trends, package credit attribution, and the current-state waiting queue, and Pro checkout links a person opens to pay (secrets never exported).',
	keywords: [
		'account',
		'export',
		'backup',
		'migration',
		'privacy',
		'usage',
		'trend',
		'by package',
		'attribution',
		'quota',
		'billing',
		'checkout',
		'coupon',
		'waiting',
		'approvals',
		'blockers',
		'guest',
		'claim',
	],
}
