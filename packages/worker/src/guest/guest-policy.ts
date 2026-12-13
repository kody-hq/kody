import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import { sessionGuestClaimPath } from '#universal/guest-claim-link.ts'
import {
	guestClaimCapabilityName,
	guestClaimFinishCapabilityName,
	readGuestClaimUrl,
	type GuestSecretEnv,
	guestPhase,
	isGuestEmail,
	readGuestAccountByPerson,
} from '#worker/guest/guest-accounts.ts'
import {
	GuestRestrictionError,
	guestErrorPayload,
} from '#worker/guest/guest-errors.ts'

const storeCredentials = 'store credentials'
const connectIntegrations = 'connect credentials or integrations'
const joinOrgs = 'create or join organizations'
const invitePeople = 'invite people'
const publishPublic = 'publish public or internet-visible packages'

/** Capabilities a guest can never call, with the plain-words reason. */
const guestBlockedCapabilities: Readonly<Record<string, string>> = {
	secretSet: storeCredentials,
	secretSetMany: storeCredentials,
	secretProviderBind: storeCredentials,
	credentialUpdate: storeCredentials,
	credentialOrgGrant: storeCredentials,
	credentialMappingPropose: storeCredentials,
	credentialTriggerPickSet: storeCredentials,
	integrationSave: connectIntegrations,
	integrationDeviceConnectStart: connectIntegrations,
	integrationDeviceConnectPoll: connectIntegrations,
	mcpServerAdd: connectIntegrations,
	mcpServerReconnect: connectIntegrations,
	mcpServerRefresh: connectIntegrations,
	orgCreate: joinOrgs,
	inviteAccept: joinOrgs,
	inviteLinkAccept: joinOrgs,
	inviteCreate: invitePeople,
	accessGrant: invitePeople,
	inviteLinkCreate: invitePeople,
	teamMemberAdd: invitePeople,
	packageCollaboratorSet: invitePeople,
	executionContextShareSet: invitePeople,
	communityPublish: publishPublic,
	communityProfileUpdate: publishPublic,
	packagePublishExternalPush: publishPublic,
	packageAppCustomHostnameAdd: publishPublic,
}

function readRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null
}

/** The reason a guest may not make this call, or null when it is allowed. */
export function guestBlockedReason(
	capabilityName: string,
	args: unknown,
): string | null {
	const blocked = guestBlockedCapabilities[capabilityName]
	if (blocked) return blocked
	if (capabilityName === 'packageUpdate') {
		const changes = readRecord(readRecord(args)?.changes)
		if (
			changes?.visibility === 'public' ||
			changes?.internet_visible === true
		) {
			return publishPublic
		}
	}
	return null
}

export async function guestRestrictionError(input: {
	env: GuestSecretEnv
	baseUrl: string
	personId: string
	blocked: string
	code: 'guest_not_allowed' | 'guest_claim_required'
}) {
	const guest = await readGuestAccountByPerson(input.env.APP_DB, input.personId)
	return new GuestRestrictionError(
		guestErrorPayload({
			code: input.code,
			blocked: input.blocked,
			claimUrl: guest
				? await readGuestClaimUrl(input.env, input.baseUrl, guest)
				: null,
		}),
	)
}

/** Throws guest_not_allowed when a guest calls a blocked capability. */
export async function assertGuestCapabilityAllowed(input: {
	env: GuestSecretEnv
	callerContext: McpCallerContext
	capabilityName: string
	readOnly?: boolean
	args: unknown
}) {
	const user = input.callerContext.user
	if (!user?.guestExpiresAt) return
	if (
		guestPhase(user.guestExpiresAt) === 'hold' &&
		!input.readOnly &&
		input.capabilityName !== guestClaimCapabilityName &&
		input.capabilityName !== guestClaimFinishCapabilityName
	) {
		throw await guestRestrictionError({
			env: input.env,
			baseUrl: input.callerContext.baseUrl,
			personId: user.userId,
			blocked: 'saving changes',
			code: 'guest_claim_required',
		})
	}
	const blocked = guestBlockedReason(input.capabilityName, input.args)
	if (!blocked) return
	throw await guestRestrictionError({
		env: input.env,
		baseUrl: input.callerContext.baseUrl,
		personId: user.userId,
		blocked,
		code: 'guest_not_allowed',
	})
}

export async function guestWebsiteWriteError(input: {
	env: GuestSecretEnv
	baseUrl: string
	email: string
	personId: string
	capability?: { name: string; args?: unknown }
}) {
	if (!isGuestEmail(input.email)) return null
	const guest = await readGuestAccountByPerson(input.env.APP_DB, input.personId)
	if (!guest || guest.claimedAt) return null
	const hold = guestPhase(guest.expiresAt) === 'hold'
	const blocked = hold
		? 'saving changes'
		: input.capability &&
			guestBlockedReason(input.capability.name, input.capability.args)
	if (!blocked) return null
	return new GuestRestrictionError(
		guestErrorPayload({
			blocked,
			code: hold ? 'guest_claim_required' : 'guest_not_allowed',
			claimUrl: new URL(sessionGuestClaimPath, input.baseUrl).href,
		}),
	)
}
