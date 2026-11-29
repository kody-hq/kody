import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { normalizeEmailAddress } from './address.ts'
import { resolveInboundEmailAuthVerdict } from './auth-verdict.ts'
import { evaluateEmailSenderRules } from './sender-rules.ts'
import type { EmailReceiveClassification } from './types.ts'

export const resolveInboundEmailClassification = Effect.fn(
	'inbound-classification.resolveInboundEmailClassification',
)(function* (input: {
	db: D1Database
	userId: string
	/** RFC5322 From; sender rules match this address, not the envelope. */
	fromAddress: string | null
	envelopeFrom: string
	authResults: string | null
}): Effect.fn.Return<
	{
		classification: EmailReceiveClassification
		classificationReason: string | null
	},
	unknown
> {
	const verdict = resolveInboundEmailAuthVerdict(input.authResults)

	const senderAddress = input.fromAddress
		? normalizeEmailAddress(input.fromAddress)
		: null
	const ruleMatch = senderAddress
		? yield* legacy('evaluateEmailSenderRules', () =>
				evaluateEmailSenderRules({
					db: input.db,
					userId: input.userId,
					senderAddress,
				}),
			)
		: null

	if (ruleMatch) {
		switch (ruleMatch.effect) {
			case 'allow':
				// Address/domain allow overrides auto-quarantine for failed
				// sender authentication. Block and quarantine rules still win
				// over allow via address-vs-domain precedence in evaluation.
				return { classification: 'accepted', classificationReason: null }
			case 'block':
				return {
					classification: 'quarantined',
					classificationReason: `Sender matched block rule ${ruleMatch.rule.value}.`,
				}
			case 'quarantine':
				return {
					classification: 'quarantined',
					classificationReason: `Sender matched quarantine rule ${ruleMatch.rule.value}.`,
				}
			default: {
				const exhaustive: never = ruleMatch.effect
				return yield* Effect.fail(
					new Error(`Unsupported sender rule effect: ${String(exhaustive)}`),
				)
			}
		}
	}

	if (verdict.suspect) {
		return {
			classification: 'quarantined',
			classificationReason: verdict.reason,
		}
	}
	return { classification: 'accepted', classificationReason: null }
})
