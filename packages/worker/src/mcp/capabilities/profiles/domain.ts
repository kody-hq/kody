import { defineDomain } from '#mcp/capabilities/define-domain.ts'
import { capabilityDomainNames } from '../domain-metadata.ts'
import {
	profileCreateCapability,
	profileGetCapability,
	profileListCapability,
	profileRevokeCapability,
	profileUpdateCapability,
} from './capabilities.ts'
import { profileOidcTrustCapabilities } from './oidc-trust-capabilities.ts'

export const profilesDomain = defineDomain({
	name: capabilityDomainNames.profiles,
	description:
		'Scoped agent identities with grant snapshots, expiry that only shortens, up to 5 sub-profile levels and cascading revoke. Use api tokenCreate with profile_id or profileHandoff for a new sub-profile and token. Profile tokens cannot access /mcp. Guide: guide:profiles.',
	keywords: [
		'profile',
		'profiles',
		'agent identity',
		'bot identity',
		'sub-profile',
		'sub-agent',
		'handoff',
		'profile token',
		'scoped access',
		'expiry',
		'experiment',
		'ci oidc',
		'trusted publishing',
	],
	capabilities: [
		profileListCapability,
		profileGetCapability,
		profileCreateCapability,
		profileUpdateCapability,
		profileRevokeCapability,
		...profileOidcTrustCapabilities,
	],
})
