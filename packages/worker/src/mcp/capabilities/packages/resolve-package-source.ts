import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	buildPendingCommunityForkLookupMessage,
	findPendingCommunityForkForLookup,
} from '#worker/community/pending-fork-lookup.ts'
import {
	describePackageInOtherOrgs,
	findReadablePackageInOtherOrgs,
} from '#worker/package-registry/other-org-package-hint.ts'
import { getEntitySourceByIdForUser } from '#worker/repo/entity-sources.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import {
	findOwnedSavedPackage,
	requireExactlyOnePackageIdentity,
	type PackageIdentity,
} from './owned-package-lookup.ts'

export type PackageSourceIdentity = PackageIdentity

/** The caller to check for the package in its other orgs on a miss, or null. */
export type PackageLookupCaller = {
	env: Env
	request: RequestContext | null
} | null

/**
 * Resolve a saved package and its repo source in the org that owns the
 * connection (`userId` is that org, `ownerScope` its package scope).
 * A miss by leaf or id can include a readable match in another org as a
 * hint; the lookup stays bound to the original org.
 */
export async function resolveOwnedPackageSource(input: {
	db: D1Database
	userId: OwnerId
	ownerScope: string
	args: PackageSourceIdentity
	caller: PackageLookupCaller
}): Promise<{
	packageId: string
	userId: OwnerId
	kodyId: string
	name: string
	hasApp: boolean
	source: EntitySourceRow
}> {
	requireExactlyOnePackageIdentity(input.args)
	const { savedPackage, requestedKodyId } = await findOwnedSavedPackage({
		db: input.db,
		userId: input.userId,
		ownerScope: input.ownerScope,
		args: input.args,
	})
	if (!savedPackage) {
		const missingId = input.args.package_id ?? input.args.kody_id
		const pendingFork = await findPendingCommunityForkForLookup(input.db, {
			forkerUserId: input.userId,
			packageIdOrKodyId: input.args.package_id ?? requestedKodyId ?? '',
		})
		if (pendingFork) {
			throw new McpCallerError(
				buildPendingCommunityForkLookupMessage({
					fork: pendingFork,
					ownerScope: input.ownerScope,
				}),
			)
		}
		// An explicit @scope names one package; another org's package of the
		// same leaf is a different package.
		const elsewhere =
			input.caller && !input.args.kody_id?.trim().startsWith('@')
				? await findReadablePackageInOtherOrgs({
						env: input.caller.env,
						request: input.caller.request,
						lookup: input.args.package_id
							? { packageId: input.args.package_id }
							: { kodyId: requestedKodyId ?? '' },
					})
				: []
		throw new McpCallerError(
			`Saved package "${missingId}" was not found in @${input.ownerScope}, the org this connection is bound to. packageList lists the saved packages @${input.ownerScope} owns with their package_id; to use a package another org owns, bind the connection to that org.${describePackageInOtherOrgs(elsewhere)}`,
		)
	}
	const source = await getEntitySourceByIdForUser(input.db, {
		id: savedPackage.sourceId,
		userId: input.userId,
	})
	if (!source) {
		throw new McpCallerError(
			`Saved package "${savedPackage.name}" (package_id ${savedPackage.id}) is missing its repo source record "${savedPackage.sourceId}". This is a missing source record, not an org-binding problem: the package row exists in @${input.ownerScope} but its source does not. Repair the source record or recreate the package.`,
		)
	}
	return {
		packageId: savedPackage.id,
		userId: savedPackage.userId,
		kodyId: savedPackage.kodyId,
		name: savedPackage.name,
		hasApp: savedPackage.hasApp,
		source,
	}
}
