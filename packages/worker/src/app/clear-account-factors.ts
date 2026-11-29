import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	d1 as callD1,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Effect from 'effect/Effect'
import { deletePasskeysForUser } from '#app/passkeys.ts'
import { disableTwoFactor } from '#worker/identity/two-factor.ts'

export type ClearedAccountFactors = {
	twoFactorRows: number
	passkeys: number
	oauthConnections: number
}

export function clearedFactorsAuditReason(cleared: ClearedAccountFactors) {
	return `two_factor=${cleared.twoFactorRows};passkeys=${cleared.passkeys};oauth_connections=${cleared.oauthConnections}`
}

export const clearSecondFactorsAndConnections = Effect.fn(
	'clear-account-factors.clearSecondFactorsAndConnections',
)(function* (
	d1: D1Database,
	userId: number,
): Effect.fn.Return<ClearedAccountFactors, unknown> {
	const twoFactorRows = yield* legacy(
		'clear-account-factors.disableTwoFactor',
		() => disableTwoFactor(d1, userId),
	)
	const passkeys = yield* legacy(
		'clear-account-factors.deletePasskeysForUser',
		() => deletePasskeysForUser(d1, userId),
	)
	const oauthResult = yield* callD1('clear-account-factors.run', () =>
		d1
			.prepare(`DELETE FROM oauth_connections WHERE user_id = ?`)
			.bind(userId)
			.run(),
	).pipe(Effect.mapError(outboundCause))
	return {
		twoFactorRows,
		passkeys,
		oauthConnections: oauthResult.meta?.changes ?? 0,
	}
})
