import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import { loadRequestOrgResolution } from '#app/org-request-binding.ts'
import {
	AuthorizationError,
	authorize,
} from '#worker/authorization/authorize.ts'
import { isPersonalOrg } from '#worker/orgs/is-personal-org.ts'
import { buildOrgAvatarUrl } from '#worker/orgs/org-avatar.ts'
import { getOrgById, loadOrgBindingForSlug } from '#worker/orgs/repo.ts'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'

export type ManagedOrg = {
	id: OwnerId
	slug: string
	displayName: string | null
	avatarUrl: string | null
	personal: boolean
	role: OrgRole
}

export type OrgManagementAccess =
	| { ok: true; org: ManagedOrg }
	| { ok: false; status: 403 | 404; error: string }

/**
 * The organization a `/@slug/-/settings`, `/@slug/-/members`, teams, grants, or
 * collaborators request acts on, when the person may use `permission` there.
 * `authorize` is the same check MCP capabilities run. A slug the person cannot
 * reach is a 404. Grant-only collaborators are also a 404 — these pages are for
 * members.
 */
export const resolveOrgManagementAccess = Effect.fn(
	'org-management-access.resolveOrgManagementAccess',
)(function* (input: {
	request: Request
	orgSlug?: string
	env: Env
	user: AuthenticatedAppUser
	permission: Extract<
		OrgPermission,
		| 'org:read'
		| 'org:write'
		| 'org:delete'
		| 'member:read'
		| 'member:write'
		| 'member:delete'
		| 'team:read'
		| 'team:write'
		| 'team:delete'
	>
}): Effect.fn.Return<OrgManagementAccess, unknown> {
	const resolution = input.orgSlug
		? ((yield* legacy('repo.loadOrgBindingForSlug', () =>
				loadOrgBindingForSlug(
					input.env.APP_DB,
					input.user.mcpUser.userId,
					input.orgSlug!,
				),
			)) ?? 'denied')
		: yield* loadRequestOrgResolution(
				input.request,
				input.env,
				input.user.mcpUser.userId,
			)
	if (typeof resolution === 'string' || resolution.role === null) {
		return { ok: false, status: 404, error: 'Organization unavailable.' }
	}
	// `user.request` is bound from the same URL in readAuthenticatedAppUser.
	// Refuse if a caller ever passes a mismatched request/user pair so
	// authorize cannot check one org and mutate another.
	if (resolution.org.id !== input.user.request.org.id) {
		return { ok: false, status: 404, error: 'Organization unavailable.' }
	}
	{
		const outcome1 = yield* Effect.gen(function* () {
			yield* legacy('authorize.authorize', () =>
				authorize(
					{ env: input.env, request: input.user.request },
					input.permission,
				),
			)
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
					const error = Cause.squash(cause)
					if (!(error instanceof AuthorizationError))
						return yield* Effect.fail(error)
					return [
						'return',
						{
							ok: false,
							status: 403,
							error:
								'You do not have permission to do that in this organization.',
						},
					] as const
				}),
			),
		)
		if (outcome1) return outcome1[1]
	}
	const record = yield* legacy('repo.getOrgById', () =>
		getOrgById(input.env.APP_DB, resolution.org.id),
	)
	if (!record) {
		return yield* Effect.fail(
			new Error(`Cannot load organization ${resolution.org.id}.`),
		)
	}
	const slug = record.slug
	return {
		ok: true,
		org: {
			id: resolution.org.id,
			slug,
			displayName: record.display_name,
			avatarUrl: buildOrgAvatarUrl({
				slug,
				avatarKey: record.avatar_key,
			}),
			personal: yield* legacy('is-personal-org.isPersonalOrg', () =>
				isPersonalOrg(input.env.APP_DB, resolution.org.id),
			),
			role: resolution.role,
		},
	}
})

export const orgHasPermission = Effect.fn(
	'org-management-access.orgHasPermission',
)(function* (
	env: Env,
	user: AuthenticatedAppUser,
	permission: Extract<
		OrgPermission,
		| 'org:read'
		| 'org:write'
		| 'org:delete'
		| 'member:read'
		| 'member:write'
		| 'member:delete'
		| 'team:read'
		| 'team:write'
		| 'team:delete'
	>,
) {
	return yield* Effect.gen(function* () {
		yield* legacy('authorize.authorize', () =>
			authorize({ env, request: user.request }, permission),
		)
		return true
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
				const error = Cause.squash(cause)
				if (error instanceof AuthorizationError) return false
				return yield* Effect.fail(error)
			}),
		),
	)
})
