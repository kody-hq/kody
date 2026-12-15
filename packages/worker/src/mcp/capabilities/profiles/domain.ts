import { defineDomain } from '#mcp/capabilities/define-domain.ts'
import { domainDescriptor } from './descriptor.ts'
import {
	profileCreateCapability,
	profileGetCapability,
	profileListCapability,
	profileRevokeCapability,
	profileUpdateCapability,
} from './capabilities.ts'
import { profileOidcTrustCapabilities } from './oidc-trust-capabilities.ts'

export const profilesDomain = defineDomain({
	...domainDescriptor,
	capabilities: [
		profileListCapability,
		profileGetCapability,
		profileCreateCapability,
		profileUpdateCapability,
		profileRevokeCapability,
		...profileOidcTrustCapabilities,
	],
})
