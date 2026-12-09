import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	AuthorizationError,
	authorize,
} from '#worker/authorization/authorize.ts'
import { credentialResource } from '#worker/credentials/credential-ids.ts'
import { loadFittedMcpServerLogo } from '#worker/mcp-client/mcp-server-logo.ts'
import { getMcpServerSettingById } from '#worker/mcp-client/settings-service.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import { orgSlugFromOrgOwnedPath } from '#universal/org-pages.ts'

/**
 * Logo URLs stay on `/account/mcp-servers/logos/…` (no org in the path), but
 * the MCP servers page is org-bound. Bind the session to the org named by a
 * same-origin Referer so team-org pages load logos stored on that org.
 */
function logoResourceRequest(request: Request): Request {
	const referer = request.headers.get('referer')
	if (!referer) return request
	let refererUrl: URL
	try {
		refererUrl = new URL(referer)
	} catch {
		return request
	}
	if (refererUrl.origin !== new URL(request.url).origin) return request
	if (!orgSlugFromOrgOwnedPath(refererUrl.pathname)) return request
	return new Request(refererUrl)
}

const notFound = () => new Response('Not found', { status: 404 })

/**
 * Serving route for user-added MCP server favicons. Requires a signed-in
 * session bound to the page's org (Referer) or the personal org, and
 * `integration:read` on the server's credential in that org.
 */
export function createMcpServerLogoHandler(env: Env) {
	return async ({
		request,
		params,
	}: {
		request: Request
		params: { serverId: string }
	}) => {
		const user = await readAuthenticatedAppUser(request, env, {
			resourceRequest: logoResourceRequest(request),
		})
		if (!user) return notFound()
		const userId = ownerIdFromCaller({
			request: user.request,
			user: user.mcpUser,
		})
		const server = await getMcpServerSettingById({
			env,
			userId,
			id: params.serverId,
		})
		if (!server?.logoKey) return notFound()
		try {
			await authorize(
				{ env, request: user.request },
				'integration:read',
				credentialResource(user.request.org.id, server),
			)
		} catch (error) {
			if (error instanceof AuthorizationError) return notFound()
			throw error
		}
		const logo = await loadFittedMcpServerLogo({
			db: env.APP_DB,
			env,
			userId,
			serverId: server.id,
			logoKey: server.logoKey,
			logoContentType: server.logoContentType,
			logoSource: server.logoSource,
			faviconSourceHost: server.faviconSourceHost,
		})
		if (!logo) return notFound()
		return new Response(logo.body, {
			headers: {
				'Cache-Control': logo.cacheControl,
				'Content-Length': String(logo.size),
				'Content-Type': logo.contentType,
				ETag: logo.httpEtag,
				'X-Content-Type-Options': 'nosniff',
			},
		})
	}
}
