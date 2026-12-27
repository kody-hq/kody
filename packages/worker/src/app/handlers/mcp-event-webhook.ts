import { receiveMcpEventWebhook } from '#worker/mcp-client/hub-client.ts'
import { getMcpServerSettingById } from '#worker/mcp-client/settings-service.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'

/**
 * Unauthenticated ingress for events a remote MCP server posts to Kody.
 * A post is only passed on for a saved, enabled server, and the hub
 * accepts it only when it is signed with a secret that hub issued.
 */
export function createMcpEventWebhookHandler(env: Env) {
	return async ({
		request,
		params,
	}: {
		request: Request
		params: { ownerId: string; serverId: string }
	}) => {
		const setting = await getMcpServerSettingById({
			env,
			userId: params.ownerId as OwnerId,
			id: params.serverId,
		})
		if (!setting || !setting.enabled) return new Response(null, { status: 404 })
		try {
			return await receiveMcpEventWebhook({
				env,
				ownerId: params.ownerId,
				serverId: params.serverId,
				request,
			})
		} catch (error) {
			console.warn('mcp-event-webhook-failed', error)
			return new Response(null, { status: 503 })
		}
	}
}
