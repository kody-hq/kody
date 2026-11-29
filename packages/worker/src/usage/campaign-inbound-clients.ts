/**
 * Distinct inbound MCP OAuth clientIds. Delegates to the official
 * Connected-agents helper (`loadInboundMcpConnectionState`) so campaign
 * state and Step 3 / account lists share one unique-`clientId` rule.
 */
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { loadInboundMcpConnectionState } from '#worker/connected-mcp-agents.ts'
import type { OAuthGrantListHelpers } from '#worker/oauth-grants.ts'

export const countDistinctInboundClientIds = Effect.fn(
	'campaign-inbound-clients.countDistinctInboundClientIds',
)(function* (
	helpers: OAuthGrantListHelpers | undefined,
	userId: OwnerId,
): Effect.fn.Return<
	{ uniqueClientCount: number; listingFailed: boolean },
	unknown
> {
	const state = yield* legacy(
		'campaign-inbound-clients.countDistinctInboundClientIds.loadInboundMcpConnectionState',
		() => loadInboundMcpConnectionState(helpers, userId),
	)
	return {
		uniqueClientCount: state.uniqueClientCount,
		listingFailed: state.listingFailed === true,
	}
})
