import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import {
	buildWaitingStatusItems,
	type WaitingItem,
} from '#universal/waiting.ts'
import type {
	AccountWaitingLoaderData,
	PersonWaitingLoaderData,
} from '#universal/loader-data.ts'
import { orgSectionDenial } from '#app/org-request-binding.ts'
import { listApprovalLinksForPerson } from '#worker/approval-bundles/repo.ts'
import { mapWithConcurrency } from '#worker/concurrency.ts'
import {
	listOrgsForPerson,
	loadOrgBindingsForSlugs,
} from '#worker/orgs/repo.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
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
		stableUserId: user.request.org.id,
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

/** How many workspaces are read at once for the page across workspaces. */
const workspaceReads = 6

/** Every workspace whose Waiting page is open to this person, their own first. */
async function waitingWorkspaces(env: Env, user: AuthenticatedUser) {
	const personId = user.mcpUser.userId
	const orgs = await listOrgsForPerson(env.APP_DB, personId)
	const bindings = await loadOrgBindingsForSlugs(
		env.APP_DB,
		personId,
		orgs.map((org) => org.slug),
	)
	const personalOrgId = personalOrgIdForPerson(user.mcpUser)
	return orgs
		.flatMap((org) => {
			const orgBinding = bindings.get(org.slug.trim().toLowerCase())
			if (!orgBinding || orgSectionDenial(orgBinding, 'waiting')) return []
			return [
				{
					slug: org.slug,
					displayName: org.display_name ?? null,
					personal: org.id === personalOrgId,
					// Each workspace is read under its own permissions, exactly as
					// its Waiting page reads it.
					user: {
						...user,
						request: deriveRequestContext({
							user: user.mcpUser,
							source: { kind: 'session' },
							orgBinding,
						}),
					},
				},
			]
		})
		.sort((a, b) => Number(b.personal) - Number(a.personal))
}

/**
 * Waiting across every workspace: each workspace's cards and newest approval
 * requests, with invitations listed once.
 */
export async function loadPersonWaitingData(input: {
	env: Env
	user: AuthenticatedUser
	now?: Date
	waitUntil?: (promise: Promise<unknown>) => void
}): Promise<PersonWaitingLoaderData> {
	const { env } = input
	const [workspaces, invites] = await Promise.all([
		waitingWorkspaces(env, input.user).then((list) =>
			mapWithConcurrency(list, workspaceReads, async (workspace) => {
				const { actor, org } = workspace.user.request
				// One workspace failing to load must not hide the others, and must
				// not read as "nothing waiting": the page says what is missing.
				const [items, approvals] = await Promise.allSettled([
					deriveWaitingItems({
						env,
						user: waitingActor(workspace.user),
						orgSlug: workspace.slug,
						includeStatus: false,
						includeOnboarding: false,
						now: input.now,
						waitUntil: input.waitUntil,
					}),
					actor
						? listApprovalLinksForPerson(env.APP_DB, {
								orgId: org.id,
								personUserId: actor.userId,
								now: input.now,
							})
						: { links: [], nextCursor: null },
				])
				for (const read of [items, approvals]) {
					if (read.status === 'rejected') {
						console.error('inbox-workspace-read-failed', {
							orgSlug: workspace.slug,
							error: read.reason,
						})
					}
				}
				return {
					slug: workspace.slug,
					displayName: workspace.displayName,
					personal: workspace.personal,
					items:
						items.status === 'fulfilled'
							? workspaceItems(workspace, items.value)
							: [],
					approvals:
						approvals.status === 'fulfilled' ? approvals.value.links : [],
					moreApprovals:
						approvals.status === 'fulfilled' &&
						approvals.value.nextCursor !== null,
					incomplete:
						items.status === 'rejected' || approvals.status === 'rejected',
				}
			}),
		),
		listPendingInvitesForViewer(env, input.user),
	])
	return { ok: true, workspaces: withoutRepeats(workspaces), invites }
}

/** The slower status cards for every workspace, loaded after the page. */
export async function loadPersonWaitingStatus(input: {
	env: Env
	user: AuthenticatedUser
}) {
	const workspaces = await waitingWorkspaces(input.env, input.user)
	return withoutRepeats(
		await mapWithConcurrency(workspaces, workspaceReads, async (workspace) => {
			const items = await loadAccountWaitingStatus({
				env: input.env,
				user: workspace.user,
			})
			return {
				slug: workspace.slug,
				items: workspaceItems(workspace, items),
			}
		}),
	)
}

/**
 * Setup and first-use reminders are about the person getting started, so they
 * show once, under their own workspace.
 */
function workspaceItems(
	workspace: { personal: boolean },
	items: Array<WaitingItem>,
) {
	if (workspace.personal) return items
	return items.filter(
		(item) => item.kind !== 'first-use' && item.kind !== 'onboarding',
	)
}

/** Cards about the person's own account, the same in every workspace. */
const personCardKinds: ReadonlySet<WaitingItem['kind']> = new Set([
	'verify-email',
	'email-change',
])

/**
 * A card about the person, not a workspace, shows once: under the first.
 * Every other card belongs to its workspace and stays, even when two
 * workspaces share an id (such as each one's "more are paused" summary).
 */
function withoutRepeats<Workspace extends { items: Array<WaitingItem> }>(
	workspaces: Array<Workspace>,
) {
	const seen = new Set<string>()
	return workspaces.map((workspace) => ({
		...workspace,
		items: workspace.items.filter((item) => {
			if (!personCardKinds.has(item.kind)) return true
			if (seen.has(item.id)) return false
			seen.add(item.id)
			return true
		}),
	}))
}
