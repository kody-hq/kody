import { z } from 'zod'
import { parseJsonArray } from '@kody-internal/shared/json-parsing.ts'
import { apiRouteSchema, endpointPath } from './platform-api-route.ts'

export const platformTokenOptionsSchema = z.strictObject({
	apiRoute: apiRouteSchema
		.optional()
		.describe('Provider-selected API host per account.'),
	requireScopeSelection: z
		.boolean()
		.optional()
		.describe(
			'Require at least one permission from the menu on connect and reconnect. Use a dedicated registration. For provider confirmation, use requireExactScopes.',
		),
	requireExactScopes: z
		.boolean()
		.optional()
		.describe(
			'Only accept a built-in authorization code grant if the provider reports exactly the selected scope names. Use on a dedicated registration before connecting any accounts.',
		),
	jsonBody: z
		.boolean()
		.optional()
		.describe(
			'Send body credentials and grant fields as JSON for both exchange and refresh. Requires the form style.',
		),
	refresh: z
		.strictObject({
			path: endpointPath,
			omitGrantType: z.boolean().optional(),
		})
		.optional(),
	revocation: z
		.strictObject({
			path: endpointPath,
			clientAuth: z.enum(['basic', 'body']),
			token: z.enum(['refresh-only', 'prefer-refresh']),
		})
		.optional(),
})

export type PlatformTokenOptions = z.infer<typeof platformTokenOptionsSchema>

export function requiresScopeSelection(
	options: PlatformTokenOptions | null | undefined,
) {
	return !!(options?.requireScopeSelection || options?.requireExactScopes)
}

/** A malformed list cannot establish permission to use or renew a grant. */
export function readGrantList(raw: string | null): Array<string> {
	const list = parseJsonArray(raw)
	return list.every((item) => typeof item === 'string') ? list : []
}

/** Only the server can establish which account host or exact grant was issued. */
export function needsServerExchange(
	options: PlatformTokenOptions | null | undefined,
) {
	return !!(options?.requireExactScopes || options?.apiRoute)
}

export function parsePlatformTokenOptions(raw: string | null | undefined) {
	if (!raw) return null
	try {
		return platformTokenOptionsSchema.safeParse(JSON.parse(raw)).data ?? null
	} catch {
		return null
	}
}

/** The caller supplies the validated app token URL. Never resolve a second host. */
export function platformTokenEndpoint(tokenUrl: string, path: string) {
	const url = new URL(tokenUrl)
	if (url.protocol !== 'https:' || url.username || url.password) {
		throw new Error('Invalid platform token origin.')
	}
	url.pathname = endpointPath.parse(path)
	url.search = ''
	url.hash = ''
	return url.href
}
