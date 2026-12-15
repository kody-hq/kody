import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'

export const domainDescriptor = {
	name: capabilityDomainNames.orgs,
	description:
		'Organization lifecycle: profile, soft delete, restore, resource restore, package-app custom domains, and session analytics insights.',
	keywords: [
		'org',
		'organization',
		'team',
		'soft delete',
		'restore',
		'purge',
		'custom domain',
		'hostname',
		'session analytics',
	],
}
