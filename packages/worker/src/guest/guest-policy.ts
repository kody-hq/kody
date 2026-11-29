import * as Effect from 'effect/Effect'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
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
export const guestBlockedCapabilities: Readonly<Record<string, string>> = {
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
	orgCreate: joinOrgs,
	inviteAccept: joinOrgs,
	inviteLinkAccept: joinOrgs,
	inviteCreate: invitePeople,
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

export function isGuestCaller(callerContext: McpCallerContext) {
	return Boolean(callerContext.user?.guestExpiresAt)
}

export const guestRestrictionError = Effect.fn(
	'guest/guest-policy.guestRestrictionError',
)(function* (input: {
	env: GuestSecretEnv
	baseUrl: string
	personId: string
	blocked: string
	code: 'guest_not_allowed' | 'guest_claim_required'
}) {
	const guest = yield* readGuestAccountByPerson(
		input.env.APP_DB,
		input.personId,
	)
	return new GuestRestrictionError(
		guestErrorPayload({
			code: input.code,
			blocked: input.blocked,
			claimUrl: guest
				? yield* readGuestClaimUrl(input.env, input.baseUrl, guest)
				: null,
		}),
	)
})

/** Throws guest_not_allowed when a guest calls a blocked capability. */
export const assertGuestCapabilityAllowed = Effect.fn(
	'guest/guest-policy.assertGuestCapabilityAllowed',
)(function* (input: {
	env: GuestSecretEnv
	callerContext: McpCallerContext
	capabilityName: string
	readOnly?: boolean
	args: unknown
}) {
	const user = input.callerContext.user
	if (!user?.guestExpiresAt) return undefined
	if (
		(yield* guestPhase(user.guestExpiresAt)) === 'hold' &&
		!input.readOnly &&
		input.capabilityName !== guestClaimCapabilityName &&
		input.capabilityName !== guestClaimFinishCapabilityName
	) {
		return yield* Effect.fail(
			yield* guestRestrictionError({
				env: input.env,
				baseUrl: input.callerContext.baseUrl,
				personId: user.userId,
				blocked: 'saving changes',
				code: 'guest_claim_required',
			}),
		)
	}
	const blocked = guestBlockedReason(input.capabilityName, input.args)
	if (!blocked) return undefined
	return yield* Effect.fail(
		yield* guestRestrictionError({
			env: input.env,
			baseUrl: input.callerContext.baseUrl,
			personId: user.userId,
			blocked,
			code: 'guest_not_allowed',
		}),
	)
})

/** guest_claim_required for a website write by a guest in the read-only hold. */
export const guestHoldWriteError = Effect.fn(
	'guest/guest-policy.guestHoldWriteError',
)(function* (input: {
	env: GuestSecretEnv
	baseUrl: string
	email: string
	personId: string
}) {
	if (!isGuestEmail(input.email)) return null
	const guest = yield* readGuestAccountByPerson(
		input.env.APP_DB,
		input.personId,
	)
	if (
		!guest ||
		guest.claimedAt ||
		(yield* guestPhase(guest.expiresAt)) !== 'hold'
	) {
		return null
	}
	return yield* guestRestrictionError({
		env: input.env,
		baseUrl: input.baseUrl,
		personId: input.personId,
		blocked: 'saving changes',
		code: 'guest_claim_required',
	})
})
