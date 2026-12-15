import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'

export const domainDescriptor = {
	name: capabilityDomainNames.access,
	description:
		'Organization access: grants, invites, membership, and teams for the organization this request is bound to.',
	keywords: [
		'access',
		'grant',
		'invite',
		'org',
		'organization',
		'team',
		'member',
		'permission',
	],
}
