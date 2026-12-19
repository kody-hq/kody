import { runOnD1Primary } from '#worker/d1-replica-reads.ts'
import { scheduleKitSubscriberSync } from '#worker/kit/subscriber-sync.ts'
import { stampFirstMcpConnected } from './activation-stamps.ts'

/**
 * Primary-safe, best-effort first-MCP-connection bookkeeping shared by bearer
 * validation (`mcp-auth.ts`) and MCP Durable Object init (`mcp/index.ts`).
 * Schedules the existing Kit subscriber sync only for the writer that
 * transitioned `first_mcp_connected_at` from NULL to non-null.
 */
export async function recordFirstMcpConnection(input: {
	env: Pick<Env, 'APP_DB' | 'KIT_API_KEY' | 'KIT_SIGNED_UP_TAG_ID'>
	stableUserId: string
	email?: string | null
	clientName?: string | null
	at?: string
}): Promise<boolean> {
	return runOnD1Primary(async () => {
		const firstConnected = await stampFirstMcpConnected(input.env.APP_DB, {
			stableUserId: input.stableUserId,
			clientName: input.clientName,
			at: input.at,
		})
		if (firstConnected) {
			scheduleKitSubscriberSync({
				env: input.env,
				stableUserId: input.stableUserId,
				email: input.email,
			})
		}
		return firstConnected
	})
}
