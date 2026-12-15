import { defineDomain } from '#mcp/capabilities/define-domain.ts'
import { domainDescriptor } from './descriptor.ts'
import {
	accessGrantCapability,
	accessListCapability,
	accessRevokeCapability,
} from './access-grants.ts'
import {
	inviteLinkAcceptCapability,
	inviteLinkCreateCapability,
	inviteLinkListCapability,
	inviteLinkRevokeCapability,
} from './invite-links.ts'
import {
	inviteAcceptCapability,
	inviteCreateCapability,
	inviteRevokeCapability,
} from './invites.ts'
import {
	orgCreateCapability,
	orgMemberListCapability,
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
	teamListCapability,
	teamMemberAddCapability,
	teamMemberRemoveCapability,
} from './teams.ts'

export const accessDomain = defineDomain({
	...domainDescriptor,
	capabilities: [
		accessGrantCapability,
		accessRevokeCapability,
		accessListCapability,
		packageCollaboratorListCapability,
		packageCollaboratorSetCapability,
		packageCollaboratorRemoveCapability,
		packageAppConnectedPeopleListCapability,
		packageAppConnectedPersonRevokeCapability,
		inviteCreateCapability,
		inviteAcceptCapability,
		inviteRevokeCapability,
		inviteLinkCreateCapability,
		inviteLinkListCapability,
		inviteLinkRevokeCapability,
		inviteLinkAcceptCapability,
		orgCreateCapability,
		orgMemberListCapability,
		orgMemberUpdateCapability,
		orgMemberRemoveCapability,
		teamListCapability,
		teamCreateCapability,
		teamMemberAddCapability,
		teamMemberRemoveCapability,
		teamDeleteCapability,
	],
})
