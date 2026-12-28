import { z } from 'zod'

// Paths are relative to the registered HTTPS token origin. Disallow authority,
// userinfo, query strings, fragments, backslashes and encoded path segments.
const endpointPath = z
	.string()
	.max(512)
	.regex(
		/^\/(?:[a-zA-Z0-9_~-][a-zA-Z0-9_~.-]*\/)*[a-zA-Z0-9_~-][a-zA-Z0-9_~.-]*\/?$/,
		'Use an absolute path on the token origin, such as /oauth/revoke.',
	)

export const platformTokenOptionsSchema = z.strictObject({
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
