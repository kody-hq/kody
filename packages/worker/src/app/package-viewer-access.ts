import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { McpUserContext } from '@kody-internal/shared/chat.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	checkPermission,
	computeEffectivePermissions,
	type EffectivePermissions,
	packageResource,
} from '#worker/authorization/authorize.ts'
import {
	getApiTokenRecord,
	getApiTokenStatus,
} from '#worker/api-tokens/service.ts'
import { checkAppVisitAccess } from '#worker/app-visit/authorize.ts'
import { loadOrgBindingForOrg, type OrgBinding } from '#worker/orgs/repo.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import type { AppVisitSessionCredential } from '#worker/app-visit/session-credential.ts'

/**
 * Whether a signed-in person may open the owner view of a saved package on
 * `/@owner/<kody-id>` (details, source files, private icon). The person must
 * belong to (or hold a grant in) the org that owns the package and hold
 * `package:read` on it there, the same check as `packageGet`. The signup org
 * owner reads every package it owns; team org members read what their role,
 * teams, and grants give them. An execute-only grant lists the package but
 * does not open its source.
 */
export const viewerCanReadSavedPackage = Effect.fn(
	'package-viewer-access.viewerCanReadSavedPackage',
)(function* (input: {
	env: Env
	viewer: Pick<McpUserContext, 'userId' | 'username'> | null
	ownerId: string
	packageId: string
}): Effect.fn.Return<boolean, unknown> {
	return savedPackageViewerAllows(
		yield* loadSavedPackageViewerAccess(input),
		'package:read',
		input,
	)
})

/**
 * Whether a signed-in viewer holds `package:write` on the saved package in
 * its owning org. Publishing and deletion have separate permission checks.
 */
export const viewerCanManageSavedPackage = Effect.fn(
	'package-viewer-access.viewerCanManageSavedPackage',
)(function* (input: {
	env: Env
	viewer: Pick<McpUserContext, 'userId' | 'username'> | null
	ownerId: string
	packageId: string
}): Effect.fn.Return<boolean, unknown> {
	return savedPackageViewerAllows(
		yield* loadSavedPackageViewerAccess(input),
		'package:write',
		input,
	)
})

export type SavedPackageViewerAccess = {
	access: EffectivePermissions
	binding: OrgBinding
}

/**
 * The viewer's compiled access in the org that owns a saved package, or null
 * when they are signed out or not bound to that org. Load it once and check
 * every flag with {@link savedPackageViewerAllows} so one page load compiles
 * (and reads the org `access_epoch`) once.
 */
export const loadSavedPackageViewerAccess = Effect.fn(
	'package-viewer-access.loadSavedPackageViewerAccess',
)(function* (input: {
	env: Env
	viewer: Pick<McpUserContext, 'userId' | 'username'> | null
	ownerId: string
}): Effect.fn.Return<SavedPackageViewerAccess | null, unknown> {
	if (!input.viewer) return null
	const binding = yield* legacy('repo.loadOrgBindingForOrg', () =>
		loadOrgBindingForOrg(input.env.APP_DB, input.viewer!.userId, input.ownerId),
	)
	if (!binding) return null
	const access = yield* legacy('authorize.computeEffectivePermissions', () =>
		computeEffectivePermissions({
			env: input.env,
			request: deriveRequestContext({
				user: input.viewer!,
				source: { kind: 'session' },
				orgBinding: binding,
			}),
		}),
	)
	return { access, binding }
})

/** Whether loaded viewer access holds a package permission on `packageId`. */
export function savedPackageViewerAllows(
	resolved: SavedPackageViewerAccess | null,
	permission: OrgPermission,
	input: { ownerId: string; packageId: string },
): boolean {
	if (!resolved) return false
	return checkPermission(
		resolved.access,
		permission,
		packageResource({ id: input.packageId, userId: input.ownerId }),
	).allowed
}

/**
 * Whether loaded viewer access may run the org's hosted package app. With
 * `appId`, only a grant on that app (or org-wide) counts.
 */
export function savedPackageViewerMayRunApp(
	resolved: SavedPackageViewerAccess | null,
	input: { ownerId: string; appId?: string | null },
): boolean {
	if (!resolved) return false
	const appId = input.appId?.trim()
	return checkPermission(
		resolved.access,
		'app:execute',
		appId
			? {
					type: 'app',
					id: appId,
					orgId: ownerIdFromStored(input.ownerId),
				}
			: undefined,
	).allowed
}

export const viewerCanPublishSavedPackage = Effect.fn(
	'package-viewer-access.viewerCanPublishSavedPackage',
)(function* (input: {
	env: Env
	viewer: Pick<McpUserContext, 'userId' | 'username'> | null
	ownerId: string
	packageId: string
}): Effect.fn.Return<boolean, unknown> {
	return savedPackageViewerAllows(
		yield* loadSavedPackageViewerAccess(input),
		'package:publish',
		input,
	)
})

export const viewerCanDeleteSavedPackage = Effect.fn(
	'package-viewer-access.viewerCanDeleteSavedPackage',
)(function* (input: {
	env: Env
	viewer: Pick<McpUserContext, 'userId' | 'username'> | null
	ownerId: string
	packageId: string
}): Effect.fn.Return<boolean, unknown> {
	return savedPackageViewerAllows(
		yield* loadSavedPackageViewerAccess(input),
		'package:delete',
		input,
	)
})

/** Whether a signed-in person may change who can use the package (Collaborators). */
export const viewerCanManageSavedPackageAccess = Effect.fn(
	'package-viewer-access.viewerCanManageSavedPackageAccess',
)(function* (input: {
	env: Env
	viewer: Pick<McpUserContext, 'userId' | 'username'> | null
	ownerId: string
	packageId: string
}): Effect.fn.Return<boolean, unknown> {
	return savedPackageViewerAllows(
		yield* loadSavedPackageViewerAccess(input),
		'package:manage_access',
		input,
	)
})

/** Org Owner or Admin role on the package's owning org (personal or team). */
export const viewerIsSavedPackageOrgOwner = Effect.fn(
	'package-viewer-access.viewerIsSavedPackageOrgOwner',
)(function* (input: {
	env: Env
	viewer: Pick<McpUserContext, 'userId' | 'username'> | null
	ownerId: string
}): Effect.fn.Return<boolean, unknown> {
	const resolved = yield* loadSavedPackageViewerAccess(input)
	return (
		resolved?.binding.role === 'owner' || resolved?.binding.role === 'admin'
	)
})

/**
 * Whether a signed-in person may run a hosted package app owned by this org,
 * asked as the person themselves (a session: no profile, no token scopes)
 * unless `credential` names the agent credential of a visit session.
 * Delegates to {@link checkAppVisitAccess} for the owning org's
 * `app:execute` decision, scoped to the app when `appId` is provided.
 */
export const viewerCanExecutePackageApp = Effect.fn(
	'package-viewer-access.viewerCanExecutePackageApp',
)(function* (input: {
	env: Env
	viewer: Pick<McpUserContext, 'userId' | 'username'> | null
	ownerId: string
	/** Saved package id when the concrete app is known. */
	appId?: string | null
	credential?: AppVisitSessionCredential | null
}): Effect.fn.Return<boolean, unknown> {
	if (!input.viewer) return false
	const access = yield* legacy('authorize.checkAppVisitAccess', () =>
		checkAppVisitAccess({
			env: input.env,
			callerRequest: visitSessionRequestFor(input.viewer!, input.credential),
			ownerId: input.ownerId,
			appId: input.appId,
		}),
	)
	return access.allowed
})

/** A signed-in person's own request: a session narrows nothing. */
export function sessionRequestFor(
	viewer: Pick<McpUserContext, 'userId' | 'username'>,
) {
	return deriveRequestContext({ user: viewer, source: { kind: 'session' } })
}

/**
 * The request a package-app visit session acts as. A person's own session
 * narrows nothing; an agent's (opened with `appOpenLink`) keeps the token
 * scopes and profile chain of the credential that minted the link.
 */
export function visitSessionRequestFor(
	viewer: Pick<McpUserContext, 'userId' | 'username'>,
	credential: AppVisitSessionCredential | null | undefined,
): RequestContext {
	const request = sessionRequestFor(viewer)
	if (!credential) return request
	return {
		...request,
		credential: {
			kind: credential.kind,
			id: credential.id,
			orgId: request.org.id,
			scopes: credential.scopes,
			...(credential.profileId
				? {
						profileId: credential.profileId,
						profileChain: credential.profileChain ?? null,
						profileOrgId: credential.profileOrgId ?? request.org.id,
					}
				: {}),
		},
	}
}

/**
 * Whether the credential behind an agent's visit session still stands. A
 * revoked or expired API token fails this check on the next request. Other
 * credential kinds skip the token lookup; visit authorization and cookie
 * expiry still apply.
 */
export const packageAppSessionCredentialIsLive = Effect.fn(
	'package-viewer-access.packageAppSessionCredentialIsLive',
)(function* (input: {
	env: Env
	stableUserId: string
	credential: AppVisitSessionCredential
}) {
	const { credential } = input
	if (credential.kind !== 'api-token' || !credential.id) return true
	const record = yield* legacy('service.getApiTokenRecord', () =>
		getApiTokenRecord({
			db: input.env.APP_DB,
			userId: input.stableUserId,
			tokenId: credential.id!,
		}),
	)
	return record !== null && getApiTokenStatus(record) === 'active'
})
