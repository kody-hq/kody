import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { withoutAccessCacheWrites } from '#worker/authorization/access-compile.ts'
import {
	AuthorizationError,
	authorize,
	computeEffectivePermissions,
	invalidateRequestPermissions,
} from '#worker/authorization/authorize.ts'
import { readOrgAccessEpoch } from '#worker/authorization/org-access-epoch.ts'
import { credentialResource } from '#worker/credentials/credential-ids.ts'
import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import { loadLiveOrgBindingForOrg } from '#worker/orgs/repo.ts'
import type { IntegrationConnectTarget } from './repo.ts'

/**
 * A provider call can outlive both membership and the request's cached grants.
 * Rebind the same actor to the original workspace, preserving credential scopes
 * and profile restrictions. Never look up a replacement target by name here.
 */
export function recheckPlatformConnectionAccess(input: {
	env: Env
	request: RequestContext
	name: string
	target: IntegrationConnectTarget | null
}) {
	return runOnD1Primary(async () => {
		const { env, request, name, target } = input
		const orgId = request.org.id
		const actorId = request.actor?.userId
		const permission = target ? 'integration:write' : 'integration:create'
		const resource = target
			? credentialResource(orgId, { id: target.credentialId, name })
			: undefined
		// Read the epoch before recompiling. Any subsequent access change
		// invalidates this decision in the credential transaction itself.
		const [binding, epoch] = await Promise.all([
			actorId ? loadLiveOrgBindingForOrg(env.APP_DB, actorId, orgId) : null,
			readOrgAccessEpoch(env.APP_DB, orgId),
		])
		if (
			!actorId ||
			!binding ||
			epoch === null ||
			(request.membership && !binding.role)
		) {
			throw new AuthorizationError({
				code: 'missing_permission',
				permission,
				orgId,
				resource: resource ?? null,
				message: `Workspace access changed. This connection requires ${permission}. Check for an unused approval at the provider.`,
			})
		}
		const role = binding.role
		const current = {
			...request,
			org: binding.org,
			membership: role ? { role } : null,
		}
		invalidateRequestPermissions(current)
		return withoutAccessCacheWrites(async () => {
			const context = { env, request: current }
			const { validUntil } = await computeEffectivePermissions(context)
			await authorize(context, permission, resource)
			return {
				orgId,
				actorId,
				role,
				epoch,
				validUntil: validUntil ?? null,
				name,
				credentialId: target?.credentialId ?? null,
			}
		})
	})
}

export type PlatformConnectionAccess = Awaited<
	ReturnType<typeof recheckPlatformConnectionAccess>
>
