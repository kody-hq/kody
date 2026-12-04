export type SessionVerificationPolicy = 'required' | 'public' | 'page-data'
declare module '@tanstack/router-core' {
	interface StaticDataRouteOption {
		sessionVerification?: SessionVerificationPolicy
	}
}
type VerificationMatch = {
	staticData: { sessionVerification?: SessionVerificationPolicy }
	globalNotFound?: boolean
}

/**
 * Only the destination may opt out of the separate browser check.
 * A page-data route authorizes its own requests and can reuse actor-scoped data.
 * Direct document requests still verify access at the server boundary.
 */
export function requiresSessionVerification(
	matches: ReadonlyArray<VerificationMatch>,
) {
	if (matches.some((match) => match.globalNotFound)) return true
	const match = matches.at(-1)
	switch (match?.staticData.sessionVerification) {
		case 'public':
		case 'page-data':
			return false
		default:
			return true
	}
}
