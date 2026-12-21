/** Requests strict sealing: `1` for placeholder strings or `structured` for handles. */
export const oauthGrantHeaderName = 'x-kody-oauth-grant'
export const oauthGrantLegacyMode = '1'
export const oauthGrantStructuredMode = 'structured'

export function oauthGrantResponseMode(headers: Headers) {
	const mode = headers.get(oauthGrantHeaderName)
	return mode === oauthGrantLegacyMode || mode === oauthGrantStructuredMode
		? mode
		: null
}

export const oauthGrantSealingUnavailable =
	'OAuth client_credentials response sealing is unavailable.'
