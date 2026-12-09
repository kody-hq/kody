import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import { buildWaitingStatusItems } from '#universal/waiting.ts'
import type { AccountWaitingLoaderData } from '#universal/loader-data.ts'
import {
	collectWaitingStatus,
	collectWaitingOnboardingItems,
	deriveWaitingItems,
	type DeriveWaitingUser,
} from '#mcp/waiting/derive-waiting.ts'
import { listPendingInvitesForViewer } from '#app/account-organizations-data.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'

type AuthenticatedUser = NonNullable<
	Awaited<ReturnType<typeof readAuthenticatedAppUser>>
>

function waitingActor(user: AuthenticatedUser): DeriveWaitingUser {
	return {
		userId: user.userId,
		stableUserId: ownerIdFromCaller({
			request: user.request,
			user: user.mcpUser,
		}),
		actorStableUserId: personalOrgIdForPerson(user.mcpUser),
		personId: user.mcpUser.userId,
		email: user.email,
		username: user.username,
		emailVerified: user.emailVerified,
		request: user.request,
	}
}

function waitingOrgSlug(user: AuthenticatedUser) {
	const orgSlug = user.request.org.slug?.trim() || user.username.trim()
	if (!orgSlug)
		throw new Error('Waiting links need the signup organization slug.')
	return orgSlug
}

export async function loadAccountWaitingStatus(input: {
	env: Env
	user: AuthenticatedUser
}) {
	const user = waitingActor(input.user)
	const orgSlug = waitingOrgSlug(input.user)
	const [{ firstJob, ...status }, onboarding] = await Promise.all([
		collectWaitingStatus({ env: input.env, user }),
		collectWaitingOnboardingItems({ env: input.env, user, orgSlug }),
	])
	return [
		...buildWaitingStatusItems(
			{ ...status, firstUseMissing: firstJob === false ? ['job'] : [] },
			orgSlug,
		),
		...onboarding,
	]
}

/**
 * Load Waiting cards and pending invitations.
 * The page defers status and setup cards to {@link loadAccountWaitingStatus}.
 */
export async function loadAccountWaitingData(input: {
	env: Env
	user: AuthenticatedUser
	now?: Date
	includeStatus?: boolean
	includeOnboarding?: boolean
	waitUntil?: (promise: Promise<unknown>) => void
}): Promise<AccountWaitingLoaderData> {
	const [items, invites] = await Promise.all([
		deriveWaitingItems({
			env: input.env,
			user: waitingActor(input.user),
			orgSlug: waitingOrgSlug(input.user),
			includeStatus: input.includeStatus,
			includeOnboarding: input.includeOnboarding,
			now: input.now,
			waitUntil: input.waitUntil,
		}),
		listPendingInvitesForViewer(input.env, input.user),
	])
	return {
		ok: true,
		items,
		invites,
	}
}
