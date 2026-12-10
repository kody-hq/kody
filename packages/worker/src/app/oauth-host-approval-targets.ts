import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { listCredentialsForViewer } from '#worker/credentials/credential-list.ts'
import { listJoinedIntegrationsForUser } from '#worker/integrations/repo.ts'
import { loadPersonalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import { getOrgById } from '#worker/orgs/repo.ts'
import { credentialEditHostsHref } from '#universal/credential-host-link.ts'
import { canonicalIntegrationName } from '#mcp/capabilities/integrations/integration-shared.ts'

export async function findOAuthHostApprovalTargets(input: {
	env: Env
	request: RequestContext
	names: ReadonlyArray<string>
}) {
	const { env, request } = input
	const orgSlug = request.org.slug
	if (!orgSlug) return { targets: [], unmatchedNames: [...input.names] }
	const names = new Set(input.names.map(canonicalIntegrationName))
	const credentials = await listCredentialsForViewer({
		env,
		request,
		filters: { kinds: ['oauth'] },
	})
	const unmatched = new Set(names)
	for (const credential of credentials) unmatched.delete(credential.name)
	if (credentials.length === 0)
		return { targets: [], unmatchedNames: [...input.names] }
	const personalOwnerId =
		request.actor && credentials.some(({ scope }) => scope === 'personal')
			? await loadPersonalOrgIdForPerson(env.APP_DB, request.actor.userId)
			: null
	const [orgConnections, personalConnections, personalOrg] = await Promise.all([
		credentials.some(({ scope }) => scope === 'org')
			? listJoinedIntegrationsForUser({
					db: env.APP_DB,
					userId: request.org.id,
				})
			: [],
		personalOwnerId
			? listJoinedIntegrationsForUser({
					db: env.APP_DB,
					userId: personalOwnerId,
				})
			: [],
		personalOwnerId ? getOrgById(env.APP_DB, personalOwnerId) : null,
	])
	const joined = new Map(
		[...orgConnections, ...personalConnections].map(
			(item) => [item.connection.credentialId, item] as const,
		),
	)
	const matched = new Set<string>()
	const targets = credentials.flatMap(({ id, name, scope }) => {
		const item = joined.get(id)
		if (!item) return []
		const appMatch = unmatched.has(item.app.slug)
		if (!names.has(name) && !appMatch) return []
		const pinnedHere =
			item.lane === 'user' && item.app.userId === request.org.id
		const slug = scope === 'org' || pinnedHere ? orgSlug : personalOrg?.slug
		const href = slug && credentialEditHostsHref(slug, id)
		if (item.lane !== 'platform' && !href) return []
		if (names.has(name)) matched.add(name)
		if (appMatch) matched.add(item.app.slug)
		return [
			{
				id,
				name,
				scope,
				href: item.lane === 'platform' ? null : (href ?? null),
			},
		]
	})
	return {
		targets,
		unmatchedNames: input.names.filter(
			(name) => !matched.has(canonicalIntegrationName(name)),
		),
	}
}
