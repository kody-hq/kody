import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { authorizeSecret } from '#mcp/capabilities/secrets/authorize-secret.ts'
import {
	applyHostApprovalScopeParams,
	buildConnectSecretsUrl,
} from '#worker/secrets/host-approval.ts'
import { isReservedSecretName } from '#worker/secrets/name-guards.ts'
import { listSecretLocationsByNameForUser } from '#worker/secrets/repo.ts'
import { AuthorizationError } from '#worker/authorization/authorize.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'

export async function findScopedHostApprovalLinks(input: {
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	names: Array<string>
	packages: Array<{ id: string; name: string }>
	search: URLSearchParams
}) {
	const { request, mcpUser } = input.user
	if (!request) return []
	const packageTitles = new Map(
		input.packages.map(({ id, name }) => [id, name]),
	)
	try {
		const locations = await Promise.all(
			input.names
				.filter((name) => !isReservedSecretName(name))
				.map((name) =>
					listSecretLocationsByNameForUser({
						db: input.env.APP_DB,
						userId: request.org.id,
						name,
						includeExpiredEntries: true,
					}),
				),
		)
		const links = await Promise.all(
			locations.flat().map(async ({ scope, name, binding_key: id }) => {
				if (scope === 'user' || !id) return null
				const title = scope === 'package' ? packageTitles.get(id) : null
				if (scope === 'package' && !title) return null
				const storageContext = {
					packageId: scope === 'package' ? id : null,
					sessionId: scope === 'session' ? id : null,
					appId: null,
				}
				try {
					await authorizeSecret(
						{ env: input.env, callerContext: { request, user: mcpUser } },
						'secret:write',
						{ name, scope, storageContext },
					)
				} catch (error) {
					if (error instanceof AuthorizationError) return null
					throw error
				}
				const url = buildConnectSecretsUrl({
					baseUrl: 'https://kody.local',
					orgSlug: request.org.slug,
				})
				url.search = input.search.toString()
				for (const key of ['org', 'names', 'name', 'packageId', 'sessionId']) {
					url.searchParams.delete(key)
				}
				url.searchParams.set('name', name)
				applyHostApprovalScopeParams(url, scope, storageContext)
				return {
					name,
					scope,
					id,
					title: title ?? null,
					href: url.pathname + url.search,
				}
			}),
		)
		return links.filter((link) => link !== null)
	} catch (error) {
		reportHandledError('connect_secrets.scoped_approval_hint', error)
		return []
	}
}
