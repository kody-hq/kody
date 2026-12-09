import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { credentialEditHostsHref } from '#universal/credential-host-link.ts'
import { getOrgById } from '#worker/orgs/repo.ts'
import { loadPinnedOrgId } from './personal-credentials.ts'

export async function resolveOAuthHostEditHref(input: {
	db: D1Database
	ownerId: OwnerId
	credentialId: string
	request: RequestContext | null | undefined
	baseUrl: string
}) {
	const { db, ownerId, credentialId, request, baseUrl } = input
	if (!request) return undefined
	const targetOrgId =
		ownerId === request.org.id
			? ownerId
			: ((await loadPinnedOrgId(db, ownerId, credentialId)) ?? ownerId)
	const slug =
		targetOrgId === request.org.id
			? request.org.slug
			: (await getOrgById(db, targetOrgId))?.slug
	return slug
		? new URL(credentialEditHostsHref(slug, credentialId), baseUrl).href
		: undefined
}
