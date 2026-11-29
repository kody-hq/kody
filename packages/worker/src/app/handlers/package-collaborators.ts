import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	inviteCreateCapability,
	inviteRevokeCapability,
} from '#mcp/capabilities/access/invites.ts'
import { isMcpCallerError } from '#mcp/caller-error.ts'
import {
	packageCollaboratorRemoveCapability,
	setPackageCollaboratorAccess,
} from '#mcp/capabilities/access/package-collaborators.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { describeCollaboratorUnmappableCredentials } from '#mcp/capabilities/access/unmappable-credential-warnings.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import {
	AuthorizationError,
	checkPermission,
	computeEffectivePermissions,
	hasOwnerAuthority,
	packageResource,
} from '#worker/authorization/authorize.ts'
import { operationResult } from '../operation-result.ts'
import { getInviteById } from '#worker/orgs/access-writes.ts'
import { isPersonalOrg } from '#worker/orgs/is-personal-org.ts'
import { isProfilesEnabledFor } from '#worker/profiles/flag.ts'
import { listGrantableProfiles } from '#worker/profiles/package-grants.ts'
import {
	listPackageCollaborators,
	listPendingPackageInvites,
} from '#worker/orgs/package-collaborators.ts'
import { loadOrgBindingForSlug, type OrgBinding } from '#worker/orgs/repo.ts'
import { resolveSavedPackage } from '#worker/package-invocations/module-artifacts.ts'
import {
	type PackageCollaboratorsView,
	type PackageCollaboratorsWriteResult,
	type PackageCollaboratorInviteCreated,
	readPackageCollaboratorInvitee,
	packageCollaboratorInviteeLabel,
	type PackageCollaboratorPermission,
	type PackageCollaboratorPreset,
	type PackageCollaboratorSubjectType,
} from '#universal/package-collaborators.ts'

type AppUser = NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>

export type CollaboratorsScope = {
	ctx: CapabilityContext
	org: OrgBinding['org']
	orgSlug: string
	personal: boolean
	savedPackage: {
		id: string
		kodyId: string
		name: string
		hasApp: boolean
		internetVisible: boolean
	}
}

/**
 * The package as the signed-in person sees it, bound to the `:username` org
 * (members and outside collaborators alike). Not found when they cannot read
 * the package there; forbidden when they can read it but not manage access.
 */
export const loadCollaboratorsScope = Effect.fn(
	'package-collaborators.loadCollaboratorsScope',
)(function* (input: {
	env: Env
	request: Request
	user: AppUser
	username: string
	kodyId: string
}): Effect.fn.Return<
	| { kind: 'ok'; scope: CollaboratorsScope }
	| { kind: 'not_found' }
	| { kind: 'forbidden' },
	unknown
> {
	const { env, user } = input
	const binding = yield* legacy(
		'package-collaborators.loadCollaboratorsScope.loadOrgBindingForSlug',
		() =>
			loadOrgBindingForSlug(env.APP_DB, user.mcpUser.userId, input.username),
	)
	if (!binding) return { kind: 'not_found' as const }
	const savedPackage = yield* legacy(
		'package-collaborators.loadCollaboratorsScope.resolveSavedPackage',
		() =>
			resolveSavedPackage({
				db: env.APP_DB,
				userId: binding.org.id,
				packageIdOrKodyId: input.kodyId.trim(),
			}),
	)
	if (!savedPackage) return { kind: 'not_found' as const }
	const callerContext = createMcpCallerContext({
		baseUrl: getAppBaseUrl({ env, requestUrl: input.request.url }),
		source: { kind: 'session' },
		executionOrigin: 'interactive',
		user: user.mcpUser,
		orgBinding: binding,
	})
	if (!callerContext.request) return { kind: 'not_found' as const }
	const access = yield* legacy(
		'package-collaborators.loadCollaboratorsScope.computeEffectivePermissions',
		() =>
			computeEffectivePermissions({
				env,
				request: callerContext.request!,
			}),
	)
	const resource = packageResource({
		id: savedPackage.id,
		userId: savedPackage.userId,
		label: savedPackage.kodyId,
	})
	if (!checkPermission(access, 'package:read', resource).allowed) {
		return { kind: 'not_found' as const }
	}
	if (!checkPermission(access, 'package:manage_access', resource).allowed) {
		return { kind: 'forbidden' as const }
	}
	return {
		kind: 'ok' as const,
		scope: {
			ctx: { env, callerContext },
			org: binding.org,
			orgSlug: binding.org.slug ?? input.username,
			personal: yield* legacy(
				'package-collaborators.loadCollaboratorsScope.isPersonalOrg',
				() => isPersonalOrg(env.APP_DB, binding.org.id),
			),
			savedPackage: {
				id: savedPackage.id,
				kodyId: savedPackage.kodyId,
				name: savedPackage.name,
				hasApp: savedPackage.hasApp,
				internetVisible: savedPackage.isInternetVisible,
			},
		},
	}
})

const buildCollaboratorsView = Effect.fn(
	'package-collaborators.buildCollaboratorsView',
)(function* (
	scope: CollaboratorsScope,
): Effect.fn.Return<PackageCollaboratorsView, unknown> {
	const db = scope.ctx.env.APP_DB
	const target = { db, orgId: scope.org.id, packageId: scope.savedPackage.id }
	const viewerId = scope.ctx.callerContext.request?.actor?.userId ?? null
	const [listed, invites, profileOptions] = yield* Effect.all(
		[
			legacy(
				'package-collaborators.buildCollaboratorsView.listPackageCollaborators',
				() => listPackageCollaborators(target),
			),
			scope.personal
				? legacy(
						'package-collaborators.buildCollaboratorsView.listPendingPackageInvites',
						() => listPendingPackageInvites(target),
					)
				: Effect.succeed([]),
			viewerId &&
			(yield* legacy(
				'package-collaborators.buildCollaboratorsView.isProfilesEnabledFor',
				() => isProfilesEnabledFor(db, viewerId, scope.org.id),
			))
				? legacy(
						'package-collaborators.buildCollaboratorsView.listGrantableProfiles',
						() =>
							listGrantableProfiles({
								db,
								orgId: scope.org.id,
								actingUserId: viewerId,
							}),
					)
				: Effect.succeed(null),
		],
		{ concurrency: 'unbounded' },
	)
	const request = scope.ctx.callerContext.request
	const access = request
		? yield* legacy(
				'package-collaborators.buildCollaboratorsView.computeEffectivePermissions',
				() => computeEffectivePermissions({ env: scope.ctx.env, request }),
			)
		: null
	const described = yield* legacy(
		'package-collaborators.buildCollaboratorsView.describeCollaboratorUnmappableCredentials',
		() =>
			describeCollaboratorUnmappableCredentials({
				env: scope.ctx.env,
				orgId: scope.org.id,
				packageId: scope.savedPackage.id,
				packageName: scope.savedPackage.name,
				collaborators: listed.collaborators,
				viewerIsOwner: access ? hasOwnerAuthority(access) : false,
				request,
			}),
	)
	return {
		ok: true as const,
		package: scope.savedPackage,
		org: { slug: scope.orgSlug, personal: scope.personal },
		collaborators: described.collaborators,
		unmappableCredentials: described.unmappableCredentials,
		invites,
		options: {
			...listed.options,
			...(profileOptions ? { profiles: profileOptions } : {}),
		},
	}
})

type CollaboratorsInput = {
	env: Env
	request: Request
	user: AppUser
	username: string
	kodyId: string
}
const authorizedScope = Effect.fn('package-collaborators.authorizedScope')(
	function* (input: CollaboratorsInput) {
		const loaded = yield* loadCollaboratorsScope(input)
		if (loaded.kind === 'not_found')
			return {
				error: operationResult(
					{ ok: false as const, error: 'Package not found.' as const },
					404,
				),
			}
		if (loaded.kind === 'forbidden')
			return {
				error: operationResult(
					{
						ok: false as const,
						error:
							'You need Manage on this package to see and change who can use it.' as const,
					},
					403,
				),
			}
		return { scope: loaded.scope }
	},
)
export const readPackageCollaborators = Effect.fn(
	'package-collaborators.readPackageCollaborators',
)(function* (input: CollaboratorsInput) {
	const loaded = yield* authorizedScope(input)
	if (loaded.error) return loaded.error
	return operationResult(yield* buildCollaboratorsView(loaded.scope))
})
export function grantPackageCollaborator(
	input: CollaboratorsInput & {
		subjectType: PackageCollaboratorSubjectType
		subjectId: string
		preset?: PackageCollaboratorPreset | null
		permissions?: Array<PackageCollaboratorPermission>
		allowUnmappableCredentialChanges?: boolean
	},
) {
	return changeCollaborator(
		input,
		Effect.fnUntraced(function* (scope) {
			const { ctx, savedPackage } = scope
			const subject = yield* subjectSelector(
				scope,
				input.subjectType,
				input.subjectId,
			)
			const { warnings } = yield* legacy(
				'package-collaborators.grantPackageCollaborator.setPackageCollaboratorAccess',
				() =>
					setPackageCollaboratorAccess(
						{
							package_id: savedPackage.id,
							...subject,
							...presetOrPermissionsArgs(input),
							...(input.allowUnmappableCredentialChanges === undefined
								? {}
								: {
										allow_changes_despite_unmappable_credentials:
											input.allowUnmappableCredentialChanges,
									}),
						},
						ctx,
					),
			)
			return { warnings }
		}),
	)
}
function presetOrPermissionsArgs(input: {
	preset?: PackageCollaboratorPreset | null
	permissions?: Array<PackageCollaboratorPermission>
}) {
	return input.preset
		? { preset: input.preset }
		: { permissions: [...(input.permissions ?? [])] }
}
const subjectSelector = Effect.fnUntraced(function* (
	scope: CollaboratorsScope,
	subjectType: PackageCollaboratorSubjectType,
	subjectId: string,
) {
	switch (subjectType) {
		case 'team':
			return { team_id: subjectId }
		case 'user':
			return { user_id: subjectId }
		case 'profile':
			return { profile_id: subjectId }
		case 'org':
			if (scope.personal || subjectId !== scope.org.id) {
				return yield* Effect.fail(
					new CollaboratorChangeRefused(
						'Everyone in this organization can only be added in the team organization that owns this package.',
					),
				)
			}
			return { everyone: true }
		default: {
			const exhaustive: never = subjectType
			return yield* Effect.fail(
				new CollaboratorChangeRefused(`Unknown subject ${String(exhaustive)}.`),
			)
		}
	}
})
export function revokePackageCollaborator(
	input: CollaboratorsInput & { grantId: string },
) {
	return changeCollaborator(
		input,
		Effect.fnUntraced(function* ({ ctx, savedPackage }) {
			yield* legacy(
				'package-collaborators.revokePackageCollaborator.handler',
				() =>
					packageCollaboratorRemoveCapability.handler(
						{ package_id: savedPackage.id, grant_id: input.grantId },
						ctx,
					),
			)
		}),
	)
}
class CollaboratorChangeRefused extends Error {
	readonly status: 400 | 404
	constructor(message: string, status: 400 | 404 = 400) {
		super(message)
		this.status = status
	}
}
function requirePersonalOrg(scope: CollaboratorsScope) {
	return scope.personal
		? Effect.void
		: Effect.fail(
				new CollaboratorChangeRefused(
					'Invites from this tab are for personal organizations. In a team organization, add teams and members instead.',
				),
			)
}

export function createPackageCollaboratorInvite(
	input: CollaboratorsInput & {
		invitee: string
		preset?: PackageCollaboratorPreset | null
		permissions?: Array<PackageCollaboratorPermission>
	},
) {
	return changeCollaborator(
		input,
		Effect.fnUntraced(function* (scope) {
			yield* requirePersonalOrg(scope)
			const created = yield* legacy(
				'package-collaborators.createPackageCollaboratorInvite.handler',
				() =>
					inviteCreateCapability.handler(
						{
							kind: 'grant',
							...readPackageCollaboratorInvitee(input.invitee),
							resource_type: 'package',
							resource_id: scope.savedPackage.id,
							...presetOrPermissionsArgs(input),
						},
						scope.ctx,
					),
			)
			return {
				invite: {
					id: created.invite.id,
					expiresAt: created.invite.expires_at,
					inviteeLabel: packageCollaboratorInviteeLabel({
						inviteeEmail: created.invite.invitee_email,
						inviteeUsername: created.invite.invitee_username,
					}),
					preset: input.preset ?? null,
					prompt: created.prompt,
				},
				warnings: created.warnings,
			}
		}),
	)
}

export function revokePackageCollaboratorInvite(
	input: CollaboratorsInput & { inviteId: string },
) {
	return changeCollaborator(
		input,
		Effect.fnUntraced(function* (scope) {
			yield* requirePersonalOrg(scope)
			const invite = yield* legacy(
				'package-collaborators.revokePackageCollaboratorInvite.getInviteById',
				() =>
					getInviteById({
						db: scope.ctx.env.APP_DB,
						orgId: scope.org.id,
						inviteId: input.inviteId,
					}),
			)
			if (
				!invite ||
				invite.kind !== 'grant' ||
				invite.resourceType !== 'package' ||
				invite.resourceId !== scope.savedPackage.id ||
				invite.status !== 'pending'
			) {
				return yield* Effect.fail(
					new CollaboratorChangeRefused(
						'That invite is no longer pending.',
						404,
					),
				)
			}
			yield* legacy(
				'package-collaborators.revokePackageCollaboratorInvite.handler',
				() =>
					inviteRevokeCapability.handler({ invite_id: invite.id }, scope.ctx),
			)
		}),
	)
}

const changeCollaborator = Effect.fn(
	'package-collaborators.changeCollaborator',
)(function* (
	input: CollaboratorsInput,
	apply: (scope: CollaboratorsScope) => Effect.Effect<
		{
			invite?: PackageCollaboratorInviteCreated
			warnings?: Array<string>
		} | void,
		unknown
	>,
) {
	const loaded = yield* authorizedScope(input)
	if (loaded.error) return loaded.error
	let applied!: {
		invite?: PackageCollaboratorInviteCreated
		warnings?: Array<string>
	} | void
	const outcome1 = yield* Effect.gen(function* () {
		applied = yield* apply(loaded.scope)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				if (error instanceof CollaboratorChangeRefused)
					return {
						value: operationResult(
							{ ok: false as const, error: error.message },
							error.status,
						),
					}
				if (error instanceof AuthorizationError)
					return {
						value: operationResult(
							{ ok: false as const, error: error.message },
							403,
						),
					}
				if (isMcpCallerError(error) && error instanceof Error)
					return {
						value: operationResult(
							{ ok: false as const, error: error.message },
							400,
						),
					}
				return yield* Effect.fail(error)
			}),
		),
	)
	if (outcome1) return outcome1.value
	const result: PackageCollaboratorsWriteResult = {
		ok: true,
		...(applied?.invite ? { invite: applied.invite } : {}),
		...(applied?.warnings?.length ? { warnings: applied.warnings } : {}),
	}
	return operationResult(result)
})
