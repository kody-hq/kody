import { z } from 'zod'
import { credentialFillPlacementViewSchema } from '#universal/credential-fill-placement.ts'

const text = z.string().nullish()
export const saveSecretSchema = z.object({
	currentId: text,
	name: z.string(),
	value: z.string(),
	scope: z.enum(['user', 'package']),
	packageId: text,
	description: text,
	expiresAt: text,
	allowedHosts: z.array(z.string()).default([]),
	allowedPackages: z.array(z.string()).default([]),
	provider: text,
	kind: text,
	hosts: z.array(z.string()).optional(),
	loginExchange: z.unknown().optional(),
	/** Null means anywhere. Omitted keeps existing / create default. */
	placement: credentialFillPlacementViewSchema.nullable().optional(),
})
export const deleteSecretSchema = z.object({ currentId: z.string() })
export const disconnectSecretSchema = z.object({ currentId: z.string() })
const oauthFields = {
	provider: z.string(),
	tokenUrl: text,
	apiBaseUrl: text,
	authorizeUrl: text,
	deviceAuthorizationUrl: text,
	flow: text,
	usePkce: z.boolean().nullish(),
	clientId: text,
	clientSecret: text,
	scopeSeparator: text,
	extraAuthorizeParams: z.record(z.string(), z.string()).default({}),
	tokenExchangeStyle: text,
	/** Explicitly replace the app behind a live connection of this name. */
	replaceLiveConnection: z.boolean().optional(),
	/** "Save as a new connection": refuse a name that already exists. */
	newConnection: z.boolean().optional(),
}
export const saveOAuthAppSchema = z.object({ ...oauthFields, appSlug: text })
export const connectOAuthSchema = z.object({
	...oauthFields,
	appSlug: text,
	platformAppSlug: text,
	/** Personal connection through the scoped org's OAuth app (ADR 0068). */
	pinnedAppSlug: text,
	allowedHosts: z.array(z.string()).default([]),
	scopes: z.array(z.string()).default([]),
	tokenPayload: z.record(z.string(), z.unknown()).optional(),
	/** Authorization code only. The server selects the registration and saves the response. */
	platformCode: z
		.strictObject({
			code: z.string().min(1).max(16384),
			/** One confirmation per submission. Older tabs omit it. */
			attemptId: z.uuid().optional(),
			redirectUri: z.string().min(1).max(2048),
			verifier: z
				.string()
				.regex(/^[A-Za-z0-9._~-]{43,128}$/)
				.optional(),
		})
		.optional(),
})
export const exchangeOAuthTokenSchema = z.object({
	params: z.string(),
	appSlug: text,
	platformAppSlug: text,
	/** Personal connection through the scoped org's OAuth app (ADR 0068). */
	pinnedAppSlug: text,
	tokenUrl: text,
	flow: text,
	allowedHosts: z.array(z.string()).default([]),
	tokenExchangeStyle: text,
	provider: text,
	clientSecret: text,
})
export type SaveSecretInput = z.input<typeof saveSecretSchema>
export type SaveOAuthAppInput = z.input<typeof saveOAuthAppSchema>
export type ConnectOAuthInput = z.input<typeof connectOAuthSchema>
export type ExchangeOAuthTokenInput = z.input<typeof exchangeOAuthTokenSchema>
