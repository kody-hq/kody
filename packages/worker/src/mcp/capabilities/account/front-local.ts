import { billingCheckoutLinkCapability } from './billing-checkout-link.ts'
import { billingManageLinkCapability } from './billing-manage-link.ts'
import {
	guestClaimFinishCapability,
	guestClaimStartCapability,
} from './guest-claim.ts'
import { waitingSummaryCapability } from './waiting-summary.ts'

import { defineDomain } from '../define-domain.ts'
import { domainDescriptor } from './descriptor.ts'

export const frontLocalCapabilities = [
	billingCheckoutLinkCapability,
	billingManageLinkCapability,
	guestClaimFinishCapability,
	guestClaimStartCapability,
	waitingSummaryCapability,
]

export const frontLocalDomain = defineDomain({
	...domainDescriptor,
	capabilities: frontLocalCapabilities,
})
