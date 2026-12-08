import { sealedTokenDomainForUrl } from './sealed-token.ts'

export const jwtSignAnyHostEventKinds = {
	/** A pair was refused for leaving out `send_to_host`. */
	refused: 'jwt_sign_any_host_refused',
	/** Kody filled in `send_to_host` from the pair's only destination. */
	inferred: 'jwt_sign_any_host_inferred',
} as const

export type JwtSignAnyHostEventKind =
	(typeof jwtSignAnyHostEventKinds)[keyof typeof jwtSignAnyHostEventKinds]

export type JwtSignAnyHostCaller = { ownerId: string; packageId: string }

type AnalyticsEnv = Pick<Env, 'JWT_SIGN_ANY_HOST_EVENTS'> & {
	WRANGLER_IS_LOCAL_DEV?: string
}

/** One Analytics Engine point per any-host call outcome. Never throws. */
export function recordJwtSignAnyHostEvent(input: {
	env: AnalyticsEnv
	kind: JwtSignAnyHostEventKind
	caller: JwtSignAnyHostCaller
}) {
	try {
		if (!input.env.JWT_SIGN_ANY_HOST_EVENTS) return
		if (input.env.WRANGLER_IS_LOCAL_DEV === 'true') return
		input.env.JWT_SIGN_ANY_HOST_EVENTS.writeDataPoint({
			indexes: [input.caller.ownerId],
			blobs: [input.kind, input.caller.ownerId, input.caller.packageId],
			doubles: [1],
		})
	} catch (error) {
		console.warn('jwt-sign-any-host-event-failed', error)
	}
}

/**
 * The host to fill in as `send_to_host` when every any-host JWT the pair
 * sent went to one registrable domain; null when none or several did.
 */
export async function inferJwtSignSendToHost(input: {
	env: Pick<Env, 'APP_DB'>
	caller: JwtSignAnyHostCaller
}) {
	const { results } = await input.env.APP_DB.prepare(
		`SELECT host FROM jwt_sign_any_host_destinations
		WHERE user_id = ? AND package_id = ?
		ORDER BY fill_count DESC, host`,
	)
		.bind(input.caller.ownerId, input.caller.packageId)
		.all<{ host: string }>()
	const domains = new Set(
		results.map((row) => sealedTokenDomainForUrl(`https://${row.host}`)),
	)
	if (domains.size !== 1 || domains.has(null)) return null
	return results[0]!.host
}
