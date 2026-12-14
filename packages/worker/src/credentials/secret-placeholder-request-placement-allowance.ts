/**
 * Splits the publish check's request-placement hits by whether the publishing
 * org's named credential already fills that part. A secret name resolves with
 * the run-time lookup (`findSecret`: the publishing package's own secret, then
 * the org's), and the answer is the same effective fill placement the fetch
 * gateway enforces, so a legacy Key with no stored placement and an observed
 * opt-in counts as allowed. Each hit the credential does not allow carries the
 * owner's approval link for that exact credential.
 * Remove when: every secret credential row has a stored placement (null placements backfilled).
 */
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { isReservedSecretName } from '#worker/secrets/name-guards.ts'
import { findSecret } from '#worker/secrets/service.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import type { SecretScope } from '#worker/secrets/types.ts'
import type { StorageContext } from '#worker/storage-context.ts'
import type { CredentialFillPlacement } from '#worker/credentials/fill-placement.ts'
import { resolveEffectiveFillPlacement } from '#worker/credentials/fill-placement-enforcement.ts'
import {
	buildCredentialPlacementApprovalUrl,
	buildCredentialPlacementSettingUrl,
} from '#worker/credentials/placement-approval-links.ts'
import type { SecretPlaceholderRequestPlacementHit } from '#worker/credentials/secret-placeholder-request-placement.ts'
import {
	getIntegrationCredentialId,
	getIntegrationFillPlacement,
} from '#worker/integrations/repo.ts'
import { getOrgById } from '#worker/orgs/repo.ts'

type CredentialAllowance = {
	credentialId: string | null
	effective: CredentialFillPlacement | null
	/** Where a found secret lives, for its approval link. */
	scope?: SecretScope | null
}

export async function partitionSecretPlaceholderRequestPlacementHits(input: {
	env: Pick<Env, 'APP_DB' | 'SECRET_STORE_KEY'>
	/** The org that is publishing. */
	ownerId: string
	/** The package's source row; null before its first publish. */
	sourceId: string | null
	baseUrl: string
	hits: ReadonlyArray<SecretPlaceholderRequestPlacementHit>
}): Promise<{
	blocked: Array<SecretPlaceholderRequestPlacementHit>
	allowed: Array<SecretPlaceholderRequestPlacementHit>
}> {
	const blocked: Array<SecretPlaceholderRequestPlacementHit> = []
	const allowed: Array<SecretPlaceholderRequestPlacementHit> = []
	if (input.hits.length === 0) return { blocked, allowed }
	const db = input.env.APP_DB
	const orgSlug = (await getOrgById(db, input.ownerId))?.slug ?? null
	const packageId = await publishingPackageId({
		db,
		ownerId: input.ownerId,
		sourceId: input.sourceId,
	})
	const storageContext: StorageContext | null = packageId
		? { packageId, sessionId: null, appId: null }
		: null
	const allowances = new Map<string, Promise<CredentialAllowance>>()
	const allowanceOf = (hit: SecretPlaceholderRequestPlacementHit) => {
		const key = `${hit.nameKind}:${hit.name}`
		let allowance = allowances.get(key)
		if (!allowance) {
			allowance = readCredentialAllowance({
				env: input.env,
				ownerId: input.ownerId,
				storageContext,
				hit,
			})
			allowances.set(key, allowance)
		}
		return allowance
	}
	for (const hit of input.hits) {
		// The gateway never fills a whole URL (that would pick the host).
		if (hit.part === 'url') {
			blocked.push(hit)
			continue
		}
		const { credentialId, effective, scope } = await allowanceOf(hit)
		if (effective?.[hit.part] === true) {
			allowed.push(hit)
			continue
		}
		const approvalUrl =
			hit.nameKind === 'secret'
				? buildCredentialPlacementApprovalUrl({
						baseUrl: input.baseUrl,
						names: [hit.name],
						parts: [hit.part],
						orgSlug,
						credentialId,
						...(scope === 'package' ? { scope, storageContext } : {}),
					})
				: credentialId && orgSlug
					? buildCredentialPlacementSettingUrl({
							baseUrl: input.baseUrl,
							orgSlug,
							credentialId,
						})
					: null
		blocked.push(approvalUrl ? { ...hit, approvalUrl } : hit)
	}
	return { blocked, allowed }
}

/** The id run time scopes a package's own secrets by. */
async function publishingPackageId(input: {
	db: D1Database
	ownerId: string
	sourceId: string | null
}) {
	if (!input.sourceId) return null
	const source = await getEntitySourceById(input.db, input.sourceId)
	return source?.entity_kind === 'package' && source.user_id === input.ownerId
		? source.entity_id
		: null
}

async function readCredentialAllowance(input: {
	env: Pick<Env, 'APP_DB' | 'SECRET_STORE_KEY'>
	ownerId: string
	storageContext: StorageContext | null
	hit: SecretPlaceholderRequestPlacementHit
}): Promise<CredentialAllowance> {
	const db = input.env.APP_DB
	if (input.hit.nameKind === 'secret') {
		if (isReservedSecretName(input.hit.name)) {
			return { credentialId: null, effective: null }
		}
		const found = await findSecret({
			env: input.env,
			userId: ownerIdFromStored(input.ownerId),
			name: input.hit.name,
			storageContext: input.storageContext,
			includeExpired: true,
		})
		if (!found.credentialId) return { credentialId: null, effective: null }
		return {
			credentialId: found.credentialId,
			scope: found.scope,
			effective: await resolveEffectiveFillPlacement({
				db,
				credentialId: found.credentialId,
				stored: found.placement,
			}),
		}
	}
	const credentialId = await getIntegrationCredentialId({
		db,
		userId: input.ownerId,
		name: input.hit.name,
	})
	if (!credentialId) return { credentialId: null, effective: null }
	return {
		credentialId,
		effective: await resolveEffectiveFillPlacement({
			db,
			credentialId,
			stored: await getIntegrationFillPlacement({
				db,
				userId: input.ownerId,
				name: input.hit.name,
			}),
		}),
	}
}
