// effect-edge: MCP capability handler must return a Promise
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	requireMcpRequest,
	requireMcpUser,
} from '#mcp/capabilities/meta/require-user.ts'
import { resolvePackageOwnerContext } from '#worker/package-registry/package-owner.ts'
import { applySavedPackageForkListingAncestry } from '#worker/community/fork-listing-relation.ts'
import { listSavedPackagesWithCommunityProvenanceByUserId } from '#worker/package-registry/repo.ts'
import {
	canSeeResource,
	computeEffectivePermissions,
	packageResource,
} from '#worker/authorization/authorize.ts'
import {
	packageSummaryWithCommunityProvenanceSchema,
	toPackageSummaryWithCommunityProvenance,
} from './shared.ts'

const packageListEffect = Effect.fn('list-packages.packageList')(function* (
	ctx: CapabilityContext,
) {
	const user = yield* Effect.try({
		try: () => requireMcpUser(ctx.callerContext),
		catch: (error) => error,
	})
	const owner = yield* legacy('resolvePackageOwnerContext', () =>
		resolvePackageOwnerContext(ctx.env, {
			user,
			request: requireMcpRequest(ctx.callerContext),
		}),
	)
	const records = yield* legacy(
		'listSavedPackagesWithCommunityProvenanceByUserId',
		() =>
			listSavedPackagesWithCommunityProvenanceByUserId(ctx.env.APP_DB, {
				userId: owner.ownerUserId,
			}),
	)
	const packages = yield* legacy('applySavedPackageForkListingAncestry', () =>
		applySavedPackageForkListingAncestry({
			env: ctx.env,
			records,
		}),
	)
	const access = yield* legacy('computeEffectivePermissions', () =>
		computeEffectivePermissions({
			env: ctx.env,
			request: requireMcpRequest(ctx.callerContext),
		}),
	)
	const visible = packages.filter((pkg) =>
		canSeeResource(access, packageResource(pkg)),
	)
	return {
		packages: visible.map(toPackageSummaryWithCommunityProvenance),
	}
})

export const listPackagesCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'packageList',
		contextRuns: 'allow',
		orgPermission: 'package:read',
		description:
			'List saved packages for the signed-in user, including community-fork source listing provenance, so agents can discover the scoped package.json name (or package_id when the name is not known) for later execution, editing, or UI opening.',
		keywords: ['package', 'list', 'saved packages'],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({}),
		outputSchema: z.object({
			packages: z.array(packageSummaryWithCommunityProvenanceSchema),
		}),
		handler: (_args, ctx) => runEdge(packageListEffect(ctx)),
	},
)
