import {
	accessGrantCapability,
	accessListCapability,
	accessRevokeCapability,
} from './access-grants.ts'
import {
	inviteLinkAcceptCapability,
	inviteLinkRevokeCapability,
} from './invite-links.ts'
import {
	inviteAcceptCapability,
	inviteCreateCapability,
	inviteRevokeCapability,
} from './invites.ts'
import {
	orgCreateCapability,
	orgMemberRemoveCapability,
	orgMemberUpdateCapability,
} from './org-members.ts'
import {
	packageAppConnectedPeopleListCapability,
	packageAppConnectedPersonRevokeCapability,
} from './package-app-connected-people.ts'
import {
	packageCollaboratorListCapability,
	packageCollaboratorRemoveCapability,
	packageCollaboratorSetCapability,
} from './package-collaborators.ts'
import {
	teamCreateCapability,
	teamDeleteCapability,
	teamMemberAddCapability,
	teamMemberRemoveCapability,
} from './teams.ts'

import { defineDomain } from '../define-domain.ts'
import { domainDescriptor } from './descriptor.ts'

export const frontLocalCapabilities = [
	accessGrantCapability,
	accessListCapability,
	accessRevokeCapability,
	inviteLinkAcceptCapability,
	inviteLinkRevokeCapability,
	inviteAcceptCapability,
	inviteCreateCapability,
	inviteRevokeCapability,
	orgCreateCapability,
	orgMemberRemoveCapability,
	orgMemberUpdateCapability,
	packageAppConnectedPeopleListCapability,
	packageAppConnectedPersonRevokeCapability,
	packageCollaboratorListCapability,
	packageCollaboratorRemoveCapability,
	packageCollaboratorSetCapability,
	teamCreateCapability,
	teamDeleteCapability,
	teamMemberAddCapability,
	teamMemberRemoveCapability,
]

export const frontLocalDomain = defineDomain({
	...domainDescriptor,
	capabilities: frontLocalCapabilities,
})
