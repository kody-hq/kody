import { safeParseHost } from '@kody-internal/shared/url-hosts.ts'

/** Keep browser setup and server-side exchange/refresh on the same defaults. */
export function oauthTokenEndpointDefaults(tokenUrl: string) {
	const host = safeParseHost(tokenUrl)
	if (host === 'api.canva.com') {
		return { style: 'basic-form', confidentialWithPkce: true } as const
	}
	// https://developers.notion.com/guides/get-started/authorization
	return {
		style: host === 'api.notion.com' ? 'basic-json' : 'form',
		confidentialWithPkce: false,
	} as const
}
