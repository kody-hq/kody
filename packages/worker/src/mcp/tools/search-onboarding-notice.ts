import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	formatOnboardingSearchNotice,
	remainingOnboardingWizardLabels,
} from '#universal/onboarding-process.ts'
import { hasSecondConnectedMcpClient } from '#universal/onboarding-agent-ecosystems.ts'
import {
	loadOnboardingAccessWin,
	readOnboardingChecklistDismissed,
} from '#mcp/onboarding-checklist.ts'
import { loadInboundMcpConnectionState } from '#worker/connected-mcp-agents.ts'
import { resolveOAuthHelpers } from '#worker/oauth-helpers.ts'
import type { OAuthGrantListHelpers } from '#worker/oauth-grants.ts'

/**
 * One-line onboarding reminder appended to `search` notices, at most once per
 * conversation (the runner tracks shown conversations in agent state) and
 * only while wizard steps remain and the homepage checklist is undismissed.
 * Leftover labels match the three wizard steps, not a quest of extras.
 * Search does not write the dismissal column; that stays on `/onboarding`.
 */

export const buildOnboardingSearchNotice = Effect.fn(
	'mcp.buildOnboardingSearchNotice',
)(function* (input: {
	env: Env
	userId: OwnerId
	personId: OwnerId
	/** Deployment origin for the details link, e.g. https://kody.codes */
	baseUrl: string
}): Effect.fn.Return<string | null> {
	return yield* Effect.gen(function* () {
		const dismissed = yield* readOnboardingChecklistDismissed({
			env: input.env,
			personId: input.personId,
		})
		if (dismissed) return null

		const helpers = yield* legacy('resolveOAuthHelpers.searchOnboarding', () =>
			resolveOAuthHelpers<OAuthGrantListHelpers>(input.env),
		)
		if (!helpers) return null
		const [inbound, hasAccessWin] = yield* Effect.all(
			[
				legacy('loadInboundMcpConnectionState.searchOnboarding', () =>
					loadInboundMcpConnectionState(helpers, input.personId),
				),
				loadOnboardingAccessWin(input.env, input.userId, input.personId),
			],
			{ concurrency: 2 },
		)
		if (inbound.listingFailed) return null
		const remaining = remainingOnboardingWizardLabels({
			hasMcpClient: inbound.uniqueClientCount > 0,
			hasAccessWin,
			hasSecondMcpClient: hasSecondConnectedMcpClient(inbound.agents),
		})
		return formatOnboardingSearchNotice(remaining, input.baseUrl)
	}).pipe(Effect.catchCause(() => Effect.succeed(null)))
})
