import {
	profileCreateCapability,
	profileRevokeCapability,
	profileUpdateCapability,
} from './capabilities.ts'
import { profileOidcTrustCapabilities } from './oidc-trust-capabilities.ts'

import { defineDomain } from '../define-domain.ts'
import { domainDescriptor } from './descriptor.ts'

export const frontLocalCapabilities = [
	profileCreateCapability,
	profileRevokeCapability,
	profileUpdateCapability,
	...profileOidcTrustCapabilities,
]

export const frontLocalDomain = defineDomain({
	...domainDescriptor,
	capabilities: frontLocalCapabilities,
})
