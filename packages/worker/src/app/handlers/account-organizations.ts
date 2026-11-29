import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { loadAccountOrganizationSnapshot } from '#app/account-organizations-data.ts'
import { loadAccountProfileData } from '#app/account-profile-data.ts'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import type { AccountOrganizationsLoaderData } from '#universal/loader-data.ts'
import {
	AuthorizationError,
	authorize,
} from '#worker/authorization/authorize.ts'
import { FreeOrgLimitError } from '#worker/orgs/billing.ts'
import { createOrganization } from '#worker/orgs/create-organization.ts'
import type { OrgProfileVisibility } from '#worker/orgs/org-public-profile.ts'
import {
	loadRestorableOrganizationBySlugForPerson,
	OrgRestoreWindowExpiredError,
	restoreOrg,
} from '#worker/orgs/soft-delete.ts'
import { normalizeUsername } from '#worker/identity/username.ts'
import { orgAuditWriterFromRequest } from '#worker/orgs/org-audit.ts'

export const loadAccountOrganizationsData = Effect.fn(
	'account-organizations.loadAccountOrganizationsData',
)(function* (
	env: Env,
	user: AuthenticatedAppUser,
): Effect.fn.Return<AccountOrganizationsLoaderData, unknown> {
	const [snapshot, profile] = yield* Effect.all(
		[
			legacy(
				'account-organizations.loadAccountOrganizationsData.loadAccountOrganizationSnapshot',
				() =>
					loadAccountOrganizationSnapshot(env, user, {
						includeRestorable: true,
					}),
			),
			legacy(
				'account-organizations.loadAccountOrganizationsData.loadAccountProfileData',
				() => loadAccountProfileData(user, env),
			),
		],
		{ concurrency: 'unbounded' },
	)
	return {
		ok: true as const,
		username: profile.username,
		viewer: { displayName: profile.displayName, avatarUrl: profile.avatarUrl },
		organizations: snapshot.organizations,
		restorableOrganizations: snapshot.restorableOrganizations,
		pendingInvites: snapshot.pendingInvites,
	}
})

export const createWebsiteOrganization = Effect.fn(
	'account-organizations.createWebsiteOrganization',
)(function* ({
	env,
	user,
	displayName,
	slug,
	profileVisibility,
}: {
	env: Env
	user: AuthenticatedAppUser
	displayName: string
	slug: string
	profileVisibility?: OrgProfileVisibility
}) {
	yield* Effect.gen(function* () {
		yield* legacy(
			'account-organizations.createWebsiteOrganization.authorize',
			() => authorize({ env, request: user.request }, 'org:write'),
		)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				if (error instanceof AuthorizationError)
					return yield* Effect.fail(
						new Error('You do not have permission to create an organization.'),
					)
				return yield* Effect.fail(error)
			}),
		),
	)
	const result = yield* legacy(
		'account-organizations.createWebsiteOrganization.createOrganization',
		() =>
			createOrganization(env.APP_DB, env, {
				personId: user.mcpUser.userId,
				audit: orgAuditWriterFromRequest(env, user.request),
				displayName,
				slug,
				profileVisibility,
			}),
	)
	if (!result.ok) {
		if (result.restorableSlug)
			return {
				ok: false as const,
				error: result.error,
				restorableSlug: result.restorableSlug,
			}
		return yield* Effect.fail(new Error(result.error))
	}
	return { ok: true as const, slug: result.slug }
})

/** Only an Owner at the deletion generation can restore the reserved handle. */
export const restoreWebsiteOrganization = Effect.fn(
	'account-organizations.restoreWebsiteOrganization',
)(function* (input: { env: Env; user: AuthenticatedAppUser; orgSlug: string }) {
	const slug = normalizeUsername(input.orgSlug)
	const restorable = slug
		? yield* legacy(
				'account-organizations.restoreWebsiteOrganization.loadRestorableOrganizationBySlugForPerson',
				() =>
					loadRestorableOrganizationBySlugForPerson({
						db: input.env.APP_DB,
						actorUserId: input.user.mcpUser.userId,
						slug,
					}),
			)
		: null
	if (!restorable)
		return yield* Effect.fail(
			new Error(
				'That organization is not available to restore. The 30-day window may have ended, or you were not an Owner when it was deleted.',
			),
		)
	yield* Effect.gen(function* () {
		yield* legacy(
			'account-organizations.restoreWebsiteOrganization.restoreOrg',
			() =>
				restoreOrg({
					env: input.env,
					orgId: restorable.orgId,
					actorUserId: input.user.mcpUser.userId,
					actorUsername: input.user.username,
				}),
		)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				if (error instanceof OrgRestoreWindowExpiredError)
					return yield* Effect.fail(
						new Error(
							'The 30-day restore window for this organization has expired.',
						),
					)
				if (error instanceof FreeOrgLimitError)
					return yield* Effect.fail(new Error(error.message))
				if (
					error instanceof Error &&
					(error.message === 'org_restore_race' ||
						error.message === 'org_not_deleted')
				)
					return yield* Effect.fail(
						new Error(
							'That organization was already restored. Refresh and try again.',
						),
					)
				return yield* Effect.fail(error)
			}),
		),
	)
	return { slug: restorable.slug }
})
