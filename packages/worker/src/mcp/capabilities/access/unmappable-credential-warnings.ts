import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import {
	checkPermission,
	computeEffectivePermissions,
	hasOwnerAuthority,
	packageResource,
} from '#worker/authorization/authorize.ts'
import {
	isUnmappableCredentialLockedPermission,
	loadOnePackageUnmappableCredentials,
	unmappableCredentialOwnerNotice,
	unmappableCredentialShareWarning,
} from '#worker/credentials/package-unmappable-credentials.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'

export const allowUnmappableCredentialChangesDescription =
	"Owners only. true lets this person or team push, publish, and change the package even while it has unmappable credentials (publisher-supplied or shared with app visitors), so they could make its code use those credentials. false (the default) keeps changes owner-only while the package has them; running it is unaffected. Omit to keep the grant's current choice. Not available for everyone-in-org or profile grants."

/** `Package "name"` for warnings; falls back to the id. */
export const packageWarningLabel = Effect.fn(
	'access.unmappable-credential-warnings.packageWarningLabel',
)(function* (db: D1Database, orgId: string, packageId: string) {
	const saved = yield* legacy('getSavedPackageById', () =>
		getSavedPackageById(db, { userId: orgId, packageId }),
	)
	return `Package "${saved?.name ?? packageId}"`
})

/**
 * The share-time warning for a grant that can change or publish a package
 * with unmappable credentials; empty otherwise. Names credentials only.
 */
export const unmappableCredentialGrantWarnings: (input: {
	env: Env
	orgId: string
	resourceType: string
	resourceId: string | null
	permissions: ReadonlyArray<string>
	changesAllowed: boolean
	packageLabel?: string
	request?: object | null
}) => Effect.Effect<Array<string>, unknown> = Effect.fn(
	'access.unmappable-credential-warnings.unmappableCredentialGrantWarnings',
)(function* (input: {
	env: Env
	orgId: string
	resourceType: string
	resourceId: string | null
	permissions: ReadonlyArray<string>
	changesAllowed: boolean
	packageLabel?: string
	request?: object | null
}) {
	const packageId = input.resourceId
	if (input.resourceType !== 'package' || !packageId) return []
	if (!input.permissions.some(isUnmappableCredentialLockedPermission)) {
		return []
	}
	const credentials = yield* legacy('loadOnePackageUnmappableCredentials', () =>
		loadOnePackageUnmappableCredentials({
			env: input.env,
			orgId: input.orgId,
			packageId,
			request: input.request,
		}),
	)
	if (credentials.length === 0) return []
	return [
		unmappableCredentialShareWarning({
			packageLabel:
				input.packageLabel ??
				(yield* packageWarningLabel(input.env.APP_DB, input.orgId, packageId)),
			credentials,
			changesAllowed: input.changesAllowed,
		}),
	]
})

/**
 * Turning on "allow changes despite unmappable credentials" is an org Owner
 * choice (a profile counts only when its chain also holds manage access on
 * the package). Turning it off only narrows, so any manager may.
 */
export const assertCanSetUnmappableCredentialChanges = Effect.fn(
	'access.unmappable-credential-warnings.assertCanSetUnmappableCredentialChanges',
)(function* (
	ctx: CapabilityContext,
	input: {
		resourceType: string
		resourceId: string
		subjectType: string
		allow: boolean | undefined
	},
) {
	if (input.allow === undefined) return undefined
	if (input.resourceType !== 'package') {
		return yield* Effect.fail(
			new McpCallerError(
				'allow_changes_despite_unmappable_credentials applies only to package grants.',
			),
		)
	}
	if (input.subjectType !== 'user' && input.subjectType !== 'team') {
		return yield* Effect.fail(
			new McpCallerError(
				'allow_changes_despite_unmappable_credentials is per person or team; pick one instead of everyone in the organization.',
			),
		)
	}
	if (!input.allow) return undefined
	const request = requireMcpRequest(ctx.callerContext)
	const access = yield* legacy('computeEffectivePermissions', () =>
		computeEffectivePermissions({ env: ctx.env, request }),
	)
	const resource = packageResource({
		id: input.resourceId,
		userId: request.org.id,
	})
	if (
		!hasOwnerAuthority(access) ||
		!checkPermission(access, 'package:manage_access', resource).allowed
	) {
		return yield* Effect.fail(
			new McpCallerError(
				'Only an org Owner or Admin can allow changes despite unmappable credentials. Ask an Owner or Admin of this organization to turn it on for this grant.',
			),
		)
	}
})

/**
 * Collaborators decorated with their unmappable-credential warning, plus the
 * owner notice. Both are null/absent when the package has none.
 */
export const describeCollaboratorUnmappableCredentials = Effect.fn(
	'access.unmappable-credential-warnings.describeCollaboratorUnmappableCredentials',
)(function* <
	Collaborator extends {
		subjectType: string
		permissions: ReadonlyArray<string>
		allowUnmappableCredentialChanges?: boolean
	},
>(input: {
	env: Env
	orgId: string
	packageId: string
	packageName: string
	collaborators: ReadonlyArray<Collaborator>
	viewerIsOwner: boolean
	request?: object | null
}) {
	const credentials = yield* legacy('loadOnePackageUnmappableCredentials', () =>
		loadOnePackageUnmappableCredentials({
			env: input.env,
			orgId: input.orgId,
			packageId: input.packageId,
			request: input.request,
		}),
	)
	const packageLabel = `Package "${input.packageName}"`
	return {
		collaborators: input.collaborators.map((collaborator) => ({
			...collaborator,
			unmappableCredentialWarning:
				credentials.length > 0 &&
				collaborator.subjectType !== 'profile' &&
				collaborator.permissions.some(isUnmappableCredentialLockedPermission)
					? unmappableCredentialShareWarning({
							packageLabel,
							credentials,
							changesAllowed:
								collaborator.allowUnmappableCredentialChanges === true,
						})
					: null,
		})),
		unmappableCredentials:
			credentials.length > 0
				? {
						credentials: credentials.map((credential) => ({
							needKey: credential.needKey,
							credentialName: credential.credentialName,
						})),
						notice: unmappableCredentialOwnerNotice({
							packageLabel,
							credentials,
						}),
						canAllowChanges: input.viewerIsOwner,
					}
				: null,
	}
})
