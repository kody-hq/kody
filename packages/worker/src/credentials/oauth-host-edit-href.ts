import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { credentialEditHostsHref } from '#universal/credential-host-link.ts'
import { getOrgById } from '#worker/orgs/repo.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { loadPinnedOrgId } from './personal-credentials.ts'

export async function resolveOAuthHostEditHref(input: {
	db: D1Database
	ownerId: OwnerId
	credentialId: string
	request: RequestContext | null | undefined
	baseUrl: string
	builtIn?: boolean
}) {
	const { db, ownerId, credentialId, request, baseUrl } = input
	try {
		if (input.builtIn === true) return null
		if (input.builtIn === undefined) {
			const connection = await db
				.prepare(
					`SELECT platform_app_slug FROM user_integrations
					WHERE user_id = ? AND id = ? AND deleted_at IS NULL`,
				)
				.bind(ownerId, credentialId)
				.first<{ platform_app_slug: string | null }>()
			if (!connection) return undefined
			if (connection.platform_app_slug !== null) return null
		}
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
	} catch (error) {
		reportHandledError('resolve-oauth-host-edit-href', error)
		return undefined
	}
}
